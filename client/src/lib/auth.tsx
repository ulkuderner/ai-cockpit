/**
 * @file auth.tsx
 * @description Client auth state for multi-user mode: current user, permissions, and the
 * "Benim işlerim / Herkes" filter. Single-user mode (`multiUser:false`) keeps today's UI.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

export interface AuthUser {
  id: string;
  email?: string;
  name?: string | null;
  role: "admin" | "lead" | "member" | "viewer";
}

export interface AuthState {
  user: AuthUser | null;
  permissions: string[];
  multiUser: boolean;
  /** True once /api/auth/me has answered (or failed). */
  ready: boolean;
  can: (perm: string) => boolean;
  mineOnly: boolean;
  setMineOnly: (v: boolean) => void;
}

const MINE_KEY = "cockpit_mine_only";
// Module-level mirrors so api.ts (not a component) can read them.
let multiUserFlag = false;
let mineFlag = true;

/** True when the server runs in multi-user mode (known after /api/auth/me). */
export const isMultiUserClient = () => multiUserFlag;
/** True when list requests should carry owner=me. */
export const mineFilterActive = () => multiUserFlag && mineFlag;

function loadMine(): boolean {
  try {
    return localStorage.getItem(MINE_KEY) !== "false";
  } catch {
    return true;
  }
}
mineFlag = loadMine();

const SINGLE: AuthState = {
  user: null,
  permissions: [],
  multiUser: false,
  ready: true,
  can: () => true,
  mineOnly: true,
  setMineOnly: () => {},
};

const AuthContext = createContext<AuthState>(SINGLE);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<{
    user: AuthUser | null;
    permissions: string[];
    multiUser: boolean;
  } | null>(null);
  const [mineOnly, setMine] = useState(loadMine);

  useEffect(() => {
    let alive = true;
    fetch("/api/auth/me")
      .then(async (r) => {
        if (r.status === 401) return { user: null, permissions: [], multiUser: true };
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .catch(() => ({ user: null, permissions: [], multiUser: false }))
      .then((d) => {
        if (!alive) return;
        multiUserFlag = !!d.multiUser;
        setMe({ user: d.user ?? null, permissions: d.permissions ?? [], multiUser: !!d.multiUser });
      });
    return () => {
      alive = false;
    };
  }, []);

  const setMineOnly = useCallback((v: boolean) => {
    mineFlag = v;
    try {
      localStorage.setItem(MINE_KEY, String(v));
    } catch {
      /* storage blocked */
    }
    setMine(v);
  }, []);

  const value = useMemo<AuthState>(() => {
    const multiUser = me?.multiUser ?? false;
    const permissions = me?.permissions ?? [];
    return {
      user: me?.user ?? null,
      permissions,
      multiUser,
      ready: me !== null,
      // Single-user mode never hides anything.
      can: (p) => !multiUser || permissions.includes(p),
      mineOnly,
      setMineOnly,
    };
  }, [me, mineOnly, setMineOnly]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
