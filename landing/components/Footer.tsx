"use client";

import Link from "next/link";
import { Atom } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export function Footer() {
  const { t } = useI18n();

  return (
    <footer className="border-t border-slate-800/80 bg-[#050810]">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <div className="grid gap-10 md:grid-cols-4">
          <div className="md:col-span-2">
            <Link
              href="/"
              className="inline-flex items-center gap-2.5 text-slate-100"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-indigo-500 text-slate-950">
                <Atom className="h-5 w-5" />
              </span>
              <span className="text-lg font-bold tracking-tight">PhysPy</span>
            </Link>
            <p className="mt-3 max-w-sm text-sm leading-relaxed text-slate-400">
              {t.footer.tagline}
            </p>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t.footer.product}
            </h3>
            <ul className="mt-3 space-y-2 text-sm text-slate-300">
              <li>
                <Link href="/#features" className="hover:text-sky-400">
                  {t.footer.links.features}
                </Link>
              </li>
              <li>
                <Link href="/#comparison" className="hover:text-sky-400">
                  {t.footer.links.comparison}
                </Link>
              </li>
              <li>
                <Link href="/pricing" className="hover:text-sky-400">
                  {t.footer.links.pricing}
                </Link>
              </li>
              <li>
                <Link href="/#download" className="hover:text-sky-400">
                  {t.footer.links.download}
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t.footer.resources}
            </h3>
            <ul className="mt-3 space-y-2 text-sm text-slate-300">
              <li>
                <span className="text-slate-400">
                  {t.footer.links.reportsInfo}
                </span>
              </li>
              <li>
                <a
                  href="mailto:kontakt@physpy.dev"
                  className="hover:text-sky-400"
                >
                  kontakt@physpy.dev
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col items-start justify-between gap-4 border-t border-slate-800/80 pt-6 text-xs text-slate-500 sm:flex-row sm:items-center">
          <p>{t.footer.copyright}</p>
          <p className="font-mono text-slate-600">
            Python + Mathcad + LaTeX
          </p>
        </div>
      </div>
    </footer>
  );
}
