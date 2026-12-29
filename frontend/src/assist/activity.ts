// How a card's work stands, for the assistant's observation (spec 0.9.18 §5.4):
// from the same look-ups the cards themselves draw. Pure.
import type {
  CanvasCard,
  CanvasShotCard,
  ClipState,
  FilmState,
  ShotImageState,
} from "../api";
import {
  genRequests,
  genStatus,
  isGenCard,
  latestProblem,
} from "../canvas/gen";
import type { GenRequestState } from "../canvas/genDriver";
import {
  chosenFilmOf,
  filmInProgress,
  latestRequestFailed,
  stillMaking,
  stillMakingClip,
} from "../canvas/script";
import type { CardActivity, CardState } from "./page";

export type ActivityInput = {
  generating: ReadonlyMap<string, GenRequestState>;
  images: Map<string, ShotImageState>;
  clips: Map<string, ClipState>;
  films: Map<string, FilmState>;
  /** A 文字稿: it is being split, or 一键做成视频 runs on it. */
  busy: boolean;
  /** A 文字稿: the step it is at, "done" after the last. */
  step: string;
};

function shotActivity(card: CanvasShotCard, i: ActivityInput): CardActivity {
  const pictures = (card.candidates?.length ?? 0) > 0;
  const waiting = (card.requests ?? []).filter((r) => stillMaking(i.images, r));
  const state: CardState = waiting.length
    ? // Held back, and none being made: the person has to act.
      waiting.every((r) => i.images.get(r)?.paused)
      ? "paused"
      : "working"
    : latestRequestFailed(
          card.requests,
          pictures,
          (r) => i.images.get(r)?.state === "failed",
        )
      ? "failed"
      : pictures
        ? "done"
        : "idle";
  const requests = card.clipRequests ?? [];
  const latest = i.clips.get(requests[requests.length - 1] ?? "")?.state;
  const clip: CardState = requests.some((r) => stillMakingClip(i.clips, r))
    ? "working"
    : latest === "unknown"
      ? "unknown"
      : latest === "failed"
        ? "failed"
        : card.clips?.length
          ? "done"
          : "idle";
  return { state, clip };
}

export function cardActivity(
  card: CanvasCard,
  input: ActivityInput,
): CardActivity {
  if (isGenCard(card)) {
    const state = genStatus(card, input.generating) ?? "idle";
    const error =
      state === "failed" && latestProblem(card, input.generating)?.error;
    // (The last one the card holds. A finished request is forgotten, so it need
    // not be the newest one made: an older one stays when its result can still
    // be had, or is unknown.)
    const newest = input.generating.get(genRequests(card).at(-1) ?? "");
    return {
      state,
      ...(error ? { error } : {}),
      ...(newest?.results.length ? { brought: newest.results } : {}),
      ...(newest?.recover ? { recoverable: true } : {}),
    };
  }
  switch (card.kind) {
    case "shot":
      return shotActivity(card, input);
    case "film": {
      if (filmInProgress(card, input.films)) return { state: "working" };
      const films = card.films ?? [];
      const latest = input.films.get(films[films.length - 1] ?? "")?.state;
      return {
        state:
          latest === "failed"
            ? "failed"
            : chosenFilmOf(card, input.films)
              ? "done"
              : "idle",
      };
    }
    case "script":
      return { state: input.busy ? "working" : "idle", step: input.step };
    default:
      return { state: "idle" };
  }
}
