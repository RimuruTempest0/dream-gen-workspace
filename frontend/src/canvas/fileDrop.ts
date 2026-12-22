// Files dragged in from outside the program: what of a drop can become a card,
// and the app-wide guard that keeps a stray drop from replacing the page.

/** The largest picture the program takes (core.MaxImageBytes). */
export const DROP_MAX_BYTES = 32 << 20;
/** How many pictures one drop onto the canvas takes. */
export const DROP_MAX_PICTURES = 20;

export type DroppedFile = { name: string; type: string; size: number };

/** A drag that carries files (from outside, or an <img> of the page itself). */
export const isFileDrag = (types: ArrayLike<string>) =>
  Array.from(types).includes("Files");

const isImage = (f: DroppedFile) =>
  /^image\/(png|jpeg|webp)$/.test(f.type) ||
  /\.(png|jpe?g|webp)$/i.test(f.name);

/**
 * The files of a drop by what happens to each, in the order they came. Checked
 * before anything is read: a video is never loaded into the page. What the
 * bytes really are is the program's call.
 */
export function sortDrop<T extends DroppedFile>(files: readonly T[]) {
  const images: T[] = [];
  const unsupported: T[] = [];
  const tooLarge: T[] = [];
  for (const f of files) {
    if (!isImage(f)) unsupported.push(f);
    else if (f.size > DROP_MAX_BYTES) tooLarge.push(f);
    else images.push(f);
  }
  return { images, unsupported, tooLarge };
}

let inner = false;
/** The drag under way began inside the page (a picture of a window, say). */
export const isInnerDrag = () => inner;

// Input types that take dropped text. (Not a checkbox, a radio or a range: a
// link dropped there opens it.)
const TEXT_INPUTS = /^(text|search|url|email|tel|password|number)$/;

/** Dropped text would be typed in here: not a read-only or disabled field. */
function takesText(node: EventTarget | null) {
  const el =
    node instanceof Element ? node : (node as Node | null)?.parentElement;
  if (!el) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  const field = el.closest("input, textarea");
  if (field instanceof HTMLTextAreaElement)
    return !field.readOnly && !field.matches(":disabled");
  return (
    field instanceof HTMLInputElement &&
    TEXT_INPUTS.test(field.type) &&
    !field.readOnly &&
    !field.matches(":disabled")
  );
}

/**
 * The webview takes files and links dragged from outside, and left to itself it
 * opens a dropped one: in place of the app, or in a second window. This is what
 * stops that (main.go only brings back a window that left). So whatever no part
 * of the app has taken (preventDefault) is refused here. What goes on into a
 * field that can be typed in is a drag of text, which may call itself a link too
 * (an address dragged from an editor): the field takes it as text and goes
 * nowhere. A drag with files, or a link with no text, never does.
 *
 * It listens in the bubble phase, to see defaultPrevented: no component may
 * stopPropagation a dragover or drop, and no iframe may be added without a
 * guard of its own.
 */
export function installDropGuard(target: Window) {
  const started = (e: Event) => {
    if (!e.defaultPrevented) inner = true;
  };
  // (A drag whose source left the page has no dragend: the next press clears it.)
  const ended = () => {
    inner = false;
  };
  const refuse = (e: DragEvent) => {
    if (e.defaultPrevented || !e.dataTransfer) return;
    const types = Array.from(e.dataTransfer.types);
    if (
      !isFileDrag(types) &&
      (types.includes("text/plain") || !types.includes("text/uri-list")) &&
      takesText(e.target)
    )
      return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  };
  target.addEventListener("dragstart", started);
  target.addEventListener("dragend", ended, true);
  target.addEventListener("pointerdown", ended, true);
  target.addEventListener("dragover", refuse);
  target.addEventListener("drop", refuse);
  return () => {
    target.removeEventListener("dragstart", started);
    target.removeEventListener("dragend", ended, true);
    target.removeEventListener("pointerdown", ended, true);
    target.removeEventListener("dragover", refuse);
    target.removeEventListener("drop", refuse);
  };
}
