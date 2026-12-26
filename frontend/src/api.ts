import type { LLMCapabilities } from "./agent-api";
import { t, type MessageKey } from "./i18n";
export type Connection = {
  // Set on lines provided by the customer licence; they cannot be edited.
  managed?: string;
  kind: "image" | "llm" | "video";
  maxOutputTokens?: number;
  mode?: "claude" | "compatible";
  authMode?: "api-key" | "bearer";
  capabilities?: LLMCapabilities;
  id: string;
  name: string;
  baseURL: string;
  model: string;
  protocol: string;
  hasKey: boolean;
  // A 视频服务 (0.9.2): the default 清晰度 and the price of a second (yuan; 0 or missing: built-in list).
  resolution?: string;
  perSecond?: number;
};
export type ConnectionInput = {
  kind?: "image" | "llm" | "video";
  maxOutputTokens?: number;
  mode?: "claude" | "compatible";
  authMode?: "api-key" | "bearer";
  id: string;
  name: string;
  baseURL: string;
  model: string;
  key: string;
  clearKey?: boolean;
  protocol?: "openai-images" | "async-jobs";
  resolution?: string;
  perSecond?: number;
};
export type GenerateInput = {
  requestID: string;
  connectionID: string;
  model: string;
  prompts: string[];
  count: number;
  references: string[];
  size: string;
  quality: string;
  projectID: string;
  // Concept stage label of each prompt (same index as prompts), 0.7.18.
  conceptLabels?: string[];
  // Mood guide (0.7.26): the mood, a concept picked with it, and 对比出图.
  mood?: MoodChoice;
  concept?: ConceptChoice;
  compare?: boolean;
};
export type MoodChoice = {
  weather: string;
  time: string;
  distance: string;
  expectation: string;
};
export type ConceptChoice = { form: string; stance: string; strength: number };
export type MoodOption = {
  id: string;
  name: string;
  short: string;
  phrase: string;
};
export type MoodLibrary = {
  weather: MoodOption[];
  time: MoodOption[];
  distance: MoodOption[];
  expectation: MoodOption[];
  renderings: MoodOption[];
  nudges: MoodOption[];
  // The confirmation sentence in the interface language, with {time}
  // {weather} {distance} {expectation} for the options' phrases.
  sentence: string;
};
export type NudgeInput = {
  requestID: string;
  taskID: string;
  assetID: string;
  direction: string;
};
export type Task = {
  /** Why the image service refused it, as a code (0.8.0): content check, empty account or rejected key. */
  refusal?: "policy" | "balance" | "auth";
  concept?: string;
  // Mood guide (0.7.26): label, choice, rendering (realistic/painterly), the
  // user's own prompt before the rewrite, and the 再靠近一点 source and direction.
  mood?: string;
  moodChoice?: MoodChoice;
  conceptChoice?: ConceptChoice;
  rendering?: string;
  basePrompt?: string;
  nudgeOf?: string;
  nudge?: string;
  rewordFor?: string;
  agentRunID?: string;
  planItemID?: string;
  refinedFrom?: string;
  refineInstruction?: string;
  // How a refinement is made: drawn again from the plan, or changed on the old
  // image; refineUnjudged marks an edit because the AI could not decide.
  refineMode?: "regenerate" | "edit";
  refineUnjudged?: boolean;
  previousAssetIDs?: string[];
  // Detail sample: the sample image itself, and images drawn from it.
  sample?: boolean;
  sampleItem?: string;
  samplePending?: boolean;
  sampleAssetID?: string;
  // Since 0.7.9 one sample per design area: a sample's area, the samples an image
  // waits for and the sample images it was given.
  sampleArea?: string;
  sampleItems?: string[];
  sampleAssetIDs?: string[];
  // The LLM's check of the detail sample: checking, passed, redrawn, failed, skipped.
  sampleCheck?: string;
  sampleProblems?: string;
  sampleRedraws?: number;
  id: string;
  batchID: string;
  createdAt: string;
  updatedAt: string;
  status: string;
  error: string;
  prompt: string;
  model: string;
  size: string;
  quality: string;
  references: string[];
  projectID: string;
  connection: Connection;
  assetIDs: string[];
  /** "canvas", "mcp" (an external tool) or missing. */
  origin?: string;
  routedFrom?: string;
  routedFromName?: string;
  routeReason?: string;
  autoRetryOf?: string;
  autoRetriedAs?: string;
  autoDownloads?: number;
  downloadRetryAt?: string;
  policyRetryOf?: string;
  policyRetriedAs?: string;
  policyStep?: number;
  rewording?: boolean;
  diagnostic?: {
    stage: string;
    startedAt: string;
    requestURL: string;
    httpStatus: number;
    contentType: string;
    contentLength?: number;
    transferEncoding?: string;
    httpProtocol?: string;
    networkRoute?: string;
    upstreamRequestID: string;
    elapsedMS: number;
    bytesReceived: number;
    networkError: string;
    downloadStartedAt?: string;
    downloadMS?: number;
  };
};
// 最近生成: a page of the images of this run (newest first) and the numbers of
// the whole run.
export type RecentSession = {
  items: Task[];
  total: number;
  completed: number;
  active: number;
  imageCount: number;
  downloadable: number;
};
export type Asset = {
  id: string;
  name: string;
  path: string;
  thumbnail: string;
  kind: string;
  taskID: string;
  projectID: string;
  width: number;
  height: number;
  createdAt: string;
  /** "mcp" for an image an external tool imported or asked for. */
  origin?: string;
};
export type Project = { id: string; name: string; createdAt: string };
// Canvas documents (0.9.0; internal/core/canvas.go). SaveCanvas sends the whole
// document with the revision it was loaded at.
type CanvasCardBase = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
export type CanvasImageCard = CanvasCardBase & {
  kind: "image";
  assetID: string;
};
// 文字稿 (0.9.1). The backend leaves out empty fields, so they may be missing.
export type CanvasScriptCard = CanvasCardBase & {
  kind: "script";
  text?: string;
  look?: string;
  // Fingerprint of the text the shots were last split from (see canvas/script.ts).
  splitAt?: string;
  // The split job whose shots are on the canvas: a job found again is not put on twice.
  splitJob?: string;
  // 镜头节奏 (0.9.8): the pace this script is split at; none means 适中.
  pace?: "compact" | "moderate" | "relaxed";
  // 镜头数 (0.9.8): how many shots the script was asked to be split into (none:
  // the pace decides), and how many came out when that was not the number asked.
  shotCount?: number;
  shotGot?: number;
};
// 镜头 (0.9.1): the 旁白 is read only; candidates are asset ids, chosen is one
// of them ("" means the first), requests are image request ids not yet merged.
export type CanvasShotCard = CanvasCardBase & {
  kind: "shot";
  scriptID: string;
  order: number;
  narration: string;
  visual: string;
  seconds: number;
  check?: boolean;
  candidates?: string[];
  chosen?: string;
  requests?: string[];
  // Images of finished requests that failed (none of them is a candidate).
  missed?: number;
  // 片段 (0.9.2): finished clips (video task ids), the chosen one ("" means the
  // newest) and the clip requests not yet merged.
  clips?: string[];
  chosenClip?: string;
  clipRequests?: string[];
};
// 成片 (0.9.3): the card of the final video of one script. The settings are the ones the
// next film is made with; films are film ids (at most 3, oldest first).
export type CanvasFilmCard = CanvasCardBase & {
  kind: "film";
  scriptID: string;
  title?: string;
  // "" means fade (through black).
  transition?: "fade" | "cut";
  // "" means on.
  subtitles?: "on" | "off";
  musicID?: string;
  musicName?: string;
  // Percent; missing means 30.
  musicVolume?: number;
  films?: string[];
  chosenFilm?: string;
};
// 分组 (0.9.11): a named region on the canvas that moves non-group cards whose
// centers lie inside it.
export type CanvasGroupCard = CanvasCardBase & {
  kind: "group";
  title?: string;
};
// The cards that generate (0.9.18): 出图卡片, 视频卡片 and 音频卡片. A field left
// out is its default; the lists and request ids work like a shot's.
export type CanvasImageGenCard = CanvasCardBase & {
  kind: "imagegen";
  // At most 2000 characters.
  prompt?: string;
  // Pictures one request asks for, 1..4; missing means 1.
  count?: number;
  // Missing means the canvas's ratio.
  ratio?: string;
  // Asset ids, newest last (at most 24); chosen "" or missing means the newest.
  candidates?: string[];
  chosen?: string;
  // Image request ids not yet merged (at most 8).
  requests?: string[];
  missed?: number;
};
export type CanvasVideoGenCard = CanvasCardBase & {
  kind: "videogen";
  // At most 2000 characters.
  prompt?: string;
  // 3..15; missing means 5.
  seconds?: number;
  ratio?: string;
  // Video task ids (at most 6); chosenClip "" or missing means the newest.
  clips?: string[];
  chosenClip?: string;
  clipRequests?: string[];
};
export type CanvasAudioGenCard = CanvasCardBase & {
  kind: "audiogen";
  // The text to read, at most 3000 characters.
  prompt?: string;
  // Missing means the service's own voice.
  voice?: "stella" | "tide";
  // Audio ids, oldest first (at most 12); chosenAudio "" or missing means the newest.
  audios?: string[];
  chosenAudio?: string;
  audioRequests?: string[];
};
export type CanvasCard =
  | CanvasImageCard
  | CanvasScriptCard
  | CanvasShotCard
  | CanvasFilmCard
  | CanvasGroupCard
  | CanvasImageGenCard
  | CanvasVideoGenCard
  | CanvasAudioGenCard;
