export type ModelConnectionTab = "llm" | "image" | "video";

export const MODEL_CONNECTION_TABS: readonly ModelConnectionTab[] = [
  "llm",
  "image",
  "video",
];

export const DEFAULT_MODEL_TAB: ModelConnectionTab = "llm";

export type VideoTabMode = "editable" | "readonly" | "unavailable";

export function resolveVideoTabMode(
  customer: boolean,
  hasVideoLines: boolean,
): VideoTabMode {
  if (!customer) {
    return "editable";
  }
  return hasVideoLines ? "readonly" : "unavailable";
}
