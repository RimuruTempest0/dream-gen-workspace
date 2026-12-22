// The handle on a card that can be linked (0.9.16): dragged to another card it
// links the two (useCanvasPointer); pressed, or Enter or Space on it, it offers
// a new card that is linked already (useCanvasConnect). Shown by CSS on the
// card under the pointer, the selected one and the one with the keyboard. In
// the Tab order only on the one selected card: walking the cards is as it was.
import { Link2 } from "lucide-react";
import { useI18n } from "../i18n";

export function LinkHandle({ tab }: { tab: number }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="canvas-link-handle"
      data-link-handle
      aria-label={t("canvas.connect.handle")}
      title={t("canvas.connect.handleHint")}
      tabIndex={tab}
    >
      <Link2 aria-hidden="true" />
    </button>
  );
}
