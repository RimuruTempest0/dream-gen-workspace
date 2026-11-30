// What the next step of a 文字稿 card is (0.9.6): the pure part. The card (and
// the 成片 card) shows only what this says and keeps no rules of its own, so the
// rules can be tested without a window.
//
// The way is 文字稿 → 镜头 → 出图 → 片段 → 成片. The first step that is not done
// is the one the main button is for: an action, or (when it cannot be taken) the
// reason and where to go, or "busy" while the work is under way.
import type { CanvasCard, CanvasScriptCard, CanvasShotCard } from "../api";
import type { ModelConnectionTab } from "../modelConnections";

export const STEP_KEYS = [
  "script",
  "shots",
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

export type NextStep = {
  steps: { key: StepKey; done: boolean }[];
  /** The first step that is not done; null when all are. */
  current: StepKey | null;
  main: NextMain;
};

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
  const images = split && noImage.length === 0 && unpicked.length === 0;
  const clips = images && noClip.length === 0;
  const film = clips && i.filmMade;
  const flags = [text, split, images, clips, film];
  const steps = STEP_KEYS.map((key, n) => ({ key, done: flags[n] }));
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
  return { steps, current, main };
}
