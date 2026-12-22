// The handle on a card that can be linked (0.9.16): dragged to another card it
// links the two (useCanvasPointer); pressed, or Enter or Space on it, it offers
// a new card that is linked already (useCanvasConnect). Only the card under the
// pointer, the one selected card and the keyboard's card have one (the editor
// says which), and CSS shows it. In the Tab order only on the selected card:
// walking the cards is as it was.
import { Link2 } from "lucide-react";
import { useI18n } from "../i18n";

export function LinkHandle({
  tab,
  cramped,
}: {
  tab: number;
  /** Not for the pointer (crampedHandles): shown to the keyboard only. */
  cramped?: boolean;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={"canvas-link-handle" + (cramped ? " is-off" : "")}
      data-link-handle
      aria-haspopup="menu"
      aria-label={t("canvas.connect.handle")}
      title={t("canvas.connect.handleHint")}
      tabIndex={tab}
    >
      <Link2 aria-hidden="true" />
    </button>
  );
}
