// The three kinds of card that generate, by kind (0.9.18; genDriver.ts has the
// types). Desktop QA may stand in for a driver's calls, to walk the confirmation,
// the request ids and the results without a service: window.__genQA[kind] is laid
// over the driver, only in a program built for QA (it has ResetDesktopQA).
import { audioGen } from "./genAudio";
import type { GenDriver, GenKind, GenModule } from "./genDriver";
import { imageGen } from "./genImage";
import { videoGen } from "./genVideo";

const MODULES: Record<GenKind, GenModule> = {
  imagegen: imageGen,
  videogen: videoGen,
  audiogen: audioGen,
};

type QAWindow = { __genQA?: Partial<Record<GenKind, Partial<GenDriver>>> };

export function genModule(kind: GenKind): GenModule {
  const own = MODULES[kind];
  const stand = window.go?.main?.App?.ResetDesktopQA
    ? (window as unknown as QAWindow).__genQA?.[kind]
    : undefined;
  return stand ? { ...own, driver: { ...own.driver, ...stand } } : own;
}
