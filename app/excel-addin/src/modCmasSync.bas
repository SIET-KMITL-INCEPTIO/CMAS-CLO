Attribute VB_Name = "modCmasSync"
' CMAS add-in for Excel - two-way score sync (FR-76).
'
'   CMAS -> Excel   GET /courses/:id/revision every 3 s for 2 minutes after
'                   anything happened (an edit here, or the number moved),
'                   every 10 s otherwise; when it moved, reload the grid (all
'                   pages) and redraw the values. Each request holds Excel for
'                   its length (WinHttp and AppleScriptTask wait), which is why
'                   an idle workbook does not ask faster.
'   Excel -> CMAS   1 s after the last edit: PUT /courses/:id/scores with
'                   `from` = the value CMAS last confirmed for each cell.
'
' From the add-in the data workbook is a plain .xlsx with no macros; a score
' workbook (modCmasWorkbook) is its own data workbook. Next to the visible sheet
' it holds a very hidden sheet "_cmas": the ids and the last value CMAS
' confirmed for every cell (the "base"). Nothing secret is in it. Because the
' base survives a save, edits made while disconnected are found on the next
' connect and sent with the right `from`, so a conflict is still a conflict.
'
' Rules this module keeps:
'  - a cleared cell deletes a score only after the instructor says yes (FR-62)
'  - grey cells (closed activity, withdrawn student) cannot be edited
'  - a cell somebody else changed meanwhile turns red with CMAS's value in a
'    note, and is not overwritten until the instructor chooses (D-3)
'  - text from the server is written as text, never as a formula
'  - no Excel data validation: its relative formulas are computed from the
'    ACTIVE cell, a known trap; values are checked here on every change,
'    which also covers pasting, which validation does not see
Option Explicit

Private Const SHEET_BASE As String = "_cmas"
' The faculty's score form, as index-q.html's scoreSheet() writes it:
'   rows 1-3  the form header, from column A
'             A1 form title
'             row 2: A2 course code   D2 credits   G2 term and section
'             row 3: A3 course name                G3 instructors
'             D1 the connection status (not on the paper form)
'             Everything in C2..C3 is the course's own data (Course row, data.course
'             of the grid), so the sheet names no institution and fits any school.
'   row 4     headers: code, name, "activity n" + name, total
'   row 5     full marks, row 6 on: one student per row, total = SUM
Private Const ROW_TITLE As Long = 1
Private Const ROW_INFO As Long = 2
Private Const ROW_TEACH As Long = 3
Private Const ROW_HEAD As Long = 4
Private Const ROW_MAX As Long = 5
Private Const FIRST_ROW As Long = 6
Private Const COL_CODE As Long = 1
Private Const COL_NAME As Long = 2
Private Const FIRST_COL As Long = 3
Private Const COL_FORM As Long = 1
Private Const COL_CREDITS As Long = 4
Private Const COL_TERM As Long = 7
Private Const COL_TEACHERS As Long = 7
Private Const COL_STATUS As Long = 4
' Bumped when the rows or columns above move: a workbook drawn in another
' layout is redrawn from CMAS instead of being read with the wrong coordinates.
Private Const LAYOUT As String = "form-6"
' Tahoma: on every Windows and shipped with Office for Mac, and it draws Thai
' vowels and tone marks in place. TH Sarabun New (the paper form's font) is not
' installed by default; Excel then substitutes a font that misplaces them.
Private Const FORM_FONT As String = "Tahoma"
Private Const HEAD_FILL As Long = 12874308  ' RGB(68, 114, 196)
Private Const MAX_FILL As Long = 13431551   ' RGB(255, 242, 204)
Private Const PER_PAGE As Long = 200
Private Const POLL_ACTIVE As Long = 3      ' seconds between polls while in use
Private Const POLL_IDLE As Long = 10       ' seconds between polls when nothing happens
Private Const ACTIVE_SECONDS As Long = 120 ' how long "in use" lasts after the last event
Private Const FLUSH_SECONDS As Long = 1
Private Const BATCH As Long = 500
Private Const RED As Long = 13551615   ' RGB(255, 199, 206)
Private Const GREY As Long = 15921906  ' RGB(242, 242, 242)

' Base sheet layout (same coordinates as the visible sheet where it matters):
'   A1 courseId     B1 <id>
'   A2 sheet        B2 <visible sheet name>
'   A3 shape        B3 <fingerprint of activities and students>
'   A4 layout       B4 <LAYOUT>
'   row 1, col c >= FIRST_COL: maxScore     row 2: 1 if the activity is closed
'   row 4 (ROW_HEAD), col c: activityId
'   col A, row r >= FIRST_ROW: studentId    col B: 1 if withdrawn
'   (r, c) in the score area: the base value ("" / number / "x")
' The server writes both sheets into every downloaded score workbook
' (workbook-fill.ts), in these coordinates; a server test compares the constants.

Private mEvents As clsCmasAppEvents
Private mBook As Workbook
Private mSheet As Worksheet
Private mBase As Worksheet
Private mCourseId As String
' The form header, as the last grid said it (see ReadCourseHeader).
Private mHdrCode As String      ' course code
Private mHdrName As String      ' course name, with the English name after it when there is one
Private mHdrCredits As String   ' "3 (2-2-5)"
Private mHdrTerm As String      ' "2/2569 - Sec 01"
Private mHdrTeachers As String  ' instructors, comma separated
Private mRevision As Long
Private mLastRow As Long
Private mLastCol As Long
Private mRowOf As clsCmasMap
Private mColOf As clsCmasMap
Private mLocked As clsCmasMap
Private mDirty As clsCmasMap
Private mConflict As clsCmasMap
Private mApplying As Boolean
Private mFlushPending As Boolean
Private mTickPending As Boolean
Private mTickAt As Date          ' when the pending tick runs
Private mActiveUntil As Date     ' poll every POLL_ACTIVE seconds until then
Private mBusy As Boolean
Private mStep As String          ' what the sync was doing, for the status row when it fails

' ---------------------------------------------------------------- start / stop

' Called by modCmasAuth once the add-in holds a token for `courseId`.
Public Sub CmasStartSync(ByVal courseId As String, ByVal courseLabel As String)
    InitState
    mCourseId = courseId
    mRevision = -1
    Set mEvents = New clsCmasAppEvents
    Set mEvents.App = Application

    If CmasIsWorkbook() Then
        ' A score workbook draws into itself, never into another open file.
        If Not AttachBook(ThisWorkbook, courseId) Then CreateBook courseLabel, ThisWorkbook
    ElseIf Not AttachExistingBook(courseId) Then
        CreateBook courseLabel, Nothing
    End If
    CollectOfflineEdits
    RunSync True
    ScheduleTick
