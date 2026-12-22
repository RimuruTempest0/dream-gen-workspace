// Files dragged in from outside the program: what of a drop can become a card,
// and the app-wide guard that keeps a stray drop from replacing the page.

/** The largest picture the program takes (core.MaxImageBytes). */
export const DROP_MAX_BYTES = 32 << 20;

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

/**
 * The program lets files be dragged onto the page (main.go), and a page left to
 * itself opens a dropped file or link in place of the app. So whatever no part
 * of the app has taken (preventDefault) is refused here; text dragged into a
 * box for typing still goes in.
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
    const el = e.target;
    if (
      !isFileDrag(e.dataTransfer.types) &&
      el instanceof Element &&
      el.closest("input, textarea, [contenteditable='true']")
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
