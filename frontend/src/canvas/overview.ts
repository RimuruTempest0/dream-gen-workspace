// 画布 (0.9.15): the simple face a card shows when the canvas is zoomed out so far
// that its text could no longer be read. The pure part: when the faces are on
// (a zoom threshold with a little hysteresis), what each face says, and where a
// double press takes the view. The card (CardOverview.tsx) draws what this says.
import type {
  CanvasCard,
  CanvasFilmCard,
  CanvasShotCard,
  ClipState,
  FilmState,
  ShotImageState,
} from "../api";
import {
  clampZoom,
  fitView,
  type Rect,
  type Size,
  type View,
} from "./geometry";
import { STEP_KEYS, needsPick, type NextStep, type StepKey } from "./nextStep";
import {
  chosenFilmOf,
  chosenOf,
  filmInProgress,
  stillMaking,
  stillMakingClip,
} from "./script";
import { failedOf, scriptHead } from "./stepCard";

/**
 * The body text of a text card is laid out at 13 px (canvas.css, `.doc`). The
 * faces take over where that text would be under 9 px on screen, which is below
 * this zoom (the smallest 12 px notes would be 8 px there; both are past reading).
 * One number for every card: a card that was resized keeps the same rule, as the
 * zoom is what the customer sees and moves.
 */
export const BODY_TEXT_PX = 13;
export const MIN_READABLE_PX = 9;
export const OVERVIEW_ENTER = MIN_READABLE_PX / BODY_TEXT_PX;
/** The faces stay until the zoom is this much above the threshold (no flicker around it). */
export const OVERVIEW_EXIT = OVERVIEW_ENTER * 1.06;

/** Whether the faces are on at this zoom, given whether they were on before it. */
export function isOverview(zoom: number, was: boolean): boolean {
  if (!(zoom > 0)) return false;
  return was ? zoom < OVERVIEW_EXIT : zoom < OVERVIEW_ENTER;
}

/** How a card is doing, where it has such a state. */
export type FaceState = "working" | "failed" | "done" | null;

/** How many characters of the narration the 文字稿 face may carry (the card cuts it to its room). */
export const FACE_HEAD_CHARS = 60;

export type Face =
  | {
      kind: "script";
      /** The step the way is at (from 1), none when every step is done. */
      step: { n: number; key: StepKey } | null;
      allDone: boolean;
      /** The first words of the narration. */
      head: string;
      state: FaceState;
    }
  | {
      kind: "shot";
      /** The shot's number in its script. */
      n: number;
      /** The picture of the shot (the chosen one), "" when there is none to show. */
      picture: string;
      candidates: number;
      state: FaceState;
    }
  | {
      kind: "film";
      /** A film of the card is made. */
      made: boolean;
      /** A picture standing for the film (the first shot's picture), "" when none. */
      poster: string;
      withClip: number;
      total: number;
      state: FaceState;
    }
  | { kind: "group"; title: string };

/** What a card knows besides itself (the pieces the editor already gives the full card). */
export type FaceContext = {
  /** A 文字稿 card: the progress of its way. */
  next?: NextStep;
  /** A 镜头 card: only the states of its own requests. */
  shot?: {
    states: Map<string, ShotImageState>;
    clipStates: Map<string, ClipState>;
    /** The script of the shot is being split again. */
    splitting: boolean;
  };
  /** A 成片 card. */
  film?: {
    states: Map<string, FilmState>;
    withClip: number;
    total: number;
    poster: string;
  };
};

/** Whether a card has a face at all: pictures are already just the picture. */
export const hasFace = (card: CanvasCard) => card.kind !== "image";

/** What the face of a card says; null for a card without one (or without what it needs). */
export function overviewOf(card: CanvasCard, ctx: FaceContext): Face | null {
  switch (card.kind) {
    case "script":
      return ctx.next ? scriptFace(card.text ?? "", ctx.next) : null;
    case "shot":
      return ctx.shot ? shotFace(card, ctx.shot) : null;
    case "film":
      return ctx.film ? filmFace(card, ctx.film) : null;
    case "group":
      return { kind: "group", title: card.title ?? "" };
    default:
      return null;
  }
}

function scriptFace(text: string, next: NextStep): Face {
  const allDone = next.current === null;
  const failed = !!failedOf(next);
  return {
    kind: "script",
    step: next.current
      ? { n: STEP_KEYS.indexOf(next.current) + 1, key: next.current }
      : null,
    allDone,
    head: scriptHead(text, FACE_HEAD_CHARS),
    state: next.running
      ? "working"
      : failed
        ? "failed"
        : allDone
          ? "done"
          : null,
  };
}

function shotFace(
  card: CanvasShotCard,
  ctx: NonNullable<FaceContext["shot"]>,
): Face {
  const candidates = card.candidates ?? [];
  const imageIDs = card.requests ?? [];
  const clipIDs = card.clipRequests ?? [];
  const working =
    ctx.splitting ||
    imageIDs.some((id) => stillMaking(ctx.states, id)) ||
    clipIDs.some((id) => stillMakingClip(ctx.clipStates, id));
  const failed =
    (card.missed ?? 0) > 0 ||
    imageIDs.some((id) => ctx.states.get(id)?.state === "failed") ||
    clipIDs.some((id) => {
      const s = ctx.clipStates.get(id);
      return (
        !!s &&
        !stillMakingClip(ctx.clipStates, id) &&
        (s.state === "failed" ||
          s.state === "unknown" ||
          s.stage === "downloadFailed")
      );
    });
  return {
    kind: "shot",
    n: card.order,
    // Several pictures and none picked: no picture stands for the shot yet.
    picture: needsPick(card) ? "" : chosenOf(card),
    candidates: candidates.length,
    state: working
      ? "working"
      : failed
        ? "failed"
        : (card.clips?.length ?? 0) > 0
          ? "done"
          : null,
  };
}

function filmFace(
  card: CanvasFilmCard,
  ctx: NonNullable<FaceContext["film"]>,
): Face {
  const films = card.films ?? [];
  const chosen = chosenFilmOf(card, ctx.states);
  const made = !!chosen && ctx.states.get(chosen)?.state === "done";
  const making = !!filmInProgress(card, ctx.states);
  const last = films.length
    ? ctx.states.get(films[films.length - 1])
    : undefined;
  return {
    kind: "film",
    made,
    poster: made ? ctx.poster : "",
    withClip: ctx.withClip,
    total: ctx.total,
    state: making
      ? "working"
      : made
        ? "done"
        : last?.state === "failed"
          ? "failed"
          : null,
  };
}

/**
 * The picture that stands for a script's film: the picture of its first shot
 * (the clips are made from the pictures, so it is where the film begins).
 */
export function filmPoster(shots: readonly CanvasShotCard[]): string {
  let first: CanvasShotCard | undefined;
  for (const s of shots)
    if ((s.candidates?.length ?? 0) > 0 && (!first || s.order < first.order))
      first = s;
  return first ? chosenOf(first) : "";
}

/**
 * Where a double press on a face takes the view: the card whole at a zoom where
 * its own text can be read (the faces would not leave otherwise). A card too big
 * for the window at that zoom is shown from its top left corner.
 */
export function overviewFocusView(card: Rect, size: Size, pad = 72): View {
  const k = clampZoom(Math.max(fitView([card], size, pad).k, OVERVIEW_EXIT));
  const place = (from: number, len: number, room: number) =>
    len * k + 2 * pad <= room
      ? room / 2 - (from + len / 2) * k
      : pad - from * k;
  return {
    x: place(card.x, card.w, size.w),
    y: place(card.y, card.h, size.h),
    k,
  };
}
