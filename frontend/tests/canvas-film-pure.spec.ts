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
  FilmState,
} from "../src/api";
import {
  FILM_SIZE,
  MAX_FILMS,
  addFilm,
  chosenFilmOf,
  clock,
  dropFilm,
  filmCardOf,
  filmInProgress,
  filmShotStats,
  filmSpot,
  filmsMakingIn,
  megabytes,
  newFilmCard,
  pendingFilms,
  removeCards,
  safeExportFilename,
  stillMakingFilm,
  withDependents,
} from "../src/canvas/script";
import { commit, mapAll, startHistory, undo } from "../src/canvas/history";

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

test("a 成片 card goes below its script and shots, level with the script", () => {
  const cards: CanvasCard[] = [script, shot(1), shot(2, { h: 700 })];
  const at = filmSpot(cards, script);
  // The bottom is the lowest of the cards (the second shot), plus the gap.
  expect(at.x).toBe(script.x + FILM_SIZE.w / 2);
  expect(at.y - FILM_SIZE.h / 2).toBe(50 + 700 + 56);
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
  expect(films).toEqual(["a", "c", "d"]);
  expect((next.cards[1] as CanvasFilmCard).chosenFilm).toBe("a");
  // Writing the same film again changes nothing.
  expect(
    (addFilm(next, "f1", "d", allDone).cards[1] as CanvasFilmCard).films,
  ).toEqual(["a", "c", "d"]);
  // Another card or a card that is not a film is left alone.
  expect(addFilm(doc, "s1", "z", known)).toBe(doc);
  expect(addFilm(doc, "nothing", "z", known)).toBe(doc);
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
