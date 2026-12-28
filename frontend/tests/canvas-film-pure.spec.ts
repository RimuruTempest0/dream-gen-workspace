// 画布 (0.9.3): the pure parts of the 成片, tested without a window: where a 成片
// card goes, what it says about the shots of its script, which film it shows,
// how films are written on and taken off a card (in every undo step), and what a
// delete takes with it.
import { test, expect } from "@playwright/test";
import type {
  CanvasCard,
  CanvasFilmCard,
  CanvasScriptCard,
  CanvasShotCard,
  CanvasSplit,
  FilmState,
} from "../src/api";
import {
  FILM_SIZE,
  MAX_CARDS,
  MAX_FILMS,
  addFilm,
  applySplit,
  chosenFilmOf,
  clock,
  dropFilm,
  filmCardOf,
  filmInProgress,
  filmOutdated,
  filmShotStats,
  filmSpot,
  filmsMakingIn,
  megabytes,
  newFilmCard,
  pendingFilms,
  removeCards,
  safeExportFilename,
  shotsOf,
  stillMakingFilm,
  unchooseFilm,
  withDependents,
  withFilmCard,
  type Doc,
} from "../src/canvas/script";
import {
  commit,
  mapAll,
  redo,
  startHistory,
  undo,
} from "../src/canvas/history";

const script: CanvasScriptCard = {
  id: "s1",
  kind: "script",
  x: 100,
  y: 50,
  w: 380,
  h: 400,
  text: "稿",
};
const shot = (i: number, extra: Partial<CanvasShotCard> = {}): CanvasShotCard =>
  ({
    id: `h${i}`,
    kind: "shot",
    x: 560 + (i - 1) * 360,
    y: 50,
    w: 340,
    h: 600,
    scriptID: "s1",
    order: i,
    narration: `旁白${i}`,
    visual: `画面${i}`,
    seconds: 4,
    ...extra,
  }) as CanvasShotCard;
const film = (extra: Partial<CanvasFilmCard> = {}): CanvasFilmCard => ({
  id: "f1",
  kind: "film",
  x: 100,
  y: 800,
  w: 380,
  h: 640,
  scriptID: "s1",
  ...extra,
});
const state = (id: string, s: FilmState["state"]): FilmState => ({
  id,
  state: s,
  progress: 0,
  position: 0,
  shots: 2,
  captions: 3,
  fade: true,
  subtitles: true,
  cardID: "f1",
  createdAt: "2026-11-26T00:00:00Z",
});
const states = (...list: FilmState[]) => new Map(list.map((s) => [s.id, s]));

test("a 成片 card goes at the end of the shot row, its top level with the shots", () => {
  // Three shots of one row: the card is after the last one (340 wide, 24 gap
  // between shots, 56 gap before the card).
  const cards: CanvasCard[] = [script, shot(1), shot(2), shot(3)];
  const at = filmSpot(cards, script);
  const last = cards[3];
  expect(at.x - FILM_SIZE.w / 2).toBe(last.x + last.w + 56);
  expect(at.y - FILM_SIZE.h / 2).toBe(script.y);
  // More than a row of shots (rows of four): the end of the first row.
  const six = [script, ...[1, 2, 3, 4, 5, 6].map((i) => shot(i))].map((c, i) =>
    c.kind === "shot" && c.order > 4
      ? { ...c, x: 560 + (c.order - 5) * 360, y: 50 + 624 }
      : c,
  );
  const spot6 = filmSpot(six, script);
  expect(spot6.x - FILM_SIZE.w / 2).toBe(560 + 3 * 360 + 340 + 56);
  expect(spot6.y - FILM_SIZE.h / 2).toBe(50);
  // No shots yet: to the right of the script.
  const alone = filmSpot([script], script);
  expect(alone.x - FILM_SIZE.w / 2).toBe(script.x + script.w + 56);
});

