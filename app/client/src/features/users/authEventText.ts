/** How the history in the account drawer says what happened (UC 1.6). */
import { ROLE_TH } from "../../types/user.types.ts"

export const ACTION_TH: Record<string, string> = {
  CREATE: "สร้างบัญชี",
  EDIT: "แก้ไขข้อมูล",
  ROLE_SET: "เปลี่ยนบทบาท",
  SUSPEND: "ระงับการใช้งาน",
  ACTIVATE: "เปิดใช้งาน / อนุมัติ",
  PW_RESET: "รีเซ็ตรหัสผ่าน",
  PW_CHANGE: "เปลี่ยนรหัสผ่าน",
  DENY: "ถูกปฏิเสธสิทธิ์",
  REGISTER: "สมัครใช้งาน",
  VERIFY: "ยืนยันอีเมล",
  LOGIN: "เข้าสู่ระบบ",
  LOGIN_GOOGLE: "เข้าสู่ระบบด้วย Google",
  LOGOUT: "ออกจากระบบ",
}

/**
 * The server stores some details as codes ("INSTRUCTOR -> ADMIN", "name"), and
 * rows already written keep them, so they are put into Thai here. Anything else,
 * a sentence or a refused capability, is shown as stored.
 */
export function detailText(action: string, detail: string | null): string | null {
  if (!detail) return null
  if (action === "CREATE" || action === "ROLE_SET") {
    return detail
      .replace(/ADMIN|INSTRUCTOR/g, (r) => ROLE_TH[r as keyof typeof ROLE_TH])
      .replace("->", "→")
  }
  if (action === "EDIT" && detail === "name") return "ชื่อ"
  if (action === "ACTIVATE" && detail === "approved") return "อนุมัติบัญชี"
  return detail
}
