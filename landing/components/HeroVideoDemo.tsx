"use client";

import { useRef, useState } from "react";
import { Pause, Play, RotateCcw, Sparkles } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export function HeroVideoDemo() {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(true);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play();
      setPlaying(true);
    } else {
      video.pause();
      setPlaying(false);
    }
  };

  const handleReplay = () => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = 0;
    void video.play();
    setPlaying(true);
  };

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
          <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/20 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
            <Sparkles className="h-3 w-3" />
            Live KaTeX
          </span>
        </div>

        {/* Real App Video */}
        <div className="bg-[#070b14]">
          <video
            ref={videoRef}
            src="/videos/physpy-demo.webm?v=2"
            poster="/images/physpy-ide.png"
            autoPlay
            muted
            loop
            playsInline
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            className="block aspect-[16/10] w-full object-cover"
          />
        </div>

        {/* Video Controls Bar */}
        <div className="border-t border-slate-800 bg-[#0f172a]/90 px-4 py-2.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={togglePlay}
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
                onClick={handleReplay}
                aria-label={t.hero.replay}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.hero.replay}</span>
              </button>
            </div>
            <span className="text-[11px] text-slate-500">
              PhysPy Desktop IDE
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
