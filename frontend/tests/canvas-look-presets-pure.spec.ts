// 画布 (0.9.15) 画风预设, tested without a window: which preset's sentence is in
// the text (in any of the five languages), what picking one does to the text
// (add, replace, take out, the customer's own words around it untouched, the
// text limit), and that the six sentences are real, different descriptions in
// every language.
import { test, expect } from "@playwright/test";
import canvasMessages from "../src/i18n/messages/canvas.json" with { type: "json" };
import { LOOK_MAX } from "../src/canvas/script";
import {
  LOOK_PRESETS,
  applyPreset,
  presetIn,
  type LookPreset,
  type PresetSentences,
} from "../src/canvas/lookPresets";

const LANGS = ["zh-CN", "en", "vi", "ja", "ko"] as const;

const messages = canvasMessages as Record<
  (typeof LANGS)[number],
  Record<string, string>
>;

/** The sentences as the interface has them: straight from the five text tables. */
const all: PresetSentences = Object.fromEntries(
  LANGS.map((lang) => [
    lang,
    Object.fromEntries(
      LOOK_PRESETS.map((key) => [
        key,
        (messages[lang] as Record<string, string>)[
          `canvas.lookPreset.text.${key}`
        ],
      ]),
    ),
  ]),
) as PresetSentences;

const text = (r: ReturnType<typeof applyPreset>) => {
  if (r.kind !== "text") throw new Error("no room");
  return r.text;
};

test("every preset has a label and a sentence in all five languages", () => {
  for (const lang of LANGS) {
    const table = messages[lang] as Record<string, string>;
    for (const key of LOOK_PRESETS) {
      expect(
        table[`canvas.lookPreset.name.${key}`]?.length,
        `${lang} ${key} name`,
      ).toBeGreaterThan(1);
      const s = all[lang][key];
      expect(s?.length, `${lang} ${key} sentence`).toBeGreaterThan(30);
    }
  }
});

test("the six sentences of a language are different, and none is part of another", () => {
  for (const lang of LANGS) {
    const list = LOOK_PRESETS.map((k) => all[lang][k]);
    expect(new Set(list).size, lang).toBe(6);
    // Distinct in wording, not only in a word or two: no two share the same start.
    const heads = list.map((s) => [...s].slice(0, 8).join(""));
    expect(new Set(heads).size, `${lang} starts`).toBe(6);
  }
  // Across languages too: a sentence found in the text is one preset only.
  const flat = LANGS.flatMap((l) => LOOK_PRESETS.map((k) => all[l][k]));
  for (const a of flat)
    for (const b of flat)
      if (a !== b) expect(a.includes(b), `${b}`).toBe(false);
});

test("a sentence fits the box many times over and stays a few lines", () => {
  for (const lang of LANGS)
    for (const key of LOOK_PRESETS) {
      const n = [...all[lang][key]].length;
      expect(n, `${lang} ${key}`).toBeLessThanOrEqual(190);
      expect(n * 4, `${lang} ${key}`).toBeLessThan(LOOK_MAX);
    }
});

test("none of the words of the presets names a relay, a language model or a prompt", () => {
  const bad = /中转站|LLM|\bprompt\b|提示词/i;
  for (const lang of LANGS) {
    const table = messages[lang] as Record<string, string>;
    const keys = Object.keys(table).filter((k) =>
      k.startsWith("canvas.lookPreset."),
    );
    // 6 words of the button and panel (pick, group, note, full, picked, removed) + 6 names + 6 sentences.
    expect(keys.length, lang).toBe(18);
    for (const k of keys) expect(table[k], `${lang} ${k}`).not.toMatch(bad);
  }
});

test("nothing in the text: no preset", () => {
  expect(presetIn("", all)).toBeNull();
  expect(presetIn("二十多岁的女孩，白色毛衣", all)).toBeNull();
});

test("picking a preset on an empty text writes the sentence alone", () => {
  for (const key of LOOK_PRESETS)
    expect(text(applyPreset("", key, "zh-CN", all))).toBe(all["zh-CN"][key]);
});

test("a preset is written in the interface language of the pick", () => {
  for (const lang of LANGS)
    expect(text(applyPreset("", "anime", lang, all))).toBe(all[lang].anime);
});

test("the sentence goes on a line of its own after what the customer wrote", () => {
  const mine = "二十多岁的女孩，白色毛衣，长发";
  expect(text(applyPreset(mine, "ink", "zh-CN", all))).toBe(
    `${mine}\n${all["zh-CN"].ink}`,
  );
});

test("the preset in the text is recognised, whatever language its sentence is in", () => {
  for (const lang of LANGS)
    for (const key of LOOK_PRESETS) {
      expect(presetIn(all[lang][key], all)).toBe(key);
      expect(presetIn(`我的人物\n${all[lang][key]}\n结尾`, all)).toBe(key);
    }
});

