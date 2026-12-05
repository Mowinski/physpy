"use client";

import { useState } from "react";
import { Atom, Loader2, X } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

export function AuthModal() {
  const { locale } = useI18n();
  const {
    modalOpen,
    modalMode,
    pendingCheckout,
    closeAuthModal,
    signIn,
    signUp,
  } = useAuth();

  const [mode, setMode] = useState<"signin" | "signup">(modalMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!modalOpen) return null;

  const isPl = locale === "pl";
  const activeMode = mode;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (activeMode === "signin") {
        await signIn(email.trim(), password);
      } else {
        await signUp(email.trim(), password);
      }
      setEmail("");
      setPassword("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="relative w-full max-w-md rounded-2xl border border-slate-700/80 bg-[#0b1120] p-6 shadow-2xl">
        <button
          type="button"
          onClick={closeAuthModal}
          aria-label="Close"
          className="absolute right-4 top-4 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-indigo-500 text-slate-950">
            <Atom className="h-5 w-5" />
          </span>
          <h2 className="text-lg font-bold text-white">
            {activeMode === "signin"
              ? isPl
                ? "Zaloguj się do PhysPy"
                : "Sign in to PhysPy"
              : isPl
                ? "Załóż konto PhysPy"
                : "Create a PhysPy account"}
          </h2>
        </div>

        {pendingCheckout && (
          <div className="mt-4 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200">
            {isPl
              ? `Zaloguj się lub załóż konto, aby przejść do wyboru planu: `
              : `Sign in or create an account to continue with plan: `}
            <strong className="uppercase text-white">
              {pendingCheckout.plan}
            </strong>
          </div>
        )}

        <div className="mt-5 grid grid-cols-2 rounded-xl border border-slate-800 bg-slate-900/70 p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setMode("signin");
              setError(null);
            }}
            className={`rounded-lg py-2 transition ${
              activeMode === "signin"
                ? "bg-sky-400 text-slate-950"
                : "text-slate-300 hover:text-white"
            }`}
          >
            {isPl ? "Logowanie" : "Sign in"}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("signup");
              setError(null);
            }}
            className={`rounded-lg py-2 transition ${
              activeMode === "signup"
                ? "bg-sky-400 text-slate-950"
                : "text-slate-300 hover:text-white"
            }`}
          >
            {isPl ? "Rejestracja" : "Sign up"}
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300">
              Email
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@university.edu"
              className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-sky-400"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300">
              {isPl ? "Hasło" : "Password"}
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-sky-400"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-400 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-sky-300 disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>
              {activeMode === "signin"
                ? isPl
                  ? "Zaloguj się"
                  : "Sign in"
                : isPl
                  ? "Utwórz konto"
                  : "Create account"}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
