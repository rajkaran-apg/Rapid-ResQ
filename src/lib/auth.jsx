import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api, setUnauthorizedHandler } from './api.js';
import { getToken, setToken, clearToken } from './storage.js';
import { connectSocket, disconnectSocket } from './socket.js';

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  const signOut = useCallback(async () => { await clearToken(); disconnectSocket(); setUser(null); }, []);
  useEffect(() => {
    setUnauthorizedHandler(signOut);
    let active = true;
    (async () => {
      try {
        const token = await getToken();
        if (!active) return;
        if (!token) return;
        const currentUser = await api('/auth/me');
        if (active) { setUser(currentUser); connectSocket(token); }
      } catch {
        await clearToken();
        disconnectSocket();
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => { active = false; };
  }, [signOut]);

  const signIn = async (token, u) => { await setToken(token); setUser(u); connectSocket(token); };
  const logout = async () => { try { await api('/auth/logout', { method: 'POST' }); } catch { /* ignore */ } signOut(); };
  return <Ctx.Provider value={{ user, ready, signIn, logout }}>{children}</Ctx.Provider>;
}