End Sub

Public Sub CmasStopSync()
    Set mEvents = Nothing
    If Not mSheet Is Nothing Then
        On Error Resume Next
        SetStatus T("disconnected")
        On Error GoTo 0
    End If
End Sub

Private Sub InitState()
    Set mRowOf = New clsCmasMap
    Set mColOf = New clsCmasMap
    Set mLocked = New clsCmasMap
    Set mDirty = New clsCmasMap
    Set mConflict = New clsCmasMap
    mLastRow = FIRST_ROW - 1
    mLastCol = FIRST_COL - 1
End Sub

Private Function Ready() As Boolean
    Dim probe As String
    If CmasToken = "" Or mBook Is Nothing Or mSheet Is Nothing Then Exit Function
    On Error Resume Next
    probe = mBook.Name & mSheet.Name   ' fails once the workbook was closed
    Ready = (Err.Number = 0)
    Err.Clear
End Function

' ---------------------------------------------------------------- timers

Private Function Q(ByVal macro As String) As String
    ' Qualified with the add-in's name, so a macro of the same name in another
    ' open workbook is never the one that runs.
    Q = "'" & ThisWorkbook.Name & "'!" & macro
End Function

' One pending tick at a time. A tick due sooner than the pending one (the
' workbook just became active) replaces it, so the faster pace starts at once.
Private Sub ScheduleTick()
    Dim due As Date
    If Now < mActiveUntil Then
        due = Now + TimeSerial(0, 0, POLL_ACTIVE)
    Else
        due = Now + TimeSerial(0, 0, POLL_IDLE)
    End If
    If mTickPending Then
        If due >= mTickAt Then Exit Sub
        On Error Resume Next
        Application.OnTime mTickAt, Q("CmasTick"), , False
        On Error GoTo 0
    End If
    mTickPending = True
    mTickAt = due
    Application.OnTime due, Q("CmasTick")
End Sub

' Something happened: an edit here, or CMAS changed. Poll fast for a while.
Private Sub MarkActive()
    mActiveUntil = Now + TimeSerial(0, 0, ACTIVE_SECONDS)
    If Ready() Then ScheduleTick
End Sub

Private Sub ScheduleFlush()
    If mFlushPending Then Exit Sub
    mFlushPending = True
    Application.OnTime Now + TimeSerial(0, 0, FLUSH_SECONDS), Q("CmasFlushNow")
End Sub

Public Sub CmasTick()
    ' A tick that was replaced by a sooner one but could not be cancelled:
    ' the newer one is still pending, so let it run alone.
    If mTickPending And Now < mTickAt - TimeSerial(0, 0, 1) Then Exit Sub
    mTickPending = False
    If Not Ready() Then Exit Sub        ' disconnected or the workbook closed: stop polling
    RunSync False
    ScheduleTick
End Sub

Public Sub CmasFlushNow()
    mFlushPending = False
    If Not Ready() Then Exit Sub
    If mBusy Then ScheduleFlush: Exit Sub
    mBusy = True
    On Error GoTo failed
    mStep = T("stepSend")
    Flush
    mBusy = False
    Exit Sub
failed:
    mBusy = False
    ShowFault
End Sub

' Ribbon: send now, then reload whether or not the revision moved.
Public Sub CmasSyncNow()
    If Not Ready() Then CmasMsg T("notConnected"), vbInformation: Exit Sub
    RunSync True
End Sub

Private Sub RunSync(ByVal forcePull As Boolean)
    If mBusy Then Exit Sub
    mBusy = True
    On Error GoTo failed
    mStep = T("stepSend")
    Flush
    ' Never redraw over edits that are not in CMAS yet.
    If mDirty.Count = 0 Then PullIfChanged forcePull
    mBusy = False
    Exit Sub
failed:
    mBusy = False
    ShowFault
End Sub

' A VBA error, not the network: say which step and what Excel said, so a
' screenshot of the status row is enough to find it.
Private Sub ShowFault()
    Dim what As String
    what = Err.Number & " " & Err.Description
    Err.Clear
    SetStatus T("stError", mStep, what)
End Sub

' A request that got an answer CMAS should not give, or none at all.
Private Sub ShowHttp(ByVal status As Long)
    If status = 0 Then
        SetStatus T("stOffline")
    Else
        SetStatus T("stHttp", CStr(status), mStep)
    End If
End Sub

' ---------------------------------------------------------------- CMAS -> Excel

Private Function Url(ByVal tail As String) As String
    Url = CmasBaseUrl & "/courses/" & mCourseId & tail
End Function

' True when the answer can be used. Otherwise says why in the status row.
Private Function Usable(ByVal status As Long) As Boolean
    Select Case status
    Case 200, 201
        Usable = True
    Case 401, 404
        ' Revoked, expired, account switched off, or taken off the course.
        CmasForgetToken
        SetStatus T("stLost")
    Case Else
        ShowHttp status
    End Select
End Function

Private Sub PullIfChanged(ByVal force As Boolean)
    Dim status As Long, body As String, root As Variant, rev As Long
    Dim acts As Collection, studs As Collection

    mStep = T("stepCheck")
    status = SafeRequest("GET", Url("/revision"), "", CmasToken, body)
    If Not Usable(status) Then Exit Sub
    JsonParse body, root
    rev = CLng(JPath(root, "data", "revision"))
    If rev = mRevision And Not force Then
        SetLiveStatus
        Exit Sub
    End If

    ' Not on the first load: opening the file is not activity on the course.
    If mRevision <> -1 Then MarkActive
    mStep = T("stepLoad")
    If Not FetchGrid(acts, studs) Then Exit Sub
    mStep = T("stepDraw")
    Render acts, studs
    ' Read before the grid: a write that lands during the fetch moves the
    ' number again, and the next tick reloads. Never the other way round.
    mRevision = rev
    SetLiveStatus
End Sub

