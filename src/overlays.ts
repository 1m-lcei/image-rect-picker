function initMenuFallback(trigger: HTMLButtonElement, menu: HTMLElement) {
  function setOpen(open: boolean) {
    menu.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
  }

  menu.removeAttribute("popover");
  trigger.removeAttribute("popovertarget");
  trigger.setAttribute("aria-controls", menu.id);
  setOpen(false);
  trigger.addEventListener("click", () => setOpen(menu.hidden === true));
  menu
    .querySelector("[commandfor]")
    ?.addEventListener("click", () => setOpen(false));
  document.addEventListener("keydown", (event) => {
    if (!menu.hidden && event.key === "Escape") {
      setOpen(false);
      trigger.focus();
    }
  });
  function dismissOutside(event: Event) {
    if (menu.hidden || !(event.target instanceof Node)) return;
    if (!menu.contains(event.target) && !trigger.contains(event.target))
      setOpen(false);
  }
  document.addEventListener("pointerdown", dismissOutside);
  document.addEventListener("focusin", dismissOutside);
}

function onBackdrop(dialog: HTMLDialogElement, event: MouseEvent) {
  if (event.target !== dialog) return false;
  const box = dialog.getBoundingClientRect();
  return (
    event.clientX < box.left ||
    event.clientX >= box.right ||
    event.clientY < box.top ||
    event.clientY >= box.bottom
  );
}

function initDismissFallback(dialog: HTMLDialogElement) {
  let pointer: number | undefined;
  dialog.addEventListener("pointerdown", (event) => {
    pointer =
      event.button === 0 && onBackdrop(dialog, event)
        ? event.pointerId
        : undefined;
  });
  dialog.addEventListener("pointerup", (event) => {
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    if (onBackdrop(dialog, event)) dialog.close();
  });
  dialog.addEventListener("pointercancel", () => {
    pointer = undefined;
  });
}

export function initOverlays(
  trigger: HTMLButtonElement,
  menu: HTMLElement,
  about: HTMLElement,
) {
  about.addEventListener("close", () => trigger.focus());
  if (
    !("showPopover" in HTMLElement.prototype) ||
    !menu.hasAttribute("popover")
  )
    initMenuFallback(trigger, menu);

  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    for (const button of document.querySelectorAll(
      'button[command="show-modal"]',
    )) {
      const dialog = document.getElementById(
        button.getAttribute("commandfor") ?? "",
      );
      if (dialog instanceof HTMLDialogElement)
        button.addEventListener("click", () => dialog.showModal());
    }
  }

  for (const dialog of document.querySelectorAll("dialog")) {
    // Some engines ignore scroll containment on non-scrolling boxes.
    dialog.addEventListener("wheel", (event) => {
      if (event.ctrlKey || event.metaKey) return;
      const atEdge =
        event.deltaY < 0
          ? dialog.scrollTop <= 0
          : dialog.scrollTop + dialog.clientHeight >= dialog.scrollHeight - 1;
      if (atEdge || onBackdrop(dialog, event)) event.preventDefault();
    });
    if (!("closedBy" in HTMLDialogElement.prototype))
      initDismissFallback(dialog);
  }
}
