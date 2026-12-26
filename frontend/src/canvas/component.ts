// 成片组件 (the ffmpeg of the 成片): what the program says of it
// (internal/core/component.go) and the words for a computer that lacks it and
// cannot download it. Pure.
import type { MessageKey } from "../i18n";

export type ComponentStatus = {
  /** There is an ffmpeg to join a film with. */
  present: boolean;
  /** The program can download the component. */
  offer: boolean;
  /** Who can bring it when there is nothing to offer: package, folder, provider. */
  from?: string;
  size?: number;
  /** "" (nothing under way), downloading, installing. */
  stage?: string;
  downloaded?: number;
  /** Why the last download did not end in an installed component. */
  error?: string;
};

type Words = { film: MessageKey; auto: MessageKey };

/**
 * What to say where nothing can be downloaded: on the 成片 card, and when
 * 一键做成视频 cannot start. Only who can get the full package is told to get it.
 */
export function noDownloadWords(from: string | undefined): Words {
  if (from === "provider")
    return {
      film: "component.none.provider",
      auto: "component.auto.none.provider",
    };
  if (from === "folder")
    return {
      film: "component.none.folder",
      auto: "component.auto.none.folder",
    };
  return { film: "canvas.film.noFFmpeg", auto: "component.auto.none.package" };
}
