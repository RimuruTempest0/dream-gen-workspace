import { useEffect, useRef } from "react";

/**
 * Whether the last thing the user did was press Tab: then a focus that follows
 * is theirs. Not so after a click, another key, or a return to the window, when
 * the program (a closed dialog, the 新手指引) puts the focus somewhere.
 */
export function useTabbed() {
  const tabbed = useRef(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Shift") tabbed.current = e.key === "Tab";
    };
    const other = () => {
      tabbed.current = false;
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", other, true);
    window.addEventListener("blur", other);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", other, true);
      window.removeEventListener("blur", other);
    };
  }, []);
  return tabbed;
}
