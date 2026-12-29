// The words a request sends, as the cost confirmation shows them (0.9.22): at
// most three lines, and all of them after a press. They are only drawn.
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "antd";

export function ConfirmWords({
  words,
  title,
  more,
  less,
}: {
  words: string;
  title: string;
  /** The button that unfolds the block, and the one that folds it again. */
  more: string;
  less: string;
}) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const block = useRef<HTMLDivElement>(null);
  const id = useId();
  // Whether three lines leave anything out: asked while folded, as soon as the
  // block has a size and whenever that changes.
  useEffect(() => {
    const el = block.current;
    if (!el || open) return;
    const sizes = new ResizeObserver(() => {
      if (el.clientHeight) setCut(el.scrollHeight > el.clientHeight + 1);
    });
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [words, open]);
  return (
    <div className="gen-confirm-words">
      <div className="gen-confirm-words-title" id={`${id}-title`}>
        {title}
      </div>
      <div
        ref={block}
        id={id}
        className={"gen-confirm-words-text" + (open ? " is-open" : "")}
        role="group"
        aria-labelledby={`${id}-title`}
        // Unfolded it may scroll: the keyboard must reach it.
        tabIndex={open ? 0 : undefined}
      >
        {words}
      </div>
      {cut && (
        <Button
          type="link"
          size="small"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? less : more}
        </Button>
      )}
    </div>
  );
}
