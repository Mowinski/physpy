"use client";

import { useState } from "react";
import { ArrowRight, Code2, Sparkles } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export function BeforeAfterSection() {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState(0);
  const current = t.comparison.tabs[activeTab] ?? t.comparison.tabs[0];

  return (
    <section
      id="comparison"
      className="border-t border-slate-800/70 bg-[#080d18] py-20 sm:py-24"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-sky-300">
            {t.comparison.eyebrow}
          </span>
          <h2 className="mt-4 text-3xl font-bold tracking-tight text-white sm:text-4xl">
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

          {/* AFTER: Live Rendered */}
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

            <div className="flex-1 p-5 font-mono text-xs sm:text-sm leading-7">
              {current.id === "units" && (
                <div className="space-y-2">
                  <div>
                    <span className="text-indigo-400">export</span>{" "}
                    <span className="font-semibold text-amber-400">const</span>{" "}
                    <span className="font-serif italic text-base text-sky-300">
                      ρ₀
                    </span>{" "}
                    = <span className="text-emerald-300">1000.0</span>{" "}
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-xs text-sky-300">
                      kg/m³
                    </span>
                  </div>
                  <div>
                    <span className="text-indigo-400">export</span>{" "}
                    <span className="font-semibold text-amber-400">const</span>{" "}
                    <span className="font-serif italic text-base text-slate-200">
                      g
                    </span>{" "}
                    ={" "}
                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-300">
                      9.80665 m/s²
                    </span>
                  </div>
                  <div>
                    <span className="font-serif italic text-base text-slate-200">
                      h
                    </span>{" "}
                    = <span className="text-emerald-300">12.5</span>{" "}
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-xs text-sky-300">
                      m
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-serif italic text-base text-slate-200">
                      p
                    </span>{" "}
                    = (
                    <span className="font-serif italic text-base text-sky-300">
                      ρ₀
                    </span>
                    ·
                    <span className="font-serif italic text-base text-amber-300">
                      g
                    </span>
                    ·
                    <span className="font-serif italic text-base text-slate-200">
                      h
                    </span>
                    ) <ArrowRight className="inline h-3.5 w-3.5 text-sky-400" />{" "}
                    <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-xs text-indigo-300">
                      kPa
                    </span>
                  </div>
                  <div className="mt-3 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-sky-300">
                    ⇒ p = 122.58 kPa
                  </div>
                </div>
              )}

              {current.id === "uncertainty" && (
                <div className="space-y-2">
                  <div>
                    <span className="font-serif italic text-base text-slate-200">
                      d
                    </span>{" "}
                    = <span className="text-amber-300">Pomiar</span>(9.885{" "}
                    <span className="text-sky-300">[mm]</span>, 0.033{" "}
                    <span className="text-sky-300">[mm]</span>)
                  </div>
                  <div>
                    <span className="font-serif italic text-base text-slate-200">
                      l
                    </span>{" "}
                    = <span className="text-amber-300">Pomiar</span>(120.4{" "}
                    <span className="text-sky-300">[mm]</span>, 0.2{" "}
                    <span className="text-sky-300">[mm]</span>)
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-serif italic text-base text-slate-200">
                      V
                    </span>{" "}
                    = (
                    <span className="font-serif italic text-base text-sky-300">
                      π
                    </span>{" "}
                    · (<span className="font-serif italic">d</span> / 2)² ·{" "}
                    <span className="font-serif italic">l</span>){" "}
                    <ArrowRight className="inline h-3.5 w-3.5 text-sky-400" />{" "}
                    <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-xs text-indigo-300">
                      cm³
                    </span>
                  </div>
                  <div className="mt-3 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-emerald-300">
                    ⇒ V = 9.240 ± 0.064 cm³ (err 0.69%)
                  </div>
                </div>
              )}

              {current.id === "matrix" && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-6">
                    <div className="flex items-center gap-2">
                      <span className="font-serif italic text-base text-sky-300">
                        σₓ
                      </span>
                      <span>=</span>
                      <span className="inline-grid grid-cols-2 gap-x-3 rounded border-x-2 border-slate-400 px-2.5 py-0.5 text-center text-slate-100">
                        <span>0</span>
                        <span>1</span>
                        <span>1</span>
                        <span>0</span>
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-serif italic text-base text-sky-300">
                        σ_z
                      </span>
                      <span>=</span>
                      <span className="inline-grid grid-cols-2 gap-x-3 rounded border-x-2 border-slate-400 px-2.5 py-0.5 text-center text-slate-100">
                        <span>1</span>
                        <span>0</span>
                        <span>0</span>
                        <span>-1</span>
                      </span>
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-200">comm</span> ={" "}
                    <span className="font-serif italic text-sky-300">σₓ</span> @{" "}
                    <span className="font-serif italic text-sky-300">σ_z</span>{" "}
                    −{" "}
                    <span className="font-serif italic text-sky-300">σ_z</span>{" "}
                    @{" "}
                    <span className="font-serif italic text-sky-300">σₓ</span>
                  </div>
                  <div>
                    <span className="font-serif italic text-slate-200">
                      E_kin
                    </span>{" "}
                    = 0.5 · <span className="font-serif italic">m</span> ·{" "}
                    <span className="font-serif italic">v</span>²
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