Private Function FetchGrid(ByRef acts As Collection, ByRef studs As Collection) As Boolean
    Dim page As Long, status As Long, body As String, root As Variant
    Dim pageStudents As Collection, s As Variant, total As Long, seen As clsCmasMap
    Set studs = New Collection
    Set seen = New clsCmasMap
    page = 1
    Do
        status = SafeRequest("GET", Url("/scores?status=ALL&perPage=" & PER_PAGE & "&page=" & page), _
                             "", CmasToken, body)
        If Not Usable(status) Then Exit Function
        JsonParse body, root
        Set acts = JPath(root, "data", "activities")
        If page = 1 Then ReadCourseHeader root
        Set pageStudents = JPath(root, "data", "students")
        ' A student added or removed between two pages shifts the paging, so one may
        ' come twice; two rows for one student would both be sent. The revision moved
        ' too, so the next tick reloads and picks up anyone this pass skipped.
        For Each s In pageStudents
            If Not seen.Exists(CStr(s("id"))) Then
                seen.Store CStr(s("id")), True
                studs.Add s
            End If
        Next s
        total = CLng(JPath(root, "meta", "total"))
        If studs.Count >= total Or pageStudents.Count < PER_PAGE Then Exit Do
        page = page + 1
    Loop
    FetchGrid = True
End Function

' The form header from data.course. A server without it leaves the lines empty.
Private Sub ReadCourseHeader(ByVal root As Variant)
    Dim names As Variant, n As Variant
    Dim nameEn As String
    mHdrCode = "": mHdrName = "": mHdrCredits = "": mHdrTerm = "": mHdrTeachers = ""
    On Error Resume Next
    mHdrCode = CStr(JPath(root, "data", "course", "code"))
    mHdrName = CStr(JPath(root, "data", "course", "name"))
    nameEn = CStr(JPath(root, "data", "course", "nameEn"))   ' null in JSON: stays ""
    If nameEn <> "" Then mHdrName = mHdrName & " (" & nameEn & ")"
    mHdrCredits = CStr(JPath(root, "data", "course", "credits"))
    mHdrTerm = T("formTerm", CStr(JPath(root, "data", "course", "semester")), CStr(JPath(root, "data", "course", "year"))) & _
               " Sec " & CStr(JPath(root, "data", "course", "section"))
    Set names = JPath(root, "data", "course", "instructors")   ' stays Empty when the server sends none
    If IsObject(names) Then
        For Each n In names
            If mHdrTeachers <> "" Then mHdrTeachers = mHdrTeachers & ", "
            mHdrTeachers = mHdrTeachers & CStr(n)
        Next n
    End If
    On Error GoTo 0
End Sub

Private Function Signature(ByVal acts As Collection, ByVal studs As Collection) As String
    Dim a As Variant, s As Variant, out As String
    ' The header is part of the shape: a renamed course or a new instructor redraws the sheet.
    out = mHdrCode & "|" & mHdrName & "|" & mHdrCredits & "|" & mHdrTerm & "|" & mHdrTeachers & "#"
    For Each a In acts
        AddPart out, a("id")
        AddPart out, a("name")
        AddPart out, JsonNum(a("maxScore"))
        AddPart out, IIf(IsNull(a("closedAt")), "", "c")
    Next a
    out = out & "#"
    For Each s In studs
        AddPart out, s("id")
        AddPart out, s("studentCode")
        AddPart out, s("name")
        AddPart out, s("status")
    Next s
    ' The full text passes a cell's 32,767-character limit at about 400 students,
    ' so the base sheet keeps a fingerprint of it instead.
    Signature = Fingerprint(out)
End Function

' A map's value is read here, as an argument, and never inside a longer `&` chain.
' VBA loses the text to the left of `& a("name")` (a clsCmasMap in a Variant): the
' activity headers read "NameName", and a renamed activity left this text unchanged,
' so the sheet was not redrawn. build-excel-addin.py check refuses that form.
Private Sub AddPart(ByRef out As String, ByVal part As String)
    out = out & part & "|"
End Sub

' Length and two independent polynomial hashes: short, and a change in names,
' ids, statuses or activities moves it. Doubles stay exact below 2^53.
Private Function Fingerprint(ByVal s As String) As String
    Const M1 As Double = 2147483647#
    Const M2 As Double = 1000000007#
    Dim i As Long, code As Long, h1 As Double, h2 As Double
    For i = 1 To Len(s)
        code = AscW(Mid$(s, i, 1)) And &HFFFF&
        h1 = h1 * 131 + code
        h1 = h1 - Int(h1 / M1) * M1
        h2 = h2 * 257 + code
        h2 = h2 - Int(h2 / M2) * M2
    Next i
    Fingerprint = Len(s) & ":" & Format$(h1, "0") & ":" & Format$(h2, "0")
End Function

Private Sub Render(ByVal acts As Collection, ByVal studs As Collection)
    Dim sig As String, was As String, kept As Collection, lost As Long
    Dim errNo As Long, errSrc As String, errDesc As String
    sig = Signature(acts, studs)
    Set kept = New Collection
    Application.ScreenUpdating = False
    mApplying = True
    On Error GoTo finish
    Unprotect
    ' Also when the sheet's size is not the grid's: FillValues sizes its arrays from
    ' the grid and writes them into the sheet's area, and the two must be the same.
    was = CStr(mBase.Range("B3").Value)
    If was <> sig _
       Or mLastCol <> FIRST_COL + acts.Count - 1 _
       Or mLastRow <> FIRST_ROW + studs.Count - 1 Then
        ' A downloaded file is always drawn on its first connect, so what the
        ' instructor typed in a red cell must outlive a redraw.
        Set kept = ConflictsById()
        DrawLayout acts, studs, sig
        lost = PutConflictsBack(kept)
    End If
    FillValues acts, studs
    If kept.Count > 0 Then MarkKeptConflicts
finish:
    ' Saved first: the On Error inside Protect clears Err.
    errNo = Err.Number: errSrc = Err.Source: errDesc = Err.Description
    If errNo <> 0 Then
        ' Whatever failed, the next pull draws the whole sheet again instead of
        ' filling values into a table it can no longer trust.
        On Error Resume Next
        mBase.Range("B3").Value = ""
        Err.Clear
    End If
    Protect
    mApplying = False
    Application.ScreenUpdating = True
    If errNo <> 0 Then Err.Raise errNo, errSrc, errDesc
    ' A red cell whose student or activity is gone cannot be kept: say so.
    If lost > 0 Then CmasMsg T("structureChanged"), vbInformation
End Sub

' The red cells as (student id, activity id, what was typed): their rows and
' columns may move in a redraw.
Private Function ConflictsById() As Collection
    Dim out As New Collection, k As Variant
    For Each k In mConflict.Keys
        out.Add Array(CStr(mBase.Cells(RowOf(k), 1).Value), _
                      CStr(mBase.Cells(ROW_HEAD, ColOf(k)).Value), CellAt(k).Value)
    Next k
    Set ConflictsById = out
