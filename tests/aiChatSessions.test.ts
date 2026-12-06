import { describe, expect, it } from "vitest";
import {
  type AiChatSession,
  formatSessionRelativeTime,
  getSessionGroupKey,
  getSessionPreview,
  groupAndSortSessions,
  matchesSessionQuery,
} from "../src/aiChatSessions";

function makeSession(overrides: Partial<AiChatSession> = {}): AiChatSession {
  return {
    id: overrides.id ?? "s1",
    title: overrides.title ?? "Session 1",
    messages: overrides.messages ?? [],
    createdAt: overrides.createdAt ?? new Date(2026, 11, 3, 12, 0, 0).getTime(),
    updatedAt: overrides.updatedAt,
    pinned: overrides.pinned,
  };
}

describe("aiChatSessions", () => {
  const now = new Date(2026, 11, 3, 15, 30, 0).getTime(); // Dec 3, 2026 15:30

  it("classifies sessions into pinned, today, yesterday, last7days, and older", () => {
    const pinnedOld = makeSession({
      id: "pinned",
      pinned: true,
      createdAt: new Date(2026, 9, 1, 10, 0).getTime(),
    });
    const today = makeSession({
      id: "today",
      createdAt: new Date(2026, 11, 3, 0, 15).getTime(),
    });
    const yesterday = makeSession({
      id: "yesterday",
      createdAt: new Date(2026, 11, 2, 23, 50).getTime(),
    });
    const last7 = makeSession({
      id: "last7",
      createdAt: new Date(2026, 10, 28, 14, 0).getTime(),
    });
    const older = makeSession({
      id: "older",
      createdAt: new Date(2026, 10, 20, 9, 0).getTime(),
    });

    expect(getSessionGroupKey(pinnedOld, now)).toBe("pinned");
    expect(getSessionGroupKey(today, now)).toBe("today");
    expect(getSessionGroupKey(yesterday, now)).toBe("yesterday");
    expect(getSessionGroupKey(last7, now)).toBe("last7days");
    expect(getSessionGroupKey(older, now)).toBe("older");
  });

  it("uses updatedAt over createdAt for chronological grouping and sorting", () => {
    const oldCreatedRecentlyUpdated = makeSession({
      id: "a",
      createdAt: new Date(2026, 10, 1, 10, 0).getTime(),
      updatedAt: new Date(2026, 11, 3, 15, 0).getTime(),
    });
    const newerCreatedOlderUpdate = makeSession({
      id: "b",
      createdAt: new Date(2026, 11, 3, 11, 0).getTime(),
      updatedAt: new Date(2026, 11, 3, 12, 0).getTime(),
    });

    const groups = groupAndSortSessions(
      [newerCreatedOlderUpdate, oldCreatedRecentlyUpdated],
      "",
      now,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe("today");
    expect(groups[0].sessions.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("filters sessions in real time by title or message content", () => {
    const s1 = makeSession({
      id: "s1",
      title: "Harmonic Oscillator",
      messages: [{ role: "user", content: "Solve d2x/dt2 + omega^2 x = 0" }],
    });
    const s2 = makeSession({
      id: "s2",
      title: "Thermodynamics",
      messages: [
        { role: "user", content: "Explain Carnot efficiency" },
        { role: "assistant", content: "The Carnot cycle uses adiabatic and isothermal steps." },
      ],
    });

    expect(matchesSessionQuery(s1, "harmonic")).toBe(true);
    expect(matchesSessionQuery(s1, "omega")).toBe(true);
    expect(matchesSessionQuery(s1, "carnot")).toBe(false);
    expect(matchesSessionQuery(s2, "ADIABATIC")).toBe(true);
  });

  it("extracts matching message snippet when searching and last message otherwise", () => {
    const sess = makeSession({
      title: "Kinematics",
      messages: [
        { role: "user", content: "How do I compute projectile range with air resistance?" },
        { role: "assistant", content: "Use numerical integration with scipy.integrate.solve_ivp." },
      ],
    });

    const defaultPreview = getSessionPreview(sess);
    expect(defaultPreview.matchedInMessage).toBe(false);
    expect(defaultPreview.text).toContain("solve_ivp");

    const searchPreview = getSessionPreview(sess, "projectile");
    expect(searchPreview.matchedInMessage).toBe(true);
    expect(searchPreview.text.toLowerCase()).toContain("projectile");

    const emptyPreview = getSessionPreview(makeSession({ messages: [] }));
    expect(emptyPreview.text).toBe("Empty conversation");
  });

  it("handles 25+ sessions smoothly and puts pinned group first", () => {
    const many: AiChatSession[] = [];
    for (let i = 0; i < 25; i++) {
      many.push(
        makeSession({
          id: `s_${i}`,
          title: `Physics Topic ${i}`,
          pinned: i === 3 || i === 18,
          createdAt: now - i * 12 * 3_600_000,
          messages: [{ role: "user", content: i === 18 ? "Special keyword: lagrangian" : `Msg ${i}` }],
        }),
      );
    }

    const allGroups = groupAndSortSessions(many, "", now);
    expect(allGroups[0].key).toBe("pinned");
    expect(allGroups[0].sessions.map((s) => s.id)).toEqual(["s_3", "s_18"]);
    const totalRendered = allGroups.reduce((acc, g) => acc + g.sessions.length, 0);
    expect(totalRendered).toBe(25);

    const filtered = groupAndSortSessions(many, "lagrangian", now);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].key).toBe("pinned");
    expect(filtered[0].sessions[0].id).toBe("s_18");
  });

  it("formats relative timestamps cleanly", () => {
    expect(formatSessionRelativeTime(new Date(2026, 11, 3, 9, 5).getTime(), now)).toBe("09:05");
    expect(formatSessionRelativeTime(new Date(2026, 11, 2, 18, 0).getTime(), now)).toBe("Yesterday");
    expect(formatSessionRelativeTime(new Date(2026, 10, 10, 12, 0).getTime(), now)).toBe("Nov 10");
  });
});
