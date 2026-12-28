// 历史对话: the head's button and its window in the panel, with the canvas's kept
// conversations. One is opened by its row; deleting one takes two presses inside
// the row.
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { App as AntApp, Button, Popover, Tooltip } from "antd";
import { History, LoaderCircle, Trash2 } from "lucide-react";
import { errorText } from "../api";
import { formatTime, useI18n } from "../i18n";
import { pressedOnce } from "./AssistComposer";
import type { ChatKeeper, ChatSummary } from "./chats";

export type AssistHistoryMenuProps = {
  /** Null until the conversation is there. */
  chats: ChatKeeper | null;
  disabled: boolean;
  /** Shows a kept conversation in the panel. */
  onOpen: (id: string) => Promise<void>;
  /** It is there, and the window has closed: on to the box to type in. */
  onOpened: () => void;
};

/** The room left between the window and the panel's right edge. */
const EDGE = 8;
/** A press on a row this soon after one was deleted was the second of a double
 * click: the next row has moved up under it. */
const MOVED_UP_MS = 400;

function useCurrentChat(chats: ChatKeeper | null) {
  const subscribe = useCallback(
    (changed: () => void) =>
      chats ? chats.subscribe(changed) : () => undefined,
    [chats],
  );
  return useSyncExternalStore(subscribe, () => chats?.current() ?? "");
}

