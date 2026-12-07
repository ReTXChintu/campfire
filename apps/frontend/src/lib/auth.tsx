/* eslint-disable react-refresh/only-export-components -- this is a context/hook module under
   lib/, not a component file Fast Refresh needs to isolate; AuthProvider and useAuth are meant to
   be imported together. */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost, apiPut, getToken, setToken, clearToken, SIGNED_OUT_EVENT } from "./api";
import type { LanguagePrefs, Taste } from "./types";

type Me = {
  userId: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  isAdmin: boolean;
  /** The languages every title starts in; null when never set, absent from an older backend. */
  languages?: LanguagePrefs | null;
  /** Genres, languages and services they picked; null when never asked, absent from an older backend. */
  taste?: Taste | null;
  /** Kids mode: the oldest age certificate this account may see; null or absent when there's no limit. */
  ageLimit?: number | null;
};

type AuthContextValue = {
  token: string | null;
  user: Me | null;
  isAdmin: boolean;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, name?: string) => Promise<void>;
  /** Asks for a reset code; says whether it comes by email or from the admin. */
  requestReset: (email: string) => Promise<"email" | "admin">;
  resetPassword: (email: string, code: string, newPassword: string) => Promise<void>;
  /** Changes the signed-in viewer's password (their other devices are signed out). */
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  logout: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

// One seeded admin account (apps/backend/src/lib/users.ts's seedAdminUser) plus open signup for
// everyone else — POST /auth/login and /auth/signup (both email+password) are the only ways in,
// on both web and mobile. Signup never grants admin.
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [token, setTokenState] = useState<string | null>(() => getToken());

  // The server rejected the saved sign-in (lib/api.ts already forgot it): drop it here too, so
  // ProtectedRoute sends you to the login page.
  useEffect(() => {
    const onSignedOut = () => {
      setTokenState(null);
      queryClient.clear();
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, [queryClient]);

  const { data: user, isLoading } = useQuery({
    queryKey: ["me", token],
    queryFn: () => apiGet<Me>("/auth/me"),
    enabled: !!token,
    retry: false,
  });

  const login = async (email: string, password: string) => {
    const { token: newToken } = await apiPost<{ token: string }>("/auth/login", { email, password });
    setToken(newToken);
    setTokenState(newToken);
  };

  const signup = async (email: string, password: string, name?: string) => {
    const { token: newToken } = await apiPost<{ token: string }>("/auth/signup", { email, password, name });
    setToken(newToken);
    setTokenState(newToken);
  };

  const requestReset = async (email: string) => {
    const { via } = await apiPost<{ via: "email" | "admin" }>("/auth/reset-password/request", { email });
    return via;
  };

  const resetPassword = async (email: string, code: string, newPassword: string) => {
    const { token: newToken } = await apiPost<{ token: string }>("/auth/reset-password", { email, code, newPassword });
    setToken(newToken);
    setTokenState(newToken);
  };

  const changePassword = async (currentPassword: string, newPassword: string) => {
    const { token: newToken } = await apiPut<{ token: string }>("/auth/me/password", { currentPassword, newPassword });
    setToken(newToken);
    setTokenState(newToken);
  };

  const logout = () => {
    clearToken();
    setTokenState(null);
    queryClient.clear();
  };

  return (
    <AuthContext.Provider
      value={{
        token,
        user: user ?? null,
        isAdmin: user?.isAdmin ?? false,
        isLoading: !!token && isLoading,
        login,
        signup,
        requestReset,
        resetPassword,
        changePassword,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
