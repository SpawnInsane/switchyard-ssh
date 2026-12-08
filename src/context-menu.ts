export interface ContextAction {
  label: string;
  run: () => void | Promise<void>;
  disabled?: boolean;
}

type ContextEvent = MouseEvent | KeyboardEvent;

export function openContextMenu(
  event: ContextEvent,
  anchor: HTMLElement,
  title: string,
  groups: ContextAction[][],
  onError: (error: unknown) => void,
) {
  event.preventDefault();
  event.stopPropagation();
  const dialog = document.querySelector<HTMLDialogElement>("#context-menu")!;
  const list = dialog.querySelector<HTMLElement>('[role="menu"]')!;
  if (dialog.open) dialog.close();
  dialog.setAttribute("aria-label", title);
  list.setAttribute("aria-label", title);
  dialog.querySelector<HTMLElement>(".context-title")!.textContent = title;
  list.replaceChildren();
  for (const group of groups.filter((items) => items.length)) {
    if (list.childElementCount) {
      const line = document.createElement("hr");
      line.setAttribute("role", "separator");
      list.append(line);
    }
    for (const action of group) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.disabled = action.disabled ?? false;
      button.textContent = action.label;
      button.addEventListener("click", async () => {
        dialog.close();
        try {
          await action.run();
        } catch (error) {
          onError(error);
        }
      });
      list.append(button);
    }
  }
  if (!list.childElementCount) return;
  const rect = anchor.getBoundingClientRect();
  const positioned = event instanceof MouseEvent && (event.clientX !== 0 || event.clientY !== 0);
  const x = positioned ? event.clientX : rect.left;
  const y = positioned ? event.clientY : rect.bottom;
  if (!anchor.matches(":focus-within")) anchor.focus({ preventScroll: true });
  dialog.showModal();
  const { width, height } = dialog.getBoundingClientRect();
  dialog.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
  dialog.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
  list.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
}

export function bindContextMenu(
  surface: HTMLElement,
  anchor: HTMLElement,
  show: (event: ContextEvent, anchor: HTMLElement) => void,
) {
  surface.addEventListener("contextmenu", (event) => show(event, anchor));
  surface.addEventListener("keydown", (event) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) show(event, anchor);
  });
}

export function bindContextMenuControls() {
  const dialog = document.querySelector<HTMLDialogElement>("#context-menu")!;
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });
  dialog.addEventListener("keydown", (event) => {
    const options = [...dialog.querySelectorAll<HTMLButtonElement>("button:enabled")];
    if (!options.length) return;
    const index = options.findIndex((option) => option === document.activeElement);
    switch (event.key) {
      case "Escape":
      case "Tab":
        event.stopPropagation();
        event.preventDefault();
        dialog.close();
        return;
      case "ArrowDown":
        options[(index + 1) % options.length].focus();
        break;
      case "ArrowUp":
        options[index > 0 ? index - 1 : options.length - 1].focus();
        break;
      case "Home":
        options[0].focus();
        break;
      case "End":
        options[options.length - 1].focus();
        break;
      default:
        return;
    }
    event.preventDefault();
  });
}
