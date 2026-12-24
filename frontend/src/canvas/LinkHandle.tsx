// The handle on a card that can be linked (0.9.16): dragged to another card it
// links the two (useCanvasPointer); pressed, or Enter or Space on it, it offers
// a new card that is linked already (useCanvasConnect). Only the card under the
// pointer, the one selected card and the keyboard's card have one (the editor
// says which), and CSS shows it. In the Tab order only on the selected card:
// walking the cards is as it was.
import { Link2 } from "lucide-react";
import { useI18n } from "../i18n";
import type { Cramped } from "./connect";

const PLACE = { "": "", inside: " is-inside", off: " is-off" } as const;

export function LinkHandle({
  tab,
  cramped,
}: {
  tab: number;
  /** Where it can be (connect.ts handleCramped). */
  cramped: Cramped;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={"canvas-link-handle" + PLACE[cramped]}
      data-link-handle
      // The assistant links with its own tool.
      data-assist-skip
      aria-haspopup="menu"
      aria-label={t("canvas.connect.handle")}
      title={t("canvas.connect.handleHint")}
      tabIndex={tab}
    >
      <Link2 aria-hidden="true" />
    </button>
  );
}
