// What the page does for the cards that generate (0.9.18): sending (plan, the
// customer's confirmation, the request id written on the card and saved, then the
// call), looking the requests up and putting their results on the cards, and the
// cards' own actions. Everything here names a card by its id and leaves the
// selection, the focus and the view alone.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { call, canvasErrorText, type CanvasCard } from "../api";
import type { useI18n } from "../i18n";
import { mediaURL, useImageDownloads, type useActions } from "../ui";
import {
  aspectOf,
  countOf,
  cutPrompt,
  emptySized,
  fitCard,
  forgetGenRequest,
  genChosen,
  genInputs,
  genRequests,
  genResults,
  hasEmptyInput,
  isGenCard,
  isHeld,
  isRunning,
  mergeGenStates,
  nothingToSend,
  ratioOf,
  recordGenRequest,
  sendKey,
  sentPrompt,
  withGenResults,
  withOptions,
  withoutMissed,
  GEN_PROMPT_MAX,
  GEN_KINDS,
  type CanvasGenCard,
} from "./gen";
import { markArriving, markLanding } from "./CanvasImage";
import { ConfirmWords } from "./ConfirmWords";
import type { GenPatch, GenPlan, GenRequestState } from "./genDriver";
import { genModule } from "./genRegistry";
import {
  GAP,
  cardSize,
  newCardLongSide,
  placeCards,
  type View,
} from "./geometry";
import { mapAll, type Doc, type History } from "./history";
import { MAX_CARDS, UnsentTracker, updateStates } from "./script";

export type GenSendResult =
  | "confirmed"
  | "declined"
  // Only for a sender other than the person: the card is as it was for its last
  // request, so nothing was asked; or its turn ended while the confirmation was
  // open, which closed it with nothing sent.
  | "unchanged"
  | "withdrawn"
  // `told`: the person has been shown the reason already.
  | { blocked: string; told?: boolean };

/** A sender of requests other than the person's own press: the 协作助手. */
export type GenSender = {
  /** Its turn has ended: a confirmation it opened and that is not answered yet
   * is closed. */
  signal: AbortSignal;
  /** Asked with the plan: false, and nothing is asked. */
  planned(plan: GenPlan): boolean;
  /** Asked just before the confirmation opens; a reason keeps it closed. */
  gate(): Promise<string>;
  /** The confirmation is open now. */
  opened(): void;
};

/** How often the requests are looked up (events come sooner). */
const POLL_MS = 4000;
const EVENT_QUIET_MS = 400;
/**
 * The cards (canvas and card id) whose result the person picked since they were
 * last sent: a result that comes later does not take the pick's place. Kept
 * while the program runs, so leaving the canvas and coming back keeps it.
 */
const picked = new Set<string>();

/** What the composer on screen covers, in the canvas's own units. */
function composerArea(view: View) {
  // (Its own place, not where a glide or its entrance draws it.)
  const el = document.querySelector<HTMLElement>(
    ".canvas-composer[data-composer]:not(.is-away)",
  );
  return (
    el && {
      x: (el.offsetLeft - view.x) / view.k,
      y: (el.offsetTop - view.y) / view.k,
      w: el.offsetWidth / view.k,
      h: el.offsetHeight / view.k,
    }
  );
}

type Notifier = {
  info: (m: { message: string; duration?: number }) => void;
  error: (m: {
    message: string;
    description?: string;
    duration?: number;
  }) => void;
};

