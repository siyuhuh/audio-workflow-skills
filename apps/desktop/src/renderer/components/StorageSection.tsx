import { useEffect, useState } from "react";
import type { StorageStatus } from "../../shared/types";
import type { Translator } from "../lib/types";
import { SettingsChoices, SettingsSection } from "./SettingsSection";

/** How often the section asks again while Settings is open. */
const ASK_EVERY_MS = 5000;

/** The sizes offered for saved MVs, in megabytes. An MV is about 60 MB; 0 keeps none. */
const MV_LIMITS = [0, 300, 1024, 3072] as const;

interface StorageSectionProps {
  /** Settings is open; nothing is asked while it is closed. */
  open: boolean;
  loadStatus: () => Promise<StorageStatus>;
  /** Absent in a browser: only the app itself changes what is kept on this computer. */
  setMvCacheLimit?: (megabytes: number) => Promise<StorageStatus>;
  clearTvCache?: () => Promise<StorageStatus>;
  t: Translator;
}

/**
 * Settings → Space: what the library weighs, what the TV song server keeps besides it (saved MVs,
 * with their limit, and H.264 copies), and what is left on the disk. The two TV rows show only
 * where that server answers.
 */
export function StorageSection({
  open,
  loadStatus,
  setMvCacheLimit,
  clearTvCache,
  t
}: StorageSectionProps) {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    let live = true;
    const ask = () => {
      loadStatus()
        .then((next) => {
          if (live) setStatus(next);
        })
        .catch(() => {
          // A Studio without this route (the page is served by an older one): show nothing.
          if (live) setStatus(null);
        });
    };
    ask();
    const timer = window.setInterval(ask, ASK_EVERY_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [open, loadStatus]);

  if (!status) {
    return null;
  }

  const act = (work: () => Promise<StorageStatus>) => {
    setBusy(true);
    void work()
      .then(setStatus)
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };

  const { mvCache, copies } = status;
  const cached = (mvCache?.bytes ?? 0) + (copies?.bytes ?? 0);
  const limit = mvCache?.limitMb ?? null;
  // A limit set somewhere else (the settings file) is shown as it is, beside the usual choices.
  const limits = limit !== null && !MV_LIMITS.includes(limit as (typeof MV_LIMITS)[number]) ? [...MV_LIMITS, limit] : MV_LIMITS;

  return (
    <SettingsSection title={t("settings:storage.title")}>
      <dl className="settingsRows">
        <dt>{t("settings:storage.library")}</dt>
        <dd>{size(status.library.bytes)}</dd>

        {mvCache ? (
          <>
            <dt>{t("settings:storage.mvCache")}</dt>
            <dd>
              {limit
                ? t("settings:storage.ofLimit", { used: size(mvCache.bytes), limit: size(limit * 1024 * 1024) })
                : size(mvCache.bytes)}
              {mvCache.files > 0 ? ` · ${t("settings:storage.songs", { count: mvCache.files })}` : ""}
            </dd>
          </>
        ) : null}

        {copies ? (
          <>
            <dt>{t("settings:storage.copies")}</dt>
            <dd>
              {copies.limitMb
                ? t("settings:storage.ofLimit", { used: size(copies.bytes), limit: size(copies.limitMb * 1024 * 1024) })
                : size(copies.bytes)}
            </dd>
          </>
        ) : null}

        {status.freeBytes !== null ? (
          <>
            <dt>{t("settings:storage.free")}</dt>
            <dd>{size(status.freeBytes)}</dd>
          </>
        ) : null}
      </dl>

      {mvCache && setMvCacheLimit ? (
        <>
          <p className="settingsSubLabel">{t("settings:storage.mvLimit")}</p>
          <SettingsChoices label={t("settings:storage.mvLimit")}>
            {limits.map((megabytes) => (
              <button
                key={megabytes}
                type="button"
                className="settingsChoice"
                aria-pressed={megabytes === limit}
                disabled={busy}
                onClick={() => act(() => setMvCacheLimit(megabytes))}
              >
                {megabytes === 0 ? t("settings:storage.mvOff") : size(megabytes * 1024 * 1024)}
              </button>
            ))}
          </SettingsChoices>
        </>
      ) : null}

      {clearTvCache && (mvCache || copies) ? (
        <div className="settingsCheck">
          <div className="settingsActions">
            <button type="button" className="settingsAction" disabled={busy || cached === 0} onClick={() => act(clearTvCache)}>
              {t("settings:storage.clear", { size: size(cached) })}
            </button>
          </div>
          <p className="settingsNote">{t("settings:storage.clearNote")}</p>
        </div>
      ) : null}
    </SettingsSection>
  );
}

/** A size as people read it: 3.4 GB, 340 MB. */
function size(bytes: number): string {
  if (bytes >= 1024 ** 3) {
    const value = bytes / 1024 ** 3;
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)} GB`;
  }
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}
