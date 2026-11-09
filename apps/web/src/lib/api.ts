const BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000/v1';

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    request_id: string;
    details?: { issues?: { path: string; message: string }[] };
  };
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public body: ApiErrorBody,
  ) {
    super(body?.error?.message ?? 'Request failed');
  }

  get issues(): { path: string; message: string }[] {
    return this.body?.error?.details?.issues ?? [];
  }
}

const TOKEN_KEY = 'agenthub_token';

export function getToken(): string | null {
  // Browser authentication uses the HttpOnly session cookie. Keep this
  // function for machine-token compatibility, but never read a browser token
  // from localStorage where XSS could exfiltrate it.
  return null;
}

export function setToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  // Remove legacy tokens during migration; the API sets the HttpOnly cookie.
  localStorage.removeItem(TOKEN_KEY);
}

export async function apiFetch<T>(
  path: string,
  opts: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  headers['x-agenthub-session'] = 'cookie';
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const hasBody = opts.body !== undefined;
  if (hasBody) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? (hasBody ? 'POST' : 'GET'),
    headers,
    credentials: 'include',
    body: hasBody ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) throw new HttpError(res.status, (await res.json()) as ApiErrorBody);
  return (await res.json()) as T;
}
