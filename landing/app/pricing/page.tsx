"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, Check, GraduationCap, Sparkles, User, Users } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { useAuth } from "@/lib/auth";
import { trackEvent } from "@/lib/analytics";

function TierIcon({ id }: { id: "free" | "student" | "university" | "business" }) {
  if (id === "free") return <User className="h-5 w-5 text-slate-300" />;
  if (id === "student") return <GraduationCap className="h-5 w-5 text-sky-300" />;
  if (id === "university") return <Users className="h-5 w-5 text-indigo-300" />;
  return <Building2 className="h-5 w-5 text-amber-300" />;
}

export default function PricingPage() {
  const { t } = useI18n();
  const { user, openAuthModal } = useAuth();
  const router = useRouter();
  const [billing, setBilling] = useState<"monthly" | "yearly">("yearly");

  useEffect(() => {
    trackEvent("pricing_view");
  }, []);

  const handlePlanSelect = (planId: "free" | "student" | "university" | "business") => {
    trackEvent("plan_select", { plan: planId, billing });
    if (planId === "free") {
      router.push("/#download");
      return;
    }
    if (!user) {
      openAuthModal("signup", { plan: planId, billing });
      return;
    }
    router.push(`/account?plan=${planId}&billing=${billing}`);
  };

  return (
    <div className="bg-grid-pattern py-16 sm:py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        {/* Header */}
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-sky-300">
            <Sparkles className="h-3.5 w-3.5" />
            {t.pricing.eyebrow}
          </span>
          <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-white sm:text-5xl">
            {t.pricing.title}
          </h1>
          <p className="mt-4 text-base text-slate-400 sm:text-lg">
            {t.pricing.subtitle}
          </p>

          {/* Billing Toggle */}
          <div className="mt-8 inline-flex items-center rounded-xl border border-slate-800 bg-slate-900/90 p-1">
            <button
              type="button"
              onClick={() => setBilling("monthly")}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
                billing === "monthly"
                  ? "bg-sky-400 text-slate-950 font-semibold"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              {t.pricing.monthly}
            </button>
            <button
              type="button"
              onClick={() => setBilling("yearly")}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition ${
                billing === "yearly"
                  ? "bg-sky-400 text-slate-950 font-semibold"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              <span>{t.pricing.yearly}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  billing === "yearly"
                    ? "bg-slate-950/15 text-slate-950"
                    : "bg-emerald-500/20 text-emerald-300"
                }`}
              >
                {t.pricing.saveBadge}
              </span>
            </button>
          </div>
        </div>

        {/* 4 Tier Cards */}
        <div className="mt-12 grid gap-6 md:grid-cols-2 xl:grid-cols-4">
          {t.pricing.tiers.map((tier) => {
            const price =
              billing === "monthly" ? tier.monthlyPrice : tier.yearlyPrice;
            const isCustom = tier.id === "university";
            const isFree = tier.id === "free";

            return (
              <div
                key={tier.id}
                className={`relative flex flex-col justify-between rounded-2xl border p-6 transition ${
                  tier.highlighted
                    ? "border-sky-400/70 bg-[#0d162a] shadow-xl shadow-sky-500/10"
                    : "border-slate-800 bg-[#0b1120] hover:border-slate-700"
                }`}
              >
                {tier.badge && (
                  <span className="absolute -top-3 left-5 rounded-full bg-sky-400 px-3 py-0.5 text-[11px] font-bold text-slate-950">
                    {tier.badge}
                  </span>
                )}

                <div>
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-800/90">
                      <TierIcon id={tier.id} />
                    </div>
                    <h2 className="text-xl font-bold text-white">
                      {tier.name}
                    </h2>
                  </div>

                  <p className="mt-3 min-h-[40px] text-xs leading-relaxed text-slate-400">
                    {tier.tagline}
                  </p>

                  <div className="mt-5 border-b border-slate-800/80 pb-5">
                    <div className="flex items-baseline gap-1.5">
                      <span
                        className={`font-extrabold tracking-tight text-white ${
                          isCustom ? "text-2xl" : "text-3xl"
                        }`}
                      >
                        {price}
                      </span>
                      {!isCustom && !isFree && (
                        <span className="text-xs text-slate-400">
                          {billing === "monthly"
                            ? t.pricing.perMonth
                            : t.pricing.perYear}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      {tier.periodLabel}
                    </div>
                  </div>

                  <ul className="mt-5 space-y-2.5">
                    {tier.features.map((feat) => (
                      <li
                        key={feat}
                        className="flex items-start gap-2 text-xs leading-relaxed text-slate-300"
                      >
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-7">
                  {tier.id === "university" ? (
                    <a
                      href={tier.ctaHref}
                      onClick={() =>
                        trackEvent("plan_select", {
                          plan: tier.id,
                          billing,
                        })
                      }
                      className="inline-flex w-full items-center justify-center rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2.5 text-center text-sm font-semibold text-white transition hover:bg-slate-700"
                    >
                      {tier.cta}
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handlePlanSelect(tier.id)}
                      className={`inline-flex w-full items-center justify-center rounded-xl px-4 py-2.5 text-center text-sm font-semibold transition ${
                        tier.highlighted
                          ? "bg-sky-400 text-slate-950 hover:bg-sky-300"
                          : "border border-slate-700 bg-slate-800/80 text-white hover:bg-slate-700"
                      }`}
                    >
                      {tier.cta}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-6 text-center text-xs text-slate-500">
          {t.pricing.draftNotice}
        </p>

        {/* Feature Comparison Table */}
        <div className="mt-20">
          <h2 className="text-center text-2xl font-bold text-white">
            {t.pricing.tableTitle}
          </h2>
          <div className="mt-6 overflow-x-auto rounded-2xl border border-slate-800 bg-[#0b1120]">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-900/70 text-xs uppercase tracking-wider text-slate-400">
                  <th className="px-5 py-3.5 font-semibold">Feature</th>
                  <th className="px-5 py-3.5 font-semibold">Free</th>
                  <th className="px-5 py-3.5 font-semibold text-sky-300">
                    Student
                  </th>
                  <th className="px-5 py-3.5 font-semibold">
                    {t.pricing.tiers[2]?.name}
                  </th>
                  <th className="px-5 py-3.5 font-semibold">
                    {t.pricing.tiers[3]?.name}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-xs sm:text-sm">
                {t.pricing.tableRows.map((row) => (
                  <tr key={row.feature} className="hover:bg-slate-900/40">
                    <td className="px-5 py-3.5 font-medium text-slate-200">
                      {row.feature}
                    </td>
                    <td className="px-5 py-3.5 text-slate-400">{row.free}</td>
                    <td className="px-5 py-3.5 font-medium text-sky-300">
                      {row.student}
                    </td>
                    <td className="px-5 py-3.5 text-slate-300">
                      {row.university}
                    </td>
                    <td className="px-5 py-3.5 text-slate-300">
                      {row.business}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* FAQ */}
        <div className="mx-auto mt-20 max-w-3xl">
          <h2 className="text-center text-2xl font-bold text-white">
            {t.pricing.faqTitle}
          </h2>
          <div className="mt-6 space-y-4">
            {t.pricing.faqs.map((item) => (
              <div
                key={item.q}
                className="rounded-2xl border border-slate-800 bg-[#0b1120] p-5"
              >
                <h3 className="text-sm font-semibold text-white">{item.q}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">
                  {item.a}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
