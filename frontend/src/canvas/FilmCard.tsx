// The contents of a 成片 card (0.9.3): the settings of the film (片头标题, 转场,
// 字幕, 背景音乐), the film being made (with its progress) or the ones made
// (played, exported), and the button that asks for one. The card element itself
// is CanvasCardView's; like the other text cards this is laid out at a fixed
// design width and scaled with the card.
import { memo, useEffect, useState } from "react";
import { Button } from "antd";
import {
  CheckOutlined,
  CustomerServiceOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
  LoadingOutlined,
  PlaySquareOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { useI18n, type MessageKey } from "../i18n";
import type { CanvasFilmCard, FilmState } from "../api";
import type { Tier } from "./geometry";
import {
  NextSteps,
  Player,
  TextField,
  type CardOps,
  type Field,
} from "./TextCards";
import type { NextStep } from "./nextStep";
import { Entering } from "./Entering";
import {
  DEFAULT_MUSIC_VOLUME,
  FILM_TITLE_MAX,
  chosenFilmOf,
  clock,
  filmInProgress,
  megabytes,
} from "./script";
import { ComponentNotice } from "./ComponentNotice";
import { noDownloadWords, type ComponentStatus } from "./component";

export type FilmStats = {
  total: number;
  withClip: number;
  missing: number[];
  seconds: number;
};

export type FilmProps = {
  card: CanvasFilmCard;
  /** This card's own field being edited, if any. */
  editing: Field | null;
  /** The keyboard is on this card or it is selected: its buttons are in the Tab order. */
  active: boolean;
  /** What the script's shots have to give: how many clips, which are missing. */
  stats: FilmStats;
  /** The progress of the script's way and its main button (see nextStep.ts). */
  next?: NextStep;
  /** The state of the films written on the card, by film id. */
  states: Map<string, FilmState>;
  /** The script of this card is being split again: its shots are about to be replaced. */
  splitting: boolean;
  /**
   * The finished film shown is to be called out of date (filmOutdated, from the
   * program's answer, CanvasFilmsCurrent; false until it has been asked).
   */
  outdated: boolean;
  /** The 成片组件 on this computer (not given until the program has said). */
  component?: ComponentStatus;
  /** The picture shown until the film is played, "" for none (filmPoster). */
  poster: string;
  /** The size of picture the card needs at this zoom. */
  tier: Tier;
  ops: CardOps;
};

/** What a film is before the program has said anything about it. */
const PENDING: FilmState = {
  id: "",
  state: "queued",
  progress: 0,
  position: 0,
  shots: 0,
  captions: 0,
  fade: true,
  subtitles: true,
  cardID: "",
  createdAt: "",
};

const stageKeys: Record<string, MessageKey> = {
  probing: "canvas.film.stage.probing",
  encoding: "canvas.film.stage.encoding",
};

/** A set of buttons of which one is on (the same look as the views of a shot card). */
function Choice({
  label,
  options,
  value,
  tab,
  onPick,
}: {
  label: string;
  options: { value: string; text: string }[];
  value: string;
  tab: number;
  onPick: (value: string) => void;
}) {
  return (
    <div className="doc-views" role="group" aria-label={label} data-nodrag>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="doc-view"
          aria-pressed={o.value === value}
          tabIndex={tab}
          onClick={() => o.value !== value && onPick(o.value)}
        >
          {o.text}
        </button>
      ))}
    </div>
  );
}

/**
 * The volume of the music. The number follows the slider while it is dragged and
 * is written to the card (one undo step) when the slider is let go.
 */
function VolumeSlider({
  value,
  tab,
  label,
  onCommit,
}: {
  value: number;
  tab: number;
  label: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <span className="doc-volume" data-nodrag>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={draft}
        tabIndex={tab}
        aria-label={label}
        aria-valuetext={`${draft}%`}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={(e) => {
          // The keys of the slider are its own, never the canvas's.
          e.stopPropagation();
          commit();
        }}
        onKeyDown={(e) => e.stopPropagation()}
        onBlur={commit}
      />
      <output className="doc-count">{draft}%</output>
    </span>
  );
}

