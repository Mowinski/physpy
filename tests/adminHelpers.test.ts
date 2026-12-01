import { describe, expect, it } from "vitest";
import {
  classifyModelTier,
  estimateAiCostUsd,
  isAdminClaim,
  matchesUserSearch,
  normalizeAdminUserRecord,
  normalizeAiAggregateDoc,
  validateAdminUidBody,
  validateAdminUpdateBody,
  validateRemoteConfigUpdateBody,
} from "../functions/src/adminHelpers";

const DEFAULTS = {
  freeMaxReports: 10,
  freeAiDailyLimit: 30,
  proAiDailyLimit: 500,
};

describe("isAdminClaim", () => {
  it("returns true only when admin claim is strictly true", () => {
    expect(isAdminClaim({ admin: true })).toBe(true);
    expect(isAdminClaim({ admin: false })).toBe(false);
    expect(isAdminClaim({ admin: "true" })).toBe(false);
    expect(isAdminClaim({})).toBe(false);
    expect(isAdminClaim(null)).toBe(false);
    expect(isAdminClaim(undefined)).toBe(false);
  });
});

describe("normalizeAdminUserRecord", () => {
  it("applies defaults and resets aiRequestsToday when quota date is stale", () => {
    const rec = normalizeAdminUserRecord(
      "uid-1",
      {
        email: "user@example.com",
        plan: "free",
        aiRequestsToday: 12,
        aiQuotaDate: "2026-01-01",
      },
      DEFAULTS,
      "2026-11-29",
    );

    expect(rec).toEqual({
      uid: "uid-1",
      email: "user@example.com",
      plan: "free",
      maxReports: 10,
      reportsCount: 0,
      aiDailyLimit: 30,
      aiRequestsToday: 0,
      aiQuotaDate: "2026-01-01",
      aiTokensTotal: 0,
      aiModel: null,
      disabled: false,
      createdAt: null,
    });
  });

  it("preserves pro plan, custom aiModel, same-day AI count, and disabled flag", () => {
    const rec = normalizeAdminUserRecord(
      "uid-2",
      {
        email: "pro@example.com",
        plan: "pro",
        maxReports: 100,
        reportsCount: 7,
        aiDailyLimit: 800,
        aiRequestsToday: 42,
        aiQuotaDate: "2026-11-29",
        aiTokensTotal: 12345,
        aiModel: "gemini-2.5-pro",
        disabled: true,
        createdAt: { toMillis: () => 1700000000000 },
      },
      DEFAULTS,
      "2026-11-29",
    );

    expect(rec).toEqual({
      uid: "uid-2",
      email: "pro@example.com",
      plan: "pro",
      maxReports: 100,
      reportsCount: 7,
      aiDailyLimit: 800,
      aiRequestsToday: 42,
      aiQuotaDate: "2026-11-29",
      aiTokensTotal: 12345,
      aiModel: "gemini-2.5-pro",
      disabled: true,
      createdAt: 1700000000000,
    });
  });
});

describe("matchesUserSearch", () => {
  const user = { uid: "abcXYZ123", email: "Jan.Kowalski@Uczelnia.pl" };

  it("matches case-insensitively by email or uid", () => {
    expect(matchesUserSearch(user, "")).toBe(true);
    expect(matchesUserSearch(user, "kowalski")).toBe(true);
    expect(matchesUserSearch(user, "xyz123")).toBe(true);
    expect(matchesUserSearch(user, "other@example.com")).toBe(false);
  });
});

describe("validateAdminUpdateBody", () => {
  it("accepts valid partial and full updates", () => {
    const res = validateAdminUpdateBody({
      uid: "uid-1",
      plan: "pro",
      maxReports: 50,
      aiDailyLimit: 500,
      aiModel: "  gemini-2.5-pro ",
      disabled: true,
    });
    expect(res).toEqual({
      ok: true,
      uid: "uid-1",
      updates: {
        plan: "pro",
        maxReports: 50,
        aiDailyLimit: 500,
        aiModel: "gemini-2.5-pro",
        disabled: true,
      },
    });
  });

  it("normalizes blank aiModel to null", () => {
    const res = validateAdminUpdateBody({ uid: "uid-1", aiModel: "   " });
    expect(res).toEqual({
      ok: true,
      uid: "uid-1",
      updates: { aiModel: null },
    });
  });

  it("rejects missing uid, invalid fields, and empty updates", () => {
    expect(validateAdminUpdateBody({}).ok).toBe(false);
    expect(validateAdminUpdateBody({ uid: "a/b", plan: "pro" }).ok).toBe(false);
    expect(validateAdminUpdateBody({ uid: "uid-1" }).ok).toBe(false);
    expect(validateAdminUpdateBody({ uid: "uid-1", plan: "enterprise" }).ok).toBe(false);
    expect(validateAdminUpdateBody({ uid: "uid-1", maxReports: -1 }).ok).toBe(false);
    expect(validateAdminUpdateBody({ uid: "uid-1", aiDailyLimit: 1.5 }).ok).toBe(false);
    expect(validateAdminUpdateBody({ uid: "uid-1", disabled: "yes" }).ok).toBe(false);
  });
});

