// What the panel shows before there is a conversation: that it cannot be used and
// why, what is sent where (until the person agrees), and the welcome with three
// ideas to start from.
import { Link } from "react-router-dom";
import { Button } from "antd";
import { BookOpen, Film, Images, Unplug } from "lucide-react";
import { useI18n, type MessageKey } from "../i18n";

export function AssistUnavailable({ reason }: { reason: string }) {
  const { t } = useI18n();
  return (
    <div className="assist-intro assist-unavailable">
      <Unplug size={28} aria-hidden="true" />
      <h3>{t("assist.unavailable.title")}</h3>
      <p>{reason}</p>
      <Link className="assist-link" to="/settings">
        {t("assist.unavailable.link")}
      </Link>
    </div>
  );
}

const TERMS: [MessageKey, MessageKey][] = [
  ["assist.disclosure.sendTitle", "assist.disclosure.send"],
  ["assist.disclosure.costTitle", "assist.disclosure.cost"],
  ["assist.disclosure.moneyTitle", "assist.disclosure.money"],
  ["assist.disclosure.saveTitle", "assist.disclosure.save"],
];

export function AssistDisclosure({
  line,
  saving,
  onStart,
}: {
  /** The language model service the words go to, by name. */
  line: string;
  saving: boolean;
  onStart: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="assist-intro assist-disclosure">
      <h3>{t("assist.disclosure.title")}</h3>
      <dl>
        {TERMS.map(([title, text]) => (
          <div key={title}>
            <dt>{t(title)}</dt>
            <dd>{t(text, { line })}</dd>
          </div>
        ))}
      </dl>
      {/* Agreeing is the person's: never a control the assistant presses. */}
      <Button
        type="primary"
        block
        loading={saving}
        data-assist-person
        data-assist-start
        onClick={onStart}
      >
        {t("assist.disclosure.start")}
      </Button>
    </div>
  );
}

const IDEAS = [
  {
    id: "video",
    icon: Film,
    title: "assist.suggest.video.title",
    desc: "assist.suggest.video.desc",
    prompt: "assist.suggest.video.prompt",
  },
  {
    id: "story",
    icon: BookOpen,
    title: "assist.suggest.story.title",
    desc: "assist.suggest.story.desc",
    prompt: "assist.suggest.story.prompt",
  },
  {
    id: "pictures",
    icon: Images,
    title: "assist.suggest.pictures.title",
    desc: "assist.suggest.pictures.desc",
    prompt: "assist.suggest.pictures.prompt",
  },
] as const;

export function AssistWelcome({
  onPick,
}: {
  /** A card puts its words in the composer; nothing is sent. */
  onPick: (prompt: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="assist-intro assist-welcome">
      <p className="assist-hello">{t("assist.welcome.hello")}</p>
      <h3 className="assist-welcome-title">{t("assist.welcome.title")}</h3>
      <ul className="assist-ideas">
        {IDEAS.map(({ id, icon: Icon, title, desc, prompt }) => (
          <li key={id}>
            <button
              type="button"
              className="assist-idea"
              data-assist-idea={id}
              onClick={() => onPick(t(prompt))}
            >
              <Icon size={18} aria-hidden="true" />
              <strong>{t(title)}</strong>
              <span>{t(desc)}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="assist-hint">{t("assist.welcome.hint")}</p>
    </div>
  );
}
