import { adminToken, clearAdminToken } from './lib/sessions'

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

type Opts = { method?: string; body?: unknown; admin?: boolean; playerToken?: string; form?: FormData }

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (opts.admin) headers.Authorization = `Bearer ${adminToken() ?? ''}`
  if (opts.playerToken) headers['X-Player-Token'] = opts.playerToken
  let body: BodyInit | undefined
  if (opts.form) body = opts.form
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }
  const res = await fetch(path, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body })
  if (!res.ok) {
    let msg = `${res.status}`
    try {
      const data = await res.json()
      msg = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail ?? data)
    } catch {
      /* not json */
    }
    if (res.status === 401 && opts.admin) clearAdminToken()
    throw new ApiError(res.status, msg)
  }
  const text = await res.text()
  return (text ? JSON.parse(text) : null) as T
}

/** Admin call that alerts on failure — for button handlers. */
export async function adminCall<T = any>(path: string, body?: unknown, method?: string): Promise<T | undefined> {
  try {
    return await api<T>(path, { admin: true, body, method })
  } catch (e) {
    alert(e instanceof Error ? e.message : String(e))
    return undefined
  }
}