export const FilmDoc = memo(function FilmDoc({
  card,
  editing,
  active,
  stats,
  next,
  states,
  splitting,
  outdated,
  component,
  poster,
  tier,
  ops,
}: FilmProps) {
  const { t } = useI18n();
  const tab = active ? 0 : -1;
  const films = card.films ?? [];
  const makingID = filmInProgress(card, states);
  // A film just asked for is waiting for its first state.
  const making = makingID ? (states.get(makingID) ?? PENDING) : undefined;
  const chosenID = chosenFilmOf(card, states);
  const chosen = chosenID ? states.get(chosenID) : undefined;
  const doneIDs = films.filter((id) => states.get(id)?.state === "done");
  const over = films.filter((id) => {
    const s = states.get(id);
    return (
      s &&
      (s.state === "failed" || s.state === "canceled" || s.state === "gone")
    );
  });
  const fade = card.transition !== "cut";
  const subtitles = card.subtitles !== "off";
  const volume = card.musicVolume ?? DEFAULT_MUSIC_VOLUME;
  const lacking = stats.missing.length > 0;
  const pct = Math.round((making?.progress ?? 0) * 100);
  const lacksComponent = component?.present === false;
  const canMake =
    !lacksComponent && !makingID && !splitting && stats.total > 0 && !lacking;
  // Making the film is the main button when the clips are all there (the step
  // the script's own main button is for); before that it only waits. Once the
  // way is over and a film is shown, what is left is to take it away: 导出 mp4
  // is the main button, 重拼 a plain one, and the steps (all ticked) give their
  // lines to the film. A clip that goes missing brings all of that back.
  // A film that no longer matches the card is not the thing to take away: 重拼
  // is the main button again and a line says why. Only where 重拼 can follow:
  // no film in the making, clips for all the shots as they stand, and a
  // 成片组件 that is there or can be downloaded here.
  const stale =
    outdated &&
    chosen?.state === "done" &&
    !(lacksComponent && !component?.offer) &&
    !makingID &&
    !splitting &&
    stats.total > 0 &&
    !lacking;
  const made = chosen?.state === "done" && next?.current === null && !stale;
  const main = next?.main;
  const isMain =
    stale ||
    (!made && (!next || (main?.kind === "action" && main.action === "film")));
  const number = (id: string) => films.indexOf(id) + 1;
  return (
    <div className="doc doc-film">
      <header className="doc-head">
        <span className="doc-kind">
          <PlaySquareOutlined aria-hidden="true" />
          {t("canvas.film.title")}
        </span>
        <span className="doc-count">
          {t("canvas.film.shots", {
            done: stats.withClip,
            total: stats.total,
          })}
          {stats.withClip > 0 &&
            ` · ${t("canvas.film.length", { time: clock(stats.seconds) })}`}
        </span>
      </header>
      {component && lacksComponent && (
        <Entering>
          <ComponentNotice
            status={component}
            words={t(
              component.offer
                ? "component.missing"
                : noDownloadWords(component.from).film,
            )}
            tab={tab}
            // A made film can be exported without it: one solid button.
            quiet={made}
            onDownload={ops.componentDownload}
            onCancel={ops.componentCancel}
            after={() =>
              document.querySelector<HTMLElement>(
                `[data-card="${CSS.escape(card.id)}"] [data-film-make]`,
              )
            }
          />
        </Entering>
      )}
      {splitting ? (
        <Entering>
          <p className="doc-stale" role="status">
            <WarningOutlined aria-hidden="true" />
            {t("canvas.shot.splitting")}
          </p>
        </Entering>
      ) : stats.total === 0 ? (
        <Entering>
          <p className="doc-stale">
            <WarningOutlined aria-hidden="true" />
            {t("canvas.film.noShots")}
          </p>
        </Entering>
      ) : (
        lacking && (
          <Entering>
            <p className="doc-stale">
              <WarningOutlined aria-hidden="true" />
              {t("canvas.film.missing", { shots: stats.missing.join(", ") })}
            </p>
          </Entering>
        )
      )}
      <TextField
        id={card.id}
        field="title"
        label={t("canvas.film.titleLabel")}
        editLabel={t("canvas.film.titleEdit")}
        value={card.title ?? ""}
        max={FILM_TITLE_MAX}
        editing={editing === "title"}
        placeholder={t("canvas.film.titleEmpty")}
        active={active}
        ops={ops}
        lines={1}
        single
      />
      <section
        className="doc-film-settings"
        aria-label={t("canvas.film.settings")}
      >
        <div className="doc-film-row">
          <span className="doc-label">{t("canvas.film.transition")}</span>
          <Choice
            label={t("canvas.film.transition")}
            value={fade ? "fade" : "cut"}
            tab={tab}
            options={[
              { value: "fade", text: t("canvas.film.fade") },
              { value: "cut", text: t("canvas.film.cut") },
            ]}
            onPick={(v) =>
              ops.filmSet(card.id, { transition: v as "fade" | "cut" })
            }
          />
        </div>
        <div className="doc-film-row">
          <span className="doc-label">{t("canvas.film.subtitles")}</span>
          <Choice
            label={t("canvas.film.subtitles")}
            value={subtitles ? "on" : "off"}
            tab={tab}
            options={[
              { value: "on", text: t("canvas.film.on") },
              { value: "off", text: t("canvas.film.off") },
            ]}
            onPick={(v) =>
              ops.filmSet(card.id, { subtitles: v as "on" | "off" })
            }
          />
        </div>
        <div className="doc-film-row">
          <span className="doc-label">{t("canvas.film.music")}</span>
          <span className="doc-film-music" data-nodrag>
            {card.musicID ? (
              <>
                <span className="doc-music-name" title={card.musicName}>
                  <CustomerServiceOutlined aria-hidden="true" />
                  <span>{card.musicName}</span>
                </span>
                <Button
                  size="small"
                  tabIndex={tab}
                  // It opens a file of the computer: the person's.
                  data-assist-person
                  onClick={() => ops.filmMusic(card.id)}
                >
                  {t("canvas.film.musicChange")}
                </Button>
                <Button
                  size="small"
                  type="text"
                  tabIndex={tab}
                  onClick={() =>
                    ops.filmSet(card.id, {
                      musicID: undefined,
                      musicName: undefined,
                    })
                  }
                >
                  {t("canvas.film.musicRemove")}
                </Button>
              </>
            ) : (
              <Button
                size="small"
                icon={<CustomerServiceOutlined aria-hidden="true" />}
                tabIndex={tab}
                data-assist-person
                onClick={() => ops.filmMusic(card.id)}
              >
                {t("canvas.film.musicPick")}
              </Button>
            )}
          </span>
        </div>
        {card.musicID && (
          <div className="doc-film-row">
            <span className="doc-label">{t("canvas.film.volume")}</span>
            <VolumeSlider
              value={volume}
              tab={tab}
              label={t("canvas.film.volumeLabel")}
              onCommit={(v) => ops.filmSet(card.id, { musicVolume: v })}
            />
          </div>
        )}
      </section>
      <section className="doc-film-result" data-nodrag>
        {making && (
          <Entering>
            <div
              className="doc-film-making"
              role="group"
              aria-label={t("canvas.film.progress")}
            >
              {making.state === "queued" ? (
                <span className="doc-busy">
                  <LoadingOutlined aria-hidden="true" />
                  {making.position > 0
                    ? t("canvas.film.queued", { count: making.position })
                    : t("canvas.film.starting")}
                </span>
              ) : (
                <>
                  <div
                    className="doc-progress"
                    role="progressbar"
                    aria-label={t("canvas.film.progress")}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct}
                  >
                    <span style={{ transform: `scaleX(${pct / 100})` }} />
                  </div>
                  <span className="doc-busy">
                    <LoadingOutlined aria-hidden="true" />
                    {t(
                      stageKeys[making.stage || "encoding"] ??
                        "canvas.film.stage.encoding",
                    )}
                    {` · ${pct}%`}
                  </span>
                </>
              )}
              <Button
                size="small"
                tabIndex={tab}
                onClick={() => ops.filmCancel(makingID)}
              >
                {t("canvas.film.cancel")}
              </Button>
            </div>
          </Entering>
        )}
        {chosen && chosenID && chosen.state === "done" ? (
          <>
            <Entering>
              <div className="doc-film-frame">
                <Player
                  src={`/media/film/${encodeURIComponent(chosenID)}`}
                  play={t("canvas.film.play", { n: number(chosenID) })}
                  label={t("canvas.film.player", { n: number(chosenID) })}
                  tab={tab}
                  className="doc-film-video"
                  buttonClass="doc-film-play"
                  poster={poster}
                  tier={tier === "thumb" ? "thumb" : "preview"}
                />
              </div>
            </Entering>
            <Entering>
              <div className="doc-film-meta">
                {doneIDs.length > 1 && (
                  <div
                    className="doc-clip-chips"
                    role="group"
                    aria-label={t("canvas.film.title")}
                  >
                    {doneIDs.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={`doc-clip-chip${id === chosenID ? " is-chosen" : ""}`}
                        aria-pressed={id === chosenID}
                        aria-label={
                          t("canvas.film.chip", { n: number(id) }) +
                          (id === chosenID
                            ? `, ${t("canvas.shot.chosen")}`
                            : "")
                        }
                        title={t("canvas.film.chip", { n: number(id) })}
                        tabIndex={tab}
                        onClick={() => ops.filmChoose(card.id, id)}
                      >
                        {id === chosenID && (
                          <CheckOutlined aria-hidden="true" />
                        )}
                        {number(id)}
                      </button>
                    ))}
                  </div>
                )}
                <span className="doc-count">
                  {clock(chosen.seconds ?? 0)}
                  {chosen.bytes ? ` · ${megabytes(chosen.bytes)}` : ""}
                  {chosen.width && chosen.height
                    ? ` · ${chosen.width}×${chosen.height}`
                    : ""}
                </span>
              </div>
            </Entering>
            {stale && (
              <Entering>
                <p className="doc-film-stale" role="status">
                  {t("canvas.film.stale")}
                </p>
              </Entering>
            )}
            <Entering>
              <div className="doc-actions doc-film-export">
                <Button
                  size="small"
                  // Not while another is being made: that one is the wait.
                  type={made && !makingID ? "primary" : "default"}
                  icon={<DownloadOutlined aria-hidden="true" />}
                  tabIndex={tab}
                  // Files of this computer are the person's.
                  data-assist-person
                  onClick={() => ops.filmExport(chosenID, "mp4")}
                >
                  {t("canvas.film.exportMp4")}
                </Button>
                <Button
                  size="small"
                  icon={<DownloadOutlined aria-hidden="true" />}
                  tabIndex={tab}
                  data-assist-person
                  onClick={() => ops.filmExport(chosenID, "srt")}
                >
                  {t("canvas.film.exportSrt")}
                </Button>
                <Button
                  size="small"
                  type="text"
                  icon={<FolderOpenOutlined aria-hidden="true" />}
                  tabIndex={tab}
                  data-assist-person
                  onClick={() => ops.filmReveal(chosenID)}
                >
                  {t("canvas.film.reveal")}
                </Button>
              </div>
            </Entering>
          </>
        ) : (
          !making && (
            <div className="doc-film-empty">
              <PlaySquareOutlined aria-hidden="true" />
              <span>{t("canvas.film.none")}</span>
            </div>
          )
        )}
        {over.map((id) => {
          const s = states.get(id)!;
          const text =
            s.state === "gone"
              ? t("canvas.film.gone")
              : s.state === "canceled"
                ? t("canvas.film.canceled")
                : t("canvas.film.failed", { reason: s.error ?? "" });
          return (
            <Entering key={id}>
              <div
                className="doc-clip-note is-failed"
                role="group"
                aria-label={text}
              >
                <span className="doc-reason" title={text}>
                  <WarningOutlined aria-hidden="true" /> {text}
                </span>
                <span className="doc-clip-note-actions">
                  <Button
                    size="small"
                    type="text"
                    tabIndex={tab}
                    data-assist-person
                    onClick={() => ops.filmDismiss(card.id, id)}
                  >
                    {t("canvas.clip.dismiss")}
                  </Button>
                </span>
              </div>
            </Entering>
          );
        })}
      </section>
      <footer className="doc-foot doc-next">
        {next && next.current !== null && <NextSteps next={next} />}
        <div className="doc-status" />
        <div className="doc-actions">
          <Button
            size="small"
            type={isMain ? "primary" : "default"}
            data-next-main={isMain && next ? "film" : undefined}
            data-film-make
            icon={<PlaySquareOutlined aria-hidden="true" />}
            disabled={!canMake}
            tabIndex={tab}
            onClick={() => ops.filmStart(card.id)}
          >
            {t(
              doneIDs.length > 0 || over.length > 0
                ? "canvas.film.remake"
                : "canvas.film.make",
            )}
          </Button>
        </div>
      </footer>
    </div>
  );
});
