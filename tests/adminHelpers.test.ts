import { describe, expect, it } from "vitest";
import {
  isAdminClaim,
  matchesUserSearch,
  normalizeAdminUserRecord,
  validateAdminUpdateBody,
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
