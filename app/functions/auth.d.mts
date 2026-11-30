export class UserContextError extends Error {
  code: string
  status: number
}

export function requireUser(request: Request): {
  user_id: string
  name: string
  picture: string
  site_id: string
  host_id: string
  session_expires_at: number
  org_id?: string
}
