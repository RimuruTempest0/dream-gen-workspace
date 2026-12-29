// 画布 (0.9.2): the pure parts of the 片段, tested without a window: which clip a
// shot shows, finished requests becoming clips, what is written on the card
// before anything is sent, the last frame as one step, and the estimate's text.
import { test, expect } from "@playwright/test";
import type { CanvasCard, CanvasShotCard, ClipState } from "../src/api";
import {
  MAX_CLIPS,
  UnsentTracker,
  addClipsCounted,
  addFrameCard,
  addLastFrame,
  chosenClipOf,
  clipCount,
  forgetClipRequests,
  hostedVideoModels,
  mergeClipRequests,
  nextShotOf,
  pendingClipRequests,
  placeFrameCard,
  recordClipRequests,
  resolutionsFor,
  shotSize,
  shotsHoldingClips,
  shotsMakingClips,
  shouldAutoLinkFrame,
  stillMakingClip,
  yuan,
  type MergeGuard,
} from "../src/canvas/script";
import { commit, mapAll, startHistory, undo } from "../src/canvas/history";
import { firstFrameTime, lastFrameTime, sheetTimes } from "../src/canvas/frame";

const shot = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  ({
    id: `h${i}`,
    kind: "shot",
    x: 500,
    y: 0,
    w: 340,
    h: 600,
    scriptID: "s1",
    order: i,
    narration: `旁白${i}`,
    visual: `画面${i}`,
    seconds: 4,
    ...extra,
  }) as CanvasShotCard;
const guard = (unsent = true, sending: string[] = []): MergeGuard => ({
  sending: new Set(sending),
  unsent: () => unsent,
});
const state = (
  requestID: string,
  s: ClipState["state"],
  extra: Partial<ClipState> = {},
): ClipState => ({ requestID, state: s, resends: 0, ...extra });
const states = (...list: ClipState[]) =>
  new Map(list.map((s) => [s.requestID, s]));

test("a shot shows the chosen clip, else the newest", () => {
  expect(chosenClipOf(shot(1))).toBe("");
  expect(chosenClipOf(shot(1, { clips: ["a", "b", "c"] }))).toBe("c");
  expect(
    chosenClipOf(shot(1, { clips: ["a", "b", "c"], chosenClip: "a" })),
  ).toBe("a");
  // A chosen clip that is not there any more does not count.
  expect(chosenClipOf(shot(1, { clips: ["a", "b"], chosenClip: "x" }))).toBe(
    "b",
  );
});

test("seven clips: the oldest that is not chosen makes room", () => {
  const full = shot(1, {
    clips: ["c1", "c2", "c3", "c4", "c5", "c6"],
    chosenClip: "c1",
  });
  const added = addClipsCounted(full, ["c7"]);
  expect(added.list).toEqual(["c1", "c3", "c4", "c5", "c6", "c7"]);
  expect(added.dropped).toBe(1);
  expect(added.list).toHaveLength(MAX_CLIPS);
  // The same clip twice is one clip.
  expect(addClipsCounted(full, ["c3"]).list).toEqual(full.clips);
});

test("finished clip requests become clips; failed and unknown ones stay", () => {
  const card = shot(1, {
    clips: ["old"],
    clipRequests: ["done", "wait", "bad", "lost"],
  });
  const known = states(
    state("done", "done", { clipID: "new" }),
    state("wait", "waiting", { stage: "making" }),
    state("bad", "failed", { error: "refused" }),
    state("lost", "unknown", { resends: 2 }),
  );
  const { shot: next, dropped } = mergeClipRequests(card, known, guard());
  expect(dropped).toBe(0);
  expect(next.clips).toEqual(["old", "new"]);
  expect(next.clipRequests).toEqual(["wait", "bad", "lost"]);
  // Nothing changed: the same card comes back.
  const again = mergeClipRequests(next, known, guard());
  expect(again.shot).toBe(next);
  // The last request done: the list goes away.
  const only = mergeClipRequests(
    shot(1, { clipRequests: ["done"] }),
    states(state("done", "done", { clipID: "x" })),
    guard(),
  );
  expect(only.shot.clipRequests).toBeUndefined();
  expect(only.shot.clips).toEqual(["x"]);
});