End Function

' Returns how many no longer have a cell that can be edited.
Private Function PutConflictsBack(ByVal kept As Collection) As Long
    Dim x As Variant, k As String, n As Long
    For Each x In kept
        k = KeyOfIds(x(0), x(1))
        If k <> "" Then If mLocked.Exists(k) Then k = ""
        If k = "" Then
            n = n + 1
        Else
            CellAt(k).Value = x(2)
            mConflict.Store k, True
        End If
    Next x
    PutConflictsBack = n
End Function

' After FillValues: the base now holds what CMAS has, which the note quotes.
Private Sub MarkKeptConflicts()
    Dim k As Variant
    For Each k In mConflict.Keys
        MarkConflict CellAt(k), FromNorm(Norm(BaseAt(k).Value))
    Next k
End Sub

Private Sub DrawLayout(ByVal acts As Collection, ByVal studs As Collection, ByVal sig As String)
    Dim j As Long, i As Long, a As Variant, s As Variant, r As Long, c As Long
    Dim closed() As Boolean, withdrawn() As Boolean, colTotal As Long
    Dim actName As String

    mSheet.Cells.Clear
    mSheet.Cells.ClearComments
    mBase.Cells.Clear
    mRowOf.Clear: mColOf.Clear: mLocked.Clear: mDirty.Clear: mConflict.Clear

    mBase.Range("A1").Value = "courseId": mBase.Range("B1").Value = mCourseId
    mBase.Range("A2").Value = "sheet": mBase.Range("B2").Value = mSheet.Name
    ' The shape is recorded last (end of this Sub): a draw that fails halfway must
    ' not leave a sheet that looks up to date and is never drawn again.
    mBase.Range("A3").Value = "shape": mBase.Range("B3").Value = ""
    mBase.Range("A4").Value = "layout": mBase.Range("B4").Value = LAYOUT

    DrawFormHeader
    WriteText mSheet.Cells(ROW_HEAD, COL_CODE), T("hdrCode")
    WriteText mSheet.Cells(ROW_HEAD, COL_NAME), T("hdrName")
    WriteText mSheet.Cells(ROW_MAX, COL_NAME), T("hdrMaxRow")

    mLastCol = FIRST_COL + acts.Count - 1
    mLastRow = FIRST_ROW + studs.Count - 1
    colTotal = mLastCol + 1
    WriteText mSheet.Cells(ROW_HEAD, colTotal), T("hdrTotal")
    If acts.Count > 0 Then ReDim closed(FIRST_COL To mLastCol)
    If studs.Count > 0 Then ReDim withdrawn(FIRST_ROW To mLastRow)

    j = 0
    For Each a In acts
        c = FIRST_COL + j
        mColOf.Store a("id"), c
        mBase.Cells(1, c).Value = a("maxScore")
        closed(c) = Not IsNull(a("closedAt"))
        mBase.Cells(2, c).Value = IIf(closed(c), 1, 0)
        mBase.Cells(ROW_HEAD, c).Value = a("id")
        ' The name only: the id lives in the hidden _cmas sheet (row ROW_HEAD), which is
        ' what the sync reads. In a 14-wide column a 25-character id wrapped over the name.
        ' Read before the `&` (see AddPart).
        actName = a("name")
        WriteText mSheet.Cells(ROW_HEAD, c), T("hdrActivity", CStr(j + 1)) & vbLf & actName
        mSheet.Cells(ROW_MAX, c).Value = a("maxScore")
        j = j + 1
    Next a

    i = 0
    For Each s In studs
        r = FIRST_ROW + i
        mRowOf.Store s("id"), r
        mBase.Cells(r, 1).Value = s("id")
        withdrawn(r) = (s("status") = "WITHDRAWN")
        mBase.Cells(r, 2).Value = IIf(withdrawn(r), 1, 0)
        WriteText mSheet.Cells(r, COL_CODE), s("studentCode")
        WriteText mSheet.Cells(r, COL_NAME), s("name")
        i = i + 1
    Next s

    ' Grey, locked cells: a closed activity's column, a withdrawn student's row.
    If acts.Count > 0 And studs.Count > 0 Then
        With mSheet.Range(mSheet.Cells(FIRST_ROW, FIRST_COL), mSheet.Cells(mLastRow, mLastCol))
            .Locked = False
            .NumberFormat = "General"
        End With
        For r = FIRST_ROW To mLastRow
            For c = FIRST_COL To mLastCol
                If closed(c) Or withdrawn(r) Then
                    mLocked.Store Key(r, c), True
                    mSheet.Cells(r, c).Locked = True
                    mSheet.Cells(r, c).Interior.Color = GREY
                End If
            Next c
        Next r
    End If

    ' Totals: a plain SUM, as on the paper form. CMAS works out the weighted
    ' result itself; this column is never sent ("x" and blanks count as 0 here).
    If acts.Count > 0 Then
        For r = ROW_MAX To IIf(studs.Count > 0, mLastRow, ROW_MAX)
            mSheet.Cells(r, colTotal).Formula = "=SUM(" & mSheet.Cells(r, FIRST_COL).Address(False, False) & _
                                                ":" & mSheet.Cells(r, mLastCol).Address(False, False) & ")"
        Next r
    End If
    FormatTable colTotal, IIf(studs.Count > 0, mLastRow, ROW_MAX)
    mBase.Range("B3").Value = sig
End Sub

' Rows 1-3 of the faculty's form. Nothing here is read back.
Private Sub DrawFormHeader()
    WriteText mSheet.Cells(ROW_TITLE, COL_FORM), T("formTitle")
    WriteText mSheet.Cells(ROW_INFO, COL_FORM), T("formCode", mHdrCode)
    WriteText mSheet.Cells(ROW_INFO, COL_CREDITS), T("formCredits", mHdrCredits)
    WriteText mSheet.Cells(ROW_INFO, COL_TERM), mHdrTerm
    WriteText mSheet.Cells(ROW_TEACH, COL_FORM), T("formName", mHdrName)
    WriteText mSheet.Cells(ROW_TEACH, COL_TEACHERS), T("formTeachers", mHdrTeachers)
    With mSheet.Range(mSheet.Cells(ROW_TITLE, 1), mSheet.Cells(ROW_TEACH, COL_TERM + 3))
        .Font.Name = FORM_FONT
        .Font.Size = 11
        .VerticalAlignment = xlCenter
    End With
    With mSheet.Cells(ROW_TITLE, COL_FORM).Font
        .Size = 14
        .Bold = True
    End With
    mSheet.Rows(ROW_TITLE).RowHeight = 21.75
    mSheet.Rows(ROW_INFO).RowHeight = 18
    mSheet.Rows(ROW_TEACH).RowHeight = 22
