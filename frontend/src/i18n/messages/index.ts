// Text-table registry. Each area (page or part of the program) has one JSON
// file here holding the five language tables side by side:
//   { "zh-CN": { "<area>.<key>": "…" }, "en": {…}, "vi": {…}, "ja": {…}, "ko": {…} }
// Keys start with the file name. To add an area: create <area>.json, then add
// one import and one entry below (keep one per line; on a merge conflict keep
// both lines). internal/i18n/messages_test.go checks every table.
import shell from "./shell.json";
import run from "./run.json";
import ui from "./ui.json";
import smart from "./smart.json";
import settings from "./settings.json";
import gateways from "./gateways.json";
import agentSettings from "./agentSettings.json";
import license from "./license.json";
import updates from "./updates.json";
import monitor from "./monitor.json";
import logs from "./logs.json";
import templates from "./templates.json";
import shopRules from "./shopRules.json";
import mood from "./mood.json";
import concept from "./concept.json";
import workbench from "./workbench.json";
import tasks from "./tasks.json";
import assets from "./assets.json";
import canvas from "./canvas.json";
import feedback from "./feedback.json";
import feedbackImages from "./feedbackImages.json";
import externalTools from "./externalTools.json";
import externalConfirm from "./externalConfirm.json";
import genImage from "./genImage.json";
import genVideo from "./genVideo.json";
import genAudio from "./genAudio.json";
import component from "./component.json";
// (With the attribute commands.ts needs: one module, imported one way.)
import assistSession from "./assistSession.json" with { type: "json" };
import assist from "./assist.json";
import assistWorld from "./assistWorld.json" with { type: "json" };

// prettier-ignore
export const areas = [
  shell,
  run,
  ui,
  smart,
  settings,
  gateways,
  agentSettings,
  license,
  updates,
  monitor,
  logs,
  templates,
  shopRules,
  mood,
  concept,
  workbench,
  tasks,
  assets,
  canvas,
  feedback,
  feedbackImages,
  externalTools,
  externalConfirm,
  genImage,
  genVideo,
  genAudio,
  component,
  assistSession,
  assist,
  assistWorld,
] as const;

type Area = (typeof areas)[number];
type KeysOf<A> = A extends { "zh-CN": infer Z } ? keyof Z & string : never;
// Every text key; t() only accepts these, so a typo fails the typecheck.
export type MessageKey = KeysOf<Area>;
