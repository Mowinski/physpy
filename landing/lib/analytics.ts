"use client";

export type AnalyticsEventName =
  | "download_click"
  | "pricing_view"
  | "plan_select"
  | "report_referral"
  | "language_switch";

export interface AnalyticsPayload {
  [key: string]: string | number | boolean | undefined;
}

declare global {
  interface Window {
    gtag?: (
      command: "event",
      eventName: string,
      params?: Record<string, unknown>
    ) => void;
    __physpyAnalytics?: Array<{
      event: AnalyticsEventName;
      payload: AnalyticsPayload;
      timestamp: string;
    }>;
  }
}

export function trackEvent(
  event: AnalyticsEventName,
  payload: AnalyticsPayload = {}
): void {
  if (typeof window === "undefined") return;

  const entry = {
    event,
    payload,
    timestamp: new Date().toISOString(),
  };

  window.__physpyAnalytics = window.__physpyAnalytics || [];
  window.__physpyAnalytics.push(entry);

  if (typeof window.gtag === "function") {
    window.gtag("event", event, payload);
  }

  window.dispatchEvent(
    new CustomEvent("physpy:analytics", { detail: entry })
  );
}

export function captureReportReferral(): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const utmSource = params.get("utm_source");
  const utmMedium = params.get("utm_medium");
  const reportId = params.get("report_id") || undefined;

  if (utmSource === "report") {
    trackEvent("report_referral", {
      utm_source: utmSource,
      utm_medium: utmMedium || "footer",
      report_id: reportId,
    });
  }
}
