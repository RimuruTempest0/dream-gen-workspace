// What the next step of a 文字稿 card is (0.9.6): the pure part. The card (and
// the 成片 card) shows only what this says and keeps no rules of its own, so the
// rules can be tested without a window.
//
// The way is the six 文字稿的步骤: 写旁白 → 拆成镜头 → 让镜头像同一个故事 (optional) →
// 出图 → 生成片段 → 拼成片. The first step that is not done is the one the main
// button is for: an action, or (when it cannot be taken) the reason and where to
// go, or "busy" while the work is under way. The same answer also carries what the
// stepped card shows: a summary of every step that is done, the work under way
// (numbers from the same answer as the rail's ring), the shots that failed, and
// what the 下一步 line may say about time.
import type { CanvasCard, CanvasScriptCard, CanvasShotCard } from "../api";
import type { ModelConnectionTab } from "../modelConnections";
import type { CanvasProgress } from "./progress";
import { paceOf, shotCountOf, type Pace } from "./script";

export const STEP_KEYS = [
  "script",
  "shots",
  "look",
  "images",
  "clips",
  "film",
] as const;
export type StepKey = (typeof STEP_KEYS)[number];

/** The three kinds of model a canvas works with; the same names as the tabs of 模型与连接. */
export type ModelKind = ModelConnectionTab;
export type ModelsReady = Record<ModelKind, boolean>;

/** The main button's actions, in the order of the way. */
export type MainAction = "write" | "split" | "draw" | "clips" | "film";

export type NextMain =
  | {
      kind: "action";
      action: MainAction;
      /** The numbers of the shots the action is still for (出图 and 片段; else none). */
      missing: number[];
      /** 成片 only: the script has a 成片 card already (the button then goes to it). */
      hasCard?: boolean;
    }
  /** There is no button: a model is missing (go to its tab) ... */
  | { kind: "blocked"; reason: "model"; model: ModelKind }
  /** ... or these shots have pictures, and none of them is picked. */
  | { kind: "blocked"; reason: "pick"; shots: number[] }
  /** The work is under way. */
  | { kind: "busy"; what: "split" | "images" | "clips" };

/** What a step that is done came to (null on a step that is not done), for its one-line summary. */
export type StepSummary =
  /** The text: its length in characters. */
  | { kind: "script"; chars: number }
  /** The shots: how many, at which pace; `asked` is the 镜头数 the script was told (0 = none), `got` how many came out when that was not it. */
  | { kind: "shots"; count: number; pace: Pace; asked: number; got: number }
  /** 人物与画风 written or not, and the number of 角色图 linked. */
  | { kind: "look"; look: boolean; characterImages: number }
  /** The shots with a picture of their own (picked or the only one), of all. */
  | { kind: "images"; picked: number; total: number }
  /** The shots with a clip, of all. */
  | { kind: "clips"; withClip: number; total: number }
  | { kind: "film" };

/** How far the program says a class of work is (the same numbers as the rail's ring), or null when it says nothing yet. */
export type RunCounts = { done: number; total: number } | null;

/** The step whose work is under way, with what the card shows of it. */
export type Running =
  | { what: "split"; startedAt?: string }
  | { what: "images"; counts: RunCounts }
  | { what: "clips"; counts: RunCounts; startedAt?: string }
  | { what: "film"; startedAt?: string };

/**
 * What the 下一步 line says about time, by the kind of step: a recorded time
 * per picture (none without a record), a fixed saying for the clips, and for
 * the split and the film only the elapsed time while they run. Never an
 * estimate that has no ground.
 */
export type NextTiming =
  | { kind: "none" }
  | { kind: "perImage"; ms: number }
  | { kind: "clips" }
  | { kind: "elapsed" };

