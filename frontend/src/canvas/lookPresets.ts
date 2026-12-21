// 画风预设 (0.9.15): six picture styles to pick in the step 让镜头像同一个故事
// instead of describing one. Each stands for one sentence that is written into
// 人物与画风; this file is the rule of how, without a window or the text tables.
//
// What a pick does to the text, and nothing else:
//  - none of the six is in it: the sentence is put first, on a line of its own,
//    before what the customer wrote (the split's own look ends in style, colour
//    and light, so a sentence at the end would be read after a conflicting one
//    and hidden by the two lines the card shows);
//  - one is in it: that sentence is replaced where it stands;
//  - the pressed one is picked again: every preset sentence in the text is taken
//    out, with the one line break that set each apart (nothing is left pressed).
// Everything the customer wrote around it stays byte for byte.

import { LOOK_MAX } from "./script";

export const LOOK_PRESETS = [
  "cinematic",
  "anime",
  "watercolor",
  "cartoon3d",
  "ink",
  "film",
] as const;

export type LookPreset = (typeof LOOK_PRESETS)[number];

// ---- THE SENTENCES ARE STORED DATA ------------------------------------------
// A picked sentence is written into the customer's 人物与画风, which is saved
// with the canvas, and the style counts as pressed only while that exact text is
// in it. So never reword a sentence without keeping the old wording in RETIRED:
// a saved canvas would lose its pressed style (and a pick on it would add a
// second sentence instead of replacing the old one).
//
// The language of the sentence: Chinese when the interface is 中文, English for
// the other four (the split writes 人物与画风 in English for them too, and image
// models act on English and Chinese far more reliably than on the rest). The
// names of the styles, the button and the notes are in all five languages.

const ZH: Record<LookPreset, string> = {
  cinematic:
    "写实电影画面，柔和侧逆光，浅景深，真实肤色质感，低饱和冷暖对比色调。",
  anime:
    "日系动漫风格，清晰的黑色线稿，赛璐璐平涂，明亮饱和的色彩，简洁的高光与阴影。",
  watercolor:
    "水彩绘本插画，透明柔和的水彩晕染，纸张颗粒质感，淡雅的粉彩色调，纤细铅笔线。",
  cartoon3d:
    "3D 卡通动画风格，圆润的造型，光滑的塑料质感，明快饱和的色彩，柔和的棚拍光。",
  ink: "中国水墨画风格，浓淡变化的墨色，飞白笔触，大面积留白，宣纸纹理，青灰淡雅。",
  film: "复古胶片摄影，明显的颗粒感，泛黄褪色的暖色调，轻微漏光和暗角，怀旧质感。",
};

const EN: Record<LookPreset, string> = {
  cinematic:
    "Cinematic realism: soft side backlight, shallow depth of field, real skin texture, muted warm–cool colours.",
  anime:
    "Japanese anime style: clean black outlines, flat cel shading, bright saturated colours.",
  watercolor:
    "Watercolour picture book: translucent washes, paper grain, pale pastels, thin pencil lines.",
  cartoon3d:
    "3D cartoon animation: rounded shapes, glossy surfaces, bright colours, soft studio light.",
  ink: "Chinese ink-wash painting: pale to deep ink, dry brushwork, lots of empty space, rice paper.",
  film: "Vintage film photo: visible grain, faded warm yellow tones, light leaks, vignetting.",
};

/** Wordings that were shipped and then replaced: still recognised, never written again. */
const RETIRED: Record<LookPreset, string[]> = {
  cinematic: [],
  anime: [],
  watercolor: [],
  cartoon3d: [],
  ink: [],
  film: [],
};

/** The sentence a pick writes while the interface is in `lang`. */
export function sentenceFor(key: LookPreset, lang: string): string {
  return (lang === "zh-CN" ? ZH : EN)[key];
}

/** Every sentence there is to recognise, once: both languages and the retired ones. */
const KNOWN: { preset: LookPreset; sentence: string }[] = LOOK_PRESETS.flatMap(
  (preset) =>
    [...new Set([ZH[preset], EN[preset], ...RETIRED[preset]])].map(
      (sentence) => ({ preset, sentence }),
    ),
);

/** What picking did: the new text, nothing because it would not fit, or nothing because there is no such style. */
export type PresetResult =
  | { kind: "text"; text: string }
  | { kind: "full" }
  | { kind: "unknown" };

/** A sentence in the text: where it starts and how long it is (in UTF-16 units, as string indexes are). */
type Hit = { at: number; len: number; preset: LookPreset };

/** Where the preset sentences are in the text, in order, none inside another. */
function hitsOf(text: string): Hit[] {
  const found: Hit[] = [];
  for (const { preset, sentence } of KNOWN)
    for (
      let at = text.indexOf(sentence);
      at >= 0;
      at = text.indexOf(sentence, at + sentence.length)
    )
      found.push({ at, len: sentence.length, preset });
  found.sort((a, b) => a.at - b.at || b.len - a.len);
  const out: Hit[] = [];
  let end = 0;
  for (const h of found)
    if (h.at >= end) {
      out.push(h);
      end = h.at + h.len;
    }
  return out;
}

/** Which preset's sentence is in the text (the first one if there are several), or null. */
export function presetIn(text: string): LookPreset | null {
  return hitsOf(text)[0]?.preset ?? null;
}

/**
 * The text with `len` characters at `at` taken out, and with them the line break
 * that set the sentence apart from what is next to it (one at most), so that
 * adding a sentence and taking it out again gives back the text as it was.
 */
function cut(text: string, at: number, len: number): string {
  const before = text.slice(0, at);
  const after = text.slice(at + len);
  if (before.endsWith("\n") && (after === "" || after.startsWith("\n")))
    return before.slice(0, -1) + after;
  if (before === "" && after.startsWith("\n")) return after.slice(1);
  return before + after;
}

/** The sentences in `hits` taken out, last first so the places stay right. */
function cutAll(text: string, hits: Hit[]): string {
  let out = text;
  for (let i = hits.length - 1; i >= 0; i--)
    out = cut(out, hits[i].at, hits[i].len);
  return out;
}

/**
 * The text after the customer picked `key` while the interface is in `lang`:
 * its sentence put first (or put in the place of a preset sentence that is in
 * the text, or, when `key` is the one pressed, every preset sentence taken out),
 * or "full" when the text would be longer than `max` characters (then nothing
 * changes). Lengths are counted in characters (code points), as the Go side
 * counts runes.
 */
export function applyPreset(
  text: string,
  key: LookPreset,
  lang: string,
  max: number = LOOK_MAX,
): PresetResult {
  if (!LOOK_PRESETS.includes(key)) return { kind: "unknown" };
  const hits = hitsOf(text);
  if (hits[0]?.preset === key)
    return { kind: "text", text: cutAll(text, hits) };
  const sentence = sentenceFor(key, lang);
  let next: string;
  if (hits.length > 0) {
    // Only one preset at a time: the first one's place is taken by the new
    // sentence, any other preset sentence is taken out.
    const [first, ...rest] = hits;
    next =
      text.slice(0, first.at) + sentence + text.slice(first.at + first.len);
    // The places after the first moved by the difference in length.
    const shift = sentence.length - first.len;
    next = cutAll(
      next,
      rest.map((h) => ({ ...h, at: h.at + shift })),
    );
  } else {
    next = text === "" ? sentence : `${sentence}\n${text}`;
  }
  return [...next].length > max
    ? { kind: "full" }
    : { kind: "text", text: next };
}
