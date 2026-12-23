// What the canvas says in its live region. `again` says it even when the words
// are the ones already there: the region is emptied first, and filled a moment
// later unless something else has been said meanwhile.
import { useCallback, useEffect, useMemo, useRef } from "react";

export function useAnnouncer(put: (words: string) => void) {
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const say = useCallback(
    (words: string) => {
      window.clearTimeout(timer.current);
      put(words);
    },
    [put],
  );
  const again = useCallback(
    (words: string) => {
      say("");
      timer.current = window.setTimeout(() => put(words), 100);
    },
    [say, put],
  );
  return useMemo(() => ({ say, again }), [say, again]);
}
