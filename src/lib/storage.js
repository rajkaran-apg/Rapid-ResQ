import { Capacitor } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';

const TOKEN_KEY = 'rq_token';
let tokenCache;

export async function getToken() {
  if (tokenCache !== undefined) return tokenCache;
  if (!Capacitor.isNativePlatform()) {
    tokenCache = localStorage.getItem(TOKEN_KEY) || '';
    return tokenCache;
  }

  try {
    const { value } = await SecureStoragePlugin.get({ key: TOKEN_KEY });
    tokenCache = value || '';
    return tokenCache;
  } catch {
    // Migrate a session created by older app builds into Android Keystore.
    const legacyToken = localStorage.getItem(TOKEN_KEY) || '';
    if (!legacyToken) return tokenCache = '';
    try {
      await SecureStoragePlugin.set({ key: TOKEN_KEY, value: legacyToken });
      localStorage.removeItem(TOKEN_KEY);
      return tokenCache = legacyToken;
    } catch {
      return tokenCache = '';
    }
  }
}

export async function setToken(token) {
  if (Capacitor.isNativePlatform()) {
    await SecureStoragePlugin.set({ key: TOKEN_KEY, value: token });
    localStorage.removeItem(TOKEN_KEY);
  } else {
    localStorage.setItem(TOKEN_KEY, token);
  }
  tokenCache = token;
}

export async function clearToken() {
  tokenCache = '';
  localStorage.removeItem(TOKEN_KEY);
  if (Capacitor.isNativePlatform()) {
    try { await SecureStoragePlugin.remove({ key: TOKEN_KEY }); } catch { /* already cleared */ }
  }
}