describe("classifyModelTier & estimateAiCostUsd", () => {
  it("classifies flash and pro models correctly", () => {
    expect(classifyModelTier("gemini-2.5-flash")).toBe("flash");
    expect(classifyModelTier("GEMINI-2.0-FLASH-LITE")).toBe("flash");
    expect(classifyModelTier("gemini-3.1-pro-preview")).toBe("pro");
    expect(classifyModelTier(null)).toBe("pro");
  });

  it("estimates cost from input/output tokens and falls back to blended rate", () => {
    // 1M input flash ($0.15) + 1M output flash ($0.60) = $0.75
    expect(estimateAiCostUsd("flash", 1_000_000, 1_000_000)).toBe(0.75);
    // 1M input pro ($1.25) + 1M output pro ($10.00) = $11.25
    expect(estimateAiCostUsd("pro", 1_000_000, 1_000_000)).toBe(11.25);
    // Fallback to blended rate when input/output are 0
    expect(estimateAiCostUsd("flash", 0, 0, 1_000_000)).toBe(0.285);
    expect(estimateAiCostUsd("pro", 0, 0, 1_000_000)).toBe(3.875);
  });
});

describe("normalizeAiAggregateDoc", () => {
  it("normalizes missing and populated operation/tier buckets with estimated cost", () => {
    const doc = normalizeAiAggregateDoc("2026-11-29", {
      requests: 15,
      inputTokens: 200_000,
      outputTokens: 50_000,
      totalTokens: 250_000,
      byOp: {
        assist: { requests: 10, inputTokens: 100_000, outputTokens: 20_000, totalTokens: 120_000 },
        chat: { requests: 5, inputTokens: 100_000, outputTokens: 30_000, totalTokens: 130_000 },
      },
      byTier: {
        flash: { requests: 10, inputTokens: 100_000, outputTokens: 20_000, totalTokens: 120_000 },
        pro: { requests: 5, inputTokens: 100_000, outputTokens: 30_000, totalTokens: 130_000 },
      },
    });

    expect(doc.id).toBe("2026-11-29");
    expect(doc.requests).toBe(15);
    expect(doc.byOp.assist.requests).toBe(10);
    expect(doc.byOp.voice.requests).toBe(0);
    // flash: 0.1*0.15 + 0.02*0.6 = 0.015 + 0.012 = 0.027
    expect(doc.byTier.flash.estimatedCostUsd).toBe(0.027);
    // pro: 0.1*1.25 + 0.03*10 = 0.125 + 0.3 = 0.425
    expect(doc.byTier.pro.estimatedCostUsd).toBe(0.425);
    expect(doc.estimatedCostUsd).toBe(0.452);
  });
});

describe("validateAdminUidBody & validateRemoteConfigUpdateBody", () => {
  it("validates uid body", () => {
    expect(validateAdminUidBody({ uid: " user-1 " })).toEqual({ ok: true, uid: "user-1" });
    expect(validateAdminUidBody({ uid: "" }).ok).toBe(false);
    expect(validateAdminUidBody({ uid: "bad/uid" }).ok).toBe(false);
  });

  it("handles killSwitch and validates Remote Config updates", () => {
    expect(validateRemoteConfigUpdateBody({ killSwitch: true }, "gemini-2.5-flash")).toEqual({
      ok: true,
      killSwitch: true,
      updates: {
        ai_model_free: "gemini-2.5-flash",
        ai_model_pro: "gemini-2.5-flash",
      },
    });

    expect(
      validateRemoteConfigUpdateBody({
        ai_model_free: " gemini-2.5-flash ",
        ai_model_pro: "gemini-2.5-pro",
        ai_daily_limit_free: 40,
        ai_daily_limit_pro: 600,
        max_reports_free: 15,
      }),
    ).toEqual({
      ok: true,
      killSwitch: false,
      updates: {
        ai_model_free: "gemini-2.5-flash",
        ai_model_pro: "gemini-2.5-pro",
        ai_daily_limit_free: 40,
        ai_daily_limit_pro: 600,
        max_reports_free: 15,
      },
    });

    expect(validateRemoteConfigUpdateBody({}).ok).toBe(false);
    expect(validateRemoteConfigUpdateBody({ ai_model_free: "" }).ok).toBe(false);
    expect(validateRemoteConfigUpdateBody({ ai_daily_limit_free: -5 }).ok).toBe(false);
  });
});