test("an unsent request is only forgotten when the guard believes it, and a request being sent never is", () => {
  const card = shot(1, { clipRequests: ["r1"] });
  const unsent = states(state("r1", "unsent"));
  expect(mergeClipRequests(card, unsent, guard(false)).shot).toBe(card);
  expect(mergeClipRequests(card, unsent, guard(true)).shot.clipRequests).toBe(
    undefined,
  );
  expect(mergeClipRequests(card, unsent, guard(true, ["r1"])).shot).toBe(card);
  // A request whose state is not known yet stays.
  expect(mergeClipRequests(card, new Map(), guard()).shot).toBe(card);
});

test("the tracker of unsent answers works for clip states too", () => {
  let now = 0;
  const t = new UnsentTracker(30_000, () => now);
  t.note(["r1"]);
  t.observe([state("r1", "unsent")]);
  t.observe([state("r1", "unsent")]);
  expect(t.isUnsent("r1")).toBe(false);
  now = 31_000;
  expect(t.isUnsent("r1")).toBe(true);
  t.observe([state("r1", "waiting")]);
  expect(t.isUnsent("r1")).toBe(false);
});

test("asking for clips writes the picture the clip uses as the shot's pick, in the same step", () => {
  const doc = {
    cards: [
      // No pick: the program draws the clip from the first picture.
      shot(1, { candidates: ["a1", "b1"] }),
      // A pick that stands is kept.
      shot(2, { candidates: ["a2", "b2"], chosen: "b2" }),
      // A pick that is no longer among the pictures is none.
      shot(3, { candidates: ["a3", "b3"], chosen: "gone" }),
      // No pictures: nothing to write.
      shot(4),
    ] as CanvasCard[],
    links: [],
  };
  const next = recordClipRequests(doc, [
    { cardID: "h1", requestID: "r1" },
    { cardID: "h2", requestID: "r2" },
    { cardID: "h3", requestID: "r3" },
    { cardID: "h4", requestID: "r4" },
  ]);
  const chosen = next.cards.map((c) => (c as CanvasShotCard).chosen);
  expect(chosen).toEqual(["a1", "b2", "a3", undefined]);
  // Shots that no request is for are left alone.
  const other = recordClipRequests(doc, [{ cardID: "h2", requestID: "r2" }]);
  expect((other.cards[0] as CanvasShotCard).chosen).toBeUndefined();
});

test("requests are written on the shots before anything is sent, and a retry takes the place of the failed one", () => {
  const doc = {
    cards: [shot(1, { clipRequests: ["bad"] }), shot(2)] as CanvasCard[],
    links: [],
  };
  const next = recordClipRequests(doc, [
    { cardID: "h1", requestID: "new", replaces: "bad" },
    { cardID: "h2", requestID: "two" },
  ]);
  expect((next.cards[0] as CanvasShotCard).clipRequests).toEqual(["new"]);
  expect((next.cards[1] as CanvasShotCard).clipRequests).toEqual(["two"]);
  expect(pendingClipRequests(next.cards)).toEqual(["new", "two"]);
  // Eight is the most; requests being made are never the ones that go.
  const crowded = {
    cards: [
      shot(1, { clipRequests: ["a", "b", "c", "d", "e", "f", "g", "h"] }),
    ] as CanvasCard[],
    links: [],
  };
  const made = new Set(["a", "b"]);
  const room = recordClipRequests(
    crowded,
    [{ cardID: "h1", requestID: "z" }],
    (id) => made.has(id),
  );
  const list = (room.cards[0] as CanvasShotCard).clipRequests!;
  expect(list).toHaveLength(8);
  expect(list).toContain("a");
  expect(list).toContain("b");
  expect(list).toContain("z");
  expect(list).not.toContain("c");
  // Forgetting (nothing was queued) empties the list.
  const gone = forgetClipRequests(next, ["new"]);
  expect((gone.cards[0] as CanvasShotCard).clipRequests).toBeUndefined();
  expect(forgetClipRequests(next, ["nobody"])).toBe(next);
});

