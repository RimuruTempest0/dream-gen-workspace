// The one seam between the page and the three kinds of card that generate (0.9.18):
// 出图卡片, 视频卡片 and 音频卡片. Everything the page does the same for all of them
// (the card's frame, the composer, the confirmation, the request ids on the card,
// the polling, the results) is written against these types; what differs lives in
// genImage.tsx, genVideo.tsx and genAudio.tsx (genRegistry.ts holds them).
// This file has no imports of the drivers, so both sides can import it.
import {
  createContext,
  useCallback,
  useContext,
  type ComponentType,
} from "react";
import type { CanvasCard } from "../api";

export type GenKind = "imagegen" | "videogen" | "audiogen";

export type GenPlan = {
  ok: boolean; // false: cannot be sent; blocked says why
  blocked: string;
  summary: string[]; // lines for the confirm dialog (what, line and model, references, cost)
  cost: string; // the footer's cost line ("约 ¥0.32", "费用未知", …)
  token: string; // passed back to start ("" when the kind has none)
};

export type GenRequestState = {
  requestID: string;
  state: "waiting" | "done" | "failed" | "unknown" | "unsent";
  stage?: string; // words for the card while waiting, in the interface language
  startedAt?: string;
  results: string[]; // asset ids / clip ids / audio ids, in order
  error?: string; // in the interface language
  mayBeCharged?: boolean;
};

export interface GenDriver {
  kind: GenKind;
  plan(canvasID: string, card: CanvasCard): Promise<GenPlan>;
  /** The request id is already saved in the card. */
  start(
    canvasID: string,
    card: CanvasCard,
    requestID: string,
    plan: GenPlan,
  ): Promise<void>;
  states(requestIDs: string[]): Promise<GenRequestState[]>;
  /** The filled body of the card (picture / player). */
  Body: ComponentType<{ card: CanvasCard; result: string; active: boolean }>;
  /** Where results and requests live on the card. */
  results(card: CanvasCard): string[];
  chosen(card: CanvasCard): string;
  requests(card: CanvasCard): string[];
  withResults(card: CanvasCard, results: string[], chosen: string): CanvasCard;
  withRequests(card: CanvasCard, requests: string[]): CanvasCard;
}

/** The options a composer can set; only the ones of the card's kind are used. */
export type GenPatch = {
  count?: number;
  ratio?: string;
  seconds?: number;
  voice?: "" | "stella" | "tide";
};

export type GenOptionsProps = {
  card: CanvasCard;
  canvasID: string;
  /** The canvas's 画面比例, as "9:16". */
  canvasRatio: string;
  /** The canvas as it is now is saved: the program may be asked about it. */
  saved: boolean;
  set: (patch: GenPatch) => void;
};

/** What a kind brings to the page besides its driver. */
export type GenModule = {
  driver: GenDriver;
  /** The option controls at the left of the composer's footer. */
  Options: ComponentType<GenOptionsProps>;
  /**
   * 保存到电脑 for one result of a video or audio card (pictures are saved as
   * pictures, by the page). A rejection is shown to the customer.
   */
  save?: (result: string, card: CanvasCard) => Promise<unknown>;
};

/**
 * The real shape of the picture or video a card shows, told by its Body once it
 * is loaded: the card takes its height from it (gen.ts fitCard).
 */
export const GenFitContext = createContext<
  ((result: string, aspect: number) => void) | null
>(null);

/** For a Body: call with the media's own width and height. */
export function useFitResult(result: string) {
  const fit = useContext(GenFitContext);
  return useCallback(
    (width: number, height: number) => {
      if (width > 0 && height > 0) fit?.(result, width / height);
    },
    [fit, result],
  );
}
