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
  useEffect,
  useState,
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
  repeat?: boolean; // the card's newest request was made of exactly this
};

/**
 * How one request stands, as the card shows it.
 * - "waiting": being made or still asked about. Also a clip the program is
 *   `watching` whatever its last attempt said, with the results it has already:
 *   the page forgets the id on "done" and offers 重试 / 忽略 on "failed" and
 *   "unknown", none of which fits a request that may still bring something.
 * - "paused": some of it is held back and not sent (`error` is why), and none is
 *   being made. The card offers 重试 and 忽略, both after `release`.
 * - "done": over; the id is forgotten and `missed` is added to the card's.
 * - "failed", "unknown" (may have been charged), "unsent" (never queued).
 */
export type GenRequestState = {
  requestID: string;
  state: "waiting" | "paused" | "done" | "failed" | "unknown" | "unsent";
  stage?: string; // words for the card while waiting, in the interface language
  startedAt?: string;
  results: string[]; // asset ids / clip ids / audio ids, in order
  error?: string; // in the interface language
  mayBeCharged?: boolean;
  /** Pictures of a "done" request that did not come (出图卡片). */
  missed?: number;
  /**
   * A result of a "failed" or "unknown" request can still be had without paying
   * again (a video or picture that was made and whose download failed). The card
   * offers this button instead of 重试, keeps the request when it is sent again,
   * and calls `driver.recover`. Words in the interface language.
   */
  recover?: { label: string; note: string };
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
  /**
   * Stops whatever of a request has not been sent yet, so that it is never sent
   * (and charged) later; nothing to do for a request with nothing left to send.
   * The page awaits it, with the request still on the saved canvas, before a
   * 重试 replaces the request (after the person confirmed) and before 忽略
   * forgets it. A rejection keeps the request, sends nothing and is shown.
   */
  release?(
    canvasID: string,
    card: CanvasCard,
    requestID: string,
  ): Promise<void>;
  /** The free way of a state's `recover`. A rejection is shown. */
  recover?(
    canvasID: string,
    card: CanvasCard,
    requestID: string,
  ): Promise<void>;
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

/**
 * Counts the changes of the 协作助手's settings, which say which service reads an
 * 音频卡片: what was asked about a card is asked again.
 */
export function useAssistChanges() {
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const off = window.runtime?.EventsOn("assist:settings", () =>
      setChanges((n) => n + 1),
    );
    return () => off?.();
  }, []);
  return changes;
}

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
