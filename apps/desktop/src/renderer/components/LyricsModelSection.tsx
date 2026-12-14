import { useEffect, useState } from "react";
import type { LyricsModelName, LyricsModelsStatus } from "../../shared/types";
import type { Translator } from "../lib/types";
import { SettingsSection } from "./SettingsSection";

/** How often the section asks again while Settings is open, and while a download runs. */
const ASK_EVERY_MS = 5000;
const ASK_WHILE_DOWNLOADING_MS = 1000;

interface LyricsModelSectionProps {
  /** Settings is open; nothing is asked while it is closed. */
  open: boolean;
  /** All three are absent in a browser: only the app itself keeps models on this computer. */
  loadStatus?: () => Promise<LyricsModelsStatus>;
  choose?: (name: LyricsModelName) => Promise<LyricsModelsStatus>;
  cancel?: (name: LyricsModelName) => Promise<LyricsModelsStatus>;
  t: Translator;
}

/**
 * Settings → Lyrics recognition: the model new songs are recognised with (only those that run here). A model that is
 * not on this computer is downloaded when it is pressed, and chosen when it has arrived; a job
 * never fetches one by itself.
 */
export function LyricsModelSection({
  open,
  loadStatus,
  choose,
  cancel,
  t
}: LyricsModelSectionProps) {
  const [status, setStatus] = useState<LyricsModelsStatus | null>(null);
  const downloading = Boolean(status?.models.some((model) => model.downloading));

  useEffect(() => {
    if (!open || !loadStatus) {
      return;
    }
    let live = true;
    const ask = () => {
      loadStatus()
        .then((next) => {
          if (live) setStatus(next);
        })
        .catch(() => {
          if (live) setStatus(null);
        });
    };
    ask();
    const timer = window.setInterval(ask, downloading ? ASK_WHILE_DOWNLOADING_MS : ASK_EVERY_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [open, loadStatus, downloading]);

  if (!status || !choose) {
    return null;
  }

  const act = (work: () => Promise<LyricsModelsStatus>) => {
    void work()
      .then(setStatus)
      .catch(() => undefined);
  };

  return (
    <SettingsSection title={t("settings:lyricsModel.title")}>
      <div role="radiogroup" aria-label={t("settings:lyricsModel.title")} className="settingsOptions">
        {status.models.map((model) => {
          const chosen = model.name === status.chosen;
          const progress = model.downloading
            ? Math.min(99, Math.floor((model.downloading.received / Math.max(model.downloading.total, 1)) * 100))
            : null;
          const where =
            model.where === "bundled"
              ? t("settings:lyricsModel.bundled")
              : model.where === "downloaded"
                ? t("settings:lyricsModel.downloaded")
                : progress !== null
                  ? t("settings:lyricsModel.downloading", { percent: progress })
                  : t("settings:lyricsModel.download", { size: size(model.sizeMb) });
          return (
            <div key={model.name} className="settingsOptionItem">
              <div className="settingsOptionRow">
                <button
                  type="button"
                  role="radio"
                  aria-checked={chosen}
                  disabled={progress !== null}
                  className="settingsOption"
                  onClick={() => act(() => choose(model.name))}
                >
                  <span className="settingsOptionText">
                    <span className="settingsOptionTitle">
                      {t(`settings:lyricsModel.models.${model.name}.label`)}
                      <code>{model.name}</code>
                    </span>
                    <span className="settingsOptionNote">{t(`settings:lyricsModel.models.${model.name}.note`)}</span>
                  </span>
                  <span className="settingsOptionMeta">{where}</span>
                </button>
                {progress !== null && cancel ? (
                  <button type="button" className="settingsAction" onClick={() => act(() => cancel(model.name))}>
                    {t("settings:lyricsModel.cancel")}
                  </button>
                ) : null}
              </div>
              {progress !== null ? (
                <div className="settingsProgress" aria-hidden="true">
                  <span style={{ width: `${progress}%` }} />
                </div>
              ) : null}
              {model.error ? (
                <p className="settingsNote">{t("settings:lyricsModel.failed", { reason: model.error })}</p>
              ) : null}
            </div>
          );
        })}
      </div>
    </SettingsSection>
  );
}

/** A size as people read it: 1.5 GB, 461 MB. */
function size(megabytes: number): string {
  return megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : `${Math.round(megabytes)} MB`;
}
