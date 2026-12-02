import { API_BASE_URL, USER_TOKEN_LOCAL_STORAGE_ID } from '../static/const';

// Every API call goes through here: a non-2xx answer throws with the server's message, so screens
// show the failure instead of treating an error body as data.
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export const api = async <T>(path: string, init: RequestInit & { admin?: boolean } = {}): Promise<T> => {
  const { admin, ...options } = init;
  const headers = new Headers(options.headers);
  if (admin) headers.set('Authorization', `Bearer ${window.localStorage.getItem(USER_TOKEN_LOCAL_STORAGE_ID)}`);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
  } catch {
    throw new ApiError(0, "Can't reach Just Read Comics right now. Check your connection and try again.");
  }
  const text = await res.text();
  let data: { msg?: string } | undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (res.ok) {
    // A 2xx that isn't JSON (a proxy page, the site instead of the API) is an error, not an empty result.
    if (data === undefined) throw new ApiError(res.status, 'The server sent an unexpected response');
    return data as T;
  }

  if (admin && res.status === 401) {
    window.localStorage.removeItem(USER_TOKEN_LOCAL_STORAGE_ID);
    window.location.replace('/a/login?expired=1');
  }
  throw new ApiError(res.status, data?.msg ?? `Request failed (HTTP ${res.status})`);
};
