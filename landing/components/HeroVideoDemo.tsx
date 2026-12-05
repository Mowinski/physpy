"use client";

import { useEffect, useState } from "react";
import { Pause, Play, RotateCcw, Sparkles } from "lucide-react";
import { useI18n } from "@/lib/i18n";

const TOTAL_DURATION_MS = 10000;

export function HeroVideoDemo() {
  const { t, locale } = useI18n();
  const [playing, setPlaying] = useState(true);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!playing) return;
    const interval = window.setInterval(() => {
      setElapsed((prev) => (prev + 100 >= TOTAL_DURATION_MS ? 0 : prev + 100));
    }, 100);
    return () => window.clearInterval(interval);
  }, [playing]);

  const progress = Math.min(100, (elapsed / TOTAL_DURATION_MS) * 100);
  const stage =
    elapsed < 2400 ? 1 : elapsed < 5200 ? 2 : elapsed < 7600 ? 3 : 4;

  return (
    <div className="relative mx-auto w-full max-w-2xl">
      {/* Ambient glow */}
      <div className="pointer-events-none absolute -inset-4 rounded-3xl bg-gradient-to-tr from-sky-500/20 via-indigo-500/10 to-amber-500/10 blur-2xl" />

      <div className="relative overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0b1120] shadow-2xl shadow-black/60">
        {/* Window Chrome */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-[#0f172a] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="h-3 w-3 rounded-full bg-rose-500/80" />
            <span className="h-3 w-3 rounded-full bg-amber-400/80" />
            <span className="h-3 w-3 rounded-full bg-emerald-400/80" />
            <span className="ml-2 font-mono text-xs text-slate-400">
              hydrostatics_lab.ppy — PhysPy
            </span>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-300 border border-sky-500/20">
            <Sparkles className="h-3 w-3" />
            Live KaTeX
          </span>
        </div>

        {/* Notebook Canvas */}
        <div className="space-y-3 p-4 sm:p-5 font-mono text-xs sm:text-[13px]">
          {/* Cell 1 */}
          <div className="rounded-xl border border-slate-800 bg-[#070b14] p-3.5">
            <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
              <span># %% {locale === "pl" ? "Parametry płynu" : "Fluid parameters"}</span>
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                ✓ 12 ms
              </span>
            </div>

            <div className="space-y-1.5 leading-relaxed">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-indigo-400">export</span>
                <span className="font-semibold text-amber-400">const</span>
                <span className="text-sky-300 font-serif italic text-sm">
                  ρ₀
                </span>
                <span className="text-slate-400">=</span>
                <span className="text-emerald-300">1000.0</span>
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[11px] text-sky-300 border border-sky-500/25">
                  kg/m³
                </span>
              </div>

              <div
                className={`flex flex-wrap items-center gap-1.5 transition-opacity duration-300 ${
                  stage >= 2 ? "opacity-100" : "opacity-25"
                }`}
              >
                <span className="text-slate-200">h</span>
                <span className="text-slate-400">=</span>
                <span className="text-emerald-300">12.5</span>
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[11px] text-sky-300 border border-sky-500/25">
                  m
                </span>
              </div>

              <div
                className={`flex flex-wrap items-center gap-1.5 transition-opacity duration-300 ${
                  stage >= 2 ? "opacity-100" : "opacity-25"
                }`}
              >
                <span className="text-slate-200">p</span>
                <span className="text-slate-400">=</span>
                <span className="text-slate-300">(</span>
                <span className="text-sky-300 font-serif italic text-sm">
                  ρ₀
                </span>
                <span className="text-slate-400">·</span>
                <span className="text-amber-300 font-serif italic text-sm">
                  g
                </span>
                <span className="text-slate-400">·</span>
                <span className="text-slate-200 font-serif italic text-sm">
                  h
                </span>
                <span className="text-slate-300">)</span>
                <span className="text-sky-400">→</span>
                <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[11px] text-indigo-300 border border-indigo-500/30">
                  kPa
                </span>
              </div>
            </div>

            {stage >= 2 && (
              <div className="mt-3 rounded-lg border border-slate-800/90 bg-slate-900/70 px-3 py-2 text-xs text-slate-200">
                <span className="text-slate-500">out: </span>
                <span className="font-semibold text-sky-300">
                  p = 122.58 kPa
                </span>
              </div>
            )}
          </div>

          {/* Cell 2: Pomiar + Plot */}
          <div
            className={`rounded-xl border border-slate-800 bg-[#070b14] p-3.5 transition-all duration-500 ${
              stage >= 3 ? "opacity-100 translate-y-0" : "opacity-35 translate-y-1"
            }`}
          >
            <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
              <span># %% {locale === "pl" ? "Pomiar i wykres" : "Measurement & plot"}</span>
              <span className="text-amber-300/80">Pomiar · matplotlib</span>
            </div>

            <div className="space-y-1">
              <div>
                <span className="text-slate-200">d</span>{" "}
                <span className="text-slate-400">=</span>{" "}
                <span className="text-amber-300">Pomiar</span>
                <span className="text-slate-400">(</span>
                <span className="text-emerald-300">9.885</span>{" "}
                <span className="text-sky-300">[mm]</span>,{" "}
                <span className="text-emerald-300">0.033</span>{" "}
                <span className="text-sky-300">[mm]</span>
                <span className="text-slate-400">)</span>
              </div>
              {stage >= 3 && (
                <div className="text-[11px] text-emerald-300/90">
                  ↳ 9.885 ± 0.033 mm (rel: 0.33%)
                </div>
              )}
            </div>

            {/* Inline Chart */}
            <div
              className={`mt-3 overflow-hidden rounded-lg border border-slate-800 bg-[#0b1324] p-2.5 transition-all duration-500 ${
                stage >= 4 ? "max-h-36 opacity-100" : "max-h-14 opacity-40"
              }`}
            >
              <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
                <span>p(h) [kPa]</span>
                <span className="text-sky-400">plot plt</span>
              </div>
              <svg
                viewBox="0 0 320 72"
                className="h-16 w-full"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="heroPlotGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.35" />
                    <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <line
                  x1="20"
                  y1="62"
                  x2="308"
                  y2="62"
                  stroke="#334155"
                  strokeWidth="1"
                />
                <line
                  x1="20"
                  y1="10"
                  x2="20"
                  y2="62"
                  stroke="#334155"
                  strokeWidth="1"
                />
                <polygon
                  points="20,62 20,58 92,46 164,34 236,22 304,10 304,62"
                  fill="url(#heroPlotGrad)"
                />
                <polyline
                  points="20,58 92,46 164,34 236,22 304,10"
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
                <circle cx="92" cy="46" r="3" fill="#f59e0b" />
                <circle cx="164" cy="34" r="3" fill="#f59e0b" />
                <circle cx="236" cy="22" r="3" fill="#f59e0b" />
                <circle cx="304" cy="10" r="3" fill="#f59e0b" />
              </svg>
            </div>
          </div>
        </div>

        {/* Video Controls Bar */}
        <div className="border-t border-slate-800 bg-[#0f172a]/90 px-4 py-2.5">
          <div className="mb-2 h-1 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-gradient-to-r from-sky-400 to-indigo-400 transition-all duration-100"
              style={{ width: `${progress}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-2.5 py-1 text-slate-200 transition hover:bg-slate-700"
              >
                {playing ? (
                  <Pause className="h-3.5 w-3.5 text-sky-400" />
                ) : (
                  <Play className="h-3.5 w-3.5 text-sky-400" />
                )}
                <span>{playing ? t.hero.videoPlaying : t.hero.videoPaused}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setElapsed(0);
                  setPlaying(true);
                }}
                aria-label={t.hero.replay}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.hero.replay}</span>
              </button>
            </div>
            <span className="text-[11px] text-slate-500">
              {t.hero.videoLabel}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
