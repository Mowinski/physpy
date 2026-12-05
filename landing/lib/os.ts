"use client";

import { useSyncExternalStore } from "react";

export type OsPlatform = "macos" | "windows" | "linux";

export interface OsInfo {
  id: OsPlatform;
  label: string;
  archHint: string;
  installerExt: string;
}

export const OS_PLATFORMS: Record<OsPlatform, OsInfo> = {
  macos: {
    id: "macos",
    label: "macOS",
    archHint: "Apple Silicon & Intel (.dmg)",
    installerExt: ".dmg",
  },
  windows: {
    id: "windows",
    label: "Windows",
    archHint: "Windows 10 / 11 x64 (.msi / .exe)",
    installerExt: ".msi",
  },
  linux: {
    id: "linux",
    label: "Linux",
    archHint: "AppImage / .deb (x64)",
    installerExt: ".AppImage",
  },
};

export function detectOsPlatform(): OsPlatform {
  if (typeof window === "undefined") return "macos";
  const nav = window.navigator;
  const platform = (
    (nav as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ||
    nav.platform ||
    nav.userAgent ||
    ""
  ).toLowerCase();

  if (platform.includes("win")) return "windows";
  if (platform.includes("linux") && !platform.includes("android")) return "linux";
  return "macos";
}

const emptySubscribe = () => () => {};

export function useDetectedOs() {
  const os = useSyncExternalStore(
    emptySubscribe,
    detectOsPlatform,
    (): OsPlatform => "macos"
  );
  const detected = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  return { os, detected };
}
