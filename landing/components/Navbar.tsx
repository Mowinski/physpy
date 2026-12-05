"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Atom, Globe, Menu, X } from "lucide-react";
import { useState } from "react";
import { useI18n } from "@/lib/i18n";

export function Navbar() {
  const { locale, setLocale, t } = useI18n();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  const isPricing = pathname?.startsWith("/pricing");

  return (
    <header className="sticky top-0 z-50 border-b border-slate-800/80 bg-[#070b14]/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2.5 text-slate-100 transition hover:opacity-90"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-indigo-500 text-slate-950 shadow-sm shadow-sky-500/25">
            <Atom className="h-5 w-5" />
          </span>
          <span className="text-lg font-bold tracking-tight">PhysPy</span>
        </Link>

        <nav className="hidden items-center gap-7 text-sm font-medium text-slate-300 md:flex">
          <Link
            href="/#comparison"
            className="transition hover:text-sky-400"
          >
            {t.nav.comparison}
          </Link>
          <Link
            href="/#features"
            className="transition hover:text-sky-400"
          >
            {t.nav.features}
          </Link>
          <Link
            href="/#download"
            className="transition hover:text-sky-400"
          >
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

        <div className="hidden items-center gap-3 md:flex">
          <button
            type="button"
            onClick={() => setLocale(locale === "pl" ? "en" : "pl")}
            aria-label="Switch language"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1.5 text-xs font-semibold text-slate-300 transition hover:border-sky-500/60 hover:text-white"
          >
            <Globe className="h-3.5 w-3.5 text-sky-400" />
            <span>{locale === "pl" ? "PL" : "EN"}</span>
          </button>

          <Link
            href="/#download"
            className="rounded-lg bg-sky-400 px-4 py-2 text-sm font-semibold text-slate-950 shadow-sm shadow-sky-500/25 transition hover:bg-sky-300"
          >
            {t.nav.cta}
          </Link>
        </div>

        <div className="flex items-center gap-2 md:hidden">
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
        <div className="border-t border-slate-800 bg-[#070b14] px-4 py-4 md:hidden">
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
