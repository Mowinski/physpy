"use client";

import Image from "next/image";
import { Check, Bug, FileOutput, Lock, Ruler, Share2 } from "lucide-react";
import { useI18n } from "@/lib/i18n";

function FeatureVisual({ type }: { type: string }) {
  if (type === "ide") {
    return (
      <div className="overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0b1120] shadow-2xl shadow-black/50">
        <div className="flex items-center gap-2 border-b border-slate-800 bg-[#0f172a] px-4 py-2">
          <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
          <span className="ml-2 font-mono text-[11px] text-slate-400">
            PhysPy Desktop IDE
          </span>
        </div>
        <Image
          src="/images/physpy-ide.png"
          alt="PhysPy Desktop IDE Screenshot"
          width={1200}
          height={760}
          className="h-auto w-full object-cover"
        />
      </div>
    );
  }

  if (type === "units") {
    return (
      <div className="rounded-2xl border border-slate-800 bg-[#0b1120] p-5 shadow-xl">
        <div className="mb-4 flex items-center justify-between">
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-amber-300">
            <Ruler className="h-4 w-4" />
            pint + const + Pomiar
          </span>
          <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
            SI Verified
          </span>
        </div>
        <div className="space-y-3 font-mono text-xs">
          <div className="rounded-xl border border-slate-800 bg-[#070b14] p-3">
            <div className="flex items-center gap-2">
              <Lock className="h-3.5 w-3.5 text-amber-400" />
              <span className="text-amber-400 font-semibold">const</span>
              <span className="text-sky-300">g</span> = 9.81{" "}
              <span className="text-sky-300">[m/s²]</span>
            </div>
            <div className="mt-2 border-l-2 border-rose-500/70 pl-2.5 text-rose-300">
              <span className="underline decoration-rose-500 decoration-wavy">
                g = 10.0
              </span>{" "}
              <span className="text-[11px] text-rose-400">
                # Error: cannot reassign const &apos;g&apos;
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#070b14] p-3">
            <div className="text-slate-400"># Gaussian error propagation</div>
            <div className="mt-1 text-slate-200">
              R = (U / I) → <span className="text-indigo-300">[Ω]</span>
            </div>
            <div className="mt-2 flex items-center justify-between rounded-lg bg-slate-900/90 px-3 py-2 text-emerald-300">
              <span>R = 47.20 ± 0.38 Ω</span>
              <span className="text-[11px] text-slate-400">rel: 0.81%</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (type === "cells") {
    return (
      <div className="rounded-2xl border border-slate-800 bg-[#0b1120] p-5 shadow-xl">
        <div className="mb-4 flex items-center justify-between">
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-300">
            <Bug className="h-4 w-4" />
            Variables Drawer &amp; Debugger
          </span>
          <span className="rounded bg-indigo-500/15 px-2 py-0.5 font-mono text-[11px] text-indigo-300">
            F10 · F11
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 font-mono text-xs">
          <div className="rounded-xl border border-slate-800 bg-[#070b14] p-3 space-y-2">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">
              exported (3)
            </div>
            <div className="flex justify-between text-slate-200">
              <span className="text-amber-300">ρ₀</span>
              <span className="text-sky-300">1000 kg/m³</span>
            </div>
            <div className="flex justify-between text-slate-200">
              <span className="text-sky-300">ω₀</span>
              <span className="text-emerald-300">2.21 rad/s</span>
            </div>
            <div className="flex justify-between text-slate-200">
              <span className="text-sky-300">T</span>
              <span className="text-emerald-300">2.84 s</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#070b14] p-3 space-y-2">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">
              Step Line 14
            </div>
            <div className="rounded bg-amber-500/15 px-2 py-1 text-amber-200 border-l-2 border-amber-400">
              ▶ v = np.sqrt(2 * g * h)
            </div>
            <div className="text-[11px] text-slate-400">
              local: h = 12.5 m
            </div>
            <div className="text-[11px] text-emerald-300">
              local: v = 15.66 m/s
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-800 bg-[#0b1120] p-5 shadow-xl">
      <div className="mb-4 flex items-center justify-between">
        <span className="inline-flex items-center gap-2 text-xs font-semibold text-sky-300">
          <FileOutput className="h-4 w-4" />
          HTML Export &amp; Cloud Report
        </span>
        <span className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] text-sky-300">
          <Share2 className="h-3 w-3" />
          /r/lab-04
        </span>
      </div>
      <div className="space-y-3 rounded-xl border border-slate-800 bg-[#070b14] p-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
          <span className="text-xs font-semibold text-white">
            Lab 04 — Wahadło matematyczne
          </span>
          <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
            Published
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="text-[10px] text-slate-400">Pinned Plot #1</div>
            <svg viewBox="0 0 120 40" className="mt-1 h-9 w-full" aria-hidden="true">
              <path
                d="M4 20 Q 19 4, 34 20 T 64 20 T 94 20 T 116 20"
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2"
              />
            </svg>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="text-[10px] text-slate-400">Pinned Plot #2</div>
            <svg viewBox="0 0 120 40" className="mt-1 h-9 w-full" aria-hidden="true">
              <path
                d="M4 34 L 30 26 L 60 18 L 90 12 L 116 6"
                fill="none"
                stroke="#f59e0b"
                strokeWidth="2"
              />
            </svg>
          </div>
        </div>
        <div className="text-center font-mono text-[10px] text-slate-500">
          Generated by PhysPy — Python &amp; Physics Laboratory Notebook
        </div>
      </div>
    </div>
  );
}

export function FeaturesSection() {
  const { t } = useI18n();

  return (
    <section id="features" className="py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-indigo-300">
            {t.features.eyebrow}
          </span>
          <h2 className="mt-4 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            {t.features.title}
          </h2>
          <p className="mt-3 text-base text-slate-400">
            {t.features.subtitle}
          </p>
        </div>

        <div className="mt-16 space-y-20">
          {t.features.items.map((item, idx) => {
            const reversed = idx % 2 === 1;
            return (
              <div
                key={item.id}
                className="grid items-center gap-10 lg:grid-cols-2 lg:gap-14"
              >
                <div className={reversed ? "lg:order-2" : ""}>
                  <span className="inline-block rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-xs font-medium text-sky-300">
                    {item.tag}
                  </span>
                  <h3 className="mt-4 text-2xl font-bold tracking-tight text-white sm:text-3xl">
                    {item.title}
                  </h3>
                  <p className="mt-3 text-base leading-relaxed text-slate-400">
                    {item.description}
                  </p>
                  <ul className="mt-6 space-y-2.5">
                    {item.bullets.map((b) => (
                      <li
                        key={b}
                        className="flex items-start gap-2.5 text-sm text-slate-300"
                      >
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                        <span>{b}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className={reversed ? "lg:order-1" : ""}>
                  <FeatureVisual type={item.visualType} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
