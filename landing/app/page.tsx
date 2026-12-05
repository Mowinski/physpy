"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Download, Sparkles } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { OS_PLATFORMS, useDetectedOs } from "@/lib/os";
import { trackEvent } from "@/lib/analytics";
import { HeroVideoDemo } from "@/components/HeroVideoDemo";
import { BeforeAfterSection } from "@/components/BeforeAfterSection";
import { FeaturesSection } from "@/components/FeaturesSection";
import { DownloadSection } from "@/components/DownloadSection";

export default function HomePage() {
  const { t } = useI18n();
  const { os } = useDetectedOs();
  const [heroClicked, setHeroClicked] = useState(false);

  const osInfo = OS_PLATFORMS[os];

  const handleHeroDownload = () => {
    setHeroClicked(true);
    trackEvent("download_click", {
      os,
      source: "hero_cta",
    });
  };

  return (
    <div>
      {/* Hero Section */}
      <section className="relative overflow-hidden bg-grid-pattern py-16 sm:py-24">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-sky-500/5 via-transparent to-[#070b14]" />

        <div className="relative mx-auto max-w-6xl px-4 sm:px-6">
          <div className="grid items-center gap-12 lg:grid-cols-12">
            {/* Left Copy */}
            <div className="lg:col-span-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-sky-500/30 bg-sky-500/10 px-3.5 py-1 text-xs font-semibold text-sky-300">
                <Sparkles className="h-3.5 w-3.5" />
                <span>{t.hero.badge}</span>
              </div>

              <h1 className="mt-5 text-4xl font-extrabold tracking-tight text-white sm:text-5xl lg:leading-[1.1]">
                {t.hero.titleLine1}{" "}
                <span className="bg-gradient-to-r from-sky-400 via-indigo-300 to-amber-300 bg-clip-text text-transparent">
                  {t.hero.titleHighlight}
                </span>
              </h1>

              <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-300 sm:text-lg">
                {t.hero.subtitle}
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  onClick={handleHeroDownload}
                  className="inline-flex items-center gap-2.5 rounded-xl bg-sky-400 px-6 py-3.5 text-sm font-bold text-slate-950 shadow-lg shadow-sky-500/25 transition hover:bg-sky-300"
                >
                  <Download className="h-4 w-4" />
                  <span>
                    {t.hero.downloadFor} {osInfo.label}
                  </span>
                </button>

                <Link
                  href="/pricing"
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/80 px-5 py-3.5 text-sm font-semibold text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white"
                >
                  <span>{t.hero.pricingBtn}</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>

              <div className="mt-3">
                <Link
                  href="#download"
                  className="text-xs text-slate-400 underline-offset-4 hover:text-sky-300 hover:underline"
                >
                  {t.hero.otherPlatforms}
                </Link>
              </div>

              {heroClicked && (
                <div className="mt-4 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-200">
                  {t.hero.comingSoonNote} ({osInfo.label} {osInfo.installerExt})
                </div>
              )}

              {/* Quick Value Stats */}
              <div className="mt-10 grid grid-cols-3 gap-4 border-t border-slate-800/80 pt-6">
                {t.hero.stats.map((stat) => (
                  <div key={stat.value}>
                    <div className="font-mono text-sm font-bold text-white sm:text-base">
                      {stat.value}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-400">
                      {stat.label}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Right Video Demo */}
            <div className="lg:col-span-6">
              <HeroVideoDemo />
            </div>
          </div>
        </div>
      </section>

      <BeforeAfterSection />
      <FeaturesSection />
      <DownloadSection />
    </div>
  );
}