export type NextStep = {
  steps: { key: StepKey; done: boolean; summary: StepSummary | null }[];
  /** The first step that is not done; null when all are. */
  current: StepKey | null;
  main: NextMain;
  /** The work under way (the step stays open and shows it), or null. */
  running: Running | null;
  /** The numbers of the shots whose pictures / clips failed. */
  failed: { images: number[]; clips: number[] };
  timing: NextTiming;
  /** The text was changed after the split: the shots are old and the step 拆成镜头 says they are cut again. */
  staleShots: boolean;
};

/** A time per picture as the card says it: to 10 seconds under 90 seconds, else to minutes. */
export function roundPerImage(ms: number): {
  unit: "seconds" | "minutes";
  n: number;
} {
  const seconds = ms / 1000;
  if (seconds < 90)
    return { unit: "seconds", n: Math.max(10, Math.round(seconds / 10) * 10) };
  return { unit: "minutes", n: Math.round(seconds / 60) };
}

export type NextStepInput = {
  script: CanvasScriptCard;
  /** The shots of this script (any order). */
  shots: CanvasShotCard[];
  /** The text was changed after the split. */
  stale: boolean;
  /** A split of this script is running. */
  splitting: boolean;
  /** The ids of the shots that wait for pictures / for clips. */
  makingImages: Set<string>;
  makingClips: Set<string>;
  /** The script has a 成片 card, and a film of it is made. */
  filmCard: boolean;
  filmMade: boolean;
  models: ModelsReady;
  /** How many 角色图 are linked to the script (default 0). */
  characterImages?: number;
  /** The program's answer the rail's ring is made of: the numbers of 出图 and 片段 come from it, not from the cards. */
  progress?: CanvasProgress | null;
  /** When the split, the clips of this script and its film began (ISO times). */
  startedAt?: { split?: string; clips?: string; film?: string };
  /** A film of this script is being made. */
  makingFilm?: boolean;
  /** The ids of the shots whose last pictures / clips failed. */
  failedImages?: Set<string>;
  failedClips?: Set<string>;
  /** The median time one picture took with this canvas's image model and size (null: no record). */
  imageMs?: number | null;
};

/**
 * The shot has pictures to choose from and none is chosen. A single picture is
 * the shot's picture without a choice; a choice that is not among the pictures
 * is none. A shot that has a clip (or a request for one, in flight or not known)
 * counts as picked: canvases of 0.9.5 made clips from the first picture without
 * writing the pick.
 */
export function needsPick(shot: CanvasShotCard) {
  const c = shot.candidates ?? [];
  if (c.length < 2) return false;
  if (shot.chosen && c.includes(shot.chosen)) return false;
  return !hasClip(shot) && !(shot.clipRequests?.length ?? 0);
}

const hasImage = (s: CanvasShotCard) => (s.candidates?.length ?? 0) > 0;
function hasClip(s: CanvasShotCard) {
  return (s.clips?.length ?? 0) > 0;
}

/**
 * The next step of a script, from the cards of the canvas: its shots and
 * whether it has a 成片 card are read from them. Both the 文字稿 card and the
 * 成片 card ask this and show the answer.
 */
export function scriptNextStep(
  cards: CanvasCard[],
  script: CanvasScriptCard,
  ctx: Omit<NextStepInput, "script" | "shots" | "filmCard">,
): NextStep {
  return nextStepOf({
    ...ctx,
    script,
    shots: cards.filter(
      (c): c is CanvasShotCard => c.kind === "shot" && c.scriptID === script.id,
    ),
    filmCard: cards.some((c) => c.kind === "film" && c.scriptID === script.id),
  });
}

