export type ModelConnectionTab = "llm" | "image" | "video";

export const MODEL_CONNECTION_TABS: readonly ModelConnectionTab[] = [
  "llm",
  "image",
  "video",
];

export const DEFAULT_MODEL_TAB: ModelConnectionTab = "llm";

/** The link that opens 模型与连接 on one of its tabs (语言模型, 图片模型, 视频模型). */
export function modelTabPath(tab: ModelConnectionTab) {
  return `/settings?tab=${tab}`;
}

/** The tab a Settings address (its search part) asks for; the default tab when it asks for none. */
export function modelTabFromSearch(search: string): ModelConnectionTab {
  const asked = new URLSearchParams(search).get("tab");
  return (
    MODEL_CONNECTION_TABS.find((tab) => tab === asked) ?? DEFAULT_MODEL_TAB
  );
}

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
