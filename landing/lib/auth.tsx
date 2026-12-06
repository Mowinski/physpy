"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import type { User } from "firebase/auth";
import { useRouter } from "next/navigation";
import {
  type CloudAccountStatus,
  fetchCloudAccountStatus,
  signInWithEmail,
  signOutFirebase,
  signUpWithEmail,
  subscribeAuthState,
} from "./firebase";

export interface PendingCheckout {
  plan: string;
  billing: "monthly" | "yearly";
}

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  accountStatus: CloudAccountStatus | null;
  modalOpen: boolean;
  modalMode: "signin" | "signup";
  pendingCheckout: PendingCheckout | null;
  openAuthModal: (
    mode?: "signin" | "signup",
    pending?: PendingCheckout | null
  ) => void;
  closeAuthModal: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshAccountStatus: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [accountStatus, setAccountStatus] =
    useState<CloudAccountStatus | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<"signin" | "signup">("signin");
  const [pendingCheckout, setPendingCheckout] =
    useState<PendingCheckout | null>(null);

  const loadStatus = useCallback(async (u: User | null) => {
    if (!u) {
      setAccountStatus(null);
      return;
    }
    const status = await fetchCloudAccountStatus(u);
    setAccountStatus(status);
  }, []);

  useEffect(() => {
    let unsub: (() => void) | undefined;
    let active = true;

    subscribeAuthState((u) => {
      if (!active) return;
      setUser(u);
      setLoading(false);
      void loadStatus(u);
    }).then((fn) => {
      if (active) {
        unsub = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, [loadStatus]);

  const openAuthModal = useCallback(
    (
      mode: "signin" | "signup" = "signin",
      pending: PendingCheckout | null = null
    ) => {
      setModalMode(mode);
      setPendingCheckout(pending);
      setModalOpen(true);
    },
    []
  );

  const closeAuthModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const handleSuccessRedirect = useCallback(() => {
    setModalOpen(false);
    if (pendingCheckout) {
      const { plan, billing } = pendingCheckout;
      setPendingCheckout(null);
      router.push(`/account?plan=${plan}&billing=${billing}`);
    }
  }, [pendingCheckout, router]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      await signInWithEmail(email, password);
      handleSuccessRedirect();
    },
    [handleSuccessRedirect]
  );

  const signUp = useCallback(
    async (email: string, password: string) => {
      await signUpWithEmail(email, password);
      handleSuccessRedirect();
    },
    [handleSuccessRedirect]
  );

  const signOut = useCallback(async () => {
    await signOutFirebase();
    setAccountStatus(null);
  }, []);

  const refreshAccountStatus = useCallback(async () => {
    await loadStatus(user);
  }, [loadStatus, user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        accountStatus,
        modalOpen,
        modalMode,
        pendingCheckout,
        openAuthModal,
        closeAuthModal,
        signIn,
        signUp,
        signOut,
        refreshAccountStatus,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
