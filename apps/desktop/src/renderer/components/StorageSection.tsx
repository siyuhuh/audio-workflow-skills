import { useEffect, useState } from "react";
import type { StorageStatus } from "../../shared/types";
import type { Translator } from "../lib/types";
import { cn } from "../lib/cn";
import { Button } from "./ui/Button";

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
  choiceClasses: string;
  choiceSelectedClasses: string;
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
  choiceClasses,
  choiceSelectedClasses,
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
    <section className="grid gap-3 rounded-lg border border-border bg-muted p-3 shadow-2xs">
      <div>
        <h3 className="m-0 text-sm font-semibold text-foreground">{t("settings:storage.title")}</h3>
        <p className="mt-1 text-sm font-medium leading-normal text-muted-foreground">
          {t("settings:storage.description")}
        </p>
      </div>

      <dl className="m-0 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-sm">
        <dt className="font-medium text-muted-foreground">{t("settings:storage.library")}</dt>
        <dd className="m-0 font-medium text-foreground">{size(status.library.bytes)}</dd>

        {mvCache ? (
          <>
            <dt className="font-medium text-muted-foreground">{t("settings:storage.mvCache")}</dt>
            <dd className="m-0 font-medium text-foreground">
              {limit
                ? t("settings:storage.ofLimit", { used: size(mvCache.bytes), limit: size(limit * 1024 * 1024) })
                : size(mvCache.bytes)}
              {mvCache.files > 0 ? ` · ${t("settings:storage.songs", { count: mvCache.files })}` : ""}
            </dd>
          </>
        ) : null}

        {copies ? (
          <>
            <dt className="font-medium text-muted-foreground">{t("settings:storage.copies")}</dt>
            <dd className="m-0 font-medium text-foreground">
              {copies.limitMb
                ? t("settings:storage.ofLimit", { used: size(copies.bytes), limit: size(copies.limitMb * 1024 * 1024) })
                : size(copies.bytes)}
            </dd>
          </>
        ) : null}

        {status.freeBytes !== null ? (
          <>
            <dt className="font-medium text-muted-foreground">{t("settings:storage.free")}</dt>
            <dd className="m-0 font-medium text-foreground">{size(status.freeBytes)}</dd>
          </>
        ) : null}
      </dl>

      {mvCache && setMvCacheLimit ? (
        <div className="grid gap-2">
          <p className="m-0 text-sm font-medium leading-normal text-muted-foreground">
            {t("settings:storage.mvLimit")}
          </p>
          <div
            role="group"
            aria-label={t("settings:storage.mvLimit")}
            className="grid gap-2"
            style={{ gridTemplateColumns: `repeat(${limits.length}, minmax(0, 1fr))` }}
          >
            {limits.map((megabytes) => (
              <button
                key={megabytes}
                type="button"
                aria-pressed={megabytes === limit}
                disabled={busy}
                className={cn(choiceClasses, megabytes === limit && choiceSelectedClasses)}
                onClick={() => act(() => setMvCacheLimit(megabytes))}
              >
                {megabytes === 0 ? t("settings:storage.mvOff") : size(megabytes * 1024 * 1024)}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {clearTvCache && (mvCache || copies) ? (
        <div className="flex items-center gap-3">
          <Button disabled={busy || cached === 0} onClick={() => act(clearTvCache)}>
            {t("settings:storage.clear", { size: size(cached) })}
          </Button>
          <span className="text-sm font-medium leading-normal text-muted-foreground">
            {t("settings:storage.clearNote")}
          </span>
        </div>
      ) : null}
    </section>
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
