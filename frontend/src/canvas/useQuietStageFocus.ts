// The ring of the focused canvas is for the keyboard. A press on a card gives
// the stage the focus from script, and after any key that counts as keyboard
// focus: the ring would stand round the whole canvas while the person works with
// the mouse. So the stage is marked after a press (canvas.css draws no ring on a
// marked stage), until Tab or an arrow key: the keys that walk.
import { useEffect, type RefObject } from "react";

export function useQuietStageFocus(stage: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const press = () => stage.current?.setAttribute("data-by-pointer", "");
    const walk = (e: KeyboardEvent) => {
      if (e.key === "Tab" || e.key.startsWith("Arrow"))
        stage.current?.removeAttribute("data-by-pointer");
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", walk, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", walk, true);
    };
  }, [stage]);
}
