/** @file RequireMulti.tsx - route guard: renders children only in multi-user mode (and with `perm`, if given). */
import { Navigate } from "react-router";
import type { ReactNode } from "react";
import { useAuth } from "../lib/auth";

export function RequireMulti({ perm, children }: { perm?: string; children: ReactNode }) {
  const { ready, multiUser, can } = useAuth();
  if (!ready) return null;
  if (!multiUser || (perm && !can(perm))) return <Navigate to="/" replace />;
  return <>{children}</>;
}
