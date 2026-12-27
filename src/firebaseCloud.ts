import { initializeApp, type FirebaseApp } from "firebase/app";
import { getAnalytics, isSupported as isAnalyticsSupported } from "firebase/analytics";
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || "",
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || "",
  projectId: env.VITE_FIREBASE_PROJECT_ID || "",
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || "",
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || "",
  appId: env.VITE_FIREBASE_APP_ID || "",
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID || "",
};

export function isCloudConfigured(): boolean {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId);
}

function getFunctionsBaseUrl(): string {
  const override = env.VITE_FIREBASE_FUNCTIONS_URL;
  if (override) return override.replace(/\/+$/, "");
  if (firebaseConfig.projectId) {
    return `https://us-central1-${firebaseConfig.projectId}.cloudfunctions.net`;
  }
  return "";
}

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (!isCloudConfigured()) {
    throw new Error(
      "PhysPy Cloud is not configured in this build (missing VITE_FIREBASE_* environment variables).",
    );
  }
  if (!appInstance) {
    appInstance = initializeApp(firebaseConfig);
    if (typeof window !== "undefined") {
      isAnalyticsSupported()
        .then((supported) => {
          if (supported && appInstance) {
            getAnalytics(appInstance);
          }
        })
        .catch(() => {});
    }
  }
  return appInstance;
}

export function getFirebaseAuth(): Auth {
  if (!authInstance) {
    authInstance = getAuth(getFirebaseApp());
  }
  return authInstance;
}

export function onCloudAuthChange(callback: (user: User | null) => void): () => void {
  if (!isCloudConfigured()) {
    return () => {};
  }
  return onAuthStateChanged(getFirebaseAuth(), callback);
}

export function getCurrentCloudUser(): User | null {
  if (!isCloudConfigured()) return null;
  return getFirebaseAuth().currentUser;
}

export async function signInCloud(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(getFirebaseAuth(), email, password);
  return cred.user;
}

export async function signUpCloud(email: string, password: string): Promise<User> {
  const cred = await createUserWithEmailAndPassword(getFirebaseAuth(), email, password);
  return cred.user;
}

export async function signOutCloud(): Promise<void> {
  if (!isCloudConfigured()) return;
  await signOut(getFirebaseAuth());
}

async function getRequiredIdToken(): Promise<string> {
  const user = getFirebaseAuth().currentUser;
  if (!user) {
    throw new Error("Sign in to PhysPy Cloud first.");
  }
  return user.getIdToken();
}

export interface PublishReportRequest {
  html: string;
  title: string;
  notebookName: string;
  reportId?: string;
}

export interface PublishReportResponse {
  reportId: string;
  url: string;
  title: string;
  notebookName: string;
  sizeBytes: number;
  isUpdate: boolean;
}

