import { getToken } from './storage.js';

export const API = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
let onUnauthorized = () => {};
export const setUnauthorizedHandler = fn => { onUnauthorized = fn; };

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  const token = await getToken();
  try {
    res = await fetch(API + '/api' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch { throw Object.assign(new Error('Cannot reach server. Check your internet connection.'), { status: 0 }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && token && !path.startsWith('/auth/')) onUnauthorized();
    throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
  }
  return data;
}
export const qs = obj => {
  const p = new URLSearchParams();
  Object.entries(obj).forEach(([k, v]) => { if (v !== '' && v != null) p.set(k, v); });
  const s = p.toString(); return s ? '?' + s : '';
};