const splitJob = (count: number): CanvasSplit => ({
  id: "job-1",
  canvasID: "c1",
  cardID: "s1",
  state: "done",
  startedAt: "2026-11-30T10:00:00Z",
  splitAt: "x",
  shots: Array.from({ length: count }, (_, i) => ({
    narration: `旁白${i + 1}`,
    visual: "画面",
    seconds: 3,
  })),
});
let counter = 0;
const newID = () => `n${++counter}`;
/** What the editor does with a finished split: the shots, then the 成片 card. */
const split = (doc: Doc, count = 3): Doc =>
  withFilmCard(applySplit(doc, splitJob(count), newID)!, "s1", newID);

test("a split puts a 成片 card after its shots, once, in the same undo step", () => {
  const doc: Doc = { cards: [{ ...script, h: 560 }], links: [] };
  const after = split(doc);
  const films = after.cards.filter((c) => c.kind === "film");
  expect(films).toHaveLength(1);
  const f = films[0] as CanvasFilmCard;
  expect(f.scriptID).toBe("s1");
  expect([f.w, f.h]).toEqual([FILM_SIZE.w, FILM_SIZE.h]);
  const shots = shotsOf(after.cards, "s1");
  const row = Math.max(...shots.map((s) => s.x + s.w));
  expect(f.x).toBe(row + 56);
  expect(f.y).toBe(script.y);
  // Nothing sits on it.
  for (const c of after.cards)
    if (c !== f)
      expect(
        c.x < f.x + f.w &&
          f.x < c.x + c.w &&
          c.y < f.y + f.h &&
          f.y < c.y + c.h,
      ).toBe(false);
  // One undo takes shots and film together; redo puts both back.
  const h = commit(startHistory(doc), after);
  expect(undo(h).present.cards).toHaveLength(1);
  expect(redo(undo(h)).present.cards).toHaveLength(1 + 3 + 1);
});

test("splitting again keeps the 成片 card it has and adds none", () => {
  const doc: Doc = { cards: [script], links: [] };
  const first = split(doc);
  const kept = first.cards.find((c) => c.kind === "film")!;
  const second = split(
    {
      ...first,
      cards: first.cards.map((c) =>
        c.id === "s1" ? { ...c, splitJob: "old" } : c,
      ),
    },
    2,
  );
  const films = second.cards.filter((c) => c.kind === "film");
  expect(films).toHaveLength(1);
  // The very same card, where it was (and what is on it is still there).
  expect(films[0]).toEqual(kept);
  expect(shotsOf(second.cards, "s1")).toHaveLength(2);
  // A film with films on it comes through a new split untouched.
  const made = first.cards.map((c) =>
    c.kind === "film" ? { ...c, films: ["a"], chosenFilm: "a" } : c,
  );
  const third = split({
    ...first,
    cards: made.map((c) => (c.id === "s1" ? { ...c, splitJob: "old" } : c)),
  });
  expect((filmCardOf(third.cards, "s1") as CanvasFilmCard).films).toEqual([
    "a",
  ]);
});

test("the 成片 card of another script does not count, and a full canvas gets no card", () => {
  const other: CanvasFilmCard = { ...film(), id: "fo", scriptID: "s2" };
  const withOther = split({ cards: [script, other], links: [] });
  expect(withOther.cards.filter((c) => c.kind === "film")).toHaveLength(2);
  expect(filmCardOf(withOther.cards, "s1")).toBeDefined();
  // The split fits but the card does not: the shots matter more.
  const crowd: CanvasCard[] = Array.from({ length: MAX_CARDS - 4 }, (_, i) => ({
    id: `i${i}`,
    kind: "image",
    x: 100000 + i * 10,
    y: 100000,
    w: 5,
    h: 5,
    assetID: `a${i}`,
  }));
  const full = split({ cards: [script, ...crowd], links: [] });
  expect(shotsOf(full.cards, "s1")).toHaveLength(3);
  expect(filmCardOf(full.cards, "s1")).toBeUndefined();
  expect(full.cards).toHaveLength(MAX_CARDS);
});