export interface PublishedReportItem {
  reportId: string;
  url: string;
  title: string;
  notebookName: string;
  sizeBytes: number;
  views: number;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface ListReportsResponse {
  plan: "free" | "pro";
  maxReports: number;
  reportsCount: number;
  reports: PublishedReportItem[];
}

async function parseErrorResponse(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { message?: string; error?: string };
    return data.message || data.error || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function cloudFetch(endpoint: string, init: RequestInit): Promise<Response> {
  const baseUrl = getFunctionsBaseUrl();
  if (!baseUrl) {
    throw new Error(
      "PhysPy Cloud Functions URL is not configured (missing VITE_FIREBASE_PROJECT_ID / VITE_FIREBASE_FUNCTIONS_URL).",
    );
  }
  const url = `${baseUrl}/${endpoint}`;
  try {
    return await fetch(url, init);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    if (/load failed|failed to fetch|networkerror|network request failed/i.test(raw)) {
      throw new Error(
        `Cannot reach PhysPy Cloud (${endpoint} at ${url}): ${raw}. Check your internet connection or ensure the Cloud Function is deployed.`,
      );
    }
    throw err instanceof Error ? err : new Error(raw);
  }
}

export async function publishHtmlReport(
  payload: PublishReportRequest,
): Promise<PublishReportResponse> {
  const token = await getRequiredIdToken();
  const res = await fetch(`${getFunctionsBaseUrl()}/publishReport`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
  return (await res.json()) as PublishReportResponse;
}

export async function listMyPublishedReports(): Promise<ListReportsResponse> {
  const token = await getRequiredIdToken();
  const res = await fetch(`${getFunctionsBaseUrl()}/listMyReports`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
  return (await res.json()) as ListReportsResponse;
}

export async function deletePublishedReport(reportId: string): Promise<void> {
  const token = await getRequiredIdToken();
  const res = await fetch(
    `${getFunctionsBaseUrl()}/deleteReport?reportId=${encodeURIComponent(reportId)}`,
    {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
}

export interface CloudAccountStatus {
  uid: string;
  email: string | null;
  plan: "free" | "pro";
  maxReports: number;
  reportsCount: number;
  aiDailyLimit: number;
  aiRequestsToday: number;
  aiTokensTotal: number;
}

export async function getCloudAccountStatus(): Promise<CloudAccountStatus> {
  const token = await getRequiredIdToken();
  const res = await fetch(`${getFunctionsBaseUrl()}/getCloudAccountStatus`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
  return (await res.json()) as CloudAccountStatus;
}

export interface CloudAiAssistParams {
  prompt: string;
  cellSource: string;
  contextBefore: string;
  exports: Record<string, string>;
  extraSystemPrompt?: string;
  model?: string;
  mode?: "code" | "proofread";
  format?: "markdown" | "latex";
}

export interface CloudAiAssistResult {
  code: string;
  explanation?: string;
  model?: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
  total_tokens?: number | null;
}

export async function callCloudAiAssist(
  params: CloudAiAssistParams,
): Promise<CloudAiAssistResult> {
  const token = await getRequiredIdToken();
  const res = await fetch(`${getFunctionsBaseUrl()}/cloudAiAssist`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
  return (await res.json()) as CloudAiAssistResult;
}

export interface CloudAiChatContextFile {
  path: string;
  content: string;
  editable?: boolean;
}

export interface CloudAiChatParams {
  messages: { role: string; content: string }[];
  notebookSource: string;
  exports: Record<string, string>;
  contextFiles?: CloudAiChatContextFile[];
  extraSystemPrompt?: string;
  model?: string;
}

export interface CloudAiChatResult {
  reply: string;
  model?: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
  total_tokens?: number | null;
}

export async function callCloudAiChat(
  params: CloudAiChatParams,
): Promise<CloudAiChatResult> {
  const token = await getRequiredIdToken();
  const res = await fetch(`${getFunctionsBaseUrl()}/cloudAiChat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
  return (await res.json()) as CloudAiChatResult;
}

export type VoiceTargetCell = "new_cell" | "current_cell";

export interface CloudVoiceRefineParams {
  transcript?: string;
  audioBase64?: string;
  audioMimeType?: string;
  dictionaryTerms: string[];
  hasActiveCell: boolean;
  activeCellPreview?: string;
}

export interface CloudVoiceRefineResult {
  transcript: string;
  refinedPrompt: string;
  target: VoiceTargetCell;
  useContext: boolean;
  model?: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
  total_tokens?: number | null;
}

export async function callCloudVoiceRefine(
  params: CloudVoiceRefineParams,
): Promise<CloudVoiceRefineResult> {
  const token = await getRequiredIdToken();
  const res = await cloudFetch("cloudVoiceRefine", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
  return (await res.json()) as CloudVoiceRefineResult;
}

// --- Cloud Project Snapshots (Pro) -----------------------------------------

export interface CloudProjectSnapshotItem {
  id: string;
  projectId: string;
  projectName: string;
  snapshotId: string;
  note: string;
  rootsCount: number;
  sizeBytes: number;
  snapshotTime: string;
  createdAt?: string;
}

export async function uploadProjectSnapshot(
  params: {
    projectId: string;
    projectName: string;
    snapshotId: string;
    note?: string;
    rootsCount: number;
    snapshotTime?: string;
  },
  archiveBytes: Uint8Array,
  onProgress?: (loaded: number, total: number) => void,
): Promise<CloudProjectSnapshotItem> {
  const token = await getRequiredIdToken();
  const baseUrl = getFunctionsBaseUrl();
  if (!baseUrl) {
    throw new Error(
      "PhysPy Cloud Functions URL is not configured (missing VITE_FIREBASE_PROJECT_ID / VITE_FIREBASE_FUNCTIONS_URL).",
    );
  }
  const query = new URLSearchParams({
    projectId: params.projectId,
    projectName: params.projectName,
    snapshotId: params.snapshotId,
    note: params.note ?? "",
    rootsCount: String(params.rootsCount),
    snapshotTime: params.snapshotTime ?? new Date().toISOString(),
  });
  const url = `${baseUrl}/uploadProjectSnapshot?${query.toString()}`;
  const bodyBytes = new Uint8Array(archiveBytes.byteLength);
  bodyBytes.set(archiveBytes);

  if (typeof XMLHttpRequest !== "undefined") {
    return new Promise<CloudProjectSnapshotItem>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.setRequestHeader("Authorization", `Bearer ${token}`);

      xhr.upload.onprogress = (ev) => {
        if (onProgress) {
          const total = ev.lengthComputable && ev.total > 0 ? ev.total : bodyBytes.byteLength;
          onProgress(ev.loaded, total);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as CloudProjectSnapshotItem);
          } catch {
            reject(new Error("Invalid JSON response from uploadProjectSnapshot"));
          }
        } else {
          try {
            const parsed = JSON.parse(xhr.responseText) as { message?: string; error?: string };
            reject(new Error(parsed.message || parsed.error || `HTTP ${xhr.status}`));
          } catch {
            reject(new Error(`HTTP ${xhr.status}`));
          }
        }
      };

      xhr.onerror = () => {
        reject(new Error(`Cannot reach PhysPy Cloud (uploadProjectSnapshot at ${url}).`));
      };

      xhr.send(bodyBytes.buffer);
    });
  }

  const res = await cloudFetch(`uploadProjectSnapshot?${query.toString()}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      Authorization: `Bearer ${token}`,
    },
    body: bodyBytes.buffer,
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
  return (await res.json()) as CloudProjectSnapshotItem;
}

export async function listCloudProjectSnapshots(): Promise<CloudProjectSnapshotItem[]> {
  const token = await getRequiredIdToken();
  const res = await cloudFetch("listProjectSnapshots", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
  const data = (await res.json()) as { snapshots?: CloudProjectSnapshotItem[] };
  return Array.isArray(data.snapshots) ? data.snapshots : [];
}

export async function downloadCloudProjectSnapshot(
  id: string,
  onProgress?: (loaded: number, total: number) => void,
  fallbackTotalBytes = 0,
): Promise<Uint8Array> {
  const token = await getRequiredIdToken();
  const res = await cloudFetch(`downloadProjectSnapshot?id=${encodeURIComponent(id)}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }

  const contentLen = Number.parseInt(res.headers.get("content-length") ?? "0", 10);
  const total = Number.isFinite(contentLen) && contentLen > 0 ? contentLen : fallbackTotalBytes;

  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = await res.arrayBuffer();
    const arr = new Uint8Array(buf);
    onProgress?.(arr.byteLength, arr.byteLength);
    return arr;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, total);
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress?.(loaded, loaded || total);
  return combined;
}

export async function deleteCloudProjectSnapshot(id: string): Promise<void> {
  const token = await getRequiredIdToken();
  const res = await cloudFetch(`deleteProjectSnapshot?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res));
  }
}
