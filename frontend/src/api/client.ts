/** Default matches API default port (see backend/ and root .env.example). */
// In development the Vite server proxies /api, so the browser never needs to reach localhost.
const base = () => import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? "/api" : "http://localhost:3003");
export const apiBaseUrl = () => base();

export class ApiError extends Error {
  constructor(
    public status: number,
    public bodyText: string,
  ) {
    super(`Request failed (${status})`);
    this.name = "ApiError";
  }
}

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!res.ok) {
    throw new ApiError(res.status, text);
  }
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

export async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(`${base()}${path}`);
  return parseJson<T>(res);
}

export async function apiSend<T>(
  path: string,
  method: "POST" | "PATCH",
  body?: unknown,
): Promise<T> {
  const hasBody = body !== undefined;
  const res = await fetch(`${base()}${path}`, {
    method,
    ...(hasBody
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  return parseJson<T>(res);
}