test("a canvas that has no 成片 card is left as it is until a split or the button", () => {
  const doc: Doc = { cards: [script, shot(1), shot(2)], links: [] };
  // withFilmCard is only what a split adds; the document itself is not touched.
  expect(doc.cards.some((c) => c.kind === "film")).toBe(false);
  expect(withFilmCard(doc, "s2", newID)).toBe(doc);
});

test("a 成片 card from the button goes to the same spot", () => {
  const doc: Doc = { cards: [script, shot(1), shot(2)], links: [] };
  const added = withFilmCard(doc, "s1", newID);
  const f = filmCardOf(added.cards, "s1")!;
  expect(f.x).toBe(shot(2).x + 340 + 56);
  expect(withFilmCard(added, "s1", newID)).toBe(added);
});

test("a new 成片 card is as big as FILM_SIZE and a script has one", () => {
  const card = newFilmCard("f9", "s1", { x: 1, y: 2 });
  expect(card).toEqual({
    id: "f9",
    kind: "film",
    x: 1,
    y: 2,
    w: FILM_SIZE.w,
    h: FILM_SIZE.h,
    scriptID: "s1",
  });
  expect(filmCardOf([script, film()], "s1")?.id).toBe("f1");
  expect(filmCardOf([script], "s1")).toBeUndefined();
});

test("the card counts the shots with a clip, names the ones without and adds up the seconds", () => {
  const cards: CanvasCard[] = [
    script,
    shot(1, { clips: ["c1"], seconds: 4 }),
    shot(2, { seconds: 4 }),
    // The chosen clip wins, else the newest; seconds are clamped to 3-15 (+1).
    shot(3, { clips: ["c3", "c4"], chosenClip: "c3", seconds: 15 }),
    shot(4, { clips: ["c5"], seconds: 1 }),
  ];
  expect(filmShotStats(cards, "s1")).toEqual({
    total: 4,
    withClip: 3,
    missing: [2],
    seconds: 5 + 15 + 3,
  });
  expect(filmShotStats([script], "s1")).toEqual({
    total: 0,
    withClip: 0,
    missing: [],
    seconds: 0,
  });
});

test("the film a card shows: the chosen one, else the newest that is finished", () => {
  const known = states(
    state("a", "done"),
    state("b", "done"),
    state("c", "failed"),
  );
  expect(chosenFilmOf(film({ films: ["a", "b", "c"] }), known)).toBe("b");
  expect(
    chosenFilmOf(film({ films: ["a", "b", "c"], chosenFilm: "a" }), known),
  ).toBe("a");
  // A choice that is not on the card any more is no choice.
  expect(
    chosenFilmOf(film({ films: ["a", "b"], chosenFilm: "z" }), known),
  ).toBe("b");
  expect(chosenFilmOf(film({ films: ["c"] }), known)).toBe("");
  expect(chosenFilmOf(film(), known)).toBe("");
});

test("a film is being made while it waits, runs or is not known yet", () => {
  const known = states(
    state("q", "queued"),
    state("r", "running"),
    state("d", "done"),
    state("f", "failed"),
    state("x", "canceled"),
    state("g", "gone"),
  );
  for (const id of ["q", "r", "unknown"])
    expect(stillMakingFilm(known, id)).toBe(true);
  for (const id of ["d", "f", "x", "g"])
    expect(stillMakingFilm(known, id)).toBe(false);
  expect(filmInProgress(film({ films: ["d", "r"] }), known)).toBe("r");
  expect(filmInProgress(film({ films: ["d", "f"] }), known)).toBe("");
  expect(
    pendingFilms([script, film({ films: ["a", "b"] }), film({ id: "f2" })]),
  ).toEqual(["a", "b"]);
});