test("clips that arrive are in every undo step, so undoing never takes them away", () => {
  let h = startHistory({
    cards: [shot(1, { clipRequests: ["r1"] })] as CanvasCard[],
    links: [],
  });
  h = commit(h, {
    cards: [{ ...h.present.cards[0], visual: "改过" } as CanvasCard],
    links: [],
  });
  const known = states(state("r1", "done", { clipID: "k1" }));
  h = mapAll(h, (d) => ({
    ...d,
    cards: d.cards.map((c) =>
      c.kind === "shot" ? mergeClipRequests(c, known, guard()).shot : c,
    ),
  }));
  expect(clipCount(h.present)).toBe(1);
  const back = undo(h);
  expect((back.present.cards[0] as CanvasShotCard).visual).toBe("画面1");
  expect((back.present.cards[0] as CanvasShotCard).clips).toEqual(["k1"]);
});

test("which shots wait for a clip", () => {
  const cards = [
    shot(1, { clipRequests: ["a"] }),
    shot(2, { clipRequests: ["b"] }),
    shot(3),
  ] as CanvasCard[];
  const known = states(state("a", "waiting"), state("b", "failed"));
  expect(shotsMakingClips(cards, "s1", known).map((c) => c.id)).toEqual(["h1"]);
  expect(stillMakingClip(known, "a")).toBe(true);
  expect(stillMakingClip(known, "b")).toBe(false);
  // Not asked about yet counts as waiting (it was just sent).
  expect(stillMakingClip(known, "c")).toBe(true);
});

test("the last frame is one image card and one link, one step", () => {
  const doc = {
    cards: [shot(1), shot(2), shot(3)] as CanvasCard[],
    links: [],
  };
  expect(nextShotOf(doc.cards, shot(1))?.id).toBe("h2");
  expect(nextShotOf(doc.cards, shot(3))).toBeUndefined();
  const frame = { id: "f1", assetID: "a1", x: 0, y: -300, w: 90, h: 160 };
  const res = addLastFrame(doc, "h1", frame, "l1");
  expect(res?.to.id).toBe("h2");
  expect(res?.doc.cards).toHaveLength(4);
  expect(res?.doc.links).toEqual([
    { id: "l1", from: "f1", to: "h2", role: "reference" },
  ]);
  // The last shot has no next one; a full canvas has no room.
  expect(addLastFrame(doc, "h3", frame, "l1")).toBeNull();
  expect(addLastFrame(doc, "nowhere", frame, "l1")).toBeNull();
  const crowded = {
    cards: [
      shot(1),
      shot(2),
      ...Array.from({ length: 1998 }, (_, i) => ({
        ...frame,
        id: `x${i}`,
        kind: "image",
      })),
    ] as CanvasCard[],
    links: [],
  };
  expect(addLastFrame(crowded, "h1", frame, "l1")).toBeNull();
  // One step in the history.
  const h0 = startHistory(doc);
  const h1 = commit(h0, res!.doc);
  expect(undo(h1).present).toBe(doc);
});

test("the frame is taken just before the end, whatever the frame rate", () => {
  // Not a whole frame short of it: at 12 or 60 frames a second that would be the wrong frame.
  expect(lastFrameTime(5)).toBeCloseTo(4.999, 6);
  expect(lastFrameTime(1.5)).toBeCloseTo(1.499, 6);
  expect(lastFrameTime(5)).toBeGreaterThan(5 - 1 / 60);
  // A clip too short to have a frame before its end is taken at the start.
  expect(lastFrameTime(0.01)).toBe(0);
  expect(lastFrameTime(0)).toBe(0);
});

test("first frame time lands at the start while seeking past zero when long enough", () => {
  expect(firstFrameTime(5)).toBeCloseTo(0.001, 6);
  expect(firstFrameTime(5)).toBeLessThan(1 / 60);
  expect(firstFrameTime(0.01)).toBe(0);
  expect(firstFrameTime(0)).toBe(0);
});

