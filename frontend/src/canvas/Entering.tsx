// What comes into a card while the person is there fades in, once (0.9.19).
// A CSS animation on mount alone would play again every time a card is drawn
// anew (panning, zooming out to the faces and back, undo), so it is tied to
// when the part around it first appeared.
import {
  cloneElement,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type AnimationEvent,
  type ReactElement,
  type ReactNode,
} from "react";

/**
 * How long after it came a card still counts as new: the view may be on its way
 * to it. One first drawn later (panned to) is simply there.
 */
const NEW_FOR = 1000;

/**
 * When each card that came while the canvas was open did so. Put -Infinity
 * under an id before its card is added and it does not fade (a picture that was
 * made, which arrives in its own way).
 */
export type CardArrivals = Map<string, number>;

/**
 * Notes the cards that come after the canvas was opened. One id is noted once:
 * undo and redo bring nothing new.
 */
export function useCardArrivals(
  cards: readonly { id: string }[],
): CardArrivals {
  const known = useRef<Set<string> | null>(null);
  const [born] = useState<CardArrivals>(() => new Map());
  if (!known.current) known.current = new Set(cards.map((c) => c.id));
  else
    for (const { id } of cards)
      if (!known.current.has(id)) {
        known.current.add(id);
        if (!born.has(id)) born.set(id, performance.now());
      }
  return born;
}

/** The card's own side of it: whether to fade in now, and the fade's end. */
export function useNewCard(id: string, born: CardArrivals | undefined) {
  const [isNew, setNew] = useState(
    () => performance.now() - (born?.get(id) ?? -Infinity) < NEW_FOR,
  );
  // Taken: drawn again (the view left and came back), it is simply there.
  useEffect(() => {
    born?.delete(id);
  }, [born, id]);
  return [
    isNew,
    (e: AnimationEvent) => {
      if (e.target === e.currentTarget) setNew(false);
    },
  ] as const;
}

const FirstDraw = createContext<{ readonly current: boolean } | null>(null);

/**
 * False for what a card keeps in the page but does not show (the pictures while
 * 片段 is in front). A CSS animation starts again when its element is displayed
 * again, so what comes in there is simply there when it is looked at.
 */
export const PartShown = createContext(true);

/**
 * A part of a card (its contents, an open step, a view): what it has on its
 * first commit is simply there, an Entering that mounts later is new.
 */
export function EnterScope({ children }: { children: ReactNode }) {
  const first = useRef(true);
  useEffect(() => {
    first.current = false;
  }, []);
  return <FirstDraw.Provider value={first}>{children}</FirstDraw.Provider>;
}

type Enterable = {
  className?: string;
  onAnimationEnd?: (e: AnimationEvent) => void;
};

/**
 * Gives its one element the class is-entering if it came after its scope did,
 * and takes it off when the fade is over (a hidden element would play it again).
 */
export function Entering({ children }: { children: ReactElement<Enterable> }) {
  const first = useContext(FirstDraw);
  const shown = useContext(PartShown);
  const [entering, setEntering] = useState(() => !!first && !first.current);
  // Not displayed: its fade would not run, or not end, and would play later.
  if (entering && !shown) setEntering(false);
  if (!entering || !shown) return children;
  return cloneElement(children, {
    className: `${children.props.className ?? ""} is-entering`,
    // Not the end of something inside it (a button's own ripple).
    onAnimationEnd: (e) => {
      if (e.target === e.currentTarget) setEntering(false);
    },
  });
}
