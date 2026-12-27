import { randomBytes } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { FieldPath, FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";
import { getRemoteConfig } from "firebase-admin/remote-config";
import { getStorage } from "firebase-admin/storage";
import { onRequest, type Request } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import type { Response } from "express";
import {
  type AiOperation,
  classifyModelTier,
  estimateAiCostUsd,
  isAdminClaim,
  matchesUserSearch,
  normalizeAdminUserRecord,
  normalizeAiAggregateDoc,
  validateAdminUidBody,
  validateAdminUpdateBody,
  validateRemoteConfigUpdateBody,
} from "./adminHelpers.js";
import { sanitizeAiChatMarkdown, sanitizePhyspySubscripts } from "./physpySanitize.js";

initializeApp();

const geminiApiKeySecret = defineSecret("GEMINI_API_KEY");
const REGION = "us-central1";
const HOSTING_ORIGIN = "https://physpy-307b4.web.app";
const MAX_REPORT_BYTES = 10 * 1024 * 1024; // 10 MB
const DEFAULT_FREE_MAX_REPORTS = 10;
const DEFAULT_FREE_AI_DAILY_LIMIT = 30;
const DEFAULT_PRO_AI_DAILY_LIMIT = 500;
const MAX_AI_INPUT_CHARS = 60_000;
const DEFAULT_CLOUD_AI_MODEL_FREE = "gemini-2.5-flash";
const DEFAULT_CLOUD_AI_MODEL_PRO = "gemini-3.1-pro-preview";
const REMOTE_CONFIG_CACHE_TTL_MS = 60_000;

interface CloudRemoteConfigValues {
  freeModel: string;
  proModel: string;
  freeAiDailyLimit: number;
  proAiDailyLimit: number;
  freeMaxReports: number;
}

let cachedRemoteConfig: (CloudRemoteConfigValues & { fetchedAt: number }) | null = null;

function parseRemoteInt(paramValue: unknown, fallback: number): number {
  if (
    paramValue &&
    typeof paramValue === "object" &&
    "value" in paramValue &&
    typeof (paramValue as { value?: unknown }).value === "string"
  ) {
    const parsed = Number.parseInt((paramValue as { value: string }).value.trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return fallback;
}

async function getCloudRemoteConfig(): Promise<CloudRemoteConfigValues> {
  const now = Date.now();
  if (cachedRemoteConfig && now - cachedRemoteConfig.fetchedAt < REMOTE_CONFIG_CACHE_TTL_MS) {
    return {
      freeModel: cachedRemoteConfig.freeModel,
      proModel: cachedRemoteConfig.proModel,
      freeAiDailyLimit: cachedRemoteConfig.freeAiDailyLimit,
      proAiDailyLimit: cachedRemoteConfig.proAiDailyLimit,
      freeMaxReports: cachedRemoteConfig.freeMaxReports,
    };
  }

  let freeModel = DEFAULT_CLOUD_AI_MODEL_FREE;
  let proModel = DEFAULT_CLOUD_AI_MODEL_PRO;
  let freeAiDailyLimit = DEFAULT_FREE_AI_DAILY_LIMIT;
  let proAiDailyLimit = DEFAULT_PRO_AI_DAILY_LIMIT;
  let freeMaxReports = DEFAULT_FREE_MAX_REPORTS;

  try {
    const template = await getRemoteConfig().getTemplate();
    const params = template.parameters ?? {};
    const freeVal = params.ai_model_free?.defaultValue;
    const proVal = params.ai_model_pro?.defaultValue;

    if (freeVal && "value" in freeVal && typeof freeVal.value === "string" && freeVal.value.trim()) {
      freeModel = freeVal.value.trim();
    }
    if (proVal && "value" in proVal && typeof proVal.value === "string" && proVal.value.trim()) {
      proModel = proVal.value.trim();
    }
    freeAiDailyLimit = parseRemoteInt(
      params.ai_daily_limit_free?.defaultValue,
      DEFAULT_FREE_AI_DAILY_LIMIT,
    );
    proAiDailyLimit = parseRemoteInt(
      params.ai_daily_limit_pro?.defaultValue,
      DEFAULT_PRO_AI_DAILY_LIMIT,
    );
    freeMaxReports = parseRemoteInt(
      params.max_reports_free?.defaultValue,
      DEFAULT_FREE_MAX_REPORTS,
    );
  } catch {
    // Fall back to defaults if Remote Config hasn't been initialized yet
  }

  cachedRemoteConfig = {
    freeModel,
    proModel,
    freeAiDailyLimit,
    proAiDailyLimit,
    freeMaxReports,
    fetchedAt: now,
  };
  return { freeModel, proModel, freeAiDailyLimit, proAiDailyLimit, freeMaxReports };
}

async function getCloudAiModelsFromRemoteConfig(): Promise<{ free: string; pro: string }> {
  const cfg = await getCloudRemoteConfig();
  return { free: cfg.freeModel, pro: cfg.proModel };
}

interface UserProfile {
  plan: "free" | "pro";
  maxReports: number;
  reportsCount: number;
  email?: string;
  aiModel?: string;
  aiDailyLimit?: number;
  aiRequestsToday?: number;
  aiQuotaDate?: string;
  aiTokensTotal?: number;
  disabled?: boolean;
}

interface ReportDoc {
  reportId: string;
  ownerId: string;
  title: string;
  notebookName: string;
  sizeBytes: number;
  storagePath: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  views: number;
}

function generateReportId(): string {
  return randomBytes(8).toString("base64url").slice(0, 10);
}

function setCorsHeaders(res: Response): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "3600");
}

async function verifyRequestAuth(req: Request): Promise<DecodedIdToken | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) return null;
  try {
    return await getAuth().verifyIdToken(token);
  } catch {
    return null;
  }
}

async function verifyAdminRequest(req: Request, res: Response): Promise<DecodedIdToken | null> {
  const decoded = await verifyRequestAuth(req);
  if (!decoded) {
    res.status(401).json({ error: "UNAUTHORIZED", message: "Valid Firebase ID token required." });
    return null;
  }
  if (!isAdminClaim(decoded)) {
    res.status(403).json({ error: "FORBIDDEN", message: "Admin privileges required." });
    return null;
  }
  return decoded;
}

async function ensureUserProfile(uid: string, email?: string): Promise<UserProfile> {
  const db = getFirestore();
  const userRef = db.collection("users").doc(uid);
  const [snap, remoteCfg] = await Promise.all([userRef.get(), getCloudRemoteConfig()]);
  if (snap.exists) {
    const data = snap.data() as Partial<UserProfile>;
    const plan = data.plan === "pro" ? "pro" : "free";
    const today = new Date().toISOString().slice(0, 10);
    const sameDay = data.aiQuotaDate === today;
    return {
      plan,
      maxReports: typeof data.maxReports === "number" ? data.maxReports : remoteCfg.freeMaxReports,
      reportsCount: typeof data.reportsCount === "number" ? data.reportsCount : 0,
      email: data.email ?? email,
      aiModel: typeof data.aiModel === "string" && data.aiModel.trim() ? data.aiModel.trim() : undefined,
      aiDailyLimit:
        typeof data.aiDailyLimit === "number"
          ? data.aiDailyLimit
          : plan === "pro"
            ? remoteCfg.proAiDailyLimit
            : remoteCfg.freeAiDailyLimit,
      aiRequestsToday: sameDay && typeof data.aiRequestsToday === "number" ? data.aiRequestsToday : 0,
      aiQuotaDate: today,
      aiTokensTotal: typeof data.aiTokensTotal === "number" ? data.aiTokensTotal : 0,
      disabled: data.disabled === true,
    };
  }

  const today = new Date().toISOString().slice(0, 10);
  const profile: UserProfile = {
    plan: "free",
    maxReports: remoteCfg.freeMaxReports,
    reportsCount: 0,
    aiDailyLimit: remoteCfg.freeAiDailyLimit,
    aiRequestsToday: 0,
    aiQuotaDate: today,
    aiTokensTotal: 0,
    ...(email ? { email } : {}),
  };
  await userRef.set({
    ...profile,
    createdAt: FieldValue.serverTimestamp(),
  });
  return profile;
}

function rejectIfDisabled(profile: UserProfile, res: Response): boolean {
  if (profile.disabled) {
    res.status(403).json({
      error: "ACCOUNT_DISABLED",
      message: "Your account has been disabled by an administrator.",
    });
    return true;
  }
  return false;
}

/**
 * Publishes or updates a static HTML report in Cloud Storage and records metadata in Firestore.
 * POST /publishReport
 * Headers: Authorization: Bearer <Firebase ID Token>
 * Body: { html: string, title?: string, notebookName?: string, reportId?: string }
 */