test("a sheet's four frames are inside the clip, in order", () => {
  expect(sheetTimes(10).map((t) => t.toFixed(1))).toEqual([
    "1.0",
    "3.7",
    "6.3",
    "9.0",
  ]);
  for (const length of [3, 15]) {
    const times = sheetTimes(length);
    expect(times).toHaveLength(4);
    // Neither the very start nor the very end, and well apart from each other.
    expect(times[0]).toBeGreaterThan(0.2);
    expect(times[3]).toBeLessThan(length - 0.2);
    for (let i = 1; i < 4; i++)
      expect(times[i] - times[i - 1]).toBeGreaterThan(length / 5);
  }
});

test("only last frame with a next shot auto-links as reference", () => {
  expect(shouldAutoLinkFrame("last", true)).toBe(true);
  expect(shouldAutoLinkFrame("last", false)).toBe(false);
  expect(shouldAutoLinkFrame("first", true)).toBe(false);
  expect(shouldAutoLinkFrame("first", false)).toBe(false);
  expect(shouldAutoLinkFrame("current", true)).toBe(false);
  expect(shouldAutoLinkFrame("current", false)).toBe(false);
});

test("addFrameCard places independent cards for first, current, and last-without-next in one undo step", () => {
  const doc = {
    cards: [shot(1), shot(2), shot(3)] as CanvasCard[],
    links: [],
  };
  const frame = { id: "f1", assetID: "a1", x: 0, y: -300, w: 90, h: 160 };

  const lastWithNext = addFrameCard(doc, "h1", "last", frame, "l1");
  expect(lastWithNext?.to?.id).toBe("h2");
  expect(lastWithNext?.doc.links).toEqual([
    { id: "l1", from: "f1", to: "h2", role: "reference" },
  ]);

  for (const [shotID, kind] of [
    ["h3", "last"],
    ["h1", "first"],
    ["h1", "current"],
  ] as const) {
    const res = addFrameCard(doc, shotID, kind, frame, "l1");
    expect(res).not.toBeNull();
    expect(res?.to).toBeUndefined();
    expect(res?.doc.cards).toHaveLength(4);
    expect(res?.doc.links).toEqual([]);
    const h0 = startHistory(doc);
    const h1 = commit(h0, res!.doc);
    expect(undo(h1).present).toBe(doc);
  }
});

test("placeFrameCard avoids overlapping shots and existing cards", () => {
  const s1 = shot(1, { x: 0, y: 0, w: 340, h: 600 });
  const s2 = shot(2, { x: 364, y: 0, w: 340, h: 600 });
  const size = { w: 180, h: 320 };
  const overlaps = (
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number },
  ) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  // Independent card on last shot s2 goes beside s2 without overlapping it.
  const spotLast = placeFrameCard(s2, undefined, "last", size, [s1, s2]);
  const rLast = { ...spotLast, ...size };
  expect(overlaps(rLast, s1)).toBe(false);
  expect(overlaps(rLast, s2)).toBe(false);

  // Independent card on s1 (which has s2 on its right) avoids both s1 and s2.
  const spotFirst = placeFrameCard(s1, s2, "first", size, [s1, s2]);
  const rFirst = { ...spotFirst, ...size };
  expect(overlaps(rFirst, s1)).toBe(false);
  expect(overlaps(rFirst, s2)).toBe(false);
});

test("a line offers the 清晰度 it makes", () => {
  expect(resolutionsFor("h3-enhanced-fast")).toEqual(["480p", "768p"]);
  expect(resolutionsFor("h3-turbo")).toEqual(["480p", "608p"]);
  // A line that is not known: 480p and 768p, plus what the service or the canvas has set.
  expect(resolutionsFor("some-other-line")).toEqual(["480p", "768p"]);
  expect(resolutionsFor("some-other-line", "1080p", "768p")).toEqual([
    "480p",
    "768p",
    "1080p",
  ]);
  // What is chosen never disappears from the list.
  expect(resolutionsFor("h3-turbo", "768p", undefined)).toEqual([
    "480p",
    "608p",
    "768p",
  ]);
  expect(resolutionsFor("H3-Turbo")).toEqual(["480p", "608p"]);
});