End Sub

' Fonts, fills, borders and widths of rows 4 down, as on the form.
Private Sub FormatTable(ByVal colTotal As Long, ByVal lastRow As Long)
    Dim table As Range
    Set table = mSheet.Range(mSheet.Cells(ROW_HEAD, 1), mSheet.Cells(lastRow, colTotal))
    With table
        .Font.Name = FORM_FONT
        .Font.Size = 10
        .Borders.LineStyle = xlContinuous
        .Borders.Weight = xlThin
        .Borders.Color = 0
    End With
    With mSheet.Range(mSheet.Cells(ROW_HEAD, 1), mSheet.Cells(ROW_HEAD, colTotal))
        .Interior.Color = HEAD_FILL
        .Font.Color = 16777215
        .Font.Bold = True
        .HorizontalAlignment = xlCenter
        .VerticalAlignment = xlCenter
        .WrapText = True
    End With
    With mSheet.Range(mSheet.Cells(ROW_MAX, 1), mSheet.Cells(ROW_MAX, colTotal))
        .Interior.Color = MAX_FILL
        .Font.Bold = True
        .HorizontalAlignment = xlCenter
    End With
    If lastRow >= FIRST_ROW Then
        mSheet.Range(mSheet.Cells(FIRST_ROW, COL_CODE), mSheet.Cells(lastRow, COL_CODE)).HorizontalAlignment = xlCenter
        mSheet.Range(mSheet.Cells(FIRST_ROW, FIRST_COL), mSheet.Cells(lastRow, colTotal)).HorizontalAlignment = xlCenter
    End If
    mSheet.Columns(COL_CODE).ColumnWidth = 14
    mSheet.Columns(COL_NAME).ColumnWidth = 30
    If colTotal > FIRST_COL Then
        mSheet.Range(mSheet.Columns(FIRST_COL), mSheet.Columns(colTotal - 1)).ColumnWidth = 14
    End If
    mSheet.Columns(colTotal).ColumnWidth = 11
    ' After the widths: as tall as the longest activity name needs, so none is cut.
    mSheet.Rows(ROW_HEAD).AutoFit
    If mSheet.Rows(ROW_HEAD).RowHeight < 48 Then mSheet.Rows(ROW_HEAD).RowHeight = 48
End Sub

' Server values into the base everywhere, and into the visible sheet except
' where the instructor has an edit CMAS has not taken yet.
Private Sub FillValues(ByVal acts As Collection, ByVal studs As Collection)
    Dim nA As Long, nS As Long, area As Range, baseArea As Range
    Dim shown As Variant, baseVals As Variant, i As Long, j As Long
    Dim s As Variant, a As Variant, scores As Variant, v As Variant, k As String
    nA = acts.Count: nS = studs.Count
    If nA = 0 Or nS = 0 Then Exit Sub

    Set area = mSheet.Range(mSheet.Cells(FIRST_ROW, FIRST_COL), mSheet.Cells(mLastRow, mLastCol))
    Set baseArea = mBase.Range(mBase.Cells(FIRST_ROW, FIRST_COL), mBase.Cells(mLastRow, mLastCol))
    shown = AsGrid(area.Value, nS, nA)
    ReDim baseVals(1 To nS, 1 To nA)

    i = 0
    For Each s In studs
        i = i + 1
        ' A student with no scores yet may come with no "scores" object at all.
        If IsObject(s("scores")) Then Set scores = s("scores") Else Set scores = New clsCmasMap
        j = 0
        For Each a In acts
            j = j + 1
            If scores.Exists(CStr(a("id"))) Then v = scores(CStr(a("id"))) Else v = Null
            baseVals(i, j) = ToCell(v)
            k = Key(FIRST_ROW + i - 1, FIRST_COL + j - 1)
            If mConflict.Exists(k) Then
                ' CMAS now holds what the instructor typed: nothing left to decide.
                If Norm(shown(i, j)) = Norm(baseVals(i, j)) Then
                    mConflict.Remove k
                    ClearMark mSheet.Cells(FIRST_ROW + i - 1, FIRST_COL + j - 1)
                End If
            ElseIf Not mDirty.Exists(k) Then
                shown(i, j) = baseVals(i, j)
            End If
        Next a
    Next s

    area.Value = shown
    baseArea.Value = baseVals
End Sub

' A Range.Value is a scalar for one cell and a 2-D array otherwise.
Private Function AsGrid(ByVal v As Variant, ByVal nRows As Long, ByVal nCols As Long) As Variant
    Dim out() As Variant
    If IsArray(v) Then AsGrid = v: Exit Function
    ReDim out(1 To nRows, 1 To nCols)
    out(1, 1) = v
    AsGrid = out
End Function

' ---------------------------------------------------------------- Excel -> CMAS

' From clsCmasAppEvents for every edit in every workbook.
Public Sub OnSheetChange(ByVal Sh As Object, ByVal Target As Range)
    Dim area As Range, cell As Range, k As String, n As String
    Dim bad As Boolean, locked As Boolean
    If mApplying Or mSheet Is Nothing Then Exit Sub
    If Not Sh Is mSheet Then Exit Sub
    If mLastRow < FIRST_ROW Or mLastCol < FIRST_COL Then Exit Sub
    Set area = Application.Intersect(Target, ScoreArea())
    If area Is Nothing Then Exit Sub

    For Each cell In area.Cells
        k = Key(cell.Row, cell.Column)
        If mLocked.Exists(k) Then
            RevertCell cell
            locked = True
        Else
            n = Norm(cell.Value)
            If Not IsAllowed(n, cell.Column) Then
                RevertCell cell
                bad = True
            Else
                If mConflict.Exists(k) Then
                    ' Typing into a red cell is the decision.
                    mConflict.Remove k
                    ClearMark cell
                End If
                If n = Norm(mBase.Cells(cell.Row, cell.Column).Value) Then
                    mDirty.Remove k
                Else
                    mDirty.Store k, True
                End If
            End If
        End If
    Next cell

    If bad Then CmasMsg T("badValue"), vbExclamation, T("badValueTitle")
    If locked Then CmasMsg T("locked"), vbExclamation
    If mDirty.Count > 0 Then MarkActive: ScheduleFlush
