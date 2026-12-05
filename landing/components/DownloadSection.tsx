"use client";

import { useState } from "react";
import { Download, Laptop, Monitor, Terminal } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { OS_PLATFORMS, OsPlatform, useDetectedOs } from "@/lib/os";
import { trackEvent } from "@/lib/analytics";

function OsIcon({ os, className }: { os: OsPlatform; className?: string }) {
  if (os === "macos") return <Laptop className={className} />;
  if (os === "windows") return <Monitor className={className} />;
  return <Terminal className={className} />;
}

export function DownloadSection() {
  const { t } = useI18n();
  const { os: detectedOs, detected } = useDetectedOs();
  const [clickedOs, setClickedOs] = useState<OsPlatform | null>(null);

  const handleDownloadClick = (platform: OsPlatform) => {
    setClickedOs(platform);
    trackEvent("download_click", {
      os: platform,
      detected_os: detectedOs,
      source: "download_section",
    });
  };

  const platforms: OsPlatform[] = ["macos", "windows", "linux"];

  return (
    <section
      id="download"
      className="border-t border-slate-800/70 bg-[#080d18] py-20 sm:py-24"
    >
      <div className="mx-auto max-w-5xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-emerald-300">
            {t.downloadSection.eyebrow}
          </span>
          <h2 className="mt-4 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            {t.downloadSection.title}
          </h2>
          <p className="mt-3 text-base text-slate-400">
            {t.downloadSection.subtitle}
          </p>
        </div>

        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {platforms.map((platformId) => {
            const info = OS_PLATFORMS[platformId];
            const isDetected = detected && detectedOs === platformId;

            return (
              <div
                key={platformId}
                className={`relative flex flex-col justify-between rounded-2xl border p-6 transition ${
                  isDetected
                    ? "border-sky-400/70 bg-slate-900/90 shadow-lg shadow-sky-500/10"
                    : "border-slate-800 bg-[#0b1120] hover:border-slate-700"
                }`}
              >
                {isDetected && (
                  <span className="absolute -top-3 left-5 rounded-full bg-sky-400 px-2.5 py-0.5 text-[11px] font-bold text-slate-950">
                    {t.downloadSection.detectedBadge}
                  </span>
                )}

                <div>
                  <div className="flex items-center gap-3">
                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                        isDetected
                          ? "bg-sky-400/15 text-sky-300"
                          : "bg-slate-800 text-slate-300"
                      }`}
                    >
                      <OsIcon os={platformId} className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-white">
                        {info.label}
                      </h3>
                      <p className="text-xs text-slate-400">{info.archHint}</p>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleDownloadClick(platformId)}
                  className={`mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                    isDetected
                      ? "bg-sky-400 text-slate-950 hover:bg-sky-300"
                      : "border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-800 hover:text-white"
                  }`}
                >
                  <Download className="h-4 w-4" />
                  <span>
                    {t.downloadSection.buttonPrefix} {info.label}
                  </span>
                </button>
              </div>
            );
          })}
        </div>

        {clickedOs && (
          <div className="mx-auto mt-6 max-w-xl rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-center text-sm text-sky-200">
            {t.downloadSection.comingSoonToast}{" "}
            <strong className="font-semibold text-white">
              {OS_PLATFORMS[clickedOs].label} ({OS_PLATFORMS[clickedOs].installerExt})
            </strong>
          </div>
        )}

        <p className="mt-6 text-center text-xs text-slate-500">
          {t.downloadSection.zeroConfigNote}
        </p>
      </div>
    </section>
  );
}
