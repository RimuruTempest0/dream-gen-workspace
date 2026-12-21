// 画布 (0.9.15) 画风预设, tested without a window: which preset's sentence is in
// the text (Chinese or English), what picking one does to the text (put first,
// replace, take out, the customer's own words around it untouched, the text
// limit), the language each sentence is written in, and that the six sentences
// are real, different descriptions.
import { test, expect } from "@playwright/test";
import canvasMessages from "../src/i18n/messages/canvas.json" with { type: "json" };
import { LOOK_MAX } from "../src/canvas/script";
import {
  LOOK_PRESETS,
  applyPreset,
  presetIn,
  sentenceFor,
  type LookPreset,
} from "../src/canvas/lookPresets";

const LANGS = ["zh-CN", "en", "vi", "ja", "ko"] as const;
const messages = canvasMessages as Record<
  (typeof LANGS)[number],
  Record<string, string>
>;
const zh = (k: LookPreset) => sentenceFor(k, "zh-CN");
const en = (k: LookPreset) => sentenceFor(k, "en");

const text = (r: ReturnType<typeof applyPreset>) => {
  if (r.kind !== "text") throw new Error(r.kind);
  return r.text;
};
const pick = (t: string, k: LookPreset, lang = "zh-CN") =>
  text(applyPreset(t, k, lang));

test("every style has its name, and the words of the button and panel, in all five languages", () => {
  for (const lang of LANGS) {
    const table = messages[lang];
    for (const key of LOOK_PRESETS)
      expect(
        table[`canvas.lookPreset.name.${key}`]?.length,
        `${lang} ${key} name`,
      ).toBeGreaterThan(1);
    const keys = Object.keys(table).filter((k) =>
      k.startsWith("canvas.lookPreset."),
    );
    // 9 words (pick, pickAria, group, note, where, conflict, full, picked, removed) + 6 names.
    expect(keys.length, lang).toBe(15);
    // The sentences are not text-table messages: they are stored data (lookPresets.ts).
    expect(
      keys.filter((k) => k.startsWith("canvas.lookPreset.text.")),
      lang,
    ).toEqual([]);
    const bad = /中转站|LLM|\bprompt\b|提示词/i;
    for (const k of keys) expect(table[k], `${lang} ${k}`).not.toMatch(bad);
  }
});

test("the sentence is Chinese in the Chinese interface and English in the other four", () => {
  const han = /[一-鿿]/;
  for (const key of LOOK_PRESETS) {
    expect(zh(key)).toMatch(han);
    expect(en(key)).not.toMatch(han);
    for (const lang of ["en", "vi", "ja", "ko"])
      expect(sentenceFor(key, lang), `${lang} ${key}`).toBe(en(key));
  }
});

test("the six sentences are different, none is part of another, and each says light, line, colour or texture in a few words", () => {
  const all = LOOK_PRESETS.flatMap((k) => [zh(k), en(k)]);
  expect(new Set(all).size).toBe(12);
  for (const a of all)
    for (const b of all) if (a !== b) expect(a.includes(b), b).toBe(false);
  for (const lang of ["zh-CN", "en"]) {
    const list = LOOK_PRESETS.map((k) => sentenceFor(k, lang));
    // Not the same start, so not the same description with a word changed.
    const heads = list.map((s) => [...s].slice(0, 8).join(""));
    expect(new Set(heads).size, lang).toBe(6);
  }
  for (const k of LOOK_PRESETS) {
    expect([...zh(k)].length, k).toBeGreaterThan(30);
    expect([...zh(k)].length, k).toBeLessThanOrEqual(48);
    expect([...en(k)].length, k).toBeGreaterThan(60);
    expect([...en(k)].length, k).toBeLessThanOrEqual(125);
    expect([...en(k)].length * 4, k).toBeLessThan(LOOK_MAX);
  }
});

test("nothing in the text: no preset", () => {
  expect(presetIn("")).toBeNull();
  expect(presetIn("二十多岁的女孩，白色毛衣")).toBeNull();
});

test("on an empty text the sentence is written alone, in the language of the pick", () => {
  for (const key of LOOK_PRESETS) {
    expect(pick("", key, "zh-CN")).toBe(zh(key));
    for (const lang of ["en", "vi", "ja", "ko"])
      expect(pick("", key, lang)).toBe(en(key));
  }
});

test("the sentence is put first, on a line of its own, before what the customer wrote", () => {
  const mine = "二十多岁的女孩，白色毛衣，长发";
  expect(pick(mine, "ink")).toBe(`${zh("ink")}\n${mine}`);
  // A text the language model wrote, several sentences long: the style is still first.
  const written =
    "A girl in her twenties, white sweater, long hair. Warm Japanese slice-of-life style, soft colours. Morning light.";
  expect(pick(written, "film", "vi")).toBe(`${en("film")}\n${written}`);
});

test("the preset in the text is recognised, in Chinese or English, wherever it stands", () => {
  for (const key of LOOK_PRESETS)
    for (const s of [zh(key), en(key)]) {
      expect(presetIn(s)).toBe(key);
      expect(presetIn(`我的人物\n${s}\n结尾`)).toBe(key);
      expect(presetIn(`${s}\n我的人物`)).toBe(key);
    }
});

test("picking another one replaces the first one's sentence where it stands", () => {
  const before = "她穿白毛衣。\n";
  const after = "\n不要出现文字。";
  const t1 = `${before}${zh("film")}${after}`;
  expect(presetIn(t1)).toBe("film");
  const t2 = pick(t1, "anime");
  expect(t2).toBe(`${before}${zh("anime")}${after}`);
  expect(presetIn(t2)).toBe("anime");
  // Picking in another language replaces a sentence of the first language.
  const t3 = pick(t2, "watercolor", "en");
  expect(t3).toBe(`${before}${en("watercolor")}${after}`);
  expect(presetIn(t3)).toBe("watercolor");
});