test("estimates read as yen", () => {
  expect(yuan(1.28)).toBe("1.28");
  expect(yuan(0.32)).toBe("0.32");
  expect(yuan(0.064)).toBe("0.064");
  expect(yuan(12)).toBe("12.00");
});

test("a wide shot card is tall enough for the clip notes", () => {
  expect(shotSize("16:9").h).toBeGreaterThan(shotSize("9:16", 0).h / 3);
  expect(shotSize("1:1").h).toBeGreaterThan(shotSize("16:9").h);
  expect(shotSize("9:16").h).toBeGreaterThan(shotSize("1:1").h);
});

test("every finished clip of a request goes on the shot; the request stays while an attempt is watched", () => {
  const card = shot(1, { clips: ["a"], clipRequests: ["r1"] });
  const watching = states(
    state("r1", "done", { clipIDs: ["x", "y"], clipID: "x", watching: true }),
  );
  const first = mergeClipRequests(card, watching, guard());
  expect(first.shot.clips).toEqual(["a", "x", "y"]);
  expect(first.shot.clipRequests).toEqual(["r1"]);
  // Looked at again: nothing changes (no churn while the request is watched).
  const again = mergeClipRequests(first.shot, watching, guard());
  expect(again.shot).toBe(first.shot);
  // The watching is over: the request goes.
  const over = mergeClipRequests(
    first.shot,
    states(state("r1", "done", { clipIDs: ["x", "y"], clipID: "x" })),
    guard(),
  );
  expect(over.shot.clipRequests).toBeUndefined();
  expect(over.shot.clips).toEqual(["a", "x", "y"]);
  // At the cap the oldest that is not chosen makes room, and says so.
  const full = shot(1, {
    clips: ["c1", "c2", "c3", "c4", "c5", "c6"],
    chosenClip: "c1",
    clipRequests: ["r1"],
  });
  const trimmed = mergeClipRequests(
    full,
    states(state("r1", "done", { clipIDs: ["x", "y"], clipID: "x" })),
    guard(),
  );
  expect(trimmed.shot.clips).toEqual(["c1", "c4", "c5", "c6", "x", "y"]);
  expect(trimmed.dropped).toBe(2);
});

test("a request with an attempt still asked about counts as being made", () => {
  const known = states(
    state("w", "waiting"),
    state("u", "unknown", { watching: true }),
    state("d", "done", { watching: true, clipIDs: ["z"] }),
    state("f", "failed"),
    state("v", "unknown"),
  );
  for (const id of ["w", "u", "d"])
    expect(stillMakingClip(known, id), id).toBe(true);
  for (const id of ["f", "v"])
    expect(stillMakingClip(known, id), id).toBe(false);
  const cards = [
    shot(1, { clipRequests: ["u"] }),
    shot(2, { clipRequests: ["f"] }),
    shot(3),
  ] as CanvasCard[];
  expect(shotsHoldingClips(cards, known).map((c) => c.id)).toEqual(["h1"]);
  // The delete and the re-split are refused for such a shot.
  expect(shotsMakingClips(cards, "s1", known).map((c) => c.id)).toEqual(["h1"]);
});

test("hosted video models include built-in lines and deduplicate custom/default", () => {
  expect(hostedVideoModels()).toEqual(["h3-enhanced-fast", "h3-turbo"]);
  expect(hostedVideoModels("h3-turbo", "h3-custom")).toEqual([
    "h3-enhanced-fast",
    "h3-turbo",
    "h3-custom",
  ]);
  expect(resolutionsFor("h3-turbo")).toEqual(["480p", "608p"]);
  expect(resolutionsFor("h3-enhanced-fast")).toEqual(["480p", "768p"]);
});
