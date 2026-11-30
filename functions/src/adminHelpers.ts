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

export type AiOperation = "assist" | "chat" | "voice";
export type AiModelTier = "flash" | "pro";

export interface AiUsageBucket {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface AiAggregateDoc {
  id: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  byOp: Record<AiOperation, AiUsageBucket>;
  byTier: Record<AiModelTier, AiUsageBucket>;
}

export interface RemoteConfigUpdatePayload {
  ai_model_free?: string;
  ai_model_pro?: string;
  ai_daily_limit_free?: number;
  ai_daily_limit_pro?: number;
  max_reports_free?: number;
}

// Approximate Gemini API pricing in USD per 1M tokens.
export const GEMINI_PRICING_USD_PER_1M: Record<
  AiModelTier,
  { input: number; output: number; blended: number }
> = {
  flash: { input: 0.15, output: 0.6, blended: 0.285 },
  pro: { input: 1.25, output: 10.0, blended: 3.875 },
};

export function classifyModelTier(modelName: string | null | undefined): AiModelTier {
  if (typeof modelName === "string" && modelName.toLowerCase().includes("flash")) {
    return "flash";
  }
  return "pro";
}

export function estimateAiCostUsd(
  tier: AiModelTier,
  inputTokens: number,
  outputTokens: number,
  fallbackTotalTokens = 0,
): number {
  const rates = GEMINI_PRICING_USD_PER_1M[tier];
  const safeIn = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0);
  const safeOut = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0);
  if (safeIn > 0 || safeOut > 0) {
    const cost = (safeIn / 1_000_000) * rates.input + (safeOut / 1_000_000) * rates.output;
    return Math.round(cost * 1_000_000) / 1_000_000;
  }
  const safeTotal = Math.max(0, Number.isFinite(fallbackTotalTokens) ? fallbackTotalTokens : 0);
  const cost = (safeTotal / 1_000_000) * rates.blended;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

function emptyBucket(): AiUsageBucket {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };
}

function toSafeInt(val: unknown): number {
  return typeof val === "number" && Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
}

function normalizeBucket(raw: unknown, tierForCost: AiModelTier | null): AiUsageBucket {
  if (!raw || typeof raw !== "object") {
    return emptyBucket();
  }
  const obj = raw as Record<string, unknown>;
  const requests = toSafeInt(obj.requests);
  const inputTokens = toSafeInt(obj.inputTokens);
  const outputTokens = toSafeInt(obj.outputTokens);
  const totalTokens = toSafeInt(obj.totalTokens);
  const estimatedCostUsd = tierForCost
    ? estimateAiCostUsd(tierForCost, inputTokens, outputTokens, totalTokens)
    : 0;
  return { requests, inputTokens, outputTokens, totalTokens, estimatedCostUsd };
}

export function normalizeAiAggregateDoc(
  id: string,
  data: Record<string, unknown>,
): AiAggregateDoc {
  const byOpRaw = (data.byOp && typeof data.byOp === "object" ? data.byOp : {}) as Record<
    string,
    unknown
  >;
  const byTierRaw = (data.byTier && typeof data.byTier === "object" ? data.byTier : {}) as Record<
    string,
    unknown
  >;

  const flashBucket = normalizeBucket(byTierRaw.flash, "flash");
  const proBucket = normalizeBucket(byTierRaw.pro, "pro");

  const assistBucket = normalizeBucket(byOpRaw.assist, null);
  const chatBucket = normalizeBucket(byOpRaw.chat, null);
  const voiceBucket = normalizeBucket(byOpRaw.voice, null);

  const requests = toSafeInt(data.requests);
  const inputTokens = toSafeInt(data.inputTokens);
  const outputTokens = toSafeInt(data.outputTokens);
  const totalTokens = toSafeInt(data.totalTokens);
  const estimatedCostUsd =
    Math.round((flashBucket.estimatedCostUsd + proBucket.estimatedCostUsd) * 1_000_000) / 1_000_000;

  return {
    id,
    requests,
    inputTokens,
    outputTokens,
    totalTokens,
    estimatedCostUsd,
    byOp: {
      assist: assistBucket,
      chat: chatBucket,
      voice: voiceBucket,
    },
    byTier: {
      flash: flashBucket,
      pro: proBucket,
    },
  };
}

export function validateAdminUidBody(
  body: Record<string, unknown>,
): { ok: true; uid: string } | { ok: false; error: string; message: string } {
  const uid = typeof body.uid === "string" ? body.uid.trim() : "";
  if (!uid || uid.length > 128 || uid.includes("/")) {
    return { ok: false, error: "INVALID_UID", message: "Valid target user uid is required." };
  }
  return { ok: true, uid };
}

export function validateRemoteConfigUpdateBody(
  body: Record<string, unknown>,
  flashModel = "gemini-2.5-flash",
):
  | { ok: true; killSwitch: boolean; updates: RemoteConfigUpdatePayload }
  | { ok: false; error: string; message: string } {
  if (body.killSwitch === true) {
    return {
      ok: true,
      killSwitch: true,
      updates: {
        ai_model_free: flashModel,
        ai_model_pro: flashModel,
      },
    };
  }

  const updates: RemoteConfigUpdatePayload = {};

  for (const key of ["ai_model_free", "ai_model_pro"] as const) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== "string") {
        return { ok: false, error: "INVALID_MODEL", message: `${key} must be a non-empty string.` };
      }
      const trimmed = (body[key] as string).trim();
      if (!trimmed || trimmed.length > 120) {
        return {
          ok: false,
          error: "INVALID_MODEL",
          message: `${key} must be between 1 and 120 characters.`,
        };
      }
      updates[key] = trimmed;
    }
  }

  const limitBounds: Record<
    "ai_daily_limit_free" | "ai_daily_limit_pro" | "max_reports_free",
    number
  > = {
    ai_daily_limit_free: 1_000_000,
    ai_daily_limit_pro: 1_000_000,
    max_reports_free: 100_000,
  };

  for (const key of ["ai_daily_limit_free", "ai_daily_limit_pro", "max_reports_free"] as const) {
    if (body[key] !== undefined) {
      const val = body[key];
      const maxVal = limitBounds[key];
      if (typeof val !== "number" || !Number.isInteger(val) || val < 0 || val > maxVal) {
        return {
          ok: false,
          error: "INVALID_LIMIT",
          message: `${key} must be an integer between 0 and ${maxVal}.`,
        };
      }
      updates[key] = val;
    }
  }

  if (Object.keys(updates).length === 0) {
    return {
      ok: false,
      error: "NO_UPDATES",
      message: "Provide at least one Remote Config parameter to update or set killSwitch: true.",
    };
  }

  return { ok: true, killSwitch: false, updates };
}