test("picking another one replaces the first one's sentence where it stands", () => {
  const before = "她穿白毛衣。\n";
  const after = "\n不要出现文字。";
  const t1 = `${before}${all["zh-CN"].film}${after}`;
  expect(presetIn(t1, all)).toBe("film");
  const t2 = text(applyPreset(t1, "anime", "zh-CN", all));
  expect(t2).toBe(`${before}${all["zh-CN"].anime}${after}`);
  expect(presetIn(t2, all)).toBe("anime");
  // Picking in another language replaces a sentence of the first language.
  const t3 = text(applyPreset(t2, "watercolor", "en", all));
  expect(t3).toBe(`${before}${all.en.watercolor}${after}`);
  expect(presetIn(t3, all)).toBe("watercolor");
});

test("picking the pressed one takes its sentence out and gives the text back as it was", () => {
  for (const mine of [
    "",
    "二十多岁的女孩",
    "二十多岁的女孩\n",
    "第一行\n\n第三行",
    "  前后有空格  ",
    "line one\r\nline two",
  ]) {
    for (const key of LOOK_PRESETS) {
      const on = text(applyPreset(mine, key, "zh-CN", all));
      expect(presetIn(on, all), `${key} on`).toBe(key);
      expect(text(applyPreset(on, key, "zh-CN", all)), `${key} off`).toBe(mine);
    }
  }
});

test("taking it out works with the sentence of another language, and with words around it", () => {
  const t = `前面的话\n${all.ja.ink}\n后面的话`;
  expect(presetIn(t, all)).toBe("ink");
  // The pick is the pressed one even though the interface is in English now.
  expect(text(applyPreset(t, "ink", "en", all))).toBe("前面的话\n后面的话");
  const inline = `前面的话 ${all.en.film} 后面的话`;
  expect(text(applyPreset(inline, "film", "en", all))).toBe(
    "前面的话  后面的话",
  );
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
      const withA = text(applyPreset(w, a, "en", all));
      const withB = text(applyPreset(withA, b, "ko", all));
      expect(withB).toBe(`${w}\n${all.ko[b]}`);
      expect(text(applyPreset(withB, b, "ko", all))).toBe(w);
    }
});

test("only one preset at a time: a second sentence found in the text is taken out when another is picked", () => {
  const two = `${all["zh-CN"].anime}\n我的话\n${all["zh-CN"].film}`;
  expect(presetIn(two, all)).toBe("anime");
  const picked = text(applyPreset(two, "ink", "zh-CN", all));
  expect(picked).toBe(`${all["zh-CN"].ink}\n我的话`);
});

test("the text limit holds: what does not fit changes nothing", () => {
  const sentence = all["zh-CN"].anime;
  const n = [...sentence].length;
  // Room for the sentence and its line break to the letter.
  const fill = "好".repeat(LOOK_MAX - n - 1);
  const ok = applyPreset(fill, "anime", "zh-CN", all);
  expect(ok.kind).toBe("text");
  expect([...text(ok)].length).toBe(LOOK_MAX);
  // One more character and it does not fit.
  expect(applyPreset(fill + "好", "anime", "zh-CN", all)).toEqual({
    kind: "full",
  });
  // The line break counts: with room for the sentence only, it does not fit after words.
  expect(
    applyPreset("好".repeat(LOOK_MAX - n), "anime", "zh-CN", all).kind,
  ).toBe("full");
  // The limit counts characters as the page does, not UTF-16 units.
  const emoji = "🎬".repeat(LOOK_MAX - n - 1);
  expect(applyPreset(emoji, "anime", "zh-CN", all).kind).toBe("text");
  expect(applyPreset(emoji + "🎬", "anime", "zh-CN", all).kind).toBe("full");
  // A smaller limit is honoured.
  expect(applyPreset("", "anime", "zh-CN", all, n - 1).kind).toBe("full");
  expect(applyPreset("", "anime", "zh-CN", all, n).kind).toBe("text");
});

test("taking a sentence out always fits, and a replacement is judged by its new length", () => {
  const long = all.vi.cinematic;
  const short = all["zh-CN"].anime;
  const base = `${short}`;
  // Replacing a short sentence by a longer one at the limit does not fit.
  const room = LOOK_MAX - [...base].length;
  const pad = "好".repeat(room);
  const full = `${pad}${base}`;
  expect([...full].length).toBe(LOOK_MAX);
  expect(applyPreset(full, "cinematic", "vi", all).kind).toBe(
    [...long].length > [...short].length ? "full" : "text",
  );
  // Taking it out is never "full".
  expect(applyPreset(full, "anime", "zh-CN", all).kind).toBe("text");
});

test("a hand-edited sentence is just no longer a preset", () => {
  const edited = all["zh-CN"].ink.replace("宣纸", "毛边纸");
  expect(edited).not.toBe(all["zh-CN"].ink);
  expect(presetIn(edited, all)).toBeNull();
  // Picking one then adds its sentence after the edited words, which stay.
  const r = text(applyPreset(edited, "ink", "zh-CN", all));
  expect(r).toBe(`${edited}\n${all["zh-CN"].ink}`);
});

test("all six presets are known keys in the order of the row", () => {
  const keys: LookPreset[] = [
    "cinematic",
    "anime",
    "watercolor",
    "cartoon3d",
    "ink",
    "film",
  ];
  expect([...LOOK_PRESETS]).toEqual(keys);
});
