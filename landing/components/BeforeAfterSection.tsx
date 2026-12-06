"use client";

import Image from "next/image";
import { useState } from "react";
import { Code2, Sparkles } from "lucide-react";
import { useI18n } from "@/lib/i18n";

const COMPARE_IMAGES: Record<string, { src: string; alt: string }> = {
  units: {
    src: "/images/compare-units.png",
    alt: "PhysPy — Live KaTeX & pint units",
  },
  uncertainty: {
    src: "/images/compare-uncertainty.png",
    alt: "PhysPy — Pomiar uncertainty propagation",
  },
  matrix: {
    src: "/images/compare-matrix.png",
    alt: "PhysPy — Live 2D matrix rendering",
  },
};

export function BeforeAfterSection() {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState(0);
  const current = t.comparison.tabs[activeTab] ?? t.comparison.tabs[0];
  const currentImg = COMPARE_IMAGES[current.id] ?? COMPARE_IMAGES.units;

  return (
    <section
      id="comparison"
      className="border-t border-slate-800/70 bg-[#080d18] py-20 sm:py-24"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
            {t.comparison.title}
          </h2>
          <p className="mt-3 text-base text-slate-400">
            {t.comparison.subtitle}
          </p>
        </div>

        {/* Example Switcher */}
        <div className="mt-10 flex flex-wrap justify-center gap-2">
          {t.comparison.tabs.map((tab, idx) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(idx)}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
                activeTab === idx
                  ? "bg-sky-400 text-slate-950 shadow-sm shadow-sky-500/25"
                  : "border border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700 hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <p className="mt-4 text-center text-xs text-slate-400">
          {current.caption}
        </p>

        {/* Split Comparison */}
        <div className="mt-6 grid items-stretch gap-5 lg:grid-cols-2">
          {/* BEFORE: Raw ASCII */}
          <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-800 bg-[#0b1120]">
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/80 px-4 py-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
                <Code2 className="h-4 w-4 text-slate-400" />
                <span>{t.comparison.beforeLabel}</span>
              </div>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
                Git-diffable
              </span>
            </div>
            <pre className="flex-1 overflow-x-auto p-5 font-mono text-xs sm:text-sm leading-7 text-slate-300">
              {current.asciiLines.map((line, i) => (
                <div key={i} className="flex gap-4">
                  <span className="select-none text-slate-600">{i + 1}</span>
                  <span>{line}</span>
                </div>
              ))}
            </pre>
          </div>

          {/* AFTER: Real Screenshot from PhysPy */}
          <div className="flex flex-col overflow-hidden rounded-2xl border border-sky-500/30 bg-[#0b1120] shadow-lg shadow-sky-950/20">
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/80 px-4 py-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-sky-300">
                <Sparkles className="h-4 w-4 text-sky-400" />
                <span>{t.comparison.afterLabel}</span>
              </div>
              <span className="rounded bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                KaTeX + pint
              </span>
            </div>

            <div className="flex flex-1 items-center bg-[#181a1f] p-3">
              <Image
                src={currentImg.src}
                alt={currentImg.alt}
                width={1200}
                height={320}
                className="h-auto w-full rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
