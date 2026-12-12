import {
  adjustRect,
  clamp,
  drawRect,
  editRect,
  fitScale,
  type Handle,
  imagePoint,
  initialRect,
  type Point,
  type Rect,
  visibleHandles,
} from "./geometry";
import { type LoadedImage, loadImage } from "./image";
import { formatRect } from "./output";
import { loadSettings, saveTemplate } from "./settings";
import { initTheme } from "./theme";

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element: ${id}`);
  return node as T;
}

const fileInput = element<HTMLInputElement>("file");
const viewport = element<HTMLElement>("viewport");
const stage = element<HTMLDivElement>("stage");
const imageElement = element<HTMLImageElement>("image");
const selection = element<HTMLDivElement>("selection");
const coordinates = element<HTMLFieldSetElement>("coordinates");
const toggleSelection = element<HTMLButtonElement>("toggle-selection");
const zoomControls = element<HTMLFieldSetElement>("zoom-controls");
const template = element<HTMLInputElement>("template");
const output = element<HTMLInputElement>("output");
const copy = element<HTMLButtonElement>("copy");
const copyFeedback = element<HTMLSpanElement>("copy-feedback");
const copyStatus = element<HTMLParagraphElement>("copy-status");
const clear = element<HTMLButtonElement>("clear");
const errorBox = element<HTMLDivElement>("error");
const draftHint = element("draft-hint");
const outputHint = element("output-hint");
const status = element<HTMLParagraphElement>("status");
const fields = ["x", "y", "width", "height"] as const;
const inputs = Object.fromEntries(
  fields.map((field) => [field, element<HTMLInputElement>(field)]),
) as Record<keyof Rect, HTMLInputElement>;
const fitButton = element<HTMLButtonElement>("fit");
const zoomValue = element<HTMLOutputElement>("zoom-value");
const panButton = element<HTMLButtonElement>("pan");
const handles = selection.querySelectorAll<HTMLButtonElement>(".handle");

const settings = loadSettings();
initTheme(element<HTMLButtonElement>("theme-toggle"), settings.theme);

const menuTrigger = element<HTMLButtonElement>("menu-trigger");
element("about-dialog").addEventListener("close", () => menuTrigger.focus());

if (!("commandForElement" in HTMLButtonElement.prototype)) {
  for (const trigger of document.querySelectorAll(
    'button[command="show-modal"]',
  )) {
    const dialog = element<HTMLDialogElement>(
      trigger.getAttribute("commandfor") ?? "",
    );
    trigger.addEventListener("click", () => dialog.showModal());
  }
}

// Without a close button, touch users also need light dismiss in older browsers.
if (!("closedBy" in HTMLDialogElement.prototype)) {
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      )
        dialog.close();
    });
  }
}

let image: LoadedImage | null = null;
let rect: Rect | null = null;
const editedFields = new Set<keyof Rect>();
let scale = 1;
let fit = true;
let loadRequest = 0;
let copyRequest = 0;
let outputFrame: number | undefined;
let loading = false;
let pendingFile: File | null = null;
let readingImage = false;
let errorSource: "image" | "coordinates" = "image";
let panMode = false;
let spacePressed = false;
let drag: {
  pointerId: number;
  handle: Handle | "draw" | "pan";
  rect: Rect | null;
  start: Point;
  client: Point;
  scroll: Point;
  moved: boolean;
} | null = null;

template.value = settings.template;

function showError(
  message: string,
  source: "image" | "coordinates" = "image",
): void {
  errorSource = source;
  element("error-text").textContent = message;
  errorBox.hidden = !message;
}

function announceRect(notice = ""): void {
  if (rect)
    status.textContent = `${notice}選択範囲: X ${rect.x}、Y ${rect.y}、幅 ${rect.width}、高さ ${rect.height} px。`;
}

function clearCopyResult(): void {
  if (!copyFeedback.hidden) {
    copyFeedback.hidePopover?.();
    copyFeedback.hidden = true;
  }
  if (copyStatus.textContent) copyStatus.textContent = "";
}

function updateOutput(): void {
  outputFrame = undefined;
  const text = formatRect(rect, template.value);
  if (output.value !== text) {
    ++copyRequest;
    output.value = text;
    // Removing a wrapped failure notice mid-drag would change the image origin.
    if (!drag) clearCopyResult();
  }
  copy.disabled = !!drag || !text;
}

function renderOutput(): void {
  // Coalesce template expansion during drag, but flush the final value synchronously.
  if (drag) {
    copy.disabled = true;
    outputFrame ??= requestAnimationFrame(updateOutput);
    return;
  }
  if (outputFrame !== undefined) cancelAnimationFrame(outputFrame);
  updateOutput();
}

function renderDraftHint(): void {
  const labels = fields
    .filter((field) => editedFields.has(field))
    .map((field) => inputs[field].labels?.[0]?.textContent);
  draftHint.textContent = labels.length ? `未確定（${labels.join("・")}）` : "";
  draftHint.hidden = outputHint.hidden = !labels.length;
}

function clearCoordinateEdits(): void {
  if (!editedFields.size) return;
  editedFields.clear();
  renderDraftHint();
  if (errorSource === "coordinates") showError("");
}

function clearFieldError(input: HTMLInputElement): void {
  input.setCustomValidity("");
  input.removeAttribute("aria-invalid");
  input.removeAttribute("aria-describedby");
  if (
    errorSource === "coordinates" &&
    !fields.some((field) => inputs[field].validity.customError)
  )
    showError("");
}

function renderRect(updateHandles = true): void {
  if (updateHandles) renderHandles();
  coordinates.disabled = !image || !!drag;
  const label = rect ? "選択を解除" : "範囲を作成";
  if (toggleSelection.textContent !== label)
    toggleSelection.textContent = label;
  zoomControls.disabled = !image || !!drag;
  clear.disabled = !image && !loading;
  selection.hidden = !rect;
  renderPanState();
  renderOutput();
  if (!rect) clearCoordinateEdits();
  for (const field of fields) {
    if (editedFields.has(field)) continue;
    const input = inputs[field];
    input.disabled = !rect;
    input.value = rect ? String(rect[field]) : "";
    if (input.validity.customError) clearFieldError(input);
  }
  if (!rect || !image) return;
  Object.assign(selection.style, {
    left: `${rect.x * scale}px`,
    top: `${rect.y * scale}px`,
    width: `${rect.width * scale}px`,
    height: `${rect.height * scale}px`,
  });
  inputs.x.max = String(image.width - rect.width);
  inputs.y.max = String(image.height - rect.height);
  inputs.width.max = String(image.width - rect.x);
  inputs.height.max = String(image.height - rect.y);
}

function viewportBounds(): Rect {
  const frame = viewport.getBoundingClientRect();
  return {
    x: frame.left + viewport.clientLeft,
    y: frame.top + viewport.clientTop,
    width: viewport.clientWidth,
    height: viewport.clientHeight,
  };
}

function visibleViewport(): Rect {
  const frame = viewportBounds();
  const x = Math.max(0, frame.x);
  const y = Math.max(0, frame.y);
  return {
    x,
    y,
    width: Math.min(innerWidth, frame.x + frame.width) - x,
    height: Math.min(innerHeight, frame.y + frame.height) - y,
  };
}

function renderHandles(): void {
  if (!image || !rect) return;
  // Measure the stage before writing the new selection bounds.
  const origin = stage.getBoundingClientRect();
  const box = {
    x: origin.left + rect.x * scale,
    y: origin.top + rect.y * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  };
  const positions = visibleHandles(box, visibleViewport());
  for (const button of handles) {
    const point = positions[button.dataset.handle as Exclude<Handle, "move">];
    button.hidden = !point;
    if (point) {
      button.style.left = `${point.x - box.x}px`;
      button.style.top = `${point.y - box.y}px`;
    }
  }
}

function renderPanState(): void {
  panButton.setAttribute("aria-pressed", String(panMode));
  viewport.classList.toggle("pan-ready", !!image && (panMode || spacePressed));
  viewport.classList.toggle("panning", drag?.handle === "pan");
}

function currentFit(): number {
  return image
    ? fitScale(image, {
        width: viewport.clientWidth - 40,
        height: viewport.clientHeight - 40,
      })
    : 1;
}

function renderScale(): void {
  if (!image) return;
  stage.style.width = `${image.width * scale}px`;
  stage.style.height = `${image.height * scale}px`;
  zoomValue.value = `${Number((scale * 100).toFixed(2))}%`;
  // Update bounds before scrolling; position handles after the scroll settles.
  renderRect(false);
}

function fitImage(): void {
  if (!image || drag) return;
  fit = true;
  scale = currentFit();
  renderScale();
  viewport.scrollTo(0, 0);
  renderHandles();
}

function toolbarZoomPoint(image: LoadedImage): Point {
  // On narrow screens the toolbar can be visible while the workspace is offscreen.
  const view = viewportBounds();
  const { x, y } = pointOnImage(view);
  const right = x + view.width / scale;
  const bottom = y + view.height / scale;
  if (
    rect &&
    rect.x < right &&
    rect.y < bottom &&
    rect.x + rect.width > x &&
    rect.y + rect.height > y
  )
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  return {
    x: (Math.max(0, x) + Math.min(image.width, right)) / 2,
    y: (Math.max(0, y) + Math.min(image.height, bottom)) / 2,
  };
}

function viewportCenter(): Point {
  const view = viewportBounds();
  return { x: view.x + view.width / 2, y: view.y + view.height / 2 };
}

function zoom(next: number, anchor?: Point): void {
  if (!image || drag) return;
  const before = anchor ? pointOnImage(anchor) : toolbarZoomPoint(image);
  scale = clamp(next, Math.min(0.1, currentFit()), 10);
  fit = false;
  renderScale();
  const after = stage.getBoundingClientRect();
  const client = anchor ?? viewportCenter();
  viewport.scrollLeft += after.left + before.x * scale - client.x;
  viewport.scrollTop += after.top + before.y * scale - client.y;
  renderHandles();
}

function pointOnImage(client: Point): Point {
  const box = stage.getBoundingClientRect();
  return imagePoint(client, { x: box.left, y: box.top }, scale);
}

async function openFiles(files: FileList): Promise<void> {
  if (files.length === 0) return;
  ++loadRequest;
  ++copyRequest;
  clearCopyResult();
  pendingFile = null;
  finishDrag(true);
  showError("");
  loading = false;
  if (files.length !== 1 || !files[0]) {
    showError("画像は一度に1枚だけ選択してください。");
    viewport.setAttribute("aria-busy", "false");
    status.textContent = "画像の読み込みを中止しました。";
    renderRect();
    return;
  }
  loading = true;
  viewport.setAttribute("aria-busy", "true");
  status.textContent = "画像を読み込んでいます…";
  renderRect();
  pendingFile = files[0];
  if (readingImage) return;
  readingImage = true;
  try {
    while (pendingFile) {
      const file = pendingFile;
      const request = loadRequest;
      pendingFile = null;
      try {
        const next = await loadImage(file);
        if (request !== loadRequest) {
          URL.revokeObjectURL(next.url);
          continue;
        }
        finishDrag(true);
        const previous = image;
        image = next;
        rect = null;
        panMode = false;
        imageElement.src = next.url;
        imageElement.alt = next.name;
        if (previous) URL.revokeObjectURL(previous.url);
        element("image-name").textContent = next.name;
        stage.hidden = false;
        fitImage();
        status.textContent =
          "画像を開きました。ドラッグするか「範囲を作成」を押してください。";
      } catch (error) {
        if (request !== loadRequest) continue;
        showError(
          error instanceof Error
            ? error.message
            : "画像の読み込みに失敗しました。",
        );
        status.textContent = image
          ? "現在の画像と選択範囲を保持しています。"
          : "別の画像を選択してください。";
      } finally {
        if (request === loadRequest) {
          loading = false;
          viewport.setAttribute("aria-busy", "false");
          renderRect();
        }
      }
    }
  } finally {
    readingImage = false;
  }
}

fileInput.addEventListener("change", () => {
  if (fileInput.files) void openFiles(fileInput.files);
  fileInput.value = "";
});

clear.addEventListener("click", () => {
  ++loadRequest;
  pendingFile = null;
  loading = false;
  finishDrag(true);
  if (image) URL.revokeObjectURL(image.url);
  image = null;
  rect = null;
  panMode = false;
  imageElement.removeAttribute("src");
  imageElement.alt = "";
  stage.hidden = true;
  viewport.setAttribute("aria-busy", "false");
  element("image-name").textContent = "画像を選択、または下の領域にドロップ";
  zoomValue.value = "—";
  fit = true;
  showError("");
  renderRect();
  status.textContent = "画像をクリアしました。";
  fileInput.focus();
});

for (const type of ["dragenter", "dragover"]) {
  viewport.addEventListener(type, (event) => {
    const dragEvent = event as DragEvent;
    if (!dragEvent.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dragEvent.dataTransfer.dropEffect = "copy";
    viewport.classList.add("drag-over");
  });
}
viewport.addEventListener("dragleave", (event) => {
  if (
    !(event.relatedTarget instanceof Node) ||
    !viewport.contains(event.relatedTarget)
  ) {
    viewport.classList.remove("drag-over");
  }
});
viewport.addEventListener("drop", (event) => {
  event.preventDefault();
  viewport.classList.remove("drag-over");
  if (event.dataTransfer) void openFiles(event.dataTransfer.files);
});
// Dropping outside the workspace must not navigate away from the current image.
for (const type of ["dragover", "drop"]) {
  document.addEventListener(type, (event) => {
    if ((event as DragEvent).dataTransfer?.types.includes("Files"))
      event.preventDefault();
  });
}

function handleFrom(target: EventTarget | null): HTMLButtonElement | null {
  return target instanceof Element
    ? target.closest<HTMLButtonElement>("[data-handle]")
    : null;
}

viewport.addEventListener("pointerdown", (event) => {
  if (!image || drag || !event.isPrimary) return;
  const panning =
    event.button === 1 || (event.button === 0 && (panMode || spacePressed));
  if (
    !panning &&
    (event.button !== 0 ||
      !(event.target instanceof Node) ||
      !stage.contains(event.target))
  )
    return;
  const frame = viewport.getBoundingClientRect();
  if (
    event.clientX >= frame.left + viewport.clientLeft + viewport.clientWidth ||
    event.clientY >= frame.top + viewport.clientTop + viewport.clientHeight
  )
    return;
  event.preventDefault();
  const button = handleFrom(event.target);
  // Leaving a coordinate field commits it before the drag snapshots the rect.
  (panning ? viewport : (button ?? viewport)).focus({ preventScroll: true });
  const client = { x: event.clientX, y: event.clientY };
  drag = {
    pointerId: event.pointerId,
    handle: panning
      ? "pan"
      : ((button?.dataset.handle as Handle | undefined) ?? "draw"),
    rect,
    start: pointOnImage(client),
    client,
    scroll: { x: viewport.scrollLeft, y: viewport.scrollTop },
    moved: false,
  };
  viewport.setPointerCapture(event.pointerId);
  ++copyRequest;
  renderRect();
});

function updateDrag(event: PointerEvent): void {
  if (!drag || !image || event.pointerId !== drag.pointerId) return;
  const client = { x: event.clientX, y: event.clientY };
  if (drag.handle === "pan") {
    viewport.scrollLeft = drag.scroll.x - (client.x - drag.client.x);
    viewport.scrollTop = drag.scroll.y - (client.y - drag.client.y);
    return;
  }
  const current = pointOnImage(client);
  if (Math.hypot(client.x - drag.client.x, client.y - drag.client.y) >= 3)
    drag.moved = true;
  let next: Rect;
  if (drag.handle === "draw") {
    if (!drag.moved) return;
    next = drawRect(drag.start, current, image);
  } else if (drag.rect) {
    next = adjustRect(
      drag.rect,
      drag.handle,
      {
        x: current.x - drag.start.x,
        y: current.y - drag.start.y,
      },
      image,
    );
  } else return;
  if (fields.every((field) => rect?.[field] === next[field])) return;
  rect = next;
  renderRect();
}

function finishDrag(cancel: boolean): void {
  if (!drag) return;
  const previous = drag;
  drag = null;
  if (cancel) rect = previous.rect;
  else if (previous.handle === "draw" && previous.moved) clearCoordinateEdits();
  if (rect !== previous.rect) clearCopyResult();
  if (cancel && previous.handle === "pan")
    viewport.scrollTo(previous.scroll.x, previous.scroll.y);
  if (viewport.hasPointerCapture(previous.pointerId))
    viewport.releasePointerCapture(previous.pointerId);
  if (fit && previous.handle !== "pan") fitImage();
  else renderRect();
  if (cancel) status.textContent = "ドラッグを取り消しました。";
  else if (previous.handle === "pan")
    status.textContent = "表示位置を移動しました。";
  else announceRect();
}

viewport.addEventListener("pointermove", updateDrag);
viewport.addEventListener("pointerup", (event) => {
  if (event.pointerId !== drag?.pointerId) return;
  updateDrag(event);
  finishDrag(false);
});
for (const type of ["pointercancel", "lostpointercapture"]) {
  viewport.addEventListener(type, (event) => {
    if ((event as PointerEvent).pointerId === drag?.pointerId) finishDrag(true);
  });
}
window.addEventListener("blur", () => {
  spacePressed = false;
  finishDrag(true);
  renderPanState();
});
document.addEventListener("keydown", (event) => {
  if (document.querySelector("dialog[open]")) return;
  if (event.key === "Escape" && drag) {
    event.preventDefault();
    finishDrag(true);
  }
  if (
    event.code === "Space" &&
    image &&
    !event.isComposing &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("input, textarea, select, [contenteditable]")) return;
    // A focused toolbar button still activates on Space release unless a
    // pointer press moves focus into the viewport to start panning.
    spacePressed = true;
    renderPanState();
    if (
      viewport.contains(target) ||
      (viewport.matches(":hover") && !target?.closest("button"))
    )
      event.preventDefault();
  }
});
document.addEventListener("keyup", (event) => {
  if (event.code === "Space") {
    spacePressed = false;
    renderPanState();
  }
});
toggleSelection.addEventListener("click", () => {
  if (!rect) {
    startSelection();
    return;
  }
  panMode = false;
  rect = null;
  renderRect();
  viewport.focus();
  status.textContent = "選択を解除しました。";
});
panButton.addEventListener("click", () => {
  panMode = !panMode;
  renderPanState();
});
viewport.addEventListener("auxclick", (event) => {
  if (event.button === 1) event.preventDefault();
});

viewport.addEventListener("keydown", (event) => {
  if (
    event.key !== "Enter" ||
    event.target !== viewport ||
    !image ||
    rect ||
    drag
  )
    return;
  event.preventDefault();
  startSelection();
});

function startSelection(): void {
  if (!image || rect || drag) return;
  panMode = false;
  viewport.scrollIntoView({ block: "nearest" });
  rect = initialRect(image);
  renderRect();
  if ([...handles].every((button) => button.hidden)) {
    const frame = visibleViewport();
    const box = selection.getBoundingClientRect();
    viewport.scrollBy(
      box.left - frame.x - Math.min(14, frame.width / 2),
      box.top - frame.y - Math.min(14, frame.height / 2),
    );
    renderHandles();
  }
  element("move").focus({ preventScroll: true });
  announceRect();
}

function revealKeyboardTarget(box: Rect, handle: Handle, delta: Point): void {
  const origin = stage.getBoundingClientRect();
  const view = visibleViewport();
  const left = origin.left + box.x * scale - view.x;
  const top = origin.top + box.y * scale - view.y;
  const width = box.width * scale;
  const height = box.height * scale;
  // Keep the whole selection in view when possible. Otherwise follow its leading edge.
  const offset = (start: number, extent: number, span = 0, step = 0) => {
    if (span > extent) {
      if (!step) return 0;
      if (step > 0) start += span;
      span = 0;
    }
    const room = extent - span;
    const margin = Math.min(20, room / 2);
    return start - clamp(start, margin, room - margin);
  };
  if (handle === "move") {
    viewport.scrollBy(
      offset(left, view.width, width, delta.x),
      offset(top, view.height, height, delta.y),
    );
  } else if (handle === "w" || handle === "e") {
    viewport.scrollLeft += offset(
      handle === "e" ? left + width : left,
      view.width,
    );
  } else {
    viewport.scrollTop += offset(
      handle === "s" ? top + height : top,
      view.height,
    );
  }
}

stage.addEventListener("keydown", (event) => {
  if (!rect || !image || drag || event.ctrlKey || event.metaKey || event.altKey)
    return;
  const button = handleFrom(event.target);
  if (!button) return;
  const step = event.shiftKey ? 10 : 1;
  const delta: Point | undefined = {
    ArrowLeft: { x: -step, y: 0 },
    ArrowRight: { x: step, y: 0 },
    ArrowUp: { x: 0, y: -step },
    ArrowDown: { x: 0, y: step },
  }[event.key];
  if (!delta) return;
  event.preventDefault();
  const handle = button.dataset.handle as Handle;
  rect = adjustRect(rect, handle, delta, image);
  revealKeyboardTarget(rect, handle, delta);
  renderRect();
  announceRect();
});

function commitCoordinate(field: keyof Rect): boolean {
  if (!rect || !image || drag) return false;
  const input = inputs[field];
  try {
    rect = editRect(
      rect,
      field,
      input.validity.badInput ? "" : input.value,
      image,
    );
  } catch {
    const message = element("coordinate-rule").textContent;
    input.setCustomValidity(message);
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", "draft-hint coordinate-rule");
    showError(message, "coordinates");
    return false;
  }
  editedFields.delete(field);
  renderDraftHint();
  const adjusted = rect[field] !== input.valueAsNumber;
  renderRect();
  announceRect(
    adjusted
      ? `${input.labels?.[0]?.textContent}を入力可能な範囲に補正しました。`
      : "",
  );
  return true;
}

for (const field of fields) {
  const input = inputs[field];
  input.addEventListener("change", () => commitCoordinate(field));
  input.addEventListener("blur", () => {
    // Restoring the original value while typing can leave without a change event.
    if (editedFields.has(field) && !input.validity.customError)
      commitCoordinate(field);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      // Some IMEs end composition just before the confirming keydown.
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      commitCoordinate(field);
    }
  });
  input.addEventListener("input", () => {
    ++copyRequest;
    clearCopyResult();
    editedFields.add(field);
    renderDraftHint();
    if (input.validity.customError && Number.isSafeInteger(input.valueAsNumber))
      clearFieldError(input);
  });
}

template.addEventListener("input", () => {
  renderOutput();
  saveTemplate(template.value);
});
copyFeedback.addEventListener("animationend", () => {
  // Seeking back on repeated copy can end the previous active phase in Firefox.
  if (
    copyFeedback
      .getAnimations()
      .some((animation) => animation.playState !== "finished")
  )
    return;
  clearCopyResult();
});
copy.addEventListener("click", async () => {
  clearCopyResult();
  if (!image || !rect || drag) return;
  for (const field of fields) {
    if (editedFields.has(field) && !commitCoordinate(field)) {
      inputs[field].focus();
      return;
    }
  }
  const text = formatRect(rect, template.value);
  if (!text) return;
  const request = ++copyRequest;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (request !== copyRequest) return;
    output.focus();
    output.select();
    copyStatus.classList.remove("visually-hidden");
    copyStatus.textContent =
      "自動コピーできませんでした。手動でコピーしてください。";
    copyStatus.scrollIntoView({ block: "nearest" });
    return;
  }
  if (request !== copyRequest) return;
  copyStatus.classList.add("visually-hidden");
  copyStatus.textContent = copyFeedback.textContent;
  copyFeedback.hidden = false;
  copyFeedback.showPopover?.();
  for (const animation of copyFeedback.getAnimations())
    animation.currentTime = 0;
});
element("dismiss-error").addEventListener("click", () => showError(""));
element("zoom-in").addEventListener("click", () => zoom(scale * 1.1));
element("zoom-out").addEventListener("click", () => zoom(scale / 1.1));
element("actual-size").addEventListener("click", () => zoom(1));
fitButton.addEventListener("click", fitImage);
viewport.addEventListener(
  "wheel",
  (event) => {
    if (!image || event.ctrlKey || event.metaKey || event.deltaY === 0) return;
    event.preventDefault();
    if (!drag)
      zoom(scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1), {
        x: event.clientX,
        y: event.clientY,
      });
  },
  { passive: false },
);

new ResizeObserver(() => {
  if (fit && !drag) fitImage();
  else renderHandles();
}).observe(viewport);
viewport.addEventListener("scroll", renderHandles, { passive: true });
window.addEventListener("scroll", renderHandles, { passive: true });
window.addEventListener("resize", renderHandles);

window.addEventListener("pageshow", (event) => {
  // Firefox can restore form values and disabled states after initialization.
  if (!event.persisted) renderRect();
});
window.addEventListener("pagehide", (event) => {
  ++copyRequest;
  if (!event.persisted) {
    ++loadRequest;
    pendingFile = null;
    if (image) URL.revokeObjectURL(image.url);
  }
});