export const publishReport = onRequest(
  { region: REGION, invoker: "public", maxInstances: 20, memory: "512MiB" },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const decoded = await verifyRequestAuth(req);
    if (!decoded) {
      res.status(401).json({ error: "UNAUTHORIZED", message: "Valid Firebase ID token required." });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const html = typeof body.html === "string" ? body.html : "";
    if (!html.trim()) {
      res.status(400).json({ error: "INVALID_HTML", message: "Non-empty html string is required." });
      return;
    }

    const htmlBuffer = Buffer.from(html, "utf8");
    if (htmlBuffer.byteLength > MAX_REPORT_BYTES) {
      res.status(413).json({
        error: "PAYLOAD_TOO_LARGE",
        message: `Report exceeds maximum size of ${MAX_REPORT_BYTES} bytes.`,
      });
      return;
    }

    const rawTitle = typeof body.title === "string" ? body.title.trim() : "";
    const rawNotebook = typeof body.notebookName === "string" ? body.notebookName.trim() : "";
    const title = (rawTitle || rawNotebook || "PhysPy Report").slice(0, 200);
    const notebookName = (rawNotebook || "notebook.ppy").slice(0, 200);
    const requestedReportId =
      typeof body.reportId === "string" && /^[A-Za-z0-9_-]{6,32}$/.test(body.reportId)
        ? body.reportId
        : null;

    const db = getFirestore();
    const uid = decoded.uid;
    const profile = await ensureUserProfile(uid, decoded.email);
    if (rejectIfDisabled(profile, res)) return;

    let reportId = requestedReportId;
    let isUpdate = false;

    if (reportId) {
      const existingSnap = await db.collection("reports").doc(reportId).get();
      if (!existingSnap.exists) {
        res.status(404).json({ error: "REPORT_NOT_FOUND", message: "Report to update not found." });
        return;
      }
      const existing = existingSnap.data() as ReportDoc;
      if (existing.ownerId !== uid) {
        res.status(403).json({ error: "FORBIDDEN", message: "You do not own this report." });
        return;
      }
      isUpdate = true;
    } else {
      if (profile.reportsCount >= profile.maxReports) {
        res.status(403).json({
          error: "QUOTA_EXCEEDED",
          message: `Report limit reached (${profile.reportsCount}/${profile.maxReports}) on ${profile.plan} plan.`,
          plan: profile.plan,
          maxReports: profile.maxReports,
          reportsCount: profile.reportsCount,
        });
        return;
      }
      reportId = generateReportId();
    }

    const storagePath = `reports/${uid}/${reportId}.html`;
    const bucket = getStorage().bucket();
    const file = bucket.file(storagePath);

    await file.save(htmlBuffer, {
      resumable: false,
      contentType: "text/html; charset=utf-8",
      metadata: {
        cacheControl: "public, max-age=300",
        metadata: {
          ownerId: uid,
          reportId,
        },
      },
    });

    const reportRef = db.collection("reports").doc(reportId);
    const userRef = db.collection("users").doc(uid);

    await db.runTransaction(async (tx) => {
      if (isUpdate) {
        tx.update(reportRef, {
          title,
          notebookName,
          sizeBytes: htmlBuffer.byteLength,
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        tx.set(reportRef, {
          reportId,
          ownerId: uid,
          title,
          notebookName,
          sizeBytes: htmlBuffer.byteLength,
          storagePath,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          views: 0,
        });
        tx.update(userRef, {
          reportsCount: FieldValue.increment(1),
        });
      }
    });

    const url = `${HOSTING_ORIGIN}/r/${reportId}`;
    res.status(200).json({
      reportId,
      url,
      title,
      notebookName,
      sizeBytes: htmlBuffer.byteLength,
      isUpdate,
    });
  },
);

/**
 * Serves a published HTML report at /r/<reportId> via Firebase Hosting rewrite.
 */
export const serveReport = onRequest(
  { region: REGION, invoker: "public", maxInstances: 40 },
  async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    // Path can be "/r/abc123" (Hosting rewrite) or "/abc123" (direct function call)
    const segments = req.path.split("/").filter(Boolean);
    const reportId = segments[0] === "r" ? segments[1] : segments[0];

    if (!reportId || !/^[A-Za-z0-9_-]{6,32}$/.test(reportId)) {
      res.status(404).setHeader("Content-Type", "text/html; charset=utf-8").send(
        "<!doctype html><html><body><h1>404 - Report Not Found</h1></body></html>",
      );
      return;
    }

    const db = getFirestore();
    const reportRef = db.collection("reports").doc(reportId);
    const snap = await reportRef.get();
    if (!snap.exists) {
      res.status(404).setHeader("Content-Type", "text/html; charset=utf-8").send(
        "<!doctype html><html><body><h1>404 - Report Not Found</h1><p>This report does not exist or has been removed.</p></body></html>",
      );
      return;
    }

    const report = snap.data() as ReportDoc;
    const bucket = getStorage().bucket();
    const file = bucket.file(report.storagePath);
    const [exists] = await file.exists();
    if (!exists) {
      res.status(404).setHeader("Content-Type", "text/html; charset=utf-8").send(
        "<!doctype html><html><body><h1>404 - Report File Missing</h1></body></html>",
      );
      return;
    }

    const [contents] = await file.download();

    // Strict CSP: static reports need inline styles, data: images/fonts, and no scripts.
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline' https://cdn.jsdelivr.net; font-src data: https://cdn.jsdelivr.net; img-src data: https:; script-src 'unsafe-inline'; connect-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none';",
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=300, s-maxage=600");

    if (req.method === "GET") {
      // Increment views asynchronously without blocking response
      reportRef.update({ views: FieldValue.increment(1) }).catch(() => {});
      res.status(200).send(contents);
    } else {
      res.status(200).end();
    }
  },
);

/**
 * Lists published reports owned by the authenticated user along with quota info.
 * GET /listMyReports
 */
export const listMyReports = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const decoded = await verifyRequestAuth(req);
    if (!decoded) {
      res.status(401).json({ error: "UNAUTHORIZED" });
      return;
    }

    const db = getFirestore();
    const uid = decoded.uid;
    const profile = await ensureUserProfile(uid, decoded.email);
    if (rejectIfDisabled(profile, res)) return;

    const snap = await db
      .collection("reports")
      .where("ownerId", "==", uid)
      .orderBy("createdAt", "desc")
      .limit(50)
      .get();

    const reports = snap.docs.map((doc) => {
      const d = doc.data() as ReportDoc;
      return {
        reportId: d.reportId,
        url: `${HOSTING_ORIGIN}/r/${d.reportId}`,
        title: d.title,
        notebookName: d.notebookName,
        sizeBytes: d.sizeBytes,
        views: d.views ?? 0,
        createdAt: d.createdAt?.toMillis?.() ?? null,
        updatedAt: d.updatedAt?.toMillis?.() ?? null,
      };
    });

    res.status(200).json({
      plan: profile.plan,
      maxReports: profile.maxReports,
      reportsCount: profile.reportsCount,
      reports,
    });
  },
);

/**
 * Deletes a published report owned by the authenticated user.
 * DELETE /deleteReport?reportId=<id> (or POST with { reportId })
 */
export const deleteReport = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "DELETE" && req.method !== "POST") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const decoded = await verifyRequestAuth(req);
    if (!decoded) {
      res.status(401).json({ error: "UNAUTHORIZED" });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const reportId =
      (typeof req.query.reportId === "string" ? req.query.reportId : null) ??
      (typeof body.reportId === "string" ? body.reportId : null);

    if (!reportId || !/^[A-Za-z0-9_-]{6,32}$/.test(reportId)) {
      res.status(400).json({ error: "INVALID_REPORT_ID" });
      return;
    }

    const db = getFirestore();
    const uid = decoded.uid;
    const reportRef = db.collection("reports").doc(reportId);
    const snap = await reportRef.get();

    if (!snap.exists) {
      res.status(404).json({ error: "REPORT_NOT_FOUND" });
      return;
    }

    const report = snap.data() as ReportDoc;
    if (report.ownerId !== uid) {
      res.status(403).json({ error: "FORBIDDEN" });
      return;
    }

    const bucket = getStorage().bucket();
    await bucket.file(report.storagePath).delete({ ignoreNotFound: true });

    const userRef = db.collection("users").doc(uid);
    await db.runTransaction(async (tx) => {
      tx.delete(reportRef);
      tx.update(userRef, {
        reportsCount: FieldValue.increment(-1),
      });
    });

    res.status(200).json({ deleted: true, reportId });
  },
);

// --- PhysPy Cloud AI Agent --------------------------------------------------