End Sub

Private Sub Flush()
    Dim keys As Collection, sent As Collection, clears As Collection
    Dim k As Variant, body As String, items As String, n As Long
    Dim status As Long, resp As String

    If mDirty.Count = 0 Then Exit Sub
    If CmasToken = "" Then SetStatus T("stLost"): Exit Sub

    ' FR-62: an empty cell is "not assessed yet", so clearing one deletes a score. Ask.
    Set clears = New Collection
    For Each k In mDirty.Keys
        If Norm(CellAt(k).Value) = "" And Norm(BaseAt(k).Value) <> "" Then clears.Add k
    Next k
    If clears.Count > 0 Then
        If CmasMsg(T("confirmClear", CStr(clears.Count)), _
                   vbYesNo + vbExclamation + vbDefaultButton2) = vbNo Then
            For Each k In clears
                RevertCell CellAt(k)
                mDirty.Remove k
            Next k
        End If
    End If
    If mDirty.Count = 0 Then Exit Sub

    Set keys = mDirty.Keys
    Set sent = New Collection
    For Each k In keys
        If n >= BATCH Then Exit For
        If n > 0 Then items = items & ","
        items = items & "{""studentId"":" & JsonStr(mBase.Cells(RowOf(k), 1).Value) & _
                ",""activityId"":" & JsonStr(mBase.Cells(ROW_HEAD, ColOf(k)).Value) & _
                ",""score"":" & ToJson(Norm(CellAt(k).Value)) & _
                ",""from"":" & ToJson(Norm(BaseAt(k).Value)) & "}"
        sent.Add k
        n = n + 1
    Next k
    body = "{""scores"":[" & items & "]}"

    SetStatus T("stSending", CStr(n))
    status = SafeRequest("PUT", Url("/scores"), body, CmasToken, resp)

    Select Case status
    Case 200
        For Each k In sent
            BaseAt(k).Value = ToCell(FromNorm(Norm(CellAt(k).Value)))
            mDirty.Remove k
        Next k
        AdoptOwnRevision resp
        SetLiveStatus
    Case 409
        TakeConflicts resp
    Case 422
        TakeRefusals resp
    Case 401, 404
        CmasForgetToken
        SetStatus T("stLost")
        Exit Sub
    Case 0, 429, 500 To 599
        ShowHttp status            ' kept; the next tick tries again
        Exit Sub
    Case Else
        CmasMsg T("unexpected", CStr(status)), vbExclamation
        For Each k In sent
            RevertCell CellAt(k)
            mDirty.Remove k
        Next k
    End Select

    ' A batch limit, or the cells that were fine in a refused batch: send the rest soon.
    If mDirty.Count > 0 Then MarkActive: ScheduleFlush
End Sub

' 409: nothing was written. The cells somebody else changed turn red; the rest go again.
' PUT answers with the revision this write produced. One more than the grid we
' hold means nobody else wrote in between: the sheet already shows CMAS, so the
' next tick need not reload it. Anything else (someone else wrote too, or no
' number at all) leaves mRevision alone and the next tick reloads as before.
Private Sub AdoptOwnRevision(ByVal resp As String)
    Dim root As Variant, rev As Variant
    If mRevision < 0 Then Exit Sub
    On Error Resume Next
    JsonParse resp, root
    rev = JPath(root, "data", "revision")
    If Err.Number = 0 And Not IsEmpty(rev) And Not IsNull(rev) Then
        If CLng(rev) = mRevision + 1 Then mRevision = CLng(rev)
    End If
    Err.Clear
End Sub

Private Sub TakeConflicts(ByVal resp As String)
    Dim root As Variant, list As Variant, c As Variant, k As String, n As Long
    JsonParse resp, root
    If Not IsObject(JPath(root, "errors", "cells")) Then SetStatus T("stOffline"): Exit Sub
    Set list = JPath(root, "errors", "cells")
    For Each c In list
        k = KeyOfIds(c("studentId"), c("activityId"))
        If k <> "" Then
            BaseAt(k).Value = ToCell(c("current"))
            mDirty.Remove k
            mConflict.Store k, True
            MarkConflict CellAt(k), c("current")
            n = n + 1
        End If
    Next c
    SetStatus T("stConflict", CStr(mConflict.Count))
    If n > 0 Then CmasMsg T("conflictMsg", CStr(n)), vbExclamation
End Sub

' 422: nothing was written. The refused cells go back to CMAS's value, with the reasons.
Private Sub TakeRefusals(ByVal resp As String)
    Dim root As Variant, refused As Variant, x As Variant, k As String
    Dim n As Long, reasons As String, code As String, why As String
    JsonParse resp, root
    If Not IsObject(JPath(root, "errors", "rows")) Then SetStatus T("stOffline"): Exit Sub
    Set refused = JPath(root, "errors", "rows")
    For Each x In refused
        k = KeyOfIds(x("studentId"), x("activityId"))
        If k <> "" Then
            RevertCell CellAt(k)
            mDirty.Remove k
            n = n + 1
            If n <= 5 Then
                code = CStr(mSheet.Cells(RowOf(k), COL_CODE).Value)
                why = x("reason")
                reasons = reasons & code & "  " & why & vbLf
            End If
        End If
    Next x
    If n > 0 Then CmasMsg T("refusedMsg", CStr(n), reasons), vbExclamation
End Sub

' ---------------------------------------------------------------- red cells (ribbon)

' "Use mine": CMAS's value is already the base, so sending now overwrites it on purpose.
Public Sub CmasKeepMine()
    Dim cell As Range, k As String, n As Long
    If Not Ready() Then CmasMsg T("notConnected"), vbInformation: Exit Sub
    For Each cell In SelectedScoreCells()
        k = Key(cell.Row, cell.Column)
        If mConflict.Exists(k) Then
            mConflict.Remove k
            ClearMark cell
            If Norm(cell.Value) <> Norm(mBase.Cells(cell.Row, cell.Column).Value) Then mDirty.Store k, True
            n = n + 1
        End If
    Next cell
    If n = 0 Then CmasMsg T("noConflictHere"), vbInformation: Exit Sub
    CmasFlushNow
End Sub

