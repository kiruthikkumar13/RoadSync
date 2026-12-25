import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { User, UserRole } from '../shared/types';

interface AuthContextValue {
  user: User | null;
  token: string | null;
  loginModalOpen: boolean;
  openLoginModal: () => void;
  closeLoginModal: () => void;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: {
    email: string;
    password: string;
    full_name: string;
    block_name: string;
    role: 'field_officer' | 'ae_engineer';
  }) => Promise<void>;
  logout: () => void;
  hasRole: (roles: UserRole[]) => boolean;
  apiFetch: <T = unknown>(url: string, init?: RequestInit) => Promise<T>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  // Store JWT access token strictly in React memory (never localStorage/sessionStorage).
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loginModalOpen, setLoginModalOpen] = useState(false);

  const openLoginModal = useCallback(() => setLoginModalOpen(true), []);
  const closeLoginModal = useCallback(() => setLoginModalOpen(false), []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Sign in failed.');
    }
    setToken(data.access_token);
    setUser(data.user);
    setLoginModalOpen(false);
  }, []);

  const register = useCallback(
    async (payload: {
      email: string;
      password: string;
      full_name: string;
      block_name: string;
      role: 'field_officer' | 'ae_engineer';
    }) => {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Account registration failed.');
      }
      setToken(data.access_token);
      setUser(data.user);
      setLoginModalOpen(false);
    },
    []
  );

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
  }, []);

  const hasRole = useCallback(
    (roles: UserRole[]) => Boolean(user && roles.includes(user.role)),
    [user]
  );

  const apiFetch = useCallback(
    async <T = unknown>(url: string, init: RequestInit = {}): Promise<T> => {
      const headers = new Headers(init.headers);
      if (token) headers.set('Authorization', `Bearer ${token}`);
      if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      const res = await fetch(url, { ...init, headers });
      const text = await res.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      if (!res.ok) {
        const message =
          data && typeof data === 'object' && 'error' in data
            ? String((data as { error: unknown }).error)
            : `Request failed (${res.status})`;
        const err = new Error(message) as Error & { status?: number; code?: string };
        err.status = res.status;
        if (data && typeof data === 'object' && 'code' in data) {
          err.code = String((data as { code: unknown }).code);
        }
        throw err;
      }
      return data as T;
    },
    [token]
  );

  const value = useMemo(
    () => ({
      user,
      token,
      loginModalOpen,
      openLoginModal,
      closeLoginModal,
      login,
      register,
      logout,
      hasRole,
      apiFetch,
    }),
    [user, token, loginModalOpen, openLoginModal, closeLoginModal, login, register, logout, hasRole, apiFetch]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
