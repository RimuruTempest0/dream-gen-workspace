// 画风预设 (0.9.15): six picture styles to pick in the step 让镜头像同一个故事
// instead of describing one. Each stands for one sentence that is written into
// 人物与画风; this file is the rule of how, without a window or the text tables:
// the sentences are passed in (LookPresets.tsx reads them from the interface
// languages), because the text the customer keeps stays in the language it was
// written in (ADR 0004), so a sentence written in Chinese is still recognised
// after the interface was switched to English.
//
// What a pick does to the text, and nothing else:
//  - none of the six is in it: the sentence is added on a line of its own after
//    what the customer wrote;
//  - another one is in it: that sentence is replaced where it stands;
//  - this one is in it: its sentence is taken out, with the one line break that
//    set it apart.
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

/** The sentence of every preset, by interface language (the key is the language code). */
export type PresetSentences = Record<string, Record<LookPreset, string>>;

/** What picking did: the new text, or nothing because the sentence would not fit. */
export type PresetResult = { kind: "text"; text: string } | { kind: "full" };

/** A sentence in the text: where it starts and how long it is (in UTF-16 units, as string indexes are). */
type Hit = { at: number; len: number; preset: LookPreset };

/** The sentences of one preset in all languages, without empty ones and doubles. */
function sentencesOf(all: PresetSentences, key: LookPreset): string[] {
  const out = new Set<string>();
  for (const lang of Object.keys(all)) {
    const s = all[lang]?.[key];
    if (s) out.add(s);
  }
  return [...out];
}

/** Where the sentences of the given presets are in the text, in order, none inside another. */
function hitsOf(
  text: string,
  all: PresetSentences,
  keys: readonly LookPreset[],
): Hit[] {
  const found: Hit[] = [];
  for (const preset of keys)
    for (const s of sentencesOf(all, preset)) {
      for (
        let at = text.indexOf(s);
        at >= 0;
        at = text.indexOf(s, at + s.length)
      )
        found.push({ at, len: s.length, preset });
    }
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

/** Which preset's sentence is in the text, in any language (the first one if there are several), or null. */
export function presetIn(
  text: string,
  all: PresetSentences,
): LookPreset | null {
  return hitsOf(text, all, LOOK_PRESETS)[0]?.preset ?? null;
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

/** The sentences of the presets in `hits` taken out, last first so the places stay right. */
function cutAll(text: string, hits: Hit[]): string {
  let out = text;
  for (let i = hits.length - 1; i >= 0; i--)
    out = cut(out, hits[i].at, hits[i].len);
  return out;
}

/**
 * The text after the customer picked `key` while the interface is in `lang`:
 * its sentence is written in (or taken out when it is the one in the text
 * already, or put in the place of another preset's), or "full" when the text
 * would be longer than `max` characters (then nothing changes).
 */
export function applyPreset(
  text: string,
  key: LookPreset,
  lang: string,
  all: PresetSentences,
  max: number = LOOK_MAX,
): PresetResult {
  const hits = hitsOf(text, all, LOOK_PRESETS);
  const here = hits[0]?.preset ?? null;
  if (here === key)
    return {
      kind: "text",
      text: cutAll(
        text,
        hits.filter((h) => h.preset === key),
      ),
    };
  const sentence = all[lang]?.[key] ?? "";
  if (!sentence) return { kind: "full" };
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
    next = text === "" ? sentence : `${text}\n${sentence}`;
  }
  return [...next].length > max
    ? { kind: "full" }
    : { kind: "text", text: next };
}