// The result of cutting a script into shots (internal/core/canvas_script.go).
export type SplitShot = {
  narration: string;
  visual: string;
  seconds: number;
  check?: boolean;
};
export type CanvasSplit = {
  id: string;
  canvasID: string;
  cardID: string;
  state: "running" | "done" | "failed";
  startedAt: string;
  finishedAt?: string;
  splitAt: string;
  // The 镜头数 the script was asked to be split into (none: not asked).
  wanted?: number;
  // The 镜头节奏 it was cut at (none: a job from before 0.9.8).
  pace?: "compact" | "moderate" | "relaxed";
  look?: string;
  shots?: SplitShot[];
  error?: string;
};
export type CanvasImageLine = {
  ready: boolean;
  connectionID: string;
  connectionName: string;
  model: string;
  size: string;
  fromSettings: boolean;
};
/**
 * How long one image usually takes on the canvas's current image model and size,
 * from this data folder's own records (0.9.13). Both are left out when there is no
 * image model or no record. Ask with `call<ImageTiming>("CanvasImageTiming", canvasID)`.
 */
export type ImageTiming = { medianMS?: number; samples?: number };
/** Which kinds of model the canvas can work with now (语言模型, 图片模型, 视频模型). */
export type CanvasModels = { llm: boolean; image: boolean; video: boolean };
export type ShotImagePlan = {
  line: CanvasImageLine;
  shots: number;
  images: number;
  cut: number;
};
/** A place kept on the canvas for one picture that is being made (canvas units). */
export type CanvasSlot = { x: number; y: number; w: number; h: number };
/**
 * 生成图片 (0.9.8; internal/core/canvas_generate.go): pictures drawn from words,
 * written on the canvas before they are sent. `id` is the request id, `placed`
 * the images that became cards already.
 */