export function AssistHistoryMenu({
  chats,
  disabled,
  onOpen,
  onOpened,
}: AssistHistoryMenuProps) {
  const { t } = useI18n();
  const { notification } = AntApp.useApp();
  const current = useCurrentChat(chats);
  const [shown, setShown] = useState(false);
  // How far right of the button's edge the window reaches: it is wider than the
  // room left of the button, and lies along the panel's edge instead.
  const [shift, setShift] = useState(0);
  /** Null while it is read for the first time. */
  const [list, setList] = useState<ChatSummary[] | null>(null);
  const [failed, setFailed] = useState("");
  /** The row that asks whether to delete. */
  const [asking, setAsking] = useState("");
  const [opening, setOpening] = useState("");
  const [removing, setRemoving] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const shownNow = useRef(shown);
  shownNow.current = shown;
  // The newest reading of the list counts.
  const reading = useRef(0);
  // The newest open counts, until the window is closed on it.
  const taking = useRef(0);
  // Where the keyboard goes once what it was on has been drawn anew.
  const next = useRef("");
  // When a row last left the list.
  const removedAt = useRef(-Infinity);

  const read = () => {
    const mine = ++reading.current;
    setFailed("");
    chats?.list().then(
      (kept) => {
        if (mine === reading.current) setList(kept);
      },
      (error) => {
        if (mine !== reading.current) return;
        setList(null);
        setFailed(errorText(error));
      },
    );
  };
  const change = (open: boolean) => {
    if (open) {
      const at = button.current!.getBoundingClientRect();
      const panel = button.current!.closest(".assist-panel");
      if (panel)
        setShift(panel.getBoundingClientRect().right - EDGE - at.right);
      read();
    } else {
      setAsking("");
      // One that is still being read is let go: the person has gone on, and it
      // must not take the panel's place under what they do next.
      taking.current++;
      chats?.cancelOpen();
      setOpening("");
    }
    setShown(open);
  };
  const close = () => {
    change(false);
    button.current?.focus();
  };

  const controls = () =>
    Array.from(
      box.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ??
        [],
    );
  const focusFirst = () =>
    (controls()[0] ?? box.current)?.focus({ preventScroll: true });
  // The list (or why there is none) arrived while the keyboard waited on the
  // window itself, or what it was on has been drawn away (重试, a row that is
  // gone): left on the page, Delete would reach the canvas's cards.
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (shown && box.current && (at === box.current || at === document.body))
      focusFirst();
  }, [list, failed]);
  useLayoutEffect(() => {
    if (!next.current) return;
    const to = box.current?.querySelector<HTMLElement>(next.current);
    next.current = "";
    (to ?? box.current)?.focus({ preventScroll: true });
  });

  const row = (id: string) => `[data-chat="${id}"]`;
  /** The row's question is taken back; a keyboard that was on its two buttons
   * stays in the row. */
  const takeBack = (id: string) => {
    const end = box.current?.querySelector(`${row(id)} .assist-chat-ask`);
    if (end?.contains(document.activeElement))
      next.current = `${row(id)} .assist-chat-delete`;
    setAsking("");
  };
  const remove = (id: string) => {
    const at = list?.findIndex((chat) => chat.id === id) ?? -1;
    const near = list?.[at + 1] ?? list?.[at - 1];
    setRemoving(id);
    chats!.remove(id).then(
      () => {
        setRemoving("");
        setAsking("");
        // The keyboard goes on to the row that takes its place.
        if (box.current?.contains(document.activeElement))
          next.current = near ? `${row(near.id)} .assist-chat-open` : ".none";
        removedAt.current = performance.now();
        setList((kept) => kept?.filter((chat) => chat.id !== id) ?? null);
      },
      (error) => {
        setRemoving("");
        takeBack(id);
        notification.error({
          message: t("assist.history.deleteFailed"),
          description: errorText(error),
        });
      },
    );
  };
  const take = (id: string) => {
    if (opening || id === current) return;
    if (performance.now() - removedAt.current < MOVED_UP_MS) return;
    setOpening(id);
    setAsking("");
    const mine = ++taking.current;
    onOpen(id).then(
      () => {
        // (Closed meanwhile: nothing was opened.)
        if (mine !== taking.current) return;
        change(false);
        onOpened();
      },
      (error) => {
        if (mine === taking.current) setOpening("");
        notification.error({
          message: t("assist.history.openFailed"),
          description: errorText(error),
        });
        // It may be gone: ask again what there is.
        if (shownNow.current) read();
      },
    );
  };

  const item = (chat: ChatSummary) => {
    const here = chat.id === current;
    const busy = opening === chat.id;
    return (
      <li
        key={chat.id}
        className={"assist-chat" + (here ? " is-current" : "")}
        data-chat={chat.id}
        aria-busy={busy || undefined}
        onMouseLeave={() => {
          if (asking === chat.id && !removing) takeBack(chat.id);
        }}
        onBlur={(e) => {
          if (
            asking === chat.id &&
            e.relatedTarget &&
            !e.currentTarget.contains(e.relatedTarget as Node)
          )
            setAsking("");
        }}
      >
        <button
          type="button"
          className="assist-chat-open"
          aria-current={here ? "true" : undefined}
          aria-disabled={here || opening ? true : undefined}
          // An Enter held on 删除 comes here when the row has gone.
          onKeyDown={pressedOnce}
          onClick={() => take(chat.id)}
        >
          {/* The mark stands by the title: under it there is no room for it
              beside the time and the count in every language. */}
          <span className="assist-chat-name">
            <span className="assist-chat-title">{chat.title}</span>
            {here && (
              <span className="assist-chat-here">
                {t("assist.history.current")}
              </span>
            )}
          </span>
          <span className="assist-chat-meta">
            {busy ? (
              <>
                <LoaderCircle size={12} aria-hidden="true" />
                {t("assist.history.opening")}
              </>
            ) : (
              <>
                <span>{formatTime(chat.updatedAt)}</span>
                {/* 删除 and 取消 take the room the count had. */}
                {asking !== chat.id && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t(
                        chat.count === 1
                          ? "assist.history.countOne"
                          : "assist.history.count",
                        { n: chat.count },
                      )}
                    </span>
                  </>
                )}
              </>
            )}
          </span>
        </button>
        {asking === chat.id ? (
          <span className="assist-chat-ask">
            <button
              type="button"
              className="assist-chip assist-chat-yes"
              aria-disabled={removing ? true : undefined}
              onClick={() => {
                if (!removing) remove(chat.id);
              }}
            >
              {t("assist.history.deleteYes")}
            </button>
            {/* Where the bin was, so that a second press there deletes
                nothing; the keyboard starts on it too. */}
            <button
              type="button"
              className="assist-chip"
              autoFocus
              onClick={() => takeBack(chat.id)}
            >
              {t("assist.history.cancel")}
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="assist-icon assist-chat-delete"
            aria-label={t("assist.history.delete", { title: chat.title })}
            onClick={() => setAsking(chat.id)}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        )}
      </li>
    );
  };

  const content = (
    <div
      ref={box}
      className="assist-history"
      role="dialog"
      aria-label={t("assist.history")}
      data-assist-ui
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          if (asking) takeBack(asking);
          else close();
          return;
        }
        if (e.key !== "Tab") return;
        // The window lies at the end of the panel: Tab past either end comes
        // back to the button that opened it.
        const all = controls();
        const edge = e.shiftKey ? all[0] : all[all.length - 1];
        if (
          !all.length ||
          e.target === edge ||
          (e.shiftKey && e.target === box.current)
        ) {
          e.preventDefault();
          close();
        }
      }}
    >
      <div className="assist-history-body">
        {failed ? (
          <div className="assist-history-say" role="alert">
            <p>{t("assist.history.listFailed")}</p>
            <p>{failed}</p>
            <Button size="small" onClick={read}>
              {t("assist.retry")}
            </Button>
          </div>
        ) : !list ? (
          <p className="assist-history-say is-loading">{t("assist.loading")}</p>
        ) : !list.length ? (
          <p className="assist-history-say">{t("assist.history.empty")}</p>
        ) : (
          <ul className="assist-history-list">{list.map(item)}</ul>
        )}
      </div>
      <p className="assist-history-foot">{t("assist.history.foot")}</p>
    </div>
  );

  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      align={{ offset: [shift, 4] }}
      arrow={false}
      rootClassName="assist-pop"
      title={t("assist.history")}
      content={content}
      open={shown}
      onOpenChange={change}
      afterOpenChange={(now) => {
        // (Not away from a row that was pressed while the window grew.)
        if (now && !box.current?.contains(document.activeElement)) focusFirst();
      }}
    >
      <Tooltip title={shown ? "" : t("assist.history")}>
        <button
          ref={button}
          type="button"
          className="assist-icon assist-history-button"
          aria-label={t("assist.history")}
          aria-haspopup="dialog"
          aria-expanded={shown}
          disabled={disabled || !chats}
          onKeyDown={(e) => {
            if (shown && e.key === "Escape") close();
          }}
        >
          <History size={16} aria-hidden="true" />
        </button>
      </Tooltip>
    </Popover>
  );
}