export function useGenCards({
  canvasID,
  cards,
  hist,
  view,
  lineRef,
  apply,
  change,
  flush,
  dialogOpen,
  actions,
  notification,
  t,
  announce,
  warnCardsMax,
}: {
  canvasID: string;
  cards: CanvasCard[];
  hist: MutableRefObject<History>;
  view: MutableRefObject<View>;
  lineRef: MutableRefObject<{ ratio: string }>;
  apply: (h: History) => void;
  change: (next: Doc) => void;
  /** Saves now; "saved" when the program holds the canvas as it is. */
  flush: () => Promise<string>;
  /** A window that needs the customer is open. */
  dialogOpen: () => boolean;
  actions: ReturnType<typeof useActions>;
  notification: Notifier;
  t: ReturnType<typeof useI18n>["t"];
  announce: (words: string) => void;
  warnCardsMax: () => void;
}) {
  const [states, setStates] = useState<Map<string, GenRequestState>>(new Map());
  const statesRef = useRef(states);
  statesRef.current = states;
  const [pollError, setPollError] = useState("");
  const polls = useRef({ asked: 0, applied: 0, failed: 0 });
  // Opened with requests still out: what the first answer brings was made while
  // the person was away, and is simply there.
  const awayLook = useRef(cards.some((c) => genRequests(c).length > 0));
  // Requests being sent now, the ones believed never sent, and the cards being
  // sent.
  const sending = useRef(new Set<string>());
  const tracker = useRef(new UnsentTracker());
  const planning = useRef(new Map<string, { gated: boolean }>());
  const downloads = useImageDownloads();

  const cardOf = (id: string) => {
    const c = hist.current.present.cards.find((x) => x.id === id);
    return c && isGenCard(c) ? c : null;
  };
  /** One card changed in every undo step: a change the customer did not make. */
  const amendAll = useCallback(
    (id: string, f: (c: CanvasCard, d: Doc) => CanvasCard) => {
      const next = mapAll(hist.current, (d) => {
        let changed = false;
        const all = d.cards.map((c) => {
          if (c.id !== id) return c;
          const out = f(c, d);
          if (out !== c) changed = true;
          return out;
        });
        return changed ? { ...d, cards: all } : d;
      });
      if (next !== hist.current) apply(next);
    },
    [apply, hist],
  );

  // ---- looking the requests up ----
  const pending = (list: CanvasCard[]) => list.flatMap(genRequests);
  const poll = useCallback(
    // `every`: also the ones that failed (an event: something was retried).
    async (every = false) => {
      const present = hist.current.present.cards.filter(isGenCard);
      const all = present.flatMap(genRequests);
      tracker.current.note(all);
      tracker.current.prune(new Set(all));
      const asks = GEN_KINDS.flatMap((kind) => {
        const ids = present
          .filter((c) => c.kind === kind)
          .flatMap(genRequests)
          .filter(
            (id) => every || statesRef.current.get(id)?.state !== "failed",
          );
        return ids.length ? [{ kind, ids }] : [];
      });
      if (!asks.length) return;
      const mine = ++polls.current.asked;
      const fresh: GenRequestState[] = [];
      let problem = "";
      await Promise.all(
        asks.map(async ({ kind, ids }) => {
          try {
            fresh.push(...(await genModule(kind).driver.states(ids)));
          } catch (e) {
            problem = canvasErrorText(e);
          }
        }),
      );
      if (problem) {
        if (++polls.current.failed >= 2) setPollError(problem);
      } else {
        polls.current.failed = 0;
        setPollError("");
      }
      if (mine < polls.current.applied) return;
      polls.current.applied = mine;
      tracker.current.observe(fresh);
      const fromAway = awayLook.current;
      awayLook.current = false;
      const live = new Set(
        hist.current.present.cards.flatMap((c) => genRequests(c)),
      );
      const known = updateStates(statesRef.current, fresh, live);
      statesRef.current = known;
      setStates(known);
      const guard = {
        sending: sending.current,
        unsent: (id: string) => tracker.current.isUnsent(id),
      };
      const arrived = new Set<string>();
      const now = hist.current.present;
      const merged = mapAll(hist.current, (d) => {
        let changed = false;
        const next = d.cards.map((c) => {
          if (!isGenCard(c) || !genRequests(c).length) return c;
          const r = mergeGenStates(
            genModule(c.kind).driver,
            c,
            known,
            guard,
            picked.has(`${canvasID}/${c.id}`),
          );
          if (d === now) for (const id of r.added) arrived.add(id);
          let out = r.card;
          // The first result: as tall as what was asked for, until the picture
          // or the video itself says its shape.
          if (r.added.length && !genResults(c).length)
            out = fitCard(out, aspectOf(ratioOf(c, lineRef.current.ratio)));
          if (out !== c) changed = true;
          return out;
        });
        return changed ? { ...d, cards: next } : d;
      });
      if (merged !== hist.current) {
        if (!fromAway) markArriving(arrived);
        apply(merged);
      }
      if (arrived.size)
        announce(t("canvas.make.done", { count: arrived.size }));
    },
    [announce, apply, canvasID, hist, lineRef, t],
  );
  const requestKey = pending(cards).join(",");
  useEffect(() => {
    if (!requestKey) {
      setStates((old) => (old.size ? new Map() : old));
      setPollError("");
      return;
    }
    void poll();
    let wait: number | undefined;
    const soon = () => {
      window.clearTimeout(wait);
      wait = window.setTimeout(() => void poll(true), EVENT_QUIET_MS);
    };
    const timer = window.setInterval(() => void poll(), POLL_MS);
    const off = window.runtime?.EventsOn("tasks:changed", soon);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(wait);
      off?.();
    };
  }, [requestKey, poll]);

  // ---- sending ----
  /** The card as it can be sent now, or why not. */
  const sendable = (id: string): CanvasGenCard | { why: string } => {
    const card = cardOf(id);
    const doc = hist.current.present;
    if (!card) return { why: t("canvas.make.why.gone") };
    if (isRunning(card, statesRef.current))
      return { why: t("canvas.make.why.busy") };
    if (nothingToSend(doc, card)) return { why: t("canvas.make.why.empty") };
    if (hasEmptyInput(doc, id)) return { why: t("canvas.make.why.emptyRef") };
    return card;
  };

  /** What this card would send now (gen.ts sendKey). */
  const keyOf = (card: CanvasCard) =>
    sendKey(hist.current.present, card, JSON.stringify(lineRef.current));
  const failure = (e: unknown) =>
    notification.error({
      message: t("ui.action.failed"),
      description: canvasErrorText(e),
      duration: 0,
    });
  /** Saved as it is now, or an error that says nothing went out. */
  const mustSave = async () => {
    if ((await flush()) !== "saved")
      throw new Error(t("canvas.make.why.notSaved"));
  };

  /**
   * After the confirmation: the id on the card, saved, and only then the call.
   * Only what was confirmed (`asked`) is sent; `replaces` is the request a 重试
   * takes the place of. Why nothing went out is told here, once.
   */
  const commit = async (
    id: string,
    plan: GenPlan,
    asked: string,
    replaces: string,
  ): Promise<GenSendResult> => {
    const stop = (why: string): GenSendResult => {
      notification.info({ message: why, duration: 5 });
      return { blocked: why, told: true };
    };
    /** The card, when it can still be sent and is still what was confirmed. */
    const confirmed = (): CanvasGenCard | { why: string } => {
      const card = sendable(id);
      if ("why" in card || keyOf(card) === asked) return card;
      return { why: t("canvas.make.why.changed") };
    };
    let card = confirmed();
    if ("why" in card) return stop(card.why);
    const { driver } = genModule(card.kind);
    if (
      replaces &&
      driver.release &&
      driver.requests(card).includes(replaces)
    ) {
      try {
        await mustSave();
        await driver.release(canvasID, card, replaces);
      } catch (e) {
        failure(e);
        return { blocked: canvasErrorText(e), told: true };
      }
      card = confirmed();
      if ("why" in card) return stop(card.why);
    }
    const requestID = crypto.randomUUID();
    const before = driver.requests(card);
    sending.current.add(requestID);
    tracker.current.note([requestID]);
    picked.delete(`${canvasID}/${id}`);
    amendAll(id, (c) =>
      recordGenRequest(driver, c, requestID, statesRef.current, replaces),
    );
    try {
      await mustSave();
      // The save took a moment: what the program now holds is checked again.
      const written = cardOf(id);
      if (!written) throw new Error(t("canvas.make.why.gone"));
      if (keyOf(written) !== asked)
        throw new Error(t("canvas.make.why.changed"));
      await driver.start(canvasID, written, requestID, plan);
      // The pictures that did not come are asked for anew now.
      amendAll(id, withoutMissed);
      announce(t("canvas.make.sent"));
      return "confirmed";
    } catch (e) {
      // Nothing went out: the card is as it was.
      amendAll(id, (c) => {
        const now = driver.requests(c);
        if (!now.includes(requestID)) return c;
        const let_go = before.filter((r) => !now.includes(r));
        return driver.withRequests(forgetGenRequest(driver, c, requestID), [
          ...let_go,
          ...now.filter((r) => r !== requestID),
        ]);
      });
      failure(e);
      return { blocked: canvasErrorText(e), told: true };
    } finally {
      sending.current.delete(requestID);
      void poll(true);
    }
  };

  /**
   * Plan, ask the customer, send. "confirmed" only when the customer pressed the
   * confirmation and the request went out; `blocked` says why nothing was asked
   * or sent. Nothing is ever sent without that press, and nothing but what the
   * confirmation showed. `by`: a sender other than the customer's own press,
   * which may keep the confirmation closed and takes it back when its turn ends.
   */
  const send = async (
    id: string,
    replaces = "",
    by?: GenSender,
  ): Promise<GenSendResult> => {
    const first = sendable(id);
    if ("why" in first) return { blocked: first.why };
    // The customer's own press takes the place of the assistant's request that
    // has not asked yet (it may be waiting for them, or be stopped already).
    const other = planning.current.get(id);
    if (other && (by || !other.gated))
      return { blocked: t("canvas.make.why.busy") };
    if (dialogOpen()) return { blocked: t("canvas.make.why.dialog") };
    const mine = { gated: !!by };
    planning.current.set(id, mine);
    /** The customer pressed meanwhile: theirs asks, this one says no more. */
    const overtaken = () => planning.current.get(id) !== mine;
    const theirs: GenSendResult = {
      blocked: t("canvas.make.why.busy"),
      told: true,
    };
    try {
      if ((await flush()) !== "saved")
        return { blocked: t("canvas.make.why.notSaved") };
      const card = sendable(id);
      if ("why" in card) return { blocked: card.why };
      const asked = keyOf(card);
      let plan: GenPlan;
      try {
        plan = await genModule(card.kind).driver.plan(canvasID, card);
      } catch (e) {
        return {
          blocked: t("canvas.make.planFailed", { reason: canvasErrorText(e) }),
        };
      }
      if (!plan.ok) return { blocked: plan.blocked };
      if (overtaken()) return theirs;
      if (by && !by.planned(plan)) return "unchanged";
      const held = await by?.gate();
      if (held) return { blocked: held };
      if (overtaken()) return theirs;
      if (dialogOpen()) return { blocked: t("canvas.make.why.dialog") };
      // The plan took a moment: it may be of a card that has changed since.
      const now = sendable(id);
      if ("why" in now) return { blocked: now.why };
      if (keyOf(now) !== asked)
        return { blocked: t("canvas.make.why.changed") };
      const doc = hist.current.present;
      const { pictures } = genInputs(doc, id);
      // The card as the canvas names it, and the words as the request will
      // carry them (both of what `asked` holds).
      const its = t(`canvas.make.label.${card.kind}`, {
        n:
          doc.cards
            .filter((c) => c.kind === card.kind)
            .findIndex((c) => c.id === id) + 1,
      });
      const words = sentPrompt(now, doc, (n) =>
        t("canvas.make.sentRef", { n }),
      );
      return await new Promise<GenSendResult>((resolve) => {
        // Under way once OK is pressed: closing the window meanwhile does not
        // make it declined.
        let going: Promise<GenSendResult> | undefined;
        const opened = actions.confirm(
          t(`canvas.make.confirm.${card.kind}`, { count: countOf(card) }),
          <div className="canvas-gen-confirm" data-gen-confirm={card.kind}>
            <div className="gen-confirm-name">{its}</div>
            <ConfirmWords
              words={words}
              title={t("canvas.make.confirmWords")}
              more={t("canvas.make.confirmMore")}
              less={t("canvas.make.confirmLess")}
            />
            {plan.repeat && (
              <p>
                <strong>{t("canvas.make.confirmSame")}</strong>
              </p>
            )}
            {plan.summary.map((line, i) => (
              <p key={i}>{line}</p>
            ))}
            {pictures.length > 0 && (
              <ol aria-label={t("canvas.make.refs")}>
                {pictures.map((p) => (
                  <li key={p.linkID}>
                    <img
                      src={mediaURL(p.assetID, "thumb")}
                      alt={t("canvas.make.refPicture", { n: p.n })}
                    />
                    <span aria-hidden="true">{p.n}</span>
                  </li>
                ))}
              </ol>
            )}
            <p>
              <strong>{t("canvas.make.newCharge")}</strong>
            </p>
          </div>,
          async () => {
            going = commit(id, plan, asked, replaces);
            await going;
          },
          false,
          t("canvas.make.confirmOk"),
          undefined,
          false,
          (withdrawn) =>
            resolve(going ?? (withdrawn ? "withdrawn" : "declined")),
          by?.signal,
        );
        if (opened) by?.opened();
        // (Kept closed with no window in the way: nothing to tell.)
        else
          resolve(
            by?.signal.aborted
              ? "withdrawn"
              : {
                  blocked: t("canvas.make.why.dialog"),
                  told: !dialogOpen(),
                },
          );
      });
    } finally {
      if (!overtaken()) planning.current.delete(id);
    }
  };

  /**
   * The customer's press (`replaces`: a 重试 of that request): the same way, and
   * why not when it cannot go and nothing has said so yet.
   */
  const press = async (id: string, replaces = "") => {
    const out = await send(id, replaces);
    if (typeof out === "object" && out.blocked && !out.told)
      notification.info({ message: out.blocked, duration: 5 });
  };

  // ---- the cards' own actions ----
  /** 忽略: what was not sent is stopped first, then the card forgets the id. */
  const dismiss = async (id: string, requestID: string) => {
    const card = cardOf(id);
    if (!card) return;
    const { driver } = genModule(card.kind);
    if (driver.release) {
      try {
        await mustSave();
        await driver.release(canvasID, card, requestID);
      } catch (e) {
        failure(e);
        return;
      }
    }
    amendAll(id, (c) => forgetGenRequest(driver, c, requestID));
  };

  /** 忽略 of the pictures that did not come. */
  const dismissMissed = (id: string) => amendAll(id, withoutMissed);

  /** The free way to a result that was paid for already. */
  const recover = async (id: string, requestID: string) => {
    const card = cardOf(id);
    const way = card && genModule(card.kind).driver.recover;
    if (!card || !way) return;
    try {
      await way(canvasID, card, requestID);
    } catch (e) {
      failure(e);
    } finally {
      void poll(true);
    }
  };

  /** One undo step: the card shows this result. */
  const choose = (id: string, result: string) => {
    const card = cardOf(id);
    if (!card || genChosen(card) === result) return;
    if (!genResults(card).includes(result)) return;
    // A result may still come (also from a 结果未知 one): the pick stays.
    if (genRequests(card).length) picked.add(`${canvasID}/${id}`);
    const d = hist.current.present;
    change({
      ...d,
      cards: d.cards.map((c) =>
        c.id === id ? withGenResults(c, genResults(c), result) : c,
      ),
    });
  };

  /** The shape of the result a card shows is known: it takes its height. */
  const fit = useCallback(
    (id: string, result: string, aspect: number) =>
      amendAll(id, (c) => (genChosen(c) === result ? fitCard(c, aspect) : c)),
    [amendAll],
  );

  const put = (id: string, next: CanvasCard) => {
    const d = hist.current.present;
    change({ ...d, cards: d.cards.map((c) => (c.id === id ? next : c)) });
  };
  /** Options of a card, one undo step; false when nothing changed. */
  const setOptions = (id: string, patch: GenPatch) => {
    const card = cardOf(id);
    const next = card && withOptions(card, patch);
    if (next) put(id, next);
    return !!next;
  };
  /** The prompt of a card written as a whole, one undo step. */
  const writePrompt = (id: string, text: string) => {
    const card = cardOf(id);
    if (!card) return false;
    const prompt = cutPrompt(text, GEN_PROMPT_MAX[card.kind]);
    if ((card.prompt ?? "") === prompt) return false;
    put(id, { ...card, prompt });
    return true;
  };

  /** 放到画布上: an image card of the picture an 出图卡片 shows, beside it. */
  const place = async (id: string) => {
    const card = cardOf(id);
    const assetID = card?.kind === "imagegen" ? genChosen(card) : "";
    if (!card || !assetID) return;
    // The picture's own shape; the card's when it cannot be read.
    const img = new Image();
    img.src = mediaURL(assetID, "thumb");
    const shape = await img.decode().then(
      () => ({ w: img.naturalWidth, h: img.naturalHeight }),
      () => emptySized(card),
    );
    const d = hist.current.present;
    const now = d.cards.find((c) => c.id === id);
    if (!now) return;
    if (d.cards.length + 1 > MAX_CARDS) return warnCardsMax();
    const size = cardSize(shape.w, shape.h, newCardLongSide(view.current.k));
    // The composer stays with this card, often right beside it: the new card
    // is put clear of it too, or the ring that shows it would be under it.
    const under = composerArea(view.current);
    const [spot] = placeCards(
      [size],
      { x: now.x + now.w + GAP + size.w / 2, y: now.y + size.h / 2 },
      under ? [...d.cards, under] : d.cards,
      size.w * 2,
    );
    markLanding(assetID);
    change({
      ...d,
      cards: [
        ...d.cards,
        {
          id: crypto.randomUUID(),
          kind: "image",
          x: spot.x,
          y: spot.y,
          w: size.w,
          h: size.h,
          assetID,
        },
      ],
    });
    announce(t("canvas.make.placed"));
  };

  /** 保存到电脑: the result the card shows. */
  const save = (id: string) => {
    const card = cardOf(id);
    const result = card ? genChosen(card) : "";
    if (!card || !result) return;
    if (card.kind === "imagegen") return void downloads.downloadAsset(result);
    const module = genModule(card.kind);
    // A save resolves to the words that say it saved, to true for the usual
    // words, or to false when the person closed the save window.
    if (module.save)
      void actions.run(
        () => module.save!(result, card),
        (said) =>
          typeof said === "string"
            ? said
            : said
              ? t("ui.download.saved")
              : undefined,
      );
  };

  /** How many of these cards still wait for a paid request. */
  const running = (ids: ReadonlySet<string>) =>
    hist.current.present.cards.filter(
      (c) => ids.has(c.id) && isRunning(c, statesRef.current),
    ).length;
  /** How many of these cards hold a request that is paused, not sent yet. */
  const held = (ids: ReadonlySet<string>) =>
    hist.current.present.cards.filter(
      (c) => ids.has(c.id) && isHeld(c, statesRef.current),
    ).length;

  return {
    states,
    pollError,
    send,
    press,
    dismiss,
    dismissMissed,
    recover,
    choose,
    fit,
    setOptions,
    writePrompt,
    place,
    save,
    running,
    held,
  };
}