' "Use CMAS's": drop what was typed.
Public Sub CmasTakeServer()
    Dim cell As Range, k As String, n As Long
    For Each cell In SelectedScoreCells()
        k = Key(cell.Row, cell.Column)
        If mConflict.Exists(k) Then
            mConflict.Remove k
            RevertCell cell
            ClearMark cell
            n = n + 1
        End If
    Next cell
    If n = 0 Then CmasMsg T("noConflictHere"), vbInformation: Exit Sub
    If mConflict.Count = 0 Then SetLiveStatus Else SetStatus T("stConflict", CStr(mConflict.Count))
End Sub

Private Function SelectedScoreCells() As Collection
    Dim out As New Collection, area As Range, cell As Range
    Set SelectedScoreCells = out
    If mSheet Is Nothing Then Exit Function
    If mLastRow < FIRST_ROW Or mLastCol < FIRST_COL Then Exit Function
    If Not ActiveSheet Is mSheet Then Exit Function
    If TypeName(Selection) <> "Range" Then Exit Function
    Set area = Application.Intersect(Selection, ScoreArea())
    If area Is Nothing Then Exit Function
    For Each cell In area.Cells
        out.Add cell
    Next cell
End Function

' ---------------------------------------------------------------- the workbook

' Reuse an open workbook that already holds this course (edits made offline included),
' but never a score workbook: it syncs itself, and two syncs would send every edit twice.
Private Function AttachExistingBook(ByVal courseId As String) As Boolean
    Dim wb As Workbook
    For Each wb In Application.Workbooks
        If CmasBookProp(wb, "CmasCourseId") = "" Then
            If AttachBook(wb, courseId) Then
                AttachExistingBook = True
                Exit Function
            End If
        End If
    Next wb
End Function

' True when `wb` holds this course's base sheet; it then becomes the workbook synced.
Private Function AttachBook(ByVal wb As Workbook, ByVal courseId As String) As Boolean
    Dim ws As Worksheet
    On Error Resume Next
    Set ws = wb.Worksheets(SHEET_BASE)
    On Error GoTo 0
    If ws Is Nothing Then Exit Function
    If CStr(ws.Range("B1").Value) <> courseId Then Exit Function
    Set mBook = wb
    Set mBase = ws
    Set mSheet = VisibleSheet(wb, CStr(ws.Range("B2").Value))
    If CStr(ws.Range("B4").Value) <> LAYOUT Then
        ' Another layout: its coordinates mean something else. Keep who it is
        ' for and let the next pull draw it afresh (edits not yet sent are lost).
        ws.Cells.Clear
        ws.Range("A1").Value = "courseId": ws.Range("B1").Value = courseId
        ws.Range("A2").Value = "sheet": ws.Range("B2").Value = mSheet.Name
    End If
    RebuildMaps
    Protect
    AttachBook = True
End Function

' The course sheet by the name recorded, or the first visible sheet if it was renamed.
Private Function VisibleSheet(ByVal wb As Workbook, ByVal recorded As String) As Worksheet
    Dim ws As Worksheet
    On Error Resume Next
    Set ws = wb.Worksheets(recorded)
    On Error GoTo 0
    If ws Is Nothing Then
        For Each ws In wb.Worksheets
            If ws.Visible = xlSheetVisible Then Exit For
        Next ws
    End If
    Set VisibleSheet = ws
End Function

' Lays the course out in `wb`, or in a new workbook when it is Nothing.
Private Sub CreateBook(ByVal courseLabel As String, ByVal wb As Workbook)
    If wb Is Nothing Then Set wb = Application.Workbooks.Add(xlWBATWorksheet)
    Set mBook = wb
    Set mSheet = mBook.Worksheets(1)
    mSheet.Name = SafeSheetName(courseLabel)
    Set mBase = mBook.Worksheets.Add(After:=mSheet)
    mBase.Name = SHEET_BASE
    mBase.Range("A1").Value = "courseId": mBase.Range("B1").Value = mCourseId
    mBase.Range("A2").Value = "sheet": mBase.Range("B2").Value = mSheet.Name
    mBase.Visible = xlSheetVeryHidden
    mApplying = True
    DrawFormHeader
    mApplying = False
    mSheet.Activate
    ActiveWindow.FreezePanes = False
    mSheet.Cells(FIRST_ROW, FIRST_COL).Select
    ActiveWindow.FreezePanes = True
End Sub

Private Sub RebuildMaps()
    Dim r As Long, c As Long
    InitState
    c = FIRST_COL
    Do While CStr(mBase.Cells(ROW_HEAD, c).Value) <> ""
        mColOf.Store CStr(mBase.Cells(ROW_HEAD, c).Value), c
        c = c + 1
    Loop
    mLastCol = c - 1
    r = FIRST_ROW
    Do While CStr(mBase.Cells(r, 1).Value) <> ""
        mRowOf.Store CStr(mBase.Cells(r, 1).Value), r
        r = r + 1
    Loop
    mLastRow = r - 1
    For r = FIRST_ROW To mLastRow
        For c = FIRST_COL To mLastCol
            If mBase.Cells(2, c).Value = 1 Or mBase.Cells(r, 2).Value = 1 Then mLocked.Store Key(r, c), True
        Next c
    Next r
End Sub

' Cells that differ from what CMAS last confirmed were edited while disconnected.
Private Sub CollectOfflineEdits()
    Dim r As Long, c As Long, n As String, k As String
    If mLastRow < FIRST_ROW Or mLastCol < FIRST_COL Then Exit Sub
    For r = FIRST_ROW To mLastRow
        For c = FIRST_COL To mLastCol
            k = Key(r, c)
            n = Norm(mSheet.Cells(r, c).Value)
            If n <> Norm(mBase.Cells(r, c).Value) Then
                If mLocked.Exists(k) Or Not IsAllowed(n, c) Then
                    RevertCell mSheet.Cells(r, c)
                Else
                    mDirty.Store k, True
                End If
            End If
        Next c
    Next r
End Sub

