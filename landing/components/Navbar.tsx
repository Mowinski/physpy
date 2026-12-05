"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Atom, Globe, LogIn, LogOut, Menu, User, X } from "lucide-react";
import { useState } from "react";
import { useI18n } from "@/lib/i18n";
import { useAuth } from "@/lib/auth";

export function Navbar() {
  const { locale, setLocale, t } = useI18n();
  const { user, accountStatus, openAuthModal, signOut } = useAuth();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  const isPricing = pathname?.startsWith("/pricing");
  const isAccount = pathname?.startsWith("/account");
  const isPl = locale === "pl";

  return (
    <header className="sticky top-0 z-50 border-b border-slate-800/80 bg-[#070b14]/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link
          href="/"
          className="flex shrink-0 items-center gap-2.5 text-slate-100 transition hover:opacity-90"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-indigo-500 text-slate-950 shadow-sm shadow-sky-500/25">
            <Atom className="h-5 w-5" />
          </span>
          <span className="text-lg font-bold tracking-tight whitespace-nowrap">
            PhysPy
          </span>
        </Link>

        <nav className="hidden items-center gap-5 whitespace-nowrap text-sm font-medium text-slate-300 lg:flex xl:gap-7">
          <Link href="/#comparison" className="transition hover:text-sky-400">
            {t.nav.comparison}
          </Link>
          <Link href="/#features" className="transition hover:text-sky-400">
            {t.nav.features}
          </Link>
          <Link href="/#download" className="transition hover:text-sky-400">
            {t.nav.download}
          </Link>
          <Link
            href="/pricing"
            className={`transition hover:text-sky-400 ${
              isPricing ? "text-sky-400" : ""
            }`}
          >
            {t.nav.pricing}
          </Link>
        </nav>

        <div className="hidden shrink-0 items-center gap-2.5 lg:flex">
          <button
            type="button"
            onClick={() => setLocale(locale === "pl" ? "en" : "pl")}
            aria-label="Switch language"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1.5 text-xs font-semibold text-slate-300 transition hover:border-sky-500/60 hover:text-white"
          >
            <Globe className="h-3.5 w-3.5 text-sky-400" />
            <span>{locale === "pl" ? "PL" : "EN"}</span>
          </button>

          {user ? (
            <div className="flex items-center gap-2">
              <Link
                href="/account"
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                  isAccount
                    ? "border-sky-400 bg-sky-400/15 text-sky-200"
                    : "border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-500/60"
                }`}
              >
                <User className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span className="max-w-[96px] truncate xl:max-w-[140px]">
                  {user.email || (isPl ? "Konto" : "Account")}
                </span>
                {accountStatus && (
                  <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] uppercase text-sky-300">
                    {accountStatus.plan}
                  </span>
                )}
              </Link>
              <button
                type="button"
                onClick={() => void signOut()}
                title={isPl ? "Wyloguj się" : "Sign out"}
                className="rounded-lg border border-slate-800 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-white"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => openAuthModal("signin")}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-sky-500/60 hover:text-white"
            >
              <LogIn className="h-3.5 w-3.5 text-sky-400" />
              <span>{isPl ? "Zaloguj się" : "Sign in"}</span>
            </button>
          )}

          <Link
            href="/#download"
            className="shrink-0 whitespace-nowrap rounded-lg bg-sky-400 px-4 py-2 text-sm font-semibold text-slate-950 shadow-sm shadow-sky-500/25 transition hover:bg-sky-300"
          >
            {t.nav.cta}
          </Link>
        </div>

        <div className="flex items-center gap-2 lg:hidden">
          <button
            type="button"
            onClick={() => setLocale(locale === "pl" ? "en" : "pl")}
            aria-label="Switch language"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1.5 text-xs font-semibold text-slate-300"
          >
            <Globe className="h-3.5 w-3.5 text-sky-400" />
            <span>{locale.toUpperCase()}</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label="Toggle menu"
            className="rounded-lg border border-slate-800 p-2 text-slate-300"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" />
            ) : (
              <Menu className="h-5 w-5" />
            )}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="border-t border-slate-800 bg-[#070b14] px-4 py-4 lg:hidden">
          <div className="flex flex-col gap-3 text-sm font-medium text-slate-300">
            <Link
              href="/#comparison"
              onClick={() => setMobileOpen(false)}
              className="py-1.5 hover:text-sky-400"
            >
              {t.nav.comparison}
            </Link>
            <Link
              href="/#features"
              onClick={() => setMobileOpen(false)}
              className="py-1.5 hover:text-sky-400"
            >
              {t.nav.features}
            </Link>
            <Link
              href="/#download"
              onClick={() => setMobileOpen(false)}
              className="py-1.5 hover:text-sky-400"
            >
              {t.nav.download}
            </Link>
            <Link
              href="/pricing"
              onClick={() => setMobileOpen(false)}
              className="py-1.5 hover:text-sky-400"
            >
              {t.nav.pricing}
            </Link>

            {user ? (
              <Link
                href="/account"
                onClick={() => setMobileOpen(false)}
                className="py-1.5 text-sky-300"
              >
                {isPl ? "Moje konto" : "My Account"} ({user.email})
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  openAuthModal("signin");
                }}
                className="py-1.5 text-left text-sky-300"
              >
                {isPl ? "Zaloguj się / Rejestracja" : "Sign in / Sign up"}
              </button>
            )}

            <Link
              href="/#download"
              onClick={() => setMobileOpen(false)}
              className="mt-2 rounded-lg bg-sky-400 px-4 py-2.5 text-center font-semibold text-slate-950"
            >
              {t.nav.cta}
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}