export function nextStepOf(i: NextStepInput): NextStep {
  const shots = [...i.shots].sort((a, b) => a.order - b.order);
  const orders = (list: CanvasShotCard[]) => list.map((s) => s.order);
  const text = !!i.script.text?.trim();
  // A text that was changed after the split is back at 镜头: what came after
  // belongs to shots that are about to be replaced.
  const split = text && shots.length > 0 && !i.stale && !i.splitting;
  const noImage = shots.filter((s) => !hasImage(s));
  const unpicked = shots.filter(needsPick);
  const noClip = shots.filter((s) => !hasClip(s));
  // 让镜头像同一个故事 is optional: it is done once the way has gone on to the
  // pictures, that is a shot has one or waits for one.
  const look =
    split && shots.some((s) => hasImage(s) || i.makingImages.has(s.id));
  const images = split && noImage.length === 0 && unpicked.length === 0;
  const clips = images && noClip.length === 0;
  const film = clips && i.filmMade;
  const flags = [text, split, look, images, clips, film];
  const summaries: Record<StepKey, StepSummary> = {
    script: { kind: "script", chars: [...(i.script.text ?? "")].length },
    shots: {
      kind: "shots",
      count: shots.length,
      pace: paceOf(i.script),
      asked: shotCountOf(i.script),
      got: i.script.shotGot ?? 0,
    },
    look: {
      kind: "look",
      look: !!i.script.look?.trim(),
      characterImages: i.characterImages ?? 0,
    },
    images: {
      kind: "images",
      picked: shots.filter((s) => hasImage(s) && !needsPick(s)).length,
      total: shots.length,
    },
    clips: {
      kind: "clips",
      withClip: shots.length - noClip.length,
      total: shots.length,
    },
    film: { kind: "film" },
  };
  const steps = STEP_KEYS.map((key, n) => ({
    key,
    done: flags[n],
    summary: flags[n] ? summaries[key] : null,
  }));
  const current = steps.find((s) => !s.done)?.key ?? null;
  const act = (action: MainAction, missing: number[] = []): NextMain => ({
    kind: "action",
    action,
    missing,
  });
  const model = (kind: ModelKind): NextMain => ({
    kind: "blocked",
    reason: "model",
    model: kind,
  });

  let main: NextMain;
  if (i.splitting) main = { kind: "busy", what: "split" };
  else if (!text) main = act("write");
  else if (!split) main = i.models.llm ? act("split") : model("llm");
  else if (!images) {
    if (noImage.some((s) => i.makingImages.has(s.id)))
      main = { kind: "busy", what: "images" };
    else if (noImage.length)
      main = i.models.image ? act("draw", orders(noImage)) : model("image");
    else main = { kind: "blocked", reason: "pick", shots: orders(unpicked) };
  } else if (!clips) {
    if (noClip.some((s) => i.makingClips.has(s.id)))
      main = { kind: "busy", what: "clips" };
    else main = i.models.video ? act("clips", orders(noClip)) : model("video");
  } else
    main = { kind: "action", action: "film", missing: [], hasCard: i.filmCard };
  const counts = (c: { done: number; total: number } | undefined): RunCounts =>
    c && c.total > 0 ? { done: c.done, total: c.total } : null;
  let running: Running | null = null;
  if (main.kind === "busy" && main.what === "split")
    running = { what: "split", startedAt: i.startedAt?.split };
  else if (main.kind === "busy" && main.what === "images")
    running = { what: "images", counts: counts(i.progress?.images) };
  else if (main.kind === "busy" && main.what === "clips")
    running = {
      what: "clips",
      counts: counts(i.progress?.clips),
      startedAt: i.startedAt?.clips,
    };
  else if (main.kind === "action" && main.action === "film" && i.makingFilm)
    running = { what: "film", startedAt: i.startedAt?.film };
  const failedOf = (ids: Set<string> | undefined) =>
    orders(shots.filter((s) => ids?.has(s.id)));
  const timing: NextTiming =
    current === "shots" || current === "film"
      ? { kind: "elapsed" }
      : current === "clips"
        ? { kind: "clips" }
        : (current === "look" || current === "images") && (i.imageMs ?? 0) > 0
          ? { kind: "perImage", ms: i.imageMs as number }
          : { kind: "none" };
  return {
    steps,
    current,
    main,
    running,
    failed: {
      images: failedOf(i.failedImages),
      clips: failedOf(i.failedClips),
    },
    timing,
    staleShots: text && shots.length > 0 && i.stale,
  };
}
