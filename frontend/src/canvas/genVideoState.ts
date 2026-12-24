// 视频卡片: how a clip request of the program (core.ClipState) reads on the card.
// Apart from genVideo.tsx and without the text table, so it is tested as it is.
import type { ClipState } from "../api";
import type { t } from "../i18n";
import type { GenRequestState } from "./genDriver";

/** The words on a card whose video is being made. */
function stageWords(s: ClipState, say: typeof t): string {
  // One attempt's video is made and could not be saved, another is still asked
  // about: 重新下载 comes when that one is over.
  if (s.stage === "downloadFailed") return say("genVideo.stage.unsaved");
  // Given up on, and still asked about.
  if (s.state === "unknown") return say("genVideo.stage.lost");
  if (s.resends > 0) return say("genVideo.stage.resent", { n: s.resends });
  if (s.problem) return say("genVideo.stage.problem");
  switch (s.stage) {
    case "queued":
      return say("genVideo.stage.queued");
    case "sending":
      return say("genVideo.stage.sending");
    case "downloading":
      return say("genVideo.stage.downloading");
    default:
      return say("genVideo.stage.making");
  }
}

/**
 * A clip request as the card shows it. While the program still works on it or
 * asks about it (`watching`) it is waiting, whatever its last attempt said: the
 * video may still come, so the card is not sent again or deleted.
 */
export function cardState(s: ClipState, say: typeof t): GenRequestState {
  const results = s.clipIDs ?? (s.clipID ? [s.clipID] : []);
  const base = { requestID: s.requestID, startedAt: s.startedAt, results };
  if (s.watching || s.state === "waiting")
    return { ...base, state: "waiting", stage: stageWords(s, say) };
  if (s.state === "failed" && s.stage === "downloadFailed")
    return {
      ...base,
      state: "failed",
      error: s.error,
      recover: {
        label: say("genVideo.recover.label"),
        note: say("genVideo.recover.note"),
      },
    };
  // An attempt whose result could not be learned stays unknown when the resend
  // that followed was refused or never left: that says nothing about the first.
  if (s.state === "failed" && s.lastUnknown)
    return {
      ...base,
      state: "unknown",
      mayBeCharged: true,
      error: say("genVideo.resendFailed", {
        first: s.lastUnknown,
        why: s.error ?? "",
      }),
    };
  return {
    ...base,
    state: s.state,
    error: s.error,
    mayBeCharged: s.state === "unknown" ? true : undefined,
  };
}
