/** Thin fetch clients. Errors from the Worker look like { error: { code, message, details } }. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const e = body?.error;
    throw new ApiError(res.status, e?.code ?? "HTTP_" + res.status, e?.message ?? `Request failed (${res.status})`, e?.details);
  }
  return body as T;
}

// ── Storefront (public) ──
export const storeApi = {
  get: <T>(path: string, params?: Record<string, string | number | boolean | undefined | null>) => {
    const qs = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])).toString() : "";
    return fetch(`/api/store${path}${qs ? `?${qs}` : ""}`, { credentials: "same-origin" }).then((r) => parse<T>(r));
  },
  post: <T>(path: string, body: unknown) =>
    fetch(`/api/store${path}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => parse<T>(r)),
};

// ── Admin (session cookie + CSRF header) ──
let csrfToken = "";
export function setCsrf(token: string) {
  csrfToken = token;
}

export interface AdminSession {
  user: { id: number; email: string; name: string; role: "owner" | "admin" | "operations" | "marketing"; has_password?: boolean };
  csrf: string;
  permissions: string[];
  environment: string;
}

export const adminApi = {
  async session(): Promise<AdminSession | { user: null; login: { cloudflare_access: boolean; password: boolean } }> {
    const res = await fetch("/api/admin/auth/session", { credentials: "same-origin" });
    const body = await res.json();
    if (res.ok) setCsrf(body.csrf);
    return body;
  },
  async login(email: string, password: string) {
    const r = await fetch("/api/admin/auth/login", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) }).then((x) => parse<{ csrf: string }>(x));
    setCsrf(r.csrf);
    return r;
  },
  logout: () => fetch("/api/admin/auth/logout", { method: "POST", credentials: "same-origin", headers: { "x-csrf-token": csrfToken } }),
  /** Call a business operation (same registry the MCP server exposes). */
  async op<T = any>(name: string, input: unknown = {}): Promise<T> {
    const res = await fetch(`/api/admin/op/${name}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-csrf-token": csrfToken }, body: JSON.stringify(input ?? {}) });
    if (res.status === 401) window.dispatchEvent(new CustomEvent("admin:unauthorized"));
    const body = await parse<{ result: T }>(res);
    return body.result;
  },
  async upload<T = any>(path: string, form: FormData): Promise<T> {
    const res = await fetch(`/api/admin${path}`, { method: "POST", credentials: "same-origin", headers: { "x-csrf-token": csrfToken }, body: form });
    return (await parse<{ result: T }>(res)).result;
  },
  async post<T = any>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`/api/admin${path}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-csrf-token": csrfToken }, body: JSON.stringify(body) });
    return (await parse<{ result: T }>(res)).result;
  },
  /** CSV exports open as a download (GET, session cookie). */
  exportUrl: (kind: string, params: Record<string, string> = {}) => `/api/admin/export/${kind}.csv${Object.keys(params).length ? "?" + new URLSearchParams(params) : ""}`,
};
