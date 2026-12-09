import { keys, readStored } from "./workspace";

export const SIDEBAR_MIN_WIDTH = 180;
export const SIDEBAR_MAX_WIDTH = 560;

export interface SidebarLayout {
  /** Pixel width chosen by the user, or null to follow the responsive default. */
  width: number | null;
  collapsed: boolean;
  compact: boolean;
}

/** Keeps a sidebar width readable while leaving room for the workspace. */
export function clampWidth(width: number, viewport = 1280): number {
  const maximum = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(viewport * 0.6)));
  const value = Number.isFinite(width) ? Math.round(width) : SIDEBAR_MIN_WIDTH;
  return Math.min(Math.max(value, SIDEBAR_MIN_WIDTH), maximum);
}

export function parseLayout(value: unknown): SidebarLayout {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { width: null, collapsed: false, compact: false };
  }
  const data = value as Record<string, unknown>;
  const width = typeof data.width === "number" && Number.isFinite(data.width) && data.width > 0 ? data.width : null;
  return { width, collapsed: data.collapsed === true, compact: data.compact === true };
}

/** Wires the Session Manager width, collapse and compact controls. */
export function bindSidebarLayout() {
  const found = {
    shell: document.querySelector<HTMLElement>(".app-shell"),
    sidebar: document.getElementById("session-sidebar"),
    resizer: document.getElementById("sidebar-resizer"),
    expand: document.getElementById("sidebar-expand"),
    collapse: document.getElementById("collapse-sidebar"),
    compact: document.getElementById("toggle-device-compact"),
  };
  if (!found.shell || !found.sidebar || !found.resizer || !found.expand || !found.collapse || !found.compact) return;
  const { shell, sidebar, resizer, expand, collapse, compact } = found as {
    shell: HTMLElement; sidebar: HTMLElement; resizer: HTMLElement;
    expand: HTMLButtonElement; collapse: HTMLButtonElement; compact: HTMLButtonElement;
  };

  const layout = parseLayout(readStored<unknown>(keys.sidebar, null));
  if (layout.width !== null) layout.width = clampWidth(layout.width, window.innerWidth);

  const persist = () => localStorage.setItem(keys.sidebar, JSON.stringify(layout));

  function applyWidth() {
    if (layout.width === null) {
      shell.style.removeProperty("--sidebar-width");
      resizer.removeAttribute("aria-valuenow");
      return;
    }
    shell.style.setProperty("--sidebar-width", `${layout.width}px`);
    resizer.setAttribute("aria-valuenow", String(layout.width));
  }

  function applyCollapsed() {
    shell.classList.toggle("sidebar-collapsed", layout.collapsed);
    expand.hidden = !layout.collapsed;
    collapse.setAttribute("aria-expanded", String(!layout.collapsed));
  }

  function applyCompact() {
    sidebar.classList.toggle("compact-devices", layout.compact);
    compact.setAttribute("aria-pressed", String(layout.compact));
    compact.title = layout.compact ? "Show session details" : "Compact sessions (name only)";
  }

  let drag: { pointerId: number; startX: number; startWidth: number } | null = null;
  resizer.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || layout.collapsed) return;
    drag = { pointerId: event.pointerId, startX: event.clientX, startWidth: sidebar.getBoundingClientRect().width };
    try {
      resizer.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best effort; dragging still tracks outside the handle.
    }
    shell.classList.add("sidebar-resizing");
    event.preventDefault();
  });
  resizer.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    layout.width = clampWidth(drag.startWidth + event.clientX - drag.startX, window.innerWidth);
    applyWidth();
  });
  function endDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    try {
      resizer.releasePointerCapture(event.pointerId);
    } catch {
      // The capture may already be gone when the pointer is cancelled.
    }
    shell.classList.remove("sidebar-resizing");
    persist();
  }
  resizer.addEventListener("pointerup", endDrag);
  resizer.addEventListener("pointercancel", endDrag);
  resizer.addEventListener("dblclick", () => {
    layout.width = null;
    applyWidth();
    persist();
  });
  resizer.addEventListener("keydown", (event) => {
    const current = layout.width ?? sidebar.getBoundingClientRect().width;
    const step = event.shiftKey ? 48 : 16;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      layout.width = clampWidth(current + (event.key === "ArrowRight" ? step : -step), window.innerWidth);
    } else if (event.key === "Home") {
      layout.width = SIDEBAR_MIN_WIDTH;
    } else if (event.key === "End") {
      layout.width = clampWidth(Number.MAX_SAFE_INTEGER, window.innerWidth);
    } else if (event.key === "Enter") {
      layout.width = null;
      applyWidth();
      persist();
      event.preventDefault();
      return;
    } else {
      return;
    }
    applyWidth();
    persist();
    event.preventDefault();
  });

  collapse.addEventListener("click", () => {
    layout.collapsed = true;
    applyCollapsed();
    persist();
    expand.focus();
  });
  expand.addEventListener("click", () => {
    layout.collapsed = false;
    applyCollapsed();
    persist();
    collapse.focus();
  });
  compact.addEventListener("click", () => {
    layout.compact = !layout.compact;
    applyCompact();
    persist();
  });

  window.addEventListener("resize", () => {
    if (layout.width === null || layout.collapsed) return;
    const next = clampWidth(layout.width, window.innerWidth);
    if (next !== layout.width) {
      layout.width = next;
      applyWidth();
    }
  });

  applyWidth();
  applyCollapsed();
  applyCompact();
}