test("a new film is written on the card; failed ones make way and no more than three stay", () => {
  const doc = { cards: [script, film({ films: ["a", "b", "c"] })], links: [] };
  const known = states(
    state("a", "done"),
    state("b", "failed"),
    state("c", "done"),
  );
  // The failed one is let go, the new one comes last.
  let next = addFilm(doc, "f1", "d", known);
  expect((next.cards[1] as CanvasFilmCard).films).toEqual(["a", "c", "d"]);
  // Four finished films: the oldest that is not chosen goes.
  const four = {
    cards: [script, film({ films: ["a", "b", "c"], chosenFilm: "a" })],
    links: [],
  };
  const allDone = states(
    state("a", "done"),
    state("b", "done"),
    state("c", "done"),
  );
  next = addFilm(four, "f1", "d", allDone);
  const films = (next.cards[1] as CanvasFilmCard).films!;
  expect(films).toHaveLength(MAX_FILMS);
  // The one that was shown ("a") is not the one dropped, and its pin is gone.
  expect(films).toEqual(["a", "c", "d"]);
  expect("chosenFilm" in next.cards[1]).toBe(false);
  // Writing the same film again changes nothing.
  expect(
    (addFilm(next, "f1", "d", allDone).cards[1] as CanvasFilmCard).films,
  ).toEqual(["a", "c", "d"]);
  // Another card or a card that is not a film is left alone.
  expect(addFilm(doc, "s1", "z", known)).toBe(doc);
  expect(addFilm(doc, "nothing", "z", known)).toBe(doc);
});

test("a film asked for anew ends the choice among the old ones, in every undo step", () => {
  // The older of two films was chosen (one undo step), then the title typed.
  let h = startHistory({
    cards: [script, film({ films: ["a", "b"] })],
    links: [],
  });
  h = commit(h, {
    ...h.present,
    cards: [script, film({ films: ["a", "b"], chosenFilm: "a" })],
  });
  h = commit(h, {
    ...h.present,
    cards: [
      script,
      film({ films: ["a", "b"], chosenFilm: "a", title: "标题" }),
    ],
  });
  const known = states(
    state("a", "done"),
    state("b", "done"),
    state("n", "queued"),
  );
  h = mapAll(h, (d) => addFilm(d, "f1", "n", known));
  const done = states(
    state("a", "done"),
    state("b", "done"),
    state("n", "done"),
  );
  const card = (x: typeof h) => x.present.cards[1] as CanvasFilmCard;
  // Until the new one is done the newest finished film is shown, then the new one.
  expect(chosenFilmOf(card(h), known)).toBe("b");
  expect(chosenFilmOf(card(h), done)).toBe("n");
  for (let back = undo(h); back !== h; h = back, back = undo(h)) {
    expect("chosenFilm" in card(back)).toBe(false);
    expect(chosenFilmOf(card(back), done)).toBe("n");
  }
});

test("a card is out of date when the film shown is, unless it is an older one beside one that matches", () => {
  const done = states(
    state("a", "done"),
    state("b", "done"),
    state("x", "failed"),
  );
  const two = (extra: Partial<CanvasFilmCard> = {}) =>
    film({ films: ["a", "b", "x"], ...extra });
  const out = (card: CanvasFilmCard, ...ids: string[]) =>
    filmOutdated(card, done, new Set(ids));
  expect(out(two())).toBe(false);
  // "a" was made before the card was changed, "b" after: looking at "a" again
  // does not make the card out of date.
  expect(out(two({ chosenFilm: "a" }), "a")).toBe(false);
  // None matches: it is, whichever is shown.
  expect(out(two({ chosenFilm: "a" }), "a", "b")).toBe(true);
  expect(out(two(), "a", "b")).toBe(true);
  // The newest is judged on its own, chosen or not: the card was put back as it
  // was for the older one.
  expect(out(two(), "b")).toBe(true);
  expect(out(two({ chosenFilm: "b" }), "b")).toBe(true);
  expect(out(film({ films: ["a"] }), "a")).toBe(true);
});

