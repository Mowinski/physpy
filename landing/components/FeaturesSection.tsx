"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { Check, ChevronLeft, ChevronRight, X, ZoomIn } from "lucide-react";
import { useI18n } from "@/lib/i18n";

const FEATURE_SCREENSHOTS: Record<
  string,
  { src: string; alt: string; title: string }
> = {
  ide: {
    src: "/images/feature-ide.png",
    alt: "PhysPy Desktop IDE — KaTeX, Outline & Generated Python",
    title: "PhysPy Desktop IDE",
  },
  units: {
    src: "/images/feature-units.png",
    alt: "PhysPy — Live KaTeX, pint units & const",
    title: "demo.ppy — Units & KaTeX",
  },
  symbolic: {
    src: "/images/feature-symbolic.png",
    alt: "PhysPy — Symbolic math with SymPy & LaTeX",
    title: "symbolic_math.ppy — SymPy + LaTeX",
  },
  cells: {
    src: "/images/feature-cells.png",
    alt: "PhysPy — Isolated cells and Variables Drawer",
    title: "Variables Drawer & Isolated Cells",
  },
  descriptions: {
    src: "/images/feature-descriptions.png",
    alt: "PhysPy — Variable & object descriptions",
    title: "Variables Drawer — Descriptions",
  },
  export: {
    src: "/images/feature-export.png",
    alt: "PhysPy — Inline matplotlib plots & export",
    title: "Inline Plots & LaTeX",
  },
  report: {
    src: "/images/feature-report.png",
    alt: "PhysPy — Published HTML report preview",
    title: "physpy-307b4.web.app/r/demo-report",
  },
};

const SHOT_ORDER = [
  "ide",
  "units",
  "symbolic",
  "cells",
  "descriptions",
  "export",
  "report",
] as const;

function FeatureVisual({
  type,
  onOpen,
}: {
  type: string;
  onOpen: (type: string) => void;
}) {
  const shot = FEATURE_SCREENSHOTS[type] ?? FEATURE_SCREENSHOTS.ide;

  return (
    <button
      type="button"
      onClick={() => onOpen(type)}
      aria-label={`Zoom ${shot.title}`}
      className="group relative block w-full overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0b1120] text-left shadow-2xl shadow-black/50 transition hover:border-sky-400/60 focus:outline-none focus:ring-2 focus:ring-sky-400"
    >
      <div className="flex items-center justify-between border-b border-slate-800 bg-[#0f172a] px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
          <span className="ml-2 font-mono text-[11px] text-slate-400">
            {shot.title}
          </span>
        </div>
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-800/90 px-2 py-0.5 text-[11px] text-slate-300 opacity-75 transition group-hover:bg-sky-400 group-hover:text-slate-950 group-hover:opacity-100">
          <ZoomIn className="h-3 w-3" />
        </span>
      </div>
      <div className="relative overflow-hidden">
        <Image
          src={shot.src}
          alt={shot.alt}
          width={1200}
          height={720}
          className="aspect-[16/10] w-full object-cover object-top transition duration-300 group-hover:scale-[1.015]"
        />
      </div>
    </button>
  );
}

export function FeaturesSection() {
  const { t, locale } = useI18n();
  const [lightboxType, setLightboxType] = useState<string | null>(null);

  useEffect(() => {
    if (!lightboxType) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightboxType(null);
      } else if (e.key === "ArrowRight") {
        const idx = SHOT_ORDER.indexOf(
          lightboxType as (typeof SHOT_ORDER)[number]
        );
        if (idx !== -1) {
          setLightboxType(SHOT_ORDER[(idx + 1) % SHOT_ORDER.length]);
        }
      } else if (e.key === "ArrowLeft") {
        const idx = SHOT_ORDER.indexOf(
          lightboxType as (typeof SHOT_ORDER)[number]
        );
        if (idx !== -1) {
          setLightboxType(
            SHOT_ORDER[(idx - 1 + SHOT_ORDER.length) % SHOT_ORDER.length]
          );
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxType]);

  const activeShot = lightboxType
    ? FEATURE_SCREENSHOTS[lightboxType] ?? FEATURE_SCREENSHOTS.ide
    : null;

  const stepShot = (dir: 1 | -1) => {
    if (!lightboxType) return;
    const idx = SHOT_ORDER.indexOf(
      lightboxType as (typeof SHOT_ORDER)[number]
    );
    if (idx === -1) return;
    setLightboxType(
      SHOT_ORDER[(idx + dir + SHOT_ORDER.length) % SHOT_ORDER.length]
    );
  };

  return (
    <section id="features" className="py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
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
                  <FeatureVisual
                    type={item.visualType}
                    onOpen={(visualType) => setLightboxType(visualType)}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Lightbox Modal */}
      {activeShot && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxType(null)}
        >
          <div
            className="relative max-h-[92vh] w-full max-w-6xl overflow-hidden rounded-2xl border border-slate-700 bg-[#0b1120] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 bg-[#0f172a] px-4 py-3">
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-xs font-semibold text-slate-200 sm:text-sm">
                  {activeShot.title}
                </span>
                <span className="hidden text-xs text-slate-500 sm:inline">
                  — {locale === "pl" ? "Esc aby zamknąć, ←/→ aby przełączać" : "Esc to close, ←/→ to switch"}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => stepShot(-1)}
                  aria-label="Previous screenshot"
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 transition hover:bg-slate-800 hover:text-white"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => stepShot(1)}
                  aria-label="Next screenshot"
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 transition hover:bg-slate-800 hover:text-white"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxType(null)}
                  aria-label="Close"
                  className="ml-1 rounded-lg border border-slate-700 p-1.5 text-slate-300 transition hover:bg-rose-500/20 hover:text-rose-200"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="max-h-[82vh] overflow-auto bg-[#070b14] p-2 sm:p-4">
              <Image
                src={activeShot.src}
                alt={activeShot.alt}
                width={1600}
                height={960}
                className="mx-auto h-auto max-h-[78vh] w-auto rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
