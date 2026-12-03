import type { MenuAction } from "../types";

export interface ContextMenuController {
  open: (x: number, y: number, items: MenuAction[]) => void;
  close: () => void;
}

export function createContextMenuController(
  contextMenuEl: HTMLDivElement,
  contextMenuGroupEl: HTMLDivElement,
): ContextMenuController {
  // Fallback for browsers without native `focusgroup` support
  if (!("focusGroup" in HTMLElement.prototype)) {
    contextMenuGroupEl.setAttribute("role", "menu");
    contextMenuGroupEl.addEventListener(
      "keydown",
      (event) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const items = [...contextMenuGroupEl.querySelectorAll<HTMLButtonElement>("button")].filter(
          (item) => !item.disabled && item.getAttribute("aria-disabled") !== "true",
        );
        if (items.length === 0) return;
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
        event.preventDefault();
        event.stopImmediatePropagation();
        items[next].focus({ preventScroll: true });
      },
      true,
    );
  }

  let contextMenuOpenedAt = 0;
  let activeSubmenuEl: HTMLDivElement | null = null;
  let activeSubmenuTrigger: HTMLButtonElement | null = null;

  function closeContextSubmenu() {
    if (activeSubmenuEl) {
      activeSubmenuEl.remove();
      activeSubmenuEl = null;
    }
    if (activeSubmenuTrigger) {
      activeSubmenuTrigger.setAttribute("aria-expanded", "false");
      activeSubmenuTrigger = null;
    }
  }

  function closeContextMenu() {
    closeContextSubmenu();
    if (contextMenuEl.matches(":popover-open")) {
      contextMenuEl.hidePopover();
    }
  }

  window.addEventListener(
    "pointerdown",
    (e) => {
      if (performance.now() - contextMenuOpenedAt < 150) return;
      if (
        contextMenuEl.matches(":popover-open") &&
        !contextMenuEl.contains(e.target as Node)
      ) {
        closeContextMenu();
      }
    },
    true,
  );

  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && contextMenuEl.matches(":popover-open")) {
        e.preventDefault();
        closeContextMenu();
      }
    },
    true,
  );

  window.addEventListener("resize", closeContextMenu);

  function populateMenuContainer(
    container: HTMLElement,
    items: MenuAction[],
    isSubmenu: boolean,
  ) {
    container.innerHTML = "";
    for (const item of items) {
      if (item.separator) {
        container.append(document.createElement("hr"));
        continue;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      if (!("focusGroup" in HTMLElement.prototype) || isSubmenu) {
        btn.setAttribute("role", "menuitem");
      }
      if (item.danger) btn.classList.add("danger");
      if (item.disabled) btn.disabled = true;

      const lbl = document.createElement("span");
      lbl.textContent = item.label ?? "";
      btn.append(lbl);

      const hasChildren = Boolean(item.children && item.children.length > 0);
      if (hasChildren) {
        btn.setAttribute("aria-haspopup", "menu");
        btn.setAttribute("aria-expanded", "false");
        const arrow = document.createElement("span");
        arrow.className = "hint submenu-arrow";
        arrow.setAttribute("aria-hidden", "true");
        arrow.textContent = "▸";
        btn.append(arrow);
      } else if (item.shortcut) {
        const hint = document.createElement("span");
        hint.className = "hint";
        hint.setAttribute("aria-hidden", "true");
        hint.textContent = item.shortcut;
        btn.append(hint);
      }

      const openChildSubmenu = (focusFirstChild: boolean) => {
        if (!hasChildren || btn.disabled || !item.children) return;
        if (activeSubmenuTrigger === btn && activeSubmenuEl) {
          if (focusFirstChild) {
            activeSubmenuEl
              .querySelector<HTMLButtonElement>("button:not([disabled])")
              ?.focus({ preventScroll: true });
          }
          return;
        }
        closeContextSubmenu();
        const sub = document.createElement("div");
        sub.className = "context-submenu";
        sub.setAttribute("role", "menu");
        populateMenuContainer(sub, item.children, true);
        contextMenuEl.append(sub);
        activeSubmenuEl = sub;
        activeSubmenuTrigger = btn;
        btn.setAttribute("aria-expanded", "true");

        const triggerRect = btn.getBoundingClientRect();
        const subRect = sub.getBoundingClientRect();
        let left = triggerRect.right - 2;
        if (left + subRect.width > window.innerWidth - 6) {
          left = Math.max(4, triggerRect.left - subRect.width + 2);
        }
        let top = triggerRect.top - 4;
        if (top + subRect.height > window.innerHeight - 6) {
          top = Math.max(4, window.innerHeight - subRect.height - 6);
        }
        sub.style.left = `${left}px`;
        sub.style.top = `${top}px`;

        if (focusFirstChild) {
          sub
            .querySelector<HTMLButtonElement>("button:not([disabled])")
            ?.focus({ preventScroll: true });
        }
      };

      btn.addEventListener("pointermove", () => {
        if (!btn.disabled) btn.focus({ preventScroll: true });
        if (!isSubmenu) {
          if (hasChildren && !btn.disabled) {
            openChildSubmenu(false);
          } else {
            closeContextSubmenu();
          }
        }
      });

      if (hasChildren) {
        btn.addEventListener("keydown", (e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            e.stopPropagation();
            openChildSubmenu(true);
          }
        });
      }

      if (isSubmenu) {
        btn.addEventListener("keydown", (e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            e.stopPropagation();
            const trigger = activeSubmenuTrigger;
            closeContextSubmenu();
            trigger?.focus({ preventScroll: true });
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            const siblings = [
              ...container.querySelectorAll<HTMLButtonElement>("button:not([disabled])"),
            ];
            if (siblings.length === 0) return;
            const idx = siblings.indexOf(btn);
            const nextIdx =
              (idx + (e.key === "ArrowUp" ? -1 : 1) + siblings.length) % siblings.length;
            siblings[nextIdx].focus({ preventScroll: true });
          }
        });
      }

      btn.addEventListener("click", (e) => {
        // Ignore stray click generated when releasing macOS Ctrl+click that opened the menu
        if (e.ctrlKey && performance.now() - contextMenuOpenedAt < 300) {
          return;
        }
        if (hasChildren) {
          e.stopPropagation();
          openChildSubmenu(true);
          return;
        }
        closeContextMenu();
        void item.run?.();
      });
      container.append(btn);
    }
  }

  function open(x: number, y: number, items: MenuAction[]) {
    contextMenuOpenedAt = performance.now();
    closeContextSubmenu();
    populateMenuContainer(contextMenuGroupEl, items, false);

    const targetX = x + 2;
    const targetY = y + 2;
    contextMenuEl.style.left = `${targetX}px`;
    contextMenuEl.style.top = `${targetY}px`;
    if (!contextMenuEl.matches(":popover-open")) {
      contextMenuEl.showPopover();
    }

    // Clamp inside viewport so the menu never clips off-screen
    const rect = contextMenuEl.getBoundingClientRect();
    const clampedX = Math.max(4, Math.min(targetX, window.innerWidth - rect.width - 6));
    const clampedY = Math.max(4, Math.min(targetY, window.innerHeight - rect.height - 6));
    contextMenuEl.style.left = `${clampedX}px`;
    contextMenuEl.style.top = `${clampedY}px`;

    const firstBtn = contextMenuGroupEl.querySelector<HTMLButtonElement>("button:not([disabled])");
    firstBtn?.focus({ preventScroll: true });
  }

  return { open, close: closeContextMenu };
}
