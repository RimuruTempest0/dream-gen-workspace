// The conversation: the person's messages, what the assistant says, one row for
// each thing it did, its questions, notes and errors.
import { useState, type ReactNode } from "react";
import { Button, Input } from "antd";
import {
  Check,
  CircleAlert,
  Eye,
  Info,
  LoaderCircle,
  Lock,
  Mic,
  X,
  type LucideIcon,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { AssistItem } from "./contract";
import { approvalAnswer, approved, sendsOnKey } from "./panelLogic";

type Question = Extract<AssistItem, { kind: "question" }>;
type Action = Extract<AssistItem, { kind: "action" }>;

export type ListActions = {
  /** An answer to an open question ("" skips it). */
  onAnswer: (questionID: string, text: string) => void;
  onShow: (cards: string[]) => void;
};

const STATE_ICONS: Record<Action["state"], LucideIcon> = {
  running: LoaderCircle,
  done: Check,
  failed: X,
  refused: Lock,
};

function ActionRow({
  item,
  onShow,
}: {
  item: Action;
  onShow: (cards: string[]) => void;
}) {
  const { t } = useI18n();
  const Icon = STATE_ICONS[item.state];
  // The two that need saying are said in words; the others by the glyph, with
  // the word for a screen reader.
  const said = item.state === "failed" || item.state === "refused";
  return (
    <div className={`assist-item assist-action is-${item.state}`}>
      <Icon size={14} aria-hidden="true" />
      <span className="assist-action-label">
        {item.label}
        <span className={said ? "assist-action-state" : "sr-only"}>
          {" "}
          {t(`assist.action.${item.state}`)}
        </span>
      </span>
      {item.cards?.length ? (
        <button
          type="button"
          className="assist-chip"
          aria-label={t("assist.show.label", { label: item.label })}
          onClick={() => onShow(item.cards!)}
        >
          <Eye size={13} aria-hidden="true" />
          {t("assist.show")}
        </button>
      ) : null}
    </div>
  );
}

function QuestionCard({
  item,
  onAnswer,
}: {
  item: Question;
  onAnswer: (questionID: string, text: string) => void;
}) {
  const { t } = useI18n();
  const [own, setOwn] = useState("");
  const open = item.state === "open";
  const approve = item.purpose === "approve";
  let body: ReactNode;
  if (!open) {
    const said =
      item.state === "dropped"
        ? t("assist.question.dropped")
        : approve
          ? t(
              approved(item)
                ? "assist.question.allowed"
                : "assist.question.denied",
            )
          : item.answer
            ? t("assist.question.answered", { answer: item.answer })
            : t("assist.question.skipped");
    body = <p className="assist-card-said">{said}</p>;
  } else if (approve) {
    body = (
      // What only the person presses (deleting cards, for one).
      <div className="assist-card-row">
        <Button
          type="primary"
          data-assist-person
          onClick={() => onAnswer(item.id, approvalAnswer(item, true))}
        >
          {t("assist.question.allow")}
        </Button>
        <Button
          data-assist-person
          onClick={() => onAnswer(item.id, approvalAnswer(item, false))}
        >
          {t("assist.question.deny")}
        </Button>
      </div>
    );
  } else {
    const submit = () => {
      if (own.trim()) onAnswer(item.id, own.trim());
    };
    body = (
      <>
        {item.options.length > 0 && (
          <div className="assist-card-options">
            {item.options.map((option, i) => (
              <Button key={i} onClick={() => onAnswer(item.id, option)}>
                {option}
              </Button>
            ))}
          </div>
        )}
        <div className="assist-card-own">
          <Input
            value={own}
            maxLength={2000}
            placeholder={t("assist.question.own")}
            aria-label={t("assist.question.own")}
            onChange={(e) => setOwn(e.target.value)}
            onKeyDown={(e) => {
              if (
                sendsOnKey({
                  ...e,
                  isComposing: e.nativeEvent.isComposing,
                  keyCode: e.keyCode,
                })
              ) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <Button disabled={!own.trim()} onClick={submit}>
            {t("assist.question.send")}
          </Button>
        </div>
        <button
          type="button"
          className="assist-skip"
          onClick={() => onAnswer(item.id, "")}
        >
          {t("assist.question.skip")}
        </button>
      </>
    );
  }
  return (
    <div
      className={`assist-item assist-card${open ? " is-open" : ""}`}
      data-question={item.id}
      data-purpose={item.purpose}
    >
      <p className="assist-card-head">
        {t(approve ? "assist.question.approveHead" : "assist.question.askHead")}
      </p>
      <p className="assist-card-q">{item.question}</p>
      {body}
    </div>
  );
}

export function AssistItemView({
  item,
  onAnswer,
  onShow,
}: { item: AssistItem } & ListActions) {
  const { t } = useI18n();
  switch (item.kind) {
    case "user":
      return (
        <div className="assist-item assist-user">
          <span className="sr-only">{t("assist.you")}</span>
          <p className="assist-bubble">{item.text}</p>
          {item.spoken && (
            <span className="assist-spoken">
              <Mic size={11} aria-hidden="true" />
              {t("assist.spoken")}
            </span>
          )}
        </div>
      );
    case "assistant":
      return (
        <div className="assist-item assist-words">
          <span className="sr-only">{t("assist.name")}</span>
          <p>
            {item.text}
            {item.streaming && (
              <span className="assist-caret" aria-hidden="true" />
            )}
          </p>
        </div>
      );
    case "action":
      return <ActionRow item={item} onShow={onShow} />;
    case "question":
      return <QuestionCard item={item} onAnswer={onAnswer} />;
    case "note": {
      const error = item.tone === "error";
      const Icon = error ? CircleAlert : Info;
      return (
        <div
          className={`assist-item assist-note is-${item.tone}`}
          role={error ? "alert" : undefined}
        >
          <Icon size={14} aria-hidden="true" />
          <p>{item.text}</p>
        </div>
      );
    }
  }
}
