import { API_BASE_URL, USER_TOKEN_LOCAL_STORAGE_ID } from '../static/const';

export type AuthState = 'signed-in' | 'signed-out' | 'expired' | 'unreachable';

// Probes /auth/me. A rejected token is dropped; an unreachable API is reported, not treated as a
// sign-out, so callers can tell "log in again" from "the API is down".
export const checkAuth = async (): Promise<AuthState> => {
  const token = window.localStorage.getItem(USER_TOKEN_LOCAL_STORAGE_ID);
  if (!token) return 'signed-out';
  try {
    const res = await fetch(new URL(`${API_BASE_URL}/auth/me`), { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) return 'signed-in';
    if (res.status === 401 || res.status === 403) {
      window.localStorage.removeItem(USER_TOKEN_LOCAL_STORAGE_ID);
      return 'expired';
    }
    console.warn(`Auth check got HTTP ${res.status}`);
  } catch (err) {
    console.warn('Auth check failed', err);
  }
  return 'unreachable';
};

// For public pages: quiet, and only "is someone signed in right now".
export const authenticate = async () =>
  (await checkAuth()) === 'signed-in' ? window.localStorage.getItem(USER_TOKEN_LOCAL_STORAGE_ID) : null;

export const loginFetch = async (loginForm: {
  username: string;
  password: string;
}): Promise<{ ok: boolean; msg?: string }> => {
  try {
    const res = await fetch(new URL(`${API_BASE_URL}/auth/login`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(loginForm)
    });
    const data = await res.json().catch(() => ({}));
    if (res.status !== 200) return { ok: false, msg: res.status === 401 ? undefined : data.msg };
    window.localStorage.setItem(USER_TOKEN_LOCAL_STORAGE_ID, data.token);
    return { ok: true };
  } catch {
    return { ok: false, msg: "Can't reach the API right now." };
  }
};
