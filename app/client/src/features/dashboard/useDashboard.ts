import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { courseKeys } from "../courses/useCourses.ts"
import { dashboardApi } from "./dashboard.api.ts"
import type { StudentResult } from "./dashboard.types.ts"

// Under the course's key, so every write that invalidates the course refreshes these too.
export const dashboardKeys = {
  attainment: (courseId: string) => [...courseKeys.one(courseId), "attainment"] as const,
  atRisk: (courseId: string) => [...courseKeys.one(courseId), "at-risk"] as const,
  summary: (courseId: string) => [...courseKeys.one(courseId), "summary"] as const,
  classResults: (courseId: string) => [...courseKeys.one(courseId), "class-results"] as const,
  student: (courseId: string, studentId: string) =>
    [...courseKeys.one(courseId), "result", studentId] as const,
}

export const useAttainment = (courseId: string) =>
  useQuery({
    queryKey: dashboardKeys.attainment(courseId),
    queryFn: () => dashboardApi.attainment(courseId),
  })

export const useAtRisk = (courseId: string) =>
  useQuery({
    queryKey: dashboardKeys.atRisk(courseId),
    queryFn: () => dashboardApi.atRisk(courseId),
  })

export const useStudentResult = (courseId: string, studentId: string | null) =>
  useQuery({
    queryKey: dashboardKeys.student(courseId, studentId ?? ""),
    queryFn: () => dashboardApi.student(courseId, studentId!),
    enabled: studentId !== null,
  })

export const useCourseSummary = (courseId: string) =>
  useQuery({
    queryKey: dashboardKeys.summary(courseId),
    queryFn: () => dashboardApi.summary(courseId),
  })

/** The results table in one request (it used to be one per student). */
export const useClassResults = (courseId: string, enabled = true) =>
  useQuery({
    queryKey: dashboardKeys.classResults(courseId),
    queryFn: () => dashboardApi.classResults(courseId),
    enabled,
  })

/**
 * FR-117: an empty plan deletes the stored one. The toast is here, not in the
 * component, because closing the drawer saves too and the component is gone by then.
 */
export function useSavePlan(courseId: string, studentId: string) {
  const queryClient = useQueryClient()
  const queryKey = dashboardKeys.student(courseId, studentId)
  return useMutation({
    // One at a time, in order: an older text never lands on top of a newer one.
    scope: { id: `plan-${studentId}` },
    mutationFn: async (a: { cloId: string; plan: string }) => {
      if (a.plan) return dashboardApi.savePlan(studentId, a.cloId, a.plan)
      await dashboardApi.deletePlan(studentId, a.cloId)
      return null
    },
    onSuccess: (saved, a) => {
      queryClient.setQueryData<StudentResult>(
        queryKey,
        (old) =>
          old && {
            ...old,
            remediationPlans: [
              ...old.remediationPlans.filter((p) => p.cloId !== a.cloId),
              ...(saved ? [saved] : []),
            ],
          },
      )
      toast.success(saved ? "บันทึกแผนพัฒนาผู้เรียนแล้ว" : "ลบแผนพัฒนาผู้เรียนแล้ว")
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  })
}