export type CanvasGeneration = {
  id: string;
  prompt: string;
  count: number;
  ratio: string;
  references?: string[];
  slots: CanvasSlot[];
  placed?: string[];
};
export type CanvasImageInput = {
  count: number;
  ratio: string;
  references: string[];
};
export type CanvasImagePlan = {
  line: CanvasImageLine;
  size: string;
  images: number;
  references: number;
  estimate: {
    images: number;
    medianMS?: number;
    durationSamples?: number;
    costPerImage?: number;
    cost?: number;
    costUnit?: string;
    costSamples?: number;
  };
  /** Why the licence or quota would refuse the request (hosted edition). */
  blocked?: string;
};
export type ShotImageRequest = {
  cardID: string;
  requestID: string;
  replaces?: string;
};
export type ShotImageSubmitted = {
  cardID: string;
  requestID: string;
  error?: string;
};
export type ShotImageState = {
  requestID: string;
  state: "waiting" | "done" | "failed" | "unsent";
  startedAt?: string;
  assetIDs: string[];
  failed: number;
  error?: string;
  /** Why the images still to come are held back, when none is being made. */
  paused?: string;
};
// 片段 (0.9.2; internal/core/canvas_clips.go).
export type CanvasVideoLine = {
  ready: boolean;
  hosted: boolean;
  connectionID: string;
  connectionName: string;
  model: string;
  resolution: string;
  voice: "female" | "male";
  perSecond: number;
  priced: boolean;
  fromSettings: boolean;
};
export type ClipPlanItem = {
  cardID: string;
  order: number;
  seconds: number;
  refs: number;
  cut: number;
};
export type ClipPlan = {
  line: CanvasVideoLine;
  clips: number;
  seconds: number;
  estimateYuan: number;
  priced: boolean;
  items: ClipPlanItem[];
  skipped: ClipPlanItem[];
  resends: number;
  cutShots: number;
  token: string;
};
export type ClipRequest = { cardID: string; requestID: string };
export type ClipSubmitted = {
  cardID: string;
  requestID: string;
  error?: string;
};
export type ClipState = {
  requestID: string;
  state: "waiting" | "done" | "failed" | "unknown" | "unsent";
  stage?:
    | "preparing"
    | "queued"
    | "sending"
    | "making"
    | "downloading"
    | "downloadFailed";
  startedAt?: string;
  clipID?: string;
  // Every finished clip of the request (a resend may have come through too).
  clipIDs?: string[];
  // Some attempt is still being worked on or asked about: the request stays on its card.
  watching?: boolean;
  seconds?: number;
  resends: number;
  error?: string;
  lastUnknown?: string;
  problem?: string;
  estimateYuan?: number;
};
// 成片 (0.9.3; internal/core/film.go).
export type FilmPlan = {
  ffmpeg: boolean;
  shots: number;
  withClip: number;
  missing: number[];
  seconds: number;
  musicMissing: boolean;
};
export type FilmState = {
  id: string;
  state: "queued" | "running" | "done" | "failed" | "canceled" | "gone";
  progress: number;
  stage?: "probing" | "encoding";
  position: number;
  error?: string;
  seconds?: number;
  bytes?: number;
  width?: number;
  height?: number;
  shots: number;
  captions: number;
  title?: string;
  fade: boolean;
  subtitles: boolean;
  music?: string;
  cardID: string;
  createdAt: string;
};
export type MusicFile = {
  id: string;
  name: string;
  file: string;
  bytes: number;
};
export type CanvasLink = {
  id: string;
  from: string;
  to: string;
  // "reference" (image to shot), "character" (image to script) or "input" (a
  // picture or a text into a card that generates). The order of the links is the
  // order of a card's references.
  role: string;
};
export type Canvas = {
  id: string;
  name: string;
  projectID: string;
  ratio: string;
  viewport: { x: number; y: number; k: number };
  cards: CanvasCard[];
  links: CanvasLink[];
  // Pictures being drawn from words (0.9.8); not part of the undo history.
  generations?: CanvasGeneration[];
  // 出图设置 (0.9.1): the image service and model for 候选图; empty means the
  // line last used in 专业模式.
  imageConnectionID?: string;
  imageModel?: string;
  // 生成设置 for the 片段 (0.9.2); empty means the video service last used.
  videoConnectionID?: string;
  videoModel?: string;
  videoResolution?: string;
  voice?: "female" | "male";
  revision: number;
  createdAt: string;
  updatedAt: string;
};
export type CanvasSummary = {
  id: string;
  name: string;
  projectID: string;
  ratio: string;
  cardCount: number;
  coverAssetID: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
export {
  canvasConflictMarker,
  canvasMissingMarker,
  canvasNeedsLLMMarker,
  isCanvasConflict,
  isCanvasMissing,
  isNeedsLLM,
  canvasErrorText,
} from "./canvas/errors";
export type Template = {
  id: string;
  name: string;
  prompt: string;
  size: string;
  quality: string;
};
// Concept stage (0.7.18): a form and one to three stances rewrite the prompt.
export type Concept = {
  id: string;
  name: string;
  en: string;
  group: string;
  look: string;
};
export type ConceptPick = { name: string; form: string; stance: string };
export type ConceptLibrary = {
  forms: Concept[];
  stances: Concept[];
  picks: ConceptPick[];
};
export type ConceptInput = {
  prompt: string;
  form: string;
  stances: string[];
  // 0 accent, 1 balanced, 2 dominant.
  strength: number;
  hasReferences: boolean;
};
export type ConceptResult = {
  prompts: string[];
  labels: string[];
  usedLLM: boolean;
};
export type Page<T> = { items: T[]; total: number };
export type Summary = {
  tasks: number;
  assets: number;
  active: number;
  dataDir: string;
  version: string;
};
export type TestResult = {
  auth: string;
  models: string;
  generation: string;
  ids: string[];
};
declare global {
  interface Window {
    go?: {
      main?: { App?: Record<string, (...args: unknown[]) => Promise<unknown>> };
    };
    runtime?: {
      EventsOn: (name: string, cb: (...args: any[]) => void) => () => void;
    };
  }
}
export async function call<T = void>(
  name: string,
  ...args: unknown[]
): Promise<T> {
  const fn = window.go?.main?.App?.[name];
  if (!fn) throw new Error(t("ui.desktopMissing"));
  return (await fn(...args)) as T;
}
export const blankDraft: GenerateInput = {
  requestID: "",
  connectionID: "",
  model: "",
  prompts: [],
  count: 1,
  references: [],
  size: "auto",
  quality: "auto",
  projectID: "",
};
// Task status names. Each is a getter, so the text follows the interface
// language when a page reads it (t() must not run on import).
const stateKeys: Record<string, MessageKey> = {
  queued: "ui.state.queued",
  submitting: "ui.state.submitting",
  running: "ui.state.running",
  downloading: "ui.state.downloading",
  succeeded: "ui.state.succeeded",
  failed: "ui.state.failed",
  unknown: "ui.state.unknown",
  download_failed: "ui.state.download_failed",
  canceled: "ui.state.canceled",
  blocked: "ui.state.blocked",
};
export const stateNames: Record<string, string> = Object.defineProperties(
  {},
  Object.fromEntries(
    Object.entries(stateKeys).map(([state, key]) => [
      state,
      { enumerable: true, get: () => t(key) },
    ]),
  ),
);
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
