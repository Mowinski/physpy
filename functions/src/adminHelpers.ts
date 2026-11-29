export interface AdminUserRecord {
  uid: string;
  email: string | null;
  plan: "free" | "pro";
  maxReports: number;
  reportsCount: number;
  aiDailyLimit: number;
  aiRequestsToday: number;
  aiQuotaDate: string | null;
  aiTokensTotal: number;
  aiModel: string | null;
  disabled: boolean;
  createdAt: number | null;
}

export interface AdminProfileDefaults {
  freeMaxReports: number;
  freeAiDailyLimit: number;
  proAiDailyLimit: number;
}

export interface AdminUpdatePayload {
  plan?: "free" | "pro";
  maxReports?: number;
  aiDailyLimit?: number;
  aiModel?: string | null;
  disabled?: boolean;
}

export function isAdminClaim(decoded: Record<string, unknown> | null | undefined): boolean {
  return Boolean(decoded && decoded.admin === true);
}

export function normalizeAdminUserRecord(
  uid: string,
  data: Record<string, unknown>,
  defaults: AdminProfileDefaults,
  today: string = new Date().toISOString().slice(0, 10),
): AdminUserRecord {
  const plan: "free" | "pro" = data.plan === "pro" ? "pro" : "free";
  const sameDay = data.aiQuotaDate === today;
  const createdAtRaw = data.createdAt as { toMillis?: () => number } | number | undefined;
  const createdAt =
    typeof createdAtRaw === "number"
      ? createdAtRaw
      : createdAtRaw && typeof createdAtRaw.toMillis === "function"
        ? createdAtRaw.toMillis()
        : null;

  return {
    uid,
    email: typeof data.email === "string" && data.email.trim() ? data.email.trim() : null,
    plan,
    maxReports: typeof data.maxReports === "number" ? data.maxReports : defaults.freeMaxReports,
    reportsCount: typeof data.reportsCount === "number" ? data.reportsCount : 0,
    aiDailyLimit:
      typeof data.aiDailyLimit === "number"
        ? data.aiDailyLimit
        : plan === "pro"
          ? defaults.proAiDailyLimit
          : defaults.freeAiDailyLimit,
    aiRequestsToday: sameDay && typeof data.aiRequestsToday === "number" ? data.aiRequestsToday : 0,
    aiQuotaDate: typeof data.aiQuotaDate === "string" ? data.aiQuotaDate : null,
    aiTokensTotal: typeof data.aiTokensTotal === "number" ? data.aiTokensTotal : 0,
    aiModel: typeof data.aiModel === "string" && data.aiModel.trim() ? data.aiModel.trim() : null,
    disabled: data.disabled === true,
    createdAt,
  };
}

export function matchesUserSearch(
  user: Pick<AdminUserRecord, "uid" | "email">,
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (user.uid.toLowerCase().includes(q)) return true;
  if (user.email && user.email.toLowerCase().includes(q)) return true;
  return false;
}

export function validateAdminUpdateBody(
  body: Record<string, unknown>,
):
  | { ok: true; uid: string; updates: AdminUpdatePayload }
  | { ok: false; error: string; message: string } {
  const uid = typeof body.uid === "string" ? body.uid.trim() : "";
  if (!uid || uid.length > 128 || uid.includes("/")) {
    return { ok: false, error: "INVALID_UID", message: "Valid target user uid is required." };
  }

  const updates: AdminUpdatePayload = {};

  if (body.plan !== undefined) {
    if (body.plan !== "free" && body.plan !== "pro") {
      return { ok: false, error: "INVALID_PLAN", message: 'plan must be "free" or "pro".' };
    }
    updates.plan = body.plan;
  }

  if (body.maxReports !== undefined) {
    if (
      typeof body.maxReports !== "number" ||
      !Number.isInteger(body.maxReports) ||
      body.maxReports < 0 ||
      body.maxReports > 100_000
    ) {
      return {
        ok: false,
        error: "INVALID_MAX_REPORTS",
        message: "maxReports must be an integer between 0 and 100000.",
      };
    }
    updates.maxReports = body.maxReports;
  }

  if (body.aiDailyLimit !== undefined) {
    if (
      typeof body.aiDailyLimit !== "number" ||
      !Number.isInteger(body.aiDailyLimit) ||
      body.aiDailyLimit < 0 ||
      body.aiDailyLimit > 1_000_000
    ) {
      return {
        ok: false,
        error: "INVALID_AI_DAILY_LIMIT",
        message: "aiDailyLimit must be an integer between 0 and 1000000.",
      };
    }
    updates.aiDailyLimit = body.aiDailyLimit;
  }

  if (body.aiModel !== undefined) {
    if (body.aiModel === null) {
      updates.aiModel = null;
    } else if (typeof body.aiModel === "string") {
      const trimmed = body.aiModel.trim();
      if (trimmed.length > 120) {
        return {
          ok: false,
          error: "INVALID_AI_MODEL",
          message: "aiModel must be at most 120 characters.",
        };
      }
      updates.aiModel = trimmed.length > 0 ? trimmed : null;
    } else {
      return {
        ok: false,
        error: "INVALID_AI_MODEL",
        message: "aiModel must be a string or null.",
      };
    }
  }

  if (body.disabled !== undefined) {
    if (typeof body.disabled !== "boolean") {
      return { ok: false, error: "INVALID_DISABLED", message: "disabled must be a boolean." };
    }
    updates.disabled = body.disabled;
  }

  if (Object.keys(updates).length === 0) {
    return {
      ok: false,
      error: "NO_UPDATES",
      message: "Provide at least one field to update (plan, maxReports, aiDailyLimit, aiModel, disabled).",
    };
  }

  return { ok: true, uid, updates };
}
