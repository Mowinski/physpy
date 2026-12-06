"use client";

import Link from "next/link";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  CreditCard,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  User as UserIcon,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

function AccountContent() {
  const { locale, t } = useI18n();
  const {
    user,
    loading,
    accountStatus,
    openAuthModal,
    signOut,
    refreshAccountStatus,
  } = useAuth();
  const searchParams = useSearchParams();
  const selectedPlanParam = searchParams.get("plan");
  const billingParam =
    searchParams.get("billing") === "monthly" ? "monthly" : "yearly";

  const isPl = locale === "pl";

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20 text-center text-sm text-slate-400">
        {isPl ? "Ładowanie konta..." : "Loading account..."}
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-md px-4 py-20">
        <div className="rounded-2xl border border-slate-800 bg-[#0b1120] p-8 text-center shadow-xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-300">
            <UserIcon className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-2xl font-bold text-white">
            {isPl ? "Konto PhysPy Cloud" : "PhysPy Cloud Account"}
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            {isPl
              ? "Zaloguj się lub utwórz darmowe konto, aby zarządzać planem, limitami AI i zakupem licencji."
              : "Sign in or create a free account to manage your plan, AI quotas, and license purchases."}
          </p>
          <div className="mt-6 flex flex-col gap-3">
            <button
              type="button"
              onClick={() => openAuthModal("signin")}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-400 px-5 py-3 text-sm font-bold text-slate-950 transition hover:bg-sky-300"
            >
              <LogIn className="h-4 w-4" />
              <span>{isPl ? "Zaloguj się" : "Sign in"}</span>
            </button>
            <button
              type="button"
              onClick={() => openAuthModal("signup")}
              className="inline-flex w-full items-center justify-center rounded-xl border border-slate-700 bg-slate-900 px-5 py-3 text-sm font-semibold text-slate-200 transition hover:bg-slate-800"
            >
              {isPl ? "Załóż nowe konto" : "Create new account"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const chosenTier = t.pricing.tiers.find(
    (tier) => tier.id === selectedPlanParam
  );

  return (
    <div className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-3 py-1 text-xs font-semibold text-sky-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            {isPl ? "Zalogowano" : "Signed in"}
          </span>
          <h1 className="mt-3 text-2xl font-bold text-white sm:text-3xl">
            {user.email}
          </h1>
          <p className="mt-1 font-mono text-xs text-slate-500">
            UID: {user.uid}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void refreshAccountStatus()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5 text-sky-400" />
            <span>{isPl ? "Odśwież" : "Refresh"}</span>
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-300 transition hover:border-rose-500/50 hover:text-rose-200"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{isPl ? "Wyloguj" : "Sign out"}</span>
          </button>
        </div>
      </div>

      {/* Selected Plan Checkout Box */}
      {chosenTier && chosenTier.id !== "free" && (
        <div className="mt-8 rounded-2xl border border-sky-400/50 bg-[#0d162a] p-6 shadow-lg shadow-sky-500/10">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-sky-300">
                <CreditCard className="h-4 w-4" />
                {isPl ? "Wybrany plan do zakupu" : "Selected plan"}
              </span>
              <h2 className="mt-2 text-xl font-bold text-white">
                PhysPy {chosenTier.name} —{" "}
                {billingParam === "monthly"
                  ? chosenTier.monthlyPrice
                  : chosenTier.yearlyPrice}{" "}
                <span className="text-sm font-normal text-slate-400">
                  (
                  {billingParam === "monthly"
                    ? t.pricing.monthly
                    : t.pricing.yearly}
                  )
                </span>
              </h2>
              <p className="mt-2 max-w-xl text-sm text-slate-300">
                {isPl
                  ? "Bramka płatności online (Stripe) jest w trakcie podpinania. Twoje konto jest już gotowe — aktywację planu lub fakturę możesz zamówić mailowo podając swój UID/email."
                  : "Online checkout (Stripe) is being wired up. Your account is ready — you can request early activation or an invoice by emailing us with your account email."}
              </p>
            </div>
            <a
              href={`mailto:kontakt@physpy.dev?subject=${encodeURIComponent(
                `PhysPy ${chosenTier.name} (${billingParam}) - ${user.email || user.uid}`
              )}`}
              className="inline-flex items-center gap-2 rounded-xl bg-sky-400 px-5 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-sky-300"
            >
              <Sparkles className="h-4 w-4" />
              <span>
                {isPl ? "Zamów aktywację planu" : "Request plan activation"}
              </span>
            </a>
          </div>
        </div>
      )}

      {/* Current Plan & Quotas */}
      <div className="mt-8 grid gap-5 md:grid-cols-3">
        <div className="rounded-2xl border border-slate-800 bg-[#0b1120] p-5">
          <div className="text-xs font-medium text-slate-400">
            {isPl ? "Aktywny plan" : "Current plan"}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-2xl font-extrabold uppercase text-white">
              {accountStatus?.plan || "free"}
            </span>
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
          </div>
          <Link
            href="/pricing"
            className="mt-3 inline-block text-xs font-semibold text-sky-400 hover:underline"
          >
            {isPl ? "Zmień lub porównaj plany →" : "Upgrade or compare plans →"}
          </Link>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#0b1120] p-5">
          <div className="text-xs font-medium text-slate-400">
            {isPl ? "Opublikowane raporty (/r/...)" : "Published reports (/r/...)"}
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-white">
            {accountStatus
              ? `${accountStatus.reportsCount} / ${accountStatus.maxReports}`
              : "—"}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            {isPl ? "Limit konta w chmurze" : "Cloud hosting quota"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#0b1120] p-5">
          <div className="text-xs font-medium text-slate-400">
            {isPl ? "Dzisiejsze zapytania AI" : "AI requests today"}
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-white">
            {accountStatus
              ? `${accountStatus.aiRequestsToday} / ${accountStatus.aiDailyLimit}`
              : "—"}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            {accountStatus?.aiModel
              ? `Model: ${accountStatus.aiModel}`
              : "PhysPy Cloud AI"}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AccountPage() {
  return (
    <div className="bg-grid-pattern min-h-[70vh]">
      <Suspense
        fallback={
          <div className="mx-auto max-w-3xl px-4 py-20 text-center text-sm text-slate-400">
            Loading...
          </div>
        }
      >
        <AccountContent />
      </Suspense>
    </div>
  );
}