test("adding a sentence and taking it out again gives back the text as it was", () => {
  for (const mine of [
    "",
    "二十多岁的女孩",
    "二十多岁的女孩\n",
    "\n以换行开头",
    "第一行\n\n第三行",
    "  前后有空格  ",
    "line one\r\nline two",
    "🎬 emoji and 全角　space",
  ])
    for (const key of LOOK_PRESETS)
      for (const lang of ["zh-CN", "en"]) {
        const on = pick(mine, key, lang);
        expect(presetIn(on), `${key} on`).toBe(key);
        expect(pick(on, key, lang), `${key} off`).toBe(mine);
        // Taking it out in the other language works too.
        expect(pick(on, key, lang === "en" ? "zh-CN" : "en")).toBe(mine);
      }
});

test("taking it out works with words around it, and inline", () => {
  const t = `前面的话\n${en("ink")}\n后面的话`;
  expect(pick(t, "ink", "zh-CN")).toBe("前面的话\n后面的话");
  const inline = `前面的话 ${en("film")} 后面的话`;
  expect(pick(inline, "film", "en")).toBe("前面的话  后面的话");
});

test("replacing and taking out never touch the customer's words around the sentence", () => {
  const words = [
    "She wears a white sweater, long hair.",
    "\t缩进的话 ✓ emoji 🎬 and 全角　space ",
    "a\n\nb\n\n\nc",
  ];
  for (const w of words)
    for (const [a, b] of [
      ["cinematic", "anime"],
      ["ink", "film"],
      ["watercolor", "cartoon3d"],
    ] as const) {
      const withA = pick(w, a, "en");
      expect(withA).toBe(`${en(a)}\n${w}`);
      const withB = pick(withA, b, "ko");
      expect(withB).toBe(`${en(b)}\n${w}`);
      expect(pick(withB, b, "ko")).toBe(w);
    }
});

test("only one preset at a time: every other preset sentence is taken out when one is picked", () => {
  const two = `${zh("anime")}\n我的话\n${zh("film")}`;
  expect(presetIn(two)).toBe("anime");
  expect(pick(two, "ink")).toBe(`${zh("ink")}\n我的话`);
});

test("taking the pressed one out leaves no preset sentence and nothing pressed", () => {
  const two = `我的话\n${zh("anime")}\n中间\n${en("film")}\n结尾`;
  expect(presetIn(two)).toBe("anime");
  const off = pick(two, "anime");
  expect(off).toBe("我的话\n中间\n结尾");
  expect(presetIn(off)).toBeNull();
  // Both at the two ends, and the same style twice.
  const ends = `${zh("ink")}\n我的话\n${zh("ink")}`;
  expect(pick(ends, "ink")).toBe("我的话");
});

test("a style that does not exist is neither a text nor a lack of room", () => {
  expect(applyPreset("好", "nothing" as LookPreset, "zh-CN")).toEqual({
    kind: "unknown",
  });
});

test("the text limit holds: what does not fit changes nothing", () => {
  const n = [...zh("anime")].length;
  // Room for the sentence and its line break to the letter.
  const fill = "好".repeat(LOOK_MAX - n - 1);
  const ok = applyPreset(fill, "anime", "zh-CN");
  expect(ok.kind).toBe("text");
  expect([...text(ok)].length).toBe(LOOK_MAX);
  // One more character and it does not fit.
  expect(applyPreset(fill + "好", "anime", "zh-CN")).toEqual({ kind: "full" });
  // The line break counts: with room for the sentence only, it does not fit after words.
  expect(applyPreset("好".repeat(LOOK_MAX - n), "anime", "zh-CN").kind).toBe(
    "full",
  );
  // The limit counts characters (code points), as the Go side counts runes;
  // the box's own maxLength counts UTF-16 units and is older than this.
  const emoji = "🎬".repeat(LOOK_MAX - n - 1);
  expect(applyPreset(emoji, "anime", "zh-CN").kind).toBe("text");
  expect(applyPreset(emoji + "🎬", "anime", "zh-CN").kind).toBe("full");
  // A smaller limit is honoured.
  expect(applyPreset("", "anime", "zh-CN", n - 1).kind).toBe("full");
  expect(applyPreset("", "anime", "zh-CN", n).kind).toBe("text");
});

test("taking a sentence out always fits, and a replacement is judged by its new length", () => {
  const short = zh("anime");
  const long = en("cinematic");
  const pad = "好".repeat(LOOK_MAX - [...short].length);
  const full = `${short}${pad}`;
  expect([...full].length).toBe(LOOK_MAX);
  expect(applyPreset(full, "cinematic", "en").kind).toBe(
    [...long].length > [...short].length ? "full" : "text",
  );
  expect(applyPreset(full, "anime", "zh-CN").kind).toBe("text");
});

test("a hand-edited sentence is simply no longer a preset", () => {
  const edited = zh("ink").replace("宣纸", "毛边纸");
  expect(edited).not.toBe(zh("ink"));
  expect(presetIn(edited)).toBeNull();
  // Picking one then puts its sentence first, before the edited words, which stay.
  expect(pick(edited, "ink")).toBe(`${zh("ink")}\n${edited}`);
});

test("all six presets are known keys in the order of the panel", () => {
  expect([...LOOK_PRESETS]).toEqual([
    "cinematic",
    "anime",
    "watercolor",
    "cartoon3d",
    "ink",
    "film",
  ]);
});
