// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import {
  KEYBINDING_ACTIONS,
  UNBOUND_KEY,
  eventToKeybinding,
  findAllKeybindingConflicts,
  findConflictsForKey,
  formatKeybindingBadge,
  formatKeybindingLabel,
  getKeybinding,
  getKeybindingOverrides,
  isKeybindingDisabled,
  matchesKeybinding,
  normalizeKeybinding,
  resetAllKeybindings,
  setKeybindingOverride,
  setKeybindingOverrides,
  subscribeKeybindings,
} from "../src/keybindingsRegistry";
import { createEditor, reconfigureEditorKeybindings } from "../src/editor/setup";

describe("keybindingsRegistry", () => {
  beforeEach(() => {
    resetAllKeybindings();
  });

  it("has unique action IDs and no default conflicts", () => {
    const ids = KEYBINDING_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    const defaultConflicts = findAllKeybindingConflicts({});
    expect(defaultConflicts.size).toBe(0);
  });

  it("normalizes keybinding strings canonically", () => {
    expect(normalizeKeybinding("cmd+shift+K")).toBe("Mod-Shift-k");
    expect(normalizeKeybinding("Shift-Alt-F")).toBe("Alt-Shift-f");
    expect(normalizeKeybinding("Mod-Enter")).toBe("Mod-Enter");
    expect(normalizeKeybinding("ctrl+space")).toBe("Ctrl-Space");
    expect(normalizeKeybinding("Mod--")).toBe("Mod--");
    expect(normalizeKeybinding("f10")).toBe("F10");
  });

  it("converts KeyboardEvents and matches bindings for Mac and non-Mac", () => {
    const macEvent = new KeyboardEvent("keydown", {
      key: "k",
      code: "KeyK",
      metaKey: true,
      shiftKey: true,
    });
    expect(eventToKeybinding(macEvent, true)).toBe("Mod-Shift-k");
    expect(matchesKeybinding(macEvent, "Mod-Shift-k", true)).toBe(true);
    expect(matchesKeybinding(macEvent, "Mod-Shift-k", false)).toBe(true);

    const winEvent = new KeyboardEvent("keydown", {
      key: "k",
      code: "KeyK",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(eventToKeybinding(winEvent, false)).toBe("Mod-Shift-k");
    expect(matchesKeybinding(winEvent, "Mod-Shift-k", false)).toBe(true);

    const altSpace = new KeyboardEvent("keydown", {
      key: "\u00a0",
      code: "Space",
      altKey: true,
    });
    expect(eventToKeybinding(altSpace, true)).toBe("Alt-Space");
    expect(matchesKeybinding(altSpace, "Alt-Space", true)).toBe(true);

    const modifierOnly = new KeyboardEvent("keydown", { key: "Meta", metaKey: true });
    expect(eventToKeybinding(modifierOnly, true)).toBeNull();
  });

  it("formats badges and labels for Mac and non-Mac", () => {
    expect(formatKeybindingBadge("Mod-Shift-k", true)).toBe("⇧⌘K");
    expect(formatKeybindingBadge("Mod-Enter", true)).toBe("⌘↵");
    expect(formatKeybindingBadge("Mod-Shift-k", false)).toBe("Shift+Ctrl+K");
    expect(formatKeybindingLabel("Mod-Shift-k", true)).toBe("Shift+Cmd+K");
    expect(formatKeybindingLabel("Mod-Shift-k", false)).toBe("Shift+Ctrl+K");
  });

  it("manages overrides, notifications, and resets", () => {
    const listener = vi.fn();
    const unsub = subscribeKeybindings(listener);

    setKeybindingOverride("save_file", "Mod-Alt-s");
    expect(getKeybinding("save_file")).toBe("Mod-Alt-s");
    expect(getKeybindingOverrides()).toEqual({ save_file: "Mod-Alt-s" });
    expect(listener).toHaveBeenCalledTimes(1);

    // Setting back to default removes the override
    setKeybindingOverride("save_file", "Mod-s");
    expect(getKeybindingOverrides()).toEqual({});

    setKeybindingOverrides({
      toggle_ai_chat: "Mod-Shift-a",
      unknown_action: "Mod-x",
    });
    expect(getKeybindingOverrides()).toEqual({ toggle_ai_chat: "Mod-Shift-a" });
    expect(getKeybinding("toggle_ai_chat")).toBe("Mod-Shift-a");

    resetAllKeybindings();
    expect(getKeybinding("toggle_ai_chat")).toBe("Mod-Shift-k");
    expect(getKeybindingOverrides()).toEqual({});
    unsub();
  });

  it("detects conflicts respecting scopes", () => {
    const conflicts = findConflictsForKey("toggle_ai_chat", "Mod-s", {});
    expect(conflicts.map((c) => c.id)).toContain("save_file");

    // debug scope vs editor scope should not conflict
    const debugVsEditor = findConflictsForKey("debug_step_over", "Mod-Enter", {});
    expect(debugVsEditor.some((c) => c.id === "run_cell")).toBe(false);
  });

  it("supports disabling/unbinding shortcuts without conflicts", () => {
    setKeybindingOverride("voice_ptt", UNBOUND_KEY);
    expect(getKeybinding("voice_ptt")).toBe("");
    expect(isKeybindingDisabled("voice_ptt")).toBe(true);
    expect(getKeybindingOverrides()).toEqual({ voice_ptt: UNBOUND_KEY });

    const altSpace = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      altKey: true,
    });
    expect(matchesKeybinding(altSpace, getKeybinding("voice_ptt"), true)).toBe(false);
    expect(findAllKeybindingConflicts({ voice_ptt: UNBOUND_KEY }).size).toBe(0);

    // Resetting restores default
    setKeybindingOverride("voice_ptt", null);
    expect(isKeybindingDisabled("voice_ptt")).toBe(false);
    expect(getKeybinding("voice_ptt")).toBe("Alt-Space");
  });

  it("reconfigures CodeMirror keymap compartment dynamically", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const runSpy = vi.fn(() => true);
    const view = createEditor({
      parent,
      doc: "x = 1",
      keys: [{ actionId: "run_cell", run: runSpy }],
    });

    // Default Mod-Enter triggers runSpy (in jsdom non-Mac, Mod = ctrlKey)
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
    expect(runSpy).toHaveBeenCalledTimes(1);

    // Change run_cell to F9 and reconfigure
    setKeybindingOverride("run_cell", "F9");
    reconfigureEditorKeybindings(view);

    // Old shortcut no longer fires runSpy
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
    expect(runSpy).toHaveBeenCalledTimes(1);

    // New shortcut F9 fires runSpy
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F9", bubbles: true }),
    );
    expect(runSpy).toHaveBeenCalledTimes(2);

    view.destroy();
    parent.remove();
  });
});