Private Function SafeSheetName(ByVal s As String) As String
    Dim bad As Variant
    For Each bad In Array("[", "]", ":", "*", "?", "/", "\")
        s = Replace(s, bad, " ")
    Next bad
    s = Trim$(s)
    If s = "" Or s = SHEET_BASE Then s = "CMAS"
    SafeSheetName = Left$(s, 31)
End Function

Private Sub Protect()
    ' Not security (anyone can unprotect); it stops sorting and inserting rows,
    ' which would break the row-to-student mapping, and editing grey cells.
    ' UserInterfaceOnly lets this code write; it is not saved, so it is set on every attach.
    ' It does not cover notes: with DrawingObjects protected a red cell got no note.
    On Error Resume Next
    mSheet.Protect DrawingObjects:=False, UserInterfaceOnly:=True, AllowFormattingColumns:=True, AllowFormattingRows:=True
End Sub

Private Sub Unprotect()
    On Error Resume Next
    mSheet.Unprotect
End Sub

' ---------------------------------------------------------------- cells and values

Private Function Key(ByVal r As Long, ByVal c As Long) As String
    Key = r & "," & c
End Function

Private Function RowOf(ByVal k As Variant) As Long
    RowOf = CLng(Split(CStr(k), ",")(0))
End Function

Private Function ColOf(ByVal k As Variant) As Long
    ColOf = CLng(Split(CStr(k), ",")(1))
End Function

Private Function KeyOfIds(ByVal studentId As Variant, ByVal activityId As Variant) As String
    If mRowOf.Exists(CStr(studentId)) And mColOf.Exists(CStr(activityId)) Then
        KeyOfIds = Key(mRowOf(CStr(studentId)), mColOf(CStr(activityId)))
    End If
End Function

Private Function CellAt(ByVal k As Variant) As Range
    Set CellAt = mSheet.Cells(RowOf(k), ColOf(k))
End Function

Private Function BaseAt(ByVal k As Variant) As Range
    Set BaseAt = mBase.Cells(RowOf(k), ColOf(k))
End Function

Private Function ScoreArea() As Range
    Set ScoreArea = mSheet.Range(mSheet.Cells(FIRST_ROW, FIRST_COL), mSheet.Cells(mLastRow, mLastCol))
End Function

' A cell's value in one canonical text: "" (empty), "x" (excused), a number as
' JSON writes it, or "?" for anything else.
Private Function Norm(ByVal v As Variant) As String
    Dim s As String
    If IsEmpty(v) Or IsNull(v) Then Norm = "": Exit Function
    If IsError(v) Then Norm = "?": Exit Function
    Select Case VarType(v)
    Case vbDouble, vbSingle, vbInteger, vbLong, vbCurrency, vbDecimal
        Norm = JsonNum(CDbl(v))
    Case vbString
        s = Trim$(v)
        If s = "" Then
            Norm = ""
        ElseIf LCase$(s) = "x" Then
            Norm = "x"
        ElseIf IsNumericText(s) Then
            ' A number that arrived as text (pasted, or an apostrophe). Val reads
            ' "." whatever the locale; IsNumericText already refused "12abc".
            Norm = JsonNum(Val(s))
        Else
            Norm = "?"
        End If
    Case Else
        Norm = "?"
    End Select
End Function

Private Function IsNumericText(ByVal s As String) As Boolean
    Dim i As Long, dots As Long, ch As String
    For i = 1 To Len(s)
        ch = Mid$(s, i, 1)
        If ch = "." Then
            dots = dots + 1
        ElseIf ch < "0" Or ch > "9" Then
            Exit Function
        End If
    Next i
    IsNumericText = (dots <= 1 And Len(s) > 0)
End Function

Private Function IsAllowed(ByVal n As String, ByVal col As Long) As Boolean
    Dim d As Double
    If n = "" Or n = "x" Then IsAllowed = True: Exit Function
    If n = "?" Then Exit Function
    d = Val(n)
    IsAllowed = (d >= 0 And d <= CDbl(mBase.Cells(1, col).Value))
End Function

' API value (number / "EXCUSED" / Null) -> what a cell holds (number / "x" / Empty).
Private Function ToCell(ByVal v As Variant) As Variant
    If IsNull(v) Or IsEmpty(v) Then
        ToCell = Empty
    ElseIf VarType(v) = vbString Then
        If v = "EXCUSED" Or v = "x" Then ToCell = "x" Else ToCell = Empty
    Else
        ToCell = CDbl(v)
    End If
End Function

' Canonical text -> API value.
Private Function FromNorm(ByVal n As String) As Variant
    If n = "" Then
        FromNorm = Null
    ElseIf n = "x" Then
        FromNorm = "EXCUSED"
    Else
        FromNorm = Val(n)
    End If
End Function

Private Function ToJson(ByVal n As String) As String
    If n = "" Then
        ToJson = "null"
    ElseIf n = "x" Then
        ToJson = """EXCUSED"""
    Else
        ToJson = n
    End If
End Function

Private Sub RevertCell(ByVal cell As Range)
    Dim was As Boolean
    was = mApplying
    mApplying = True
    cell.Value = mBase.Cells(cell.Row, cell.Column).Value
    mApplying = was
End Sub

Private Sub MarkConflict(ByVal cell As Range, ByVal current As Variant)
    Dim shown As String
    If IsNull(current) Then
        shown = T("empty")
    ElseIf VarType(current) = vbString Then
        shown = T("excused")
    Else
        shown = JsonNum(current)
    End If
    On Error Resume Next   ' formatting only; never let it stop a sync
    cell.Interior.Color = RED
    cell.ClearComments
    cell.AddComment T("conflictNote", shown)
End Sub

Private Sub ClearMark(ByVal cell As Range)
    On Error Resume Next   ' formatting only; never let it stop a sync
    cell.ClearComments
    If mLocked.Exists(Key(cell.Row, cell.Column)) Then
        cell.Interior.Color = GREY
    Else
        cell.Interior.ColorIndex = xlColorIndexNone
    End If
End Sub

' Text CMAS sent (codes, names, headers) lands as text, never as a formula.
Private Sub WriteText(ByVal cell As Range, ByVal text As String)
    cell.NumberFormat = "@"
    If Len(text) > 0 Then
        If InStr(1, "=+-@", Left$(text, 1), vbBinaryCompare) > 0 Then text = "'" & text
    End If
    cell.Value = text
End Sub

Private Sub SetStatus(ByVal text As String)
    Dim was As Boolean
    If mSheet Is Nothing Then Exit Sub
    On Error Resume Next
    was = mApplying
    mApplying = True
    WriteText mSheet.Cells(ROW_TITLE, COL_STATUS), text
    With mSheet.Cells(ROW_TITLE, COL_STATUS).Font
        .Name = FORM_FONT
        .Size = 10
        .Italic = True
    End With
    mApplying = was
    ' The status row is what works on both platforms; the status bar is a bonus.
    Application.StatusBar = "CMAS  " & text
End Sub

Private Sub SetLiveStatus()
    If mConflict.Count > 0 Then
        SetStatus T("stConflict", CStr(mConflict.Count))
    Else
        SetStatus T("stLive", Format$(Now, "hh:nn:ss"))
    End If
End Sub