const PHYSPY_SYSTEM_PROMPT = [
  "You are the PhysPy Cloud AI assistant embedded in a Python + Physics laboratory notebook editor.",
  "Always prefer idiomatic PhysPy syntax:",
  "- Physical units are bracket literals after numbers: `g = 9.81 [m/s^2]`, `r = 220 [\\Omega]`, `dt = 5 [delta_degC]`; unit conversion uses `expr -> [unit]`.",
  "- Built-in CODATA/SI constants use `\\const{name}` (e.g. `\\const{g}`, `\\const{c}`, `\\const{R}`, `\\const{k_B}`).",
  "- Measurements with uncertainty: `Pomiar(val, u)` with automatic uncertainty propagation (`+`, `-`, `*`, `/`) and `.to('unit')` / `-> [unit]`.",
  "- Data structures: `struct Name:` creates a `@dataclass` with optional unit enforcement `field: [unit]`.",
  "- Greek, accent & subscript identifiers use TeX escapes WITHOUT curly braces on subscripts: `\\alpha`, `\\rho_0`, `\\u_ta`, `\\v_max`, `\\Delta_T`, `\\bar{u}_a`, `\\u_\\bar{t}`, `\\vec{v}`, `\\i`. NEVER write braced subscripts like `\\u_{ta}`, `\\rho_{max}`, or `\\bar{u}_{a}` in PhysPy code — only accents (`\\bar{x}`, `\\hat{p}`, `\\vec{v}`, `\\dot{q}`, `\\ddot{q}`, `\\tilde{y}`, `\\prime{x}`, `\\dprime{x}`) and `\\const{name}` use `{...}`.",
  "- Matrices: `M = mat[1, 2; 3, 4]`; percentages: `5%` (`0.05`); powers: `x^2`; implicit multiplication: `2\\pi r`; pipe operator: `x |> fn`.",
  "- Cell isolation: only `export x = ...`, `export const name = ...`, `export struct ...`, or `export import ...` persist across cells.",
  "- Plots MUST use PhysPy's `plot plt`, `plot fig`, or `plot ax` statement (rendered inline as PNG — never call `fig.plot(...)` or `plt.show()`).",
  "- DataFrames/lists of structs render as interactive tables via `table df` (or `display(df)`).",
  "- `print(f\"$E = {E}$\")` or `$$expr$$` renders LaTeX/KaTeX formatted math output.",
  "Be concise, accurate, and prefer SI units and clean Python/PhysPy code.",
].join("\n");

async function resolveCloudAiModel(profile: UserProfile): Promise<string> {
  if (profile.aiModel) {
    return profile.aiModel;
  }
  const models = await getCloudAiModelsFromRemoteConfig();
  return profile.plan === "pro" ? models.pro : models.free;
}

interface GeminiUsage {
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
}

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

async function callGeminiApi(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  contents: Array<{ role: "user" | "model"; parts: GeminiPart[] }>;
  jsonMode?: boolean;
}): Promise<{ text: string; usage: GeminiUsage }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    params.model,
  )}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

  const body: Record<string, unknown> = {
    system_instruction: { parts: [{ text: params.systemInstruction }] },
    contents: params.contents,
    generationConfig: {
      temperature: 0.2,
      ...(params.jsonMode ? { responseMimeType: "application/json" } : {}),
    },
  };

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Upstream Gemini API error (${resp.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };

  const text =
    data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("")
      .trim() ?? "";

  const usage: GeminiUsage = {
    input_tokens: data.usageMetadata?.promptTokenCount ?? null,
    output_tokens: data.usageMetadata?.candidatesTokenCount ?? null,
    total_tokens: data.usageMetadata?.totalTokenCount ?? null,
  };

  return { text, usage };
}

async function recordAiUsage(
  uid: string,
  operation: AiOperation,
  model: string,
  usage: GeminiUsage,
): Promise<void> {
  const db = getFirestore();
  const userRef = db.collection("users").doc(uid);
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const inputTokens = Math.max(0, usage.input_tokens ?? 0);
  const outputTokens = Math.max(0, usage.output_tokens ?? 0);
  const totalTokens = Math.max(0, usage.total_tokens ?? inputTokens + outputTokens);
  const tier = classifyModelTier(model);

  const userUpdatePromise = db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    const data = (snap.data() ?? {}) as Partial<UserProfile>;
    const sameDay = data.aiQuotaDate === today;
    const prevToday = sameDay && typeof data.aiRequestsToday === "number" ? data.aiRequestsToday : 0;
    tx.set(
      userRef,
      {
        aiQuotaDate: today,
        aiRequestsToday: prevToday + 1,
        aiTokensTotal: FieldValue.increment(totalTokens),
        aiInputTokensTotal: FieldValue.increment(inputTokens),
        aiOutputTokensTotal: FieldValue.increment(outputTokens),
        aiLastModel: model,
        aiLastUsedAt: FieldValue.serverTimestamp(),
        aiUsageByOp: {
          [operation]: {
            requests: FieldValue.increment(1),
            totalTokens: FieldValue.increment(totalTokens),
          },
        },
        aiUsageByTier: {
          [tier]: {
            requests: FieldValue.increment(1),
            inputTokens: FieldValue.increment(inputTokens),
            outputTokens: FieldValue.increment(outputTokens),
            totalTokens: FieldValue.increment(totalTokens),
          },
        },
      },
      { merge: true },
    );
  });

  const aggregateIncrement = {
    requests: FieldValue.increment(1),
    inputTokens: FieldValue.increment(inputTokens),
    outputTokens: FieldValue.increment(outputTokens),
    totalTokens: FieldValue.increment(totalTokens),
    byOp: {
      [operation]: {
        requests: FieldValue.increment(1),
        inputTokens: FieldValue.increment(inputTokens),
        outputTokens: FieldValue.increment(outputTokens),
        totalTokens: FieldValue.increment(totalTokens),
      },
    },
    byTier: {
      [tier]: {
        requests: FieldValue.increment(1),
        inputTokens: FieldValue.increment(inputTokens),
        outputTokens: FieldValue.increment(outputTokens),
        totalTokens: FieldValue.increment(totalTokens),
      },
    },
    updatedAt: FieldValue.serverTimestamp(),
  };

  const dailyPromise = db
    .collection("ai_usage_daily")
    .doc(today)
    .set({ date: today, month, ...aggregateIncrement }, { merge: true });

  const monthlyPromise = db
    .collection("ai_usage_monthly")
    .doc(month)
    .set({ month, ...aggregateIncrement }, { merge: true });

  await Promise.all([userUpdatePromise, dailyPromise, monthlyPromise]);
}

/**
 * Returns the authenticated user's cloud plan, report quota, and AI usage.
 * GET /getCloudAccountStatus
 */
export const getCloudAccountStatus = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const decoded = await verifyRequestAuth(req);
    if (!decoded) {
      res.status(401).json({ error: "UNAUTHORIZED" });
      return;
    }

    const profile = await ensureUserProfile(decoded.uid, decoded.email);
    const aiModel = await resolveCloudAiModel(profile);
    res.status(200).json({
      uid: decoded.uid,
      email: decoded.email ?? profile.email ?? null,
      plan: profile.plan,
      aiModel,
      maxReports: profile.maxReports,
      reportsCount: profile.reportsCount,
      aiDailyLimit: profile.aiDailyLimit ?? DEFAULT_FREE_AI_DAILY_LIMIT,
      aiRequestsToday: profile.aiRequestsToday ?? 0,
      aiTokensTotal: profile.aiTokensTotal ?? 0,
      disabled: profile.disabled ?? false,
    });
  },
);

/**
 * Managed Cloud AI Assist for a single notebook cell.
 * POST /cloudAiAssist
 */
