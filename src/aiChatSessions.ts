import type * as backend from "./backend";

export interface AiChatSession {
  id: string;
  title: string;
  messages: backend.AiChatMessage[];
  attachedFiles?: string[];
  /**
   * Optional per-attached-.ppy-file cell filter (sorted unique 0-based cell indices).
   * When omitted/undefined for a file key, the entire file is included (default).
   */
  attachedFileCells?: Record<string, number[]>;
  appliedEdits?: Record<string, string>;
  createdAt: number;
  updatedAt?: number;
  pinned?: boolean;
}

export type SessionGroupKey = "pinned" | "today" | "yesterday" | "last7days" | "older";

export const SESSION_GROUP_ORDER: readonly SessionGroupKey[] = [
  "pinned",
  "today",
  "yesterday",
  "last7days",
  "older",
];

export const SESSION_GROUP_LABELS: Record<SessionGroupKey, string> = {
  pinned: "Pinned",
  today: "Today",
  yesterday: "Yesterday",
  last7days: "Last 7 days",
  older: "Older",
};

export interface SessionGroup {
  key: SessionGroupKey;
  label: string;
  sessions: AiChatSession[];
}

export interface SessionPreview {
  text: string;
  matchedInMessage: boolean;
}

const MS_PER_DAY = 86_400_000;

export function getSessionTimestamp(session: AiChatSession): number {
  return session.updatedAt ?? session.createdAt;
}

export function getSessionGroupKey(session: AiChatSession, nowMs: number = Date.now()): SessionGroupKey {
  if (session.pinned) return "pinned";
  const ts = getSessionTimestamp(session);
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const startOfYesterday = startOfToday - MS_PER_DAY;
  const startOf7DaysAgo = startOfToday - 6 * MS_PER_DAY;

  if (ts >= startOfToday) return "today";
  if (ts >= startOfYesterday) return "yesterday";
  if (ts >= startOf7DaysAgo) return "last7days";
  return "older";
}

export function matchesSessionQuery(session: AiChatSession, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (session.title.toLowerCase().includes(q)) return true;
  return session.messages.some((m) => m.content.toLowerCase().includes(q));
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
}

export function getSessionPreview(
  session: AiChatSession,
  query = "",
  maxLen = 90,
): SessionPreview {
  const q = query.trim().toLowerCase();
  if (q) {
    const matchedMsg = session.messages.find((m) => m.content.toLowerCase().includes(q));
    if (matchedMsg) {
      const normalized = normalizeWhitespace(matchedMsg.content);
      const lower = normalized.toLowerCase();
      const idx = lower.indexOf(q);
      if (idx !== -1 && normalized.length > maxLen) {
        const half = Math.floor((maxLen - q.length) / 2);
        const start = Math.max(0, idx - half);
        const end = Math.min(normalized.length, start + maxLen);
        const prefix = start > 0 ? "…" : "";
        const suffix = end < normalized.length ? "…" : "";
        return {
          text: `${prefix}${normalized.slice(start, end).trim()}${suffix}`,
          matchedInMessage: true,
        };
      }
      return {
        text: truncateText(normalized, maxLen),
        matchedInMessage: true,
      };
    }
  }

  if (session.messages.length === 0) {
    return { text: "Empty conversation", matchedInMessage: false };
  }

  const last = session.messages[session.messages.length - 1];
  const normalized = normalizeWhitespace(last.content);
  if (!normalized) {
    return { text: "Empty message", matchedInMessage: false };
  }
  return {
    text: truncateText(normalized, maxLen),
    matchedInMessage: false,
  };
}

export function formatSessionRelativeTime(timestampMs: number, nowMs: number = Date.now()): string {
  const date = new Date(timestampMs);
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const startOfYesterday = startOfToday - MS_PER_DAY;
  const startOf7DaysAgo = startOfToday - 6 * MS_PER_DAY;

  if (timestampMs >= startOfToday) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }
  if (timestampMs >= startOfYesterday) {
    return "Yesterday";
  }
  if (timestampMs >= startOf7DaysAgo) {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return days[date.getDay()] ?? "This week";
  }
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mon = months[date.getMonth()] ?? "";
  if (date.getFullYear() === nowDate.getFullYear()) {
    return `${mon} ${date.getDate()}`;
  }
  return `${mon} ${date.getDate()}, ${date.getFullYear()}`;
}

export function groupAndSortSessions(
  sessions: readonly AiChatSession[],
  query = "",
  nowMs: number = Date.now(),
): SessionGroup[] {
  const buckets = new Map<SessionGroupKey, AiChatSession[]>();
  for (const key of SESSION_GROUP_ORDER) {
    buckets.set(key, []);
  }

  for (const session of sessions) {
    if (!matchesSessionQuery(session, query)) continue;
    const key = getSessionGroupKey(session, nowMs);
    buckets.get(key)!.push(session);
  }

  const result: SessionGroup[] = [];
  for (const key of SESSION_GROUP_ORDER) {
    const list = buckets.get(key)!;
    if (list.length === 0) continue;
    list.sort((a, b) => {
      const diff = getSessionTimestamp(b) - getSessionTimestamp(a);
      if (diff !== 0) return diff;
      return b.createdAt - a.createdAt;
    });
    result.push({
      key,
      label: SESSION_GROUP_LABELS[key],
      sessions: list,
    });
  }

  return result;
}
