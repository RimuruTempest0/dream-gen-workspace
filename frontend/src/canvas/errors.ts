// Canvas save errors. Kept apart from api.ts (which reads the text tables) so the
// save jobs can be tested without a window; api.ts re-exports these.

// A save from an older revision is refused with an error whose text starts with
// this marker (the rest is in the interface language); fetch the latest with
// GetCanvas.
export const canvasConflictMarker = "[canvas-conflict] ";

// The canvas does not exist (any more): it was deleted. Saving it can never work.
export const canvasMissingMarker = "[canvas-missing] ";

// No language model can write the prompts of the clips: PlanClips and GenerateClips
// refuse with an error whose text starts with this marker (the rest is in the
// interface language); the page offers the way to the language model settings.
export const canvasNeedsLLMMarker = "[needs-llm] ";

function plainText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export function isCanvasConflict(e: unknown) {
  return plainText(e).startsWith(canvasConflictMarker);
}

export function isCanvasMissing(e: unknown) {
  return plainText(e).startsWith(canvasMissingMarker);
}

export function isNeedsLLM(e: unknown) {
  return plainText(e).startsWith(canvasNeedsLLMMarker);
}

/** The text of a canvas error for the customer, without the technical marker. */
export function canvasErrorText(e: unknown) {
  const text = plainText(e);
  for (const marker of [
    canvasConflictMarker,
    canvasMissingMarker,
    canvasNeedsLLMMarker,
  ])
    if (text.startsWith(marker)) return text.slice(marker.length);
  return text;
}

/** A call into the desktop program (the bindings Wails puts on window.go). */
export async function callDesktop<T = void>(
  name: string,
  ...args: unknown[]
): Promise<T> {
  const w = window as unknown as {
    go?: { main?: { App?: Record<string, (...a: unknown[]) => unknown> } };
  };
  const fn = w.go?.main?.App?.[name];
  if (!fn) throw new Error("desktop program not available");
  return (await fn(...args)) as T;
}