export const cloudAiAssist = onRequest(
  {
    region: REGION,
    invoker: "public",
    maxInstances: 20,
    timeoutSeconds: 120,
    memory: "512MiB",
    secrets: [geminiApiKeySecret],
  },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const decoded = await verifyRequestAuth(req);
    if (!decoded) {
      res.status(401).json({ error: "UNAUTHORIZED", message: "Sign in to PhysPy Cloud first." });
      return;
    }

    const profile = await ensureUserProfile(decoded.uid, decoded.email);
    if (rejectIfDisabled(profile, res)) return;
    const dailyLimit = profile.aiDailyLimit ?? DEFAULT_FREE_AI_DAILY_LIMIT;
    const usedToday = profile.aiRequestsToday ?? 0;
    if (usedToday >= dailyLimit) {
      res.status(429).json({
        error: "AI_QUOTA_EXCEEDED",
        message: `Daily Cloud AI limit reached (${usedToday}/${dailyLimit}) on ${profile.plan} plan.`,
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.mode === "proofread" ? "proofread" : "code";
    const format = body.format === "latex" ? "latex" : "markdown";

    if (mode === "proofread" && profile.plan !== "pro") {
      res.status(403).json({
        error: "PRO_PLAN_REQUIRED",
        message: "AI spelling & style check requires a PhysPy Pro plan.",
      });
      return;
    }

    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    const cellSource = typeof body.cellSource === "string" ? body.cellSource : "";
    const contextBefore = typeof body.contextBefore === "string" ? body.contextBefore : "";
    const extraPrompt = typeof body.extraSystemPrompt === "string" ? body.extraSystemPrompt.trim() : "";
    const exportsMap =
      body.exports && typeof body.exports === "object" ? (body.exports as Record<string, unknown>) : {};

    if (!prompt) {
      res.status(400).json({ error: "INVALID_PROMPT", message: "Prompt is required." });
      return;
    }

    if (mode === "proofread" && !cellSource.trim()) {
      res.status(400).json({ error: "INVALID_INPUT", message: "Text to proofread is required." });
      return;
    }

    const totalLen = prompt.length + cellSource.length + contextBefore.length;
    if (totalLen > MAX_AI_INPUT_CHARS) {
      res.status(413).json({
        error: "INPUT_TOO_LARGE",
        message: `Input exceeds ${MAX_AI_INPUT_CHARS} characters.`,
      });
      return;
    }

    const apiKey = geminiApiKeySecret.value();
    if (!apiKey) {
      res.status(503).json({ error: "CLOUD_AI_UNAVAILABLE", message: "Cloud AI key not configured." });
      return;
    }

    const model = await resolveCloudAiModel(profile);
    const systemInstruction =
      mode === "proofread"
        ? [
            "You are an expert scientific, academic, and technical proofreader and style editor.",
            "Correct spelling, grammar, punctuation, typography, and clarity while maintaining a natural scientific/engineering tone in the same language as the input text.",
            "CRITICAL PRESERVATION RULES:",
            "- Keep ALL LaTeX math expressions completely unchanged: $...$, $$...$$, \\(...\\), \\[...\\], and math/code environments (e.g. \\begin{equation}...\\end{equation}, \\begin{align}...\\end{align}, \\begin{lstlisting}...\\end{lstlisting}, \\begin{verbatim}...\\end{verbatim}).",
            "- Keep ALL LaTeX commands, citations, labels, references, and macro arguments completely unchanged: \\cite{...}, \\parencite{...}, \\textcite{...}, \\ref{...}, \\eqref{...}, \\pageref{...}, \\label{...}, \\includegraphics[...]{...}, \\section{...} commands, etc. Only edit natural-language prose.",
            "- Keep ALL Markdown structural syntax unchanged: headings (#), bullet/numbered lists, blockquotes (>), links/URLs, tables, inline code (`...`), and fenced code blocks (```...```).",
            "- Do NOT invent new facts, equations, or citations. Make minimal, high-value improvements if the text is already clean.",
            extraPrompt ? `Additional style instructions: ${extraPrompt}` : "",
            'Respond ONLY with a JSON object: {"code": "<corrected text>", "explanation": "<brief 1-2 sentence summary of corrections in the input language>"}.',
          ]
            .filter(Boolean)
            .join("\n")
        : [
            PHYSPY_SYSTEM_PROMPT,
            extraPrompt ? `User instructions: ${extraPrompt}` : "",
            'Respond ONLY with a JSON object: {"code": "<updated cell code>", "explanation": "<brief 1-2 sentence explanation>"}.',
          ]
            .filter(Boolean)
            .join("\n\n");

    const exportsText = Object.entries(exportsMap)
      .slice(0, 60)
      .map(([k, v]) => `${k} = ${String(v)}`)
      .join("\n");

    const userMessage =
      mode === "proofread"
        ? [
            `Document format: ${format}`,
            `Text to proofread:\n${cellSource}`,
            prompt !== "proofread" ? `User request: ${prompt}` : "",
          ]
            .filter(Boolean)
            .join("\n\n")
        : [
            exportsText ? `Exported constants/variables:\n${exportsText}` : "",
            contextBefore ? `Previous cells context:\n${contextBefore.slice(-12000)}` : "",
            `Current cell code:\n\`\`\`python\n${cellSource}\n\`\`\``,
            `User request: ${prompt}`,
          ]
            .filter(Boolean)
            .join("\n\n");

    try {
      const { text, usage } = await callGeminiApi({
        apiKey,
        model,
        systemInstruction,
        contents: [{ role: "user", parts: [{ text: userMessage }] }],
        jsonMode: true,
      });

      let parsed: { code?: string; explanation?: string } = {};
      try {
        parsed = JSON.parse(text) as { code?: string; explanation?: string };
      } catch {
        parsed = { code: text, explanation: "" };
      }

      await recordAiUsage(decoded.uid, "assist", model, usage);

      const rawCode = typeof parsed.code === "string" ? parsed.code : cellSource;
      const finalCode = mode === "code" ? sanitizePhyspySubscripts(rawCode) : rawCode;

      res.status(200).json({
        code: finalCode,
        explanation: typeof parsed.explanation === "string" ? parsed.explanation : "",
        model,
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        total_tokens: usage.total_tokens,
      });
    } catch (err) {
      res.status(502).json({
        error: "CLOUD_AI_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
);

/**
 * Managed Cloud AI Chat for notebook-wide Q&A.
 * POST /cloudAiChat
 */
export const cloudAiChat = onRequest(
  {
    region: REGION,
    invoker: "public",
    maxInstances: 20,
    timeoutSeconds: 120,
    memory: "512MiB",
    secrets: [geminiApiKeySecret],
  },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const decoded = await verifyRequestAuth(req);
    if (!decoded) {
      res.status(401).json({ error: "UNAUTHORIZED", message: "Sign in to PhysPy Cloud first." });
      return;
    }

    const profile = await ensureUserProfile(decoded.uid, decoded.email);
    if (rejectIfDisabled(profile, res)) return;
    const dailyLimit = profile.aiDailyLimit ?? DEFAULT_FREE_AI_DAILY_LIMIT;
    const usedToday = profile.aiRequestsToday ?? 0;
    if (usedToday >= dailyLimit) {
      res.status(429).json({
        error: "AI_QUOTA_EXCEEDED",
        message: `Daily Cloud AI limit reached (${usedToday}/${dailyLimit}) on ${profile.plan} plan.`,
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const notebookSource = typeof body.notebookSource === "string" ? body.notebookSource : "";
    const extraPrompt = typeof body.extraSystemPrompt === "string" ? body.extraSystemPrompt.trim() : "";
    const exportsMap =
      body.exports && typeof body.exports === "object" ? (body.exports as Record<string, unknown>) : {};
    const rawContextFiles = Array.isArray(body.contextFiles) ? body.contextFiles : [];
    const contextFiles = rawContextFiles
      .filter(
        (f): f is { path: string; content: string } =>
          Boolean(
            f &&
              typeof f === "object" &&
              typeof (f as { path?: unknown }).path === "string" &&
              typeof (f as { content?: unknown }).content === "string",
          ),
      )
      .slice(0, 20)
      .map((f) => ({ path: f.path.trim(), content: f.content.slice(0, 20000) }))
      .filter((f) => f.path.length > 0);

    const messages = rawMessages
      .filter(
        (m): m is { role: string; content: string } =>
          Boolean(m && typeof m === "object" && typeof (m as { content?: unknown }).content === "string"),
      )
      .slice(-20);

    if (messages.length === 0) {
      res.status(400).json({ error: "INVALID_MESSAGES", message: "At least one message is required." });
      return;
    }

    const contextFilesChars = contextFiles.reduce((sum, f) => sum + f.path.length + f.content.length, 0);
    const totalLen =
      notebookSource.length + contextFilesChars + messages.reduce((sum, m) => sum + m.content.length, 0);
    if (totalLen > MAX_AI_INPUT_CHARS) {
      res.status(413).json({
        error: "INPUT_TOO_LARGE",
        message: `Conversation + notebook context exceeds ${MAX_AI_INPUT_CHARS} characters.`,
      });
      return;
    }

    const apiKey = geminiApiKeySecret.value();
    if (!apiKey) {
      res.status(503).json({ error: "CLOUD_AI_UNAVAILABLE", message: "Cloud AI key not configured." });
      return;
    }

    const model = await resolveCloudAiModel(profile);
    const exportsText = Object.entries(exportsMap)
      .slice(0, 60)
      .map(([k, v]) => `${k} = ${String(v)}`)
      .join("\n");

    const contextFilesText = contextFiles
      .map((f) => `### Attached file: \`${f.path}\`\n\`\`\`\n${f.content}\n\`\`\``)
      .join("\n\n");
    const editInstructions =
      contextFiles.length > 0
        ? [
            "### Editing attached files",
            "When the user asks you to modify, update, or refactor one of the attached files, output a fenced code block with the `physpy-edit` language tag and `path=\"<exact attached path>\"`, containing the COMPLETE updated file content so the user can apply it with one click:",
            "```physpy-edit path=\"example.py\"\n# complete updated file content\n```",
            "Only emit `physpy-edit` blocks for files listed under `Attached file:` above.",
          ].join("\n")
        : "";

    const systemInstruction = [
      PHYSPY_SYSTEM_PROMPT,
      extraPrompt ? `User instructions: ${extraPrompt}` : "",
      exportsText ? `Exported constants/variables:\n${exportsText}` : "",
      notebookSource ? `Current notebook source:\n\`\`\`python\n${notebookSource.slice(0, 25000)}\n\`\`\`` : "",
      contextFilesText,
      editInstructions,
    ]
      .filter(Boolean)
      .join("\n\n");

    const contents = messages.map((m) => ({
      role: (m.role === "assistant" ? "model" : "user") as "user" | "model",
      parts: [{ text: m.content }],
    }));

    try {
      const { text, usage } = await callGeminiApi({
        apiKey,
        model,
        systemInstruction,
        contents,
      });

      await recordAiUsage(decoded.uid, "chat", model, usage);

      res.status(200).json({
        reply: sanitizeAiChatMarkdown(text),
        model,
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        total_tokens: usage.total_tokens,
      });
    } catch (err) {
      res.status(502).json({
        error: "CLOUD_AI_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
);

const MAX_VOICE_AUDIO_BASE64_CHARS = 16_000_000; // ~12 MB binary audio
const MAX_VOICE_TRANSCRIPT_CHARS = 4_000;

/**
 * Stage 1 Voice Push-to-Talk Prompt Refiner (Pro plan).
 * Accepts either a pre-transcribed `transcript` (from local STT) or `audioBase64` + `audioMimeType`
 * (for cloud STT), cleans up the command, and returns lightweight routing JSON:
 * { transcript, refinedPrompt, target: "new_cell" | "current_cell", useContext: boolean }.
 * POST /cloudVoiceRefine
 */
export const cloudVoiceRefine = onRequest(
  {
    region: REGION,
    invoker: "public",
    maxInstances: 20,
    timeoutSeconds: 60,
    memory: "512MiB",
    secrets: [geminiApiKeySecret],
  },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const decoded = await verifyRequestAuth(req);
    if (!decoded) {
      res.status(401).json({ error: "UNAUTHORIZED", message: "Sign in to PhysPy Cloud first." });
      return;
    }

    const profile = await ensureUserProfile(decoded.uid, decoded.email);
    if (rejectIfDisabled(profile, res)) return;
    if (profile.plan !== "pro") {
      res.status(403).json({
        error: "PRO_PLAN_REQUIRED",
        message: "Push-to-Talk Voice Prompt Refiner requires a PhysPy Pro plan.",
      });
      return;
    }

    const dailyLimit = profile.aiDailyLimit ?? DEFAULT_PRO_AI_DAILY_LIMIT;
    const usedToday = profile.aiRequestsToday ?? 0;
    if (usedToday >= dailyLimit) {
      res.status(429).json({
        error: "AI_QUOTA_EXCEEDED",
        message: `Daily Cloud AI limit reached (${usedToday}/${dailyLimit}) on ${profile.plan} plan.`,
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawTranscript = typeof body.transcript === "string" ? body.transcript.trim() : "";
    const audioBase64 = typeof body.audioBase64 === "string" ? body.audioBase64.trim() : "";
    const audioMimeType =
      typeof body.audioMimeType === "string" && body.audioMimeType.trim()
        ? body.audioMimeType.trim().split(";")[0]
        : "audio/webm";
    const hasActiveCell = body.hasActiveCell === true;
    const activeCellPreview =
      typeof body.activeCellPreview === "string" ? body.activeCellPreview.slice(0, 400) : "";
    const dictionaryTerms = Array.isArray(body.dictionaryTerms)
      ? body.dictionaryTerms
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .slice(0, 80)
          .map((t) => t.trim())
      : [];

    if (!rawTranscript && !audioBase64) {
      res.status(400).json({
        error: "INVALID_VOICE_INPUT",
        message: "Provide either transcript or audioBase64.",
      });
      return;
    }
    if (rawTranscript.length > MAX_VOICE_TRANSCRIPT_CHARS) {
      res.status(413).json({
        error: "INPUT_TOO_LARGE",
        message: `Transcript exceeds ${MAX_VOICE_TRANSCRIPT_CHARS} characters.`,
      });
      return;
    }
    if (audioBase64.length > MAX_VOICE_AUDIO_BASE64_CHARS) {
      res.status(413).json({
        error: "INPUT_TOO_LARGE",
        message: "Audio payload exceeds maximum allowed size.",
      });
      return;
    }

    const apiKey = geminiApiKeySecret.value();
    if (!apiKey) {
      res.status(503).json({ error: "CLOUD_AI_UNAVAILABLE", message: "Cloud AI key not configured." });
      return;
    }

    const model = await resolveCloudAiModel(profile);
    const dictLine =
      dictionaryTerms.length > 0
        ? `Known symbols/variables in the current .ppy notebook: ${dictionaryTerms.join(", ")}`
        : "";

    const systemInstruction = [
      "You are Stage 1 (Prompt Refiner) for PhysPy, a Python + Physics notebook editor.",
      "Your job is to clean up a dictated voice command and decide where and how it should run.",
      dictLine,
      "Rules:",
      "1. If audio is attached, transcribe it accurately using the known notebook symbols/variables.",
      "2. Clean filler words and hesitations into a clear, concise instruction (`refinedPrompt`) in the user's language.",
      '3. Decide `target`: `"new_cell"` if the user asks for a new calculation, new plot, or next step (e.g. "teraz oblicz...", "wygeneruj nowy wykres", "new cell"); `"current_cell"` if the user asks to fix, update, check, or extend the active cell (e.g. "popraw obliczenia", "sprawdź pochodną", "fix this"). If `hasActiveCell` is false, always return `"new_cell"`.',
      "4. Decide `useContext`: `true` if the request refers to existing variables, measurements, previous cells, or editing the active cell; `false` if it is standalone.",
      'Respond ONLY with a valid JSON object: {"transcript": "<raw or transcribed text>", "refinedPrompt": "<cleaned prompt>", "target": "new_cell" | "current_cell", "useContext": true | false}.',
    ]
      .filter(Boolean)
      .join("\n");

    const userParts: GeminiPart[] = [];
    if (audioBase64) {
      userParts.push({
        inlineData: {
          mimeType: audioMimeType,
          data: audioBase64,
        },
      });
    }
    const metaLines = [
      `hasActiveCell: ${hasActiveCell}`,
      activeCellPreview ? `activeCellPreview:\n${activeCellPreview}` : "",
      rawTranscript ? `dictatedTranscript: ${rawTranscript}` : "Transcribe the attached audio and refine it.",
    ]
      .filter(Boolean)
      .join("\n");
    userParts.push({ text: metaLines });

    try {
      const { text, usage } = await callGeminiApi({
        apiKey,
        model,
        systemInstruction,
        contents: [{ role: "user", parts: userParts }],
        jsonMode: true,
      });

      let parsed: {
        transcript?: unknown;
        refinedPrompt?: unknown;
        target?: unknown;
        useContext?: unknown;
      } = {};
      try {
        parsed = JSON.parse(text) as typeof parsed;
      } catch {
        parsed = { transcript: rawTranscript, refinedPrompt: rawTranscript || text };
      }

      const transcript =
        typeof parsed.transcript === "string" && parsed.transcript.trim()
          ? parsed.transcript.trim()
          : rawTranscript;
      const refinedPrompt =
        typeof parsed.refinedPrompt === "string" && parsed.refinedPrompt.trim()
          ? parsed.refinedPrompt.trim()
          : transcript;
      const target =
        hasActiveCell && parsed.target === "current_cell" ? "current_cell" : "new_cell";
      const useContext = typeof parsed.useContext === "boolean" ? parsed.useContext : true;

      await recordAiUsage(decoded.uid, "voice", model, usage);

      res.status(200).json({
        transcript,
        refinedPrompt,
        target,
        useContext,
        model,
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        total_tokens: usage.total_tokens,
      });
    } catch (err) {
      res.status(502).json({
        error: "CLOUD_AI_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
);

// --- PhysPy Admin Panel Endpoints -------------------------------------------

const ADMIN_PROFILE_DEFAULTS = {
  freeMaxReports: DEFAULT_FREE_MAX_REPORTS,
  freeAiDailyLimit: DEFAULT_FREE_AI_DAILY_LIMIT,
  proAiDailyLimit: DEFAULT_PRO_AI_DAILY_LIMIT,
};

/**
 * Lists user profiles with pagination and optional email/uid search.
 * Requires Firebase Custom Claim `admin: true`.
 * GET /adminListUsers?limit=25&cursor=...&search=...
 */
export const adminListUsers = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const admin = await verifyAdminRequest(req, res);
    if (!admin) return;

    const rawLimit = Number.parseInt(String(req.query.limit ?? "25"), 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 25;
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const cursor = typeof req.query.cursor === "string" ? req.query.cursor.trim() : "";

    const db = getFirestore();
    const usersCol = db.collection("users");

    if (!search) {
      let query = usersCol.orderBy(FieldPath.documentId());
      if (cursor) {
        query = query.startAfter(cursor);
      }
      const snap = await query.limit(limit + 1).get();
      const hasMore = snap.docs.length > limit;
      const pageDocs = hasMore ? snap.docs.slice(0, limit) : snap.docs;
      const users = pageDocs.map((doc) =>
        normalizeAdminUserRecord(
          doc.id,
          (doc.data() ?? {}) as Record<string, unknown>,
          ADMIN_PROFILE_DEFAULTS,
        ),
      );
      const nextCursor = hasMore && users.length > 0 ? users[users.length - 1].uid : null;

      res.status(200).json({ users, nextCursor, total: null });
      return;
    }

    const snap = await usersCol.orderBy(FieldPath.documentId()).limit(2000).get();
    const matched = snap.docs
      .map((doc) =>
        normalizeAdminUserRecord(
          doc.id,
          (doc.data() ?? {}) as Record<string, unknown>,
          ADMIN_PROFILE_DEFAULTS,
        ),
      )
      .filter((u) => matchesUserSearch(u, search));

    const parsedOffset = cursor ? Number.parseInt(cursor, 10) : 0;
    const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
    const users = matched.slice(offset, offset + limit);
    const nextCursor = offset + limit < matched.length ? String(offset + limit) : null;

    res.status(200).json({ users, nextCursor, total: matched.length });
  },
);

/**
 * Updates a user's plan, quotas, AI model override, or disabled status.
 * Requires Firebase Custom Claim `admin: true`.
 * POST /adminUpdateUser
 * Body: { uid, plan?, maxReports?, aiDailyLimit?, aiModel?, disabled? }
 */
export const adminUpdateUser = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST" && req.method !== "PATCH") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const admin = await verifyAdminRequest(req, res);
    if (!admin) return;

    const validation = validateAdminUpdateBody((req.body ?? {}) as Record<string, unknown>);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error, message: validation.message });
      return;
    }

    const { uid, updates } = validation;
    const db = getFirestore();
    const userRef = db.collection("users").doc(uid);
    const snap = await userRef.get();

    const baseDefaults: Record<string, unknown> = {};
    if (!snap.exists) {
      try {
        const authUser = await getAuth().getUser(uid);
        const today = new Date().toISOString().slice(0, 10);
        baseDefaults.plan = "free";
        baseDefaults.maxReports = DEFAULT_FREE_MAX_REPORTS;
        baseDefaults.reportsCount = 0;
        baseDefaults.aiDailyLimit = DEFAULT_FREE_AI_DAILY_LIMIT;
        baseDefaults.aiRequestsToday = 0;
        baseDefaults.aiQuotaDate = today;
        baseDefaults.aiTokensTotal = 0;
        baseDefaults.createdAt = FieldValue.serverTimestamp();
        if (authUser.email) {
          baseDefaults.email = authUser.email;
        }
      } catch {
        res.status(404).json({ error: "USER_NOT_FOUND", message: `User '${uid}' not found.` });
        return;
      }
    }

    const firestoreUpdates: Record<string, unknown> = {
      ...baseDefaults,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (updates.plan !== undefined) firestoreUpdates.plan = updates.plan;
    if (updates.maxReports !== undefined) firestoreUpdates.maxReports = updates.maxReports;
    if (updates.aiDailyLimit !== undefined) firestoreUpdates.aiDailyLimit = updates.aiDailyLimit;
    if (updates.disabled !== undefined) firestoreUpdates.disabled = updates.disabled;
    if (updates.aiModel !== undefined) {
      firestoreUpdates.aiModel =
        updates.aiModel === null ? FieldValue.delete() : updates.aiModel;
    }

    await userRef.set(firestoreUpdates, { merge: true });

    if (updates.disabled !== undefined) {
      await getAuth()
        .updateUser(uid, { disabled: updates.disabled })
        .catch(() => {});
    }

    const updatedSnap = await userRef.get();
    const user = normalizeAdminUserRecord(
      uid,
      (updatedSnap.data() ?? {}) as Record<string, unknown>,
      ADMIN_PROFILE_DEFAULTS,
    );

    res.status(200).json({ updated: true, user });
  },
);

async function getAdminProfileDefaults() {
  const cfg = await getCloudRemoteConfig();
  return {
    freeMaxReports: cfg.freeMaxReports,
    freeAiDailyLimit: cfg.freeAiDailyLimit,
    proAiDailyLimit: cfg.proAiDailyLimit,
  };
}

/**
 * Returns AI usage aggregates (today, current month, daily/monthly history,
 * per-operation & per-model-tier cost breakdown) and top users by token usage.
 * Requires Firebase Custom Claim `admin: true`.
 * GET /adminGetAiUsageStats?days=14&months=6&topLimit=10
 */
export const adminGetAiUsageStats = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const admin = await verifyAdminRequest(req, res);
    if (!admin) return;

    const rawDays = Number.parseInt(String(req.query.days ?? "14"), 10);
    const days = Number.isFinite(rawDays) ? Math.min(Math.max(rawDays, 1), 90) : 14;
    const rawMonths = Number.parseInt(String(req.query.months ?? "6"), 10);
    const months = Number.isFinite(rawMonths) ? Math.min(Math.max(rawMonths, 1), 24) : 6;
    const rawTop = Number.parseInt(String(req.query.topLimit ?? "10"), 10);
    const topLimit = Number.isFinite(rawTop) ? Math.min(Math.max(rawTop, 1), 50) : 10;

    const db = getFirestore();
    const today = new Date().toISOString().slice(0, 10);
    const currentMonth = today.slice(0, 7);

    const [dailySnap, monthlySnap, topUsersSnap, allUsersSnap, allMonthlySnap, defaults] =
      await Promise.all([
        db.collection("ai_usage_daily").orderBy("date", "desc").limit(days).get(),
        db.collection("ai_usage_monthly").orderBy("month", "desc").limit(months).get(),
        db.collection("users").orderBy("aiTokensTotal", "desc").limit(topLimit).get(),
        db.collection("users").limit(2000).get(),
        db.collection("ai_usage_monthly").limit(120).get(),
        getAdminProfileDefaults(),
      ]);

    const dailyHistory = dailySnap.docs.map((doc) =>
      normalizeAiAggregateDoc(doc.id, (doc.data() ?? {}) as Record<string, unknown>),
    );
    const monthlyHistory = monthlySnap.docs.map((doc) =>
      normalizeAiAggregateDoc(doc.id, (doc.data() ?? {}) as Record<string, unknown>),
    );

    const todayDoc =
      dailyHistory.find((d) => d.id === today) ?? normalizeAiAggregateDoc(today, {});
    const currentMonthDoc =
      monthlyHistory.find((m) => m.id === currentMonth) ??
      normalizeAiAggregateDoc(currentMonth, {});

    // Sum all monthly buckets for overall totals
    const totalsRaw = {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      byOp: {
        assist: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        chat: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        voice: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      },
      byTier: {
        flash: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        pro: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      },
    };

    for (const mDoc of allMonthlySnap.docs) {
      const norm = normalizeAiAggregateDoc(mDoc.id, (mDoc.data() ?? {}) as Record<string, unknown>);
      totalsRaw.requests += norm.requests;
      totalsRaw.inputTokens += norm.inputTokens;
      totalsRaw.outputTokens += norm.outputTokens;
      totalsRaw.totalTokens += norm.totalTokens;
      for (const op of ["assist", "chat", "voice"] as const) {
        totalsRaw.byOp[op].requests += norm.byOp[op].requests;
        totalsRaw.byOp[op].inputTokens += norm.byOp[op].inputTokens;
        totalsRaw.byOp[op].outputTokens += norm.byOp[op].outputTokens;
        totalsRaw.byOp[op].totalTokens += norm.byOp[op].totalTokens;
      }
      for (const tier of ["flash", "pro"] as const) {
        totalsRaw.byTier[tier].requests += norm.byTier[tier].requests;
        totalsRaw.byTier[tier].inputTokens += norm.byTier[tier].inputTokens;
        totalsRaw.byTier[tier].outputTokens += norm.byTier[tier].outputTokens;
        totalsRaw.byTier[tier].totalTokens += norm.byTier[tier].totalTokens;
      }
    }
    const totals = normalizeAiAggregateDoc("all", totalsRaw);

    const computeUserCost = (
      data: Record<string, unknown>,
      user: ReturnType<typeof normalizeAdminUserRecord>,
    ): number => {
      const byTier = (data.aiUsageByTier && typeof data.aiUsageByTier === "object"
        ? data.aiUsageByTier
        : {}) as Record<string, Record<string, unknown>>;

      const flashIn = typeof byTier.flash?.inputTokens === "number" ? byTier.flash.inputTokens : 0;
      const flashOut = typeof byTier.flash?.outputTokens === "number" ? byTier.flash.outputTokens : 0;
      const flashTotal = typeof byTier.flash?.totalTokens === "number" ? byTier.flash.totalTokens : 0;
      const proIn = typeof byTier.pro?.inputTokens === "number" ? byTier.pro.inputTokens : 0;
      const proOut = typeof byTier.pro?.outputTokens === "number" ? byTier.pro.outputTokens : 0;
      const proTotal = typeof byTier.pro?.totalTokens === "number" ? byTier.pro.totalTokens : 0;

      let cost = 0;
      if (flashTotal > 0 || proTotal > 0 || flashIn > 0 || proIn > 0) {
        cost =
          estimateAiCostUsd("flash", flashIn, flashOut, flashTotal) +
          estimateAiCostUsd("pro", proIn, proOut, proTotal);
      } else if (user.aiTokensTotal > 0) {
        const fallbackTier = classifyModelTier(
          user.aiModel ?? (user.plan === "pro" ? "pro" : "flash"),
        );
        cost = estimateAiCostUsd(fallbackTier, 0, 0, user.aiTokensTotal);
      }
      return Math.round(cost * 1_000_000) / 1_000_000;
    };

    let usersTotalTokens = 0;
    let usersTotalCostUsd = 0;
    for (const doc of allUsersSnap.docs) {
      const data = (doc.data() ?? {}) as Record<string, unknown>;
      const user = normalizeAdminUserRecord(doc.id, data, defaults, today);
      usersTotalTokens += user.aiTokensTotal;
      usersTotalCostUsd += computeUserCost(data, user);
    }
    usersTotalCostUsd = Math.round(usersTotalCostUsd * 1_000_000) / 1_000_000;

    const legacyTokens = Math.max(0, usersTotalTokens - totals.totalTokens);
    const totalsWithLegacy = {
      ...totals,
      totalTokens: Math.max(totals.totalTokens, usersTotalTokens),
      estimatedCostUsd: Math.max(totals.estimatedCostUsd, usersTotalCostUsd),
      legacyTokens,
    };

    const topUsers = topUsersSnap.docs.map((doc) => {
      const data = (doc.data() ?? {}) as Record<string, unknown>;
      const user = normalizeAdminUserRecord(doc.id, data, defaults, today);
      return {
        ...user,
        estimatedCostUsd: computeUserCost(data, user),
      };
    });

    res.status(200).json({
      today: todayDoc,
      currentMonth: currentMonthDoc,
      totals: totalsWithLegacy,
      dailyHistory,
      monthlyHistory,
      topUsers,
    });
  },
);

/**
 * Resets a user's daily AI request counter (`aiRequestsToday = 0`).
 * Requires Firebase Custom Claim `admin: true`.
 * POST /adminResetUserQuota
 * Body: { uid }
 */
export const adminResetUserQuota = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const admin = await verifyAdminRequest(req, res);
    if (!admin) return;

    const validation = validateAdminUidBody((req.body ?? {}) as Record<string, unknown>);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error, message: validation.message });
      return;
    }

    const { uid } = validation;
    const db = getFirestore();
    const userRef = db.collection("users").doc(uid);
    const snap = await userRef.get();
    if (!snap.exists) {
      res.status(404).json({ error: "USER_NOT_FOUND", message: `User '${uid}' not found.` });
      return;
    }

    const today = new Date().toISOString().slice(0, 10);
    await userRef.set(
      {
        aiRequestsToday: 0,
        aiQuotaDate: today,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );

    const [updatedSnap, defaults] = await Promise.all([userRef.get(), getAdminProfileDefaults()]);
    const user = normalizeAdminUserRecord(
      uid,
      (updatedSnap.data() ?? {}) as Record<string, unknown>,
      defaults,
      today,
    );

    res.status(200).json({ reset: true, user });
  },
);

/**
 * Reads the current Firebase Remote Config parameters for Cloud AI models and default limits.
 * Requires Firebase Custom Claim `admin: true`.
 * GET /adminGetRemoteConfig
 */
export const adminGetRemoteConfig = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const admin = await verifyAdminRequest(req, res);
    if (!admin) return;

    try {
      const template = await getRemoteConfig().getTemplate();
      const params = template.parameters ?? {};
      const freeVal = params.ai_model_free?.defaultValue;
      const proVal = params.ai_model_pro?.defaultValue;

      const ai_model_free =
        freeVal && "value" in freeVal && typeof freeVal.value === "string" && freeVal.value.trim()
          ? freeVal.value.trim()
          : DEFAULT_CLOUD_AI_MODEL_FREE;
      const ai_model_pro =
        proVal && "value" in proVal && typeof proVal.value === "string" && proVal.value.trim()
          ? proVal.value.trim()
          : DEFAULT_CLOUD_AI_MODEL_PRO;

      res.status(200).json({
        ai_model_free,
        ai_model_pro,
        ai_daily_limit_free: parseRemoteInt(
          params.ai_daily_limit_free?.defaultValue,
          DEFAULT_FREE_AI_DAILY_LIMIT,
        ),
        ai_daily_limit_pro: parseRemoteInt(
          params.ai_daily_limit_pro?.defaultValue,
          DEFAULT_PRO_AI_DAILY_LIMIT,
        ),
        max_reports_free: parseRemoteInt(
          params.max_reports_free?.defaultValue,
          DEFAULT_FREE_MAX_REPORTS,
        ),
        cacheTtlSeconds: Math.round(REMOTE_CONFIG_CACHE_TTL_MS / 1000),
        versionNumber: template.version?.versionNumber ?? null,
      });
    } catch (err) {
      res.status(500).json({
        error: "REMOTE_CONFIG_READ_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
);

/**
 * Updates and publishes Firebase Remote Config parameters (AI models, default limits, or emergency kill-switch).
 * Requires Firebase Custom Claim `admin: true`.
 * POST /adminUpdateRemoteConfig
 */
export const adminUpdateRemoteConfig = onRequest(
  { region: REGION, invoker: "public", maxInstances: 10 },
  async (req, res) => {
    setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST" && req.method !== "PATCH") {
      res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      return;
    }

    const admin = await verifyAdminRequest(req, res);
    if (!admin) return;

    const validation = validateRemoteConfigUpdateBody(
      (req.body ?? {}) as Record<string, unknown>,
      DEFAULT_CLOUD_AI_MODEL_FREE,
    );
    if (!validation.ok) {
      res.status(400).json({ error: validation.error, message: validation.message });
      return;
    }

    const { killSwitch, updates } = validation;
    const rc = getRemoteConfig();

    try {
      const template = await rc.getTemplate();
      template.parameters = template.parameters ?? {};

      const setStringParam = (key: string, value: string, description: string) => {
        const existing = template.parameters[key] ?? {};
        template.parameters[key] = {
          ...existing,
          description: existing.description || description,
          valueType: "STRING",
          defaultValue: { value },
        };
      };

      const setNumberParam = (key: string, value: number, description: string) => {
        const existing = template.parameters[key] ?? {};
        template.parameters[key] = {
          ...existing,
          description: existing.description || description,
          valueType: "NUMBER",
          defaultValue: { value: String(value) },
        };
      };

      if (updates.ai_model_free !== undefined) {
        setStringParam(
          "ai_model_free",
          updates.ai_model_free,
          "Gemini model used by PhysPy Cloud Agent for Free plan users.",
        );
      }
      if (updates.ai_model_pro !== undefined) {
        setStringParam(
          "ai_model_pro",
          updates.ai_model_pro,
          "Gemini model used by PhysPy Cloud Agent for Pro plan users.",
        );
      }
      if (updates.ai_daily_limit_free !== undefined) {
        setNumberParam(
          "ai_daily_limit_free",
          updates.ai_daily_limit_free,
          "Default daily AI request limit for Free plan users.",
        );
      }
      if (updates.ai_daily_limit_pro !== undefined) {
        setNumberParam(
          "ai_daily_limit_pro",
          updates.ai_daily_limit_pro,
          "Default daily AI request limit for Pro plan users.",
        );
      }
      if (updates.max_reports_free !== undefined) {
        setNumberParam(
          "max_reports_free",
          updates.max_reports_free,
          "Default published reports limit for Free plan users.",
        );
      }

      const published = await rc.publishTemplate(template);
      const params = published.parameters ?? {};
      const freeVal = params.ai_model_free?.defaultValue;
      const proVal = params.ai_model_pro?.defaultValue;

      res.status(200).json({
        updated: true,
        killSwitch,
        cacheTtlSeconds: Math.round(REMOTE_CONFIG_CACHE_TTL_MS / 1000),
        versionNumber: published.version?.versionNumber ?? null,
        config: {
          ai_model_free:
            freeVal && "value" in freeVal && typeof freeVal.value === "string"
              ? freeVal.value
              : DEFAULT_CLOUD_AI_MODEL_FREE,
          ai_model_pro:
            proVal && "value" in proVal && typeof proVal.value === "string"
              ? proVal.value
              : DEFAULT_CLOUD_AI_MODEL_PRO,
          ai_daily_limit_free: parseRemoteInt(
            params.ai_daily_limit_free?.defaultValue,
            DEFAULT_FREE_AI_DAILY_LIMIT,
          ),
          ai_daily_limit_pro: parseRemoteInt(
            params.ai_daily_limit_pro?.defaultValue,
            DEFAULT_PRO_AI_DAILY_LIMIT,
          ),
          max_reports_free: parseRemoteInt(
            params.max_reports_free?.defaultValue,
            DEFAULT_FREE_MAX_REPORTS,
          ),
        },
      });
    } catch (err) {
      res.status(500).json({
        error: "REMOTE_CONFIG_UPDATE_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  },
);

// --- Cloud Project Snapshots (Pro) -----------------------------------------

const MAX_CLOUD_SNAPSHOT_BYTES = 25 * 1024 * 1024; // 25 MiB
const MAX_PRO_CLOUD_SNAPSHOTS = 100;

interface ProjectSnapshotDoc {
  id: string;
  ownerId: string;
  projectId: string;
  projectName: string;
  snapshotId: string;
  note: string;
  rootsCount: number;
  sizeBytes: number;
  storagePath: string;
  snapshotTime: string;
  createdAt: Timestamp;
}

async function requireProSnapshotUser(
  req: Request,
  res: Response,
  allowedMethod: "GET" | "POST" | "DELETE",
): Promise<{ uid: string; profile: UserProfile } | null> {
  setCorsHeaders(res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return null;
  }
  if (req.method !== allowedMethod) {
    res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
    return null;
  }

  const decoded = await verifyRequestAuth(req);
  if (!decoded) {
    res.status(401).json({ error: "UNAUTHORIZED", message: "Sign in to PhysPy Cloud first." });
    return null;
  }

  const profile = await ensureUserProfile(decoded.uid, decoded.email);
  if (rejectIfDisabled(profile, res)) return null;

  if (profile.plan !== "pro") {
    res.status(403).json({
      error: "PRO_REQUIRED",
      message: "Cloud project snapshots and cross-device project import require a Pro plan.",
      plan: profile.plan,
    });
    return null;
  }

  return { uid: decoded.uid, profile };
}

function getQueryString(req: Request, key: string, maxLen = 200): string {
  const raw = req.query[key];
  return typeof raw === "string" ? raw.trim().slice(0, maxLen) : "";
}

/**
 * POST /uploadProjectSnapshot?projectId=...&projectName=...&snapshotId=...&note=...&rootsCount=...&snapshotTime=...
 * Body: raw .tar.gz archive (application/octet-stream)
 */
export const uploadProjectSnapshot = onRequest(
  { region: REGION, invoker: "public", cors: false, maxInstances: 10 },
  async (req, res) => {
    const auth = await requireProSnapshotUser(req, res, "POST");
    if (!auth) return;

    const projectId = getQueryString(req, "projectId", 128);
    const projectName = getQueryString(req, "projectName", 160) || "Project";
    const snapshotId = getQueryString(req, "snapshotId", 128);
    const note = getQueryString(req, "note", 300);
    const snapshotTime = getQueryString(req, "snapshotTime", 64) || new Date().toISOString();
    const rootsCountRaw = Number.parseInt(getQueryString(req, "rootsCount", 16), 10);
    const rootsCount = Number.isFinite(rootsCountRaw) && rootsCountRaw > 0 ? rootsCountRaw : 1;

    if (!projectId || !snapshotId) {
      res.status(400).json({
        error: "INVALID_PARAMS",
        message: "Both projectId and snapshotId query parameters are required.",
      });
      return;
    }

    const archiveBuf = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.isBuffer(req.rawBody)
        ? req.rawBody
        : Buffer.alloc(0);

    if (archiveBuf.byteLength === 0) {
      res.status(400).json({ error: "EMPTY_ARCHIVE", message: "Snapshot archive body is empty." });
      return;
    }
    if (archiveBuf.byteLength > MAX_CLOUD_SNAPSHOT_BYTES) {
      res.status(413).json({
        error: "ARCHIVE_TOO_LARGE",
        message: `Snapshot archive exceeds ${Math.round(MAX_CLOUD_SNAPSHOT_BYTES / (1024 * 1024))} MiB limit.`,
      });
      return;
    }

    const db = getFirestore();
    const existingSnap = await db
      .collection("projectSnapshots")
      .where("ownerId", "==", auth.uid)
      .count()
      .get();
    const currentCount = existingSnap.data().count;
    if (currentCount >= MAX_PRO_CLOUD_SNAPSHOTS) {
      res.status(403).json({
        error: "QUOTA_EXCEEDED",
        message: `Cloud snapshot limit reached (${currentCount}/${MAX_PRO_CLOUD_SNAPSHOTS}). Delete older cloud snapshots first.`,
      });
      return;
    }

    const docId = generateReportId();
    const storagePath = `projectSnapshots/${auth.uid}/${docId}.tar.gz`;
    const bucket = getStorage().bucket();
    await bucket.file(storagePath).save(archiveBuf, {
      resumable: false,
      contentType: "application/gzip",
      metadata: {
        metadata: {
          ownerId: auth.uid,
          projectId,
          snapshotId,
        },
      },
    });

    await db.collection("projectSnapshots").doc(docId).set({
      id: docId,
      ownerId: auth.uid,
      projectId,
      projectName,
      snapshotId,
      note,
      rootsCount,
      sizeBytes: archiveBuf.byteLength,
      storagePath,
      snapshotTime,
      createdAt: FieldValue.serverTimestamp(),
    });

    res.status(200).json({
      id: docId,
      projectId,
      projectName,
      snapshotId,
      note,
      rootsCount,
      sizeBytes: archiveBuf.byteLength,
      snapshotTime,
    });
  },
);

/**
 * GET /listProjectSnapshots
 */
export const listProjectSnapshots = onRequest(
  { region: REGION, invoker: "public", cors: false, maxInstances: 10 },
  async (req, res) => {
    const auth = await requireProSnapshotUser(req, res, "GET");
    if (!auth) return;

    const db = getFirestore();
    const snap = await db
      .collection("projectSnapshots")
      .where("ownerId", "==", auth.uid)
      .get();

    const items = snap.docs
      .map((d) => {
        const data = d.data() as ProjectSnapshotDoc;
        const createdAtMs = data.createdAt?.toMillis?.() ?? 0;
        return {
          id: data.id || d.id,
          projectId: data.projectId,
          projectName: data.projectName,
          snapshotId: data.snapshotId,
          note: data.note ?? "",
          rootsCount: data.rootsCount ?? 1,
          sizeBytes: data.sizeBytes ?? 0,
          snapshotTime: data.snapshotTime ?? "",
          createdAt: createdAtMs ? new Date(createdAtMs).toISOString() : data.snapshotTime ?? "",
          _sortMs: createdAtMs,
        };
      })
      .sort((a, b) => b._sortMs - a._sortMs)
      .map(({ _sortMs: _, ...rest }) => rest);

    res.status(200).json({ snapshots: items });
  },
);

/**
 * GET /downloadProjectSnapshot?id=<cloudSnapshotId>
 */
export const downloadProjectSnapshot = onRequest(
  { region: REGION, invoker: "public", cors: false, maxInstances: 10 },
  async (req, res) => {
    const auth = await requireProSnapshotUser(req, res, "GET");
    if (!auth) return;

    const id = getQueryString(req, "id", 64);
    if (!id || !/^[A-Za-z0-9_-]{6,32}$/.test(id)) {
      res.status(400).json({ error: "INVALID_SNAPSHOT_ID" });
      return;
    }

    const db = getFirestore();
    const docSnap = await db.collection("projectSnapshots").doc(id).get();
    if (!docSnap.exists) {
      res.status(404).json({ error: "SNAPSHOT_NOT_FOUND" });
      return;
    }
    const doc = docSnap.data() as ProjectSnapshotDoc;
    if (doc.ownerId !== auth.uid) {
      res.status(403).json({ error: "FORBIDDEN" });
      return;
    }

    const bucket = getStorage().bucket();
    const [contents] = await bucket.file(doc.storagePath).download();
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", `attachment; filename="${id}.tar.gz"`);
    res.status(200).send(contents);
  },
);

/**
 * DELETE /deleteProjectSnapshot?id=<cloudSnapshotId>
 */
export const deleteProjectSnapshot = onRequest(
  { region: REGION, invoker: "public", cors: false, maxInstances: 10 },
  async (req, res) => {
    const auth = await requireProSnapshotUser(req, res, "DELETE");
    if (!auth) return;

    const id = getQueryString(req, "id", 64);
    if (!id || !/^[A-Za-z0-9_-]{6,32}$/.test(id)) {
      res.status(400).json({ error: "INVALID_SNAPSHOT_ID" });
      return;
    }

    const db = getFirestore();
    const ref = db.collection("projectSnapshots").doc(id);
    const docSnap = await ref.get();
    if (!docSnap.exists) {
      res.status(404).json({ error: "SNAPSHOT_NOT_FOUND" });
      return;
    }
    const doc = docSnap.data() as ProjectSnapshotDoc;
    if (doc.ownerId !== auth.uid) {
      res.status(403).json({ error: "FORBIDDEN" });
      return;
    }

    const bucket = getStorage().bucket();
    await bucket.file(doc.storagePath).delete({ ignoreNotFound: true });
    await ref.delete();

    res.status(200).json({ deleted: true, id });
  },
);
