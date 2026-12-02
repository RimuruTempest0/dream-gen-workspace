// The fake language model that writes clip prompts (0.9.9). Since 0.9.9 the
// program has a language model write the prompt of every clip before the clip
// is sent; a desktop QA spec that makes clips answers those requests with this.
// The reply passes every check of the program: six sections, the narration word
// for word in <d>, the labels it was given, and the words on screen it was asked
// to draw. `bad` makes it fail one check (a background song).

/** The text of the first message of a request to the language model (a string, or content blocks). */
export function requestText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .filter((b) => b && b.type === "text")
      .map((b) => String(b.text))
      .join("");
  return "";
}

/** Whether a request to the language model is the one that asks for a clip prompt. */
export const isClipRequest = (text: string) =>
  text.includes("Text for the <d> tags:");

export function clipReply(request: string, bad = false) {
  const words = /^Text for the <d> tags: (.*)$/m.exec(request)?.[1] ?? "";
  const labels = [
    ...request.matchAll(/define (<(?:Picture|Subject) \d+>)/g),
  ].map((m) => m[1]);
  const quoted = [...request.matchAll(/^ {2}"(.*)"$/gm)].map((m) => m[1]);
  const screen = quoted.length
    ? `The only words visible in the frame are ${quoted.map((q) => `"${q}"`).join(" ")}, copied exactly as written. No subtitles, captions, titles or watermarks appear anywhere on screen.`
    : "No subtitles, captions, titles or watermarks appear anywhere on screen, and no other text is visible.";
  const filler =
    "The camera drifts slowly while soft light moves across the wet sand and the quiet water. ".repeat(
      28,
    );
  const list = (f: (l: string) => string) => labels.map(f).join("\n");
  return [
    `subject_definitions:\n${list((l) => `${l} is a reference of the clip.`)}`,
    "summary:\n[reference generation] One continuous shot, prepared by the QA language model.",
    `retention_analysis:\n${list((l) => `${l} ([Shot 1]): fully_preserved.`)}`,
    `detailed_description:\nSoft film look.\n[Shot 1] ${filler}A calm adult narrator (S1) says in an off-screen voiceover: <d>${words}</d> while every on-screen character's lips remain completely closed. ${screen}`,
    "overall_soundscape:\nGentle waves and a light breeze, quieter than the narration.",
    `non_diegetic_music:\n${bad ? "A soft piano." : "N/A"}`,
  ].join("\n\n");
}