test("the film asked for is done: the older one chosen during the wait is let go, in every undo step", () => {
  let h = startHistory({
    cards: [script, film({ films: ["a", "n"] })],
    links: [],
  });
  // Chosen while "n" was being made, then the title typed.
  h = commit(h, {
    ...h.present,
    cards: [script, film({ films: ["a", "n"], chosenFilm: "a" })],
  });
  h = commit(h, {
    ...h.present,
    cards: [
      script,
      film({ films: ["a", "n"], chosenFilm: "a", title: "标题" }),
    ],
  });
  h = mapAll(h, (d) => unchooseFilm(d, "f1"));
  const done = states(state("a", "done"), state("n", "done"));
  const card = (x: typeof h) => x.present.cards[1] as CanvasFilmCard;
  expect(chosenFilmOf(card(h), done)).toBe("n");
  for (let back = undo(h); back !== h; h = back, back = undo(h))
    expect("chosenFilm" in card(back)).toBe(false);
  // Nothing chosen, nothing changed.
  expect(mapAll(h, (d) => unchooseFilm(d, "f1"))).toBe(h);
});

test("a film is let go of its card, and its choice with it", () => {
  const doc = {
    cards: [script, film({ films: ["a", "b"], chosenFilm: "b" })],
    links: [],
  };
  const one = dropFilm(doc, "f1", "b");
  const card = one.cards[1] as CanvasFilmCard;
  expect(card.films).toEqual(["a"]);
  expect(card.chosenFilm).toBeUndefined();
  const none = dropFilm(one, "f1", "a").cards[1] as CanvasFilmCard;
  expect("films" in none).toBe(false);
  expect(dropFilm(doc, "f1", "zzz")).toBe(doc);
});

test("a film written on the card stays through undo, like a clip", () => {
  let h = startHistory({ cards: [script, film()], links: [] });
  h = commit(h, { ...h.present, cards: [script, film({ title: "标题" })] });
  h = mapAll(h, (d) => addFilm(d, "f1", "a", new Map()));
  expect((h.present.cards[1] as CanvasFilmCard).films).toEqual(["a"]);
  const back = undo(h);
  // The title is undone; the film is not.
  expect((back.present.cards[1] as CanvasFilmCard).title).toBeUndefined();
  expect((back.present.cards[1] as CanvasFilmCard).films).toEqual(["a"]);
});

test("deleting a script takes its 成片 card; one being made is named", () => {
  const cards: CanvasCard[] = [script, shot(1), film({ films: ["r"] })];
  const gone = withDependents(cards, new Set(["s1"]));
  expect([...gone].sort()).toEqual(["f1", "h1", "s1"]);
  const doc = removeCards({ cards, links: [] }, new Set(["s1"]));
  expect(doc.cards).toEqual([]);
  // Deleting the film card alone leaves the script and shots.
  expect(
    removeCards({ cards, links: [] }, new Set(["f1"])).cards.map((c) => c.id),
  ).toEqual(["s1", "h1"]);
  const known = states(state("r", "running"));
  expect(filmsMakingIn(cards, gone, known).map((c) => c.id)).toEqual(["f1"]);
  expect(filmsMakingIn(cards, new Set(["h1"]), known)).toEqual([]);
  expect(filmsMakingIn(cards, gone, states(state("r", "done")))).toEqual([]);
});

test("a length is shown as minutes and seconds, a size in megabytes", () => {
  expect(clock(0)).toBe("0:00");
  expect(clock(7.4)).toBe("0:07");
  expect(clock(65)).toBe("1:05");
  expect(clock(-3)).toBe("0:00");
  expect(megabytes(850 * 1024)).toBe("850 KB");
  expect(megabytes(3.4 * 1024 * 1024)).toBe("3.4 MB");
  expect(megabytes(10)).toBe("1 KB");
});

test("export filenames strip invalid Windows characters and keep the extension", () => {
  expect(safeExportFilename("海边的一天", "mp4")).toBe("海边的一天.mp4");
  expect(safeExportFilename('bad<>:"/\\|?*name. ', "srt")).toBe("badname.srt");
  expect(safeExportFilename("CON", "mp4")).toBe("film.mp4");
  expect(safeExportFilename("...", "srt")).toBe("film.srt");
});
