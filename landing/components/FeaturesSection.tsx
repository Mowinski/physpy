"use client";

import Image from "next/image";
import { Check } from "lucide-react";
import { useI18n } from "@/lib/i18n";

const FEATURE_SCREENSHOTS: Record<
  string,
  { src: string; alt: string; title: string }
> = {
  ide: {
    src: "/images/physpy-ide.png",
    alt: "PhysPy Desktop IDE — KaTeX & CodeMirror",
    title: "PhysPy Desktop IDE",
  },
  units: {
    src: "/images/feature-units.png",
    alt: "PhysPy — Live KaTeX, pint units & const",
    title: "demo.ppy — Units & KaTeX",
  },
  cells: {
    src: "/images/feature-cells.png",
    alt: "PhysPy — # %% cells and Variables Drawer",
    title: "Variables Drawer & # %% Cells",
  },
  export: {
    src: "/images/feature-export.png",
    alt: "PhysPy — Inline matplotlib plots & export",
    title: "Inline Plots & Reports",
  },
};

function FeatureVisual({ type }: { type: string }) {
  const shot = FEATURE_SCREENSHOTS[type] ?? FEATURE_SCREENSHOTS.ide;

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0b1120] shadow-2xl shadow-black/50">
      <div className="flex items-center gap-2 border-b border-slate-800 bg-[#0f172a] px-4 py-2">
        <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
        <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
        <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
        <span className="ml-2 font-mono text-[11px] text-slate-400">
          {shot.title}
        </span>
      </div>
      <Image
        src={shot.src}
        alt={shot.alt}
        width={1200}
        height={720}
        className="h-auto w-full object-cover"
      />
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
