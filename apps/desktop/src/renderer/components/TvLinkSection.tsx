import { useEffect, useState } from "react";
import type { TvLinkStatus } from "../../shared/types";
import type { Translator } from "../lib/types";
import { cn } from "../lib/cn";
import { Checkbox } from "./ui/Checkbox";

/** How often the section asks again while Settings is open. The TV itself asks the Mac every 25 s. */
const ASK_EVERY_MS = 3000;

interface TvLinkSectionProps {
  /** Settings is open; nothing is asked while it is closed. */
  open: boolean;
  loadStatus: () => Promise<TvLinkStatus>;
  /** Absent where opening at login cannot be set (a browser, an older Studio). */
  setOpenAtLogin?: (on: boolean) => Promise<boolean | null>;
  t: Translator;
}

/**
 * Settings → TV: is the song server running on this Mac, has the TV been heard, which address the
 * phones use, and whether Studio opens at login (new songs are made by Studio, so after a restart
 * of the Mac a request for a new song fails until someone opens it).
 *
 * Shows nothing on a computer where the TV was never set up and opening at login cannot be set.
 */
export function TvLinkSection({ open, loadStatus, setOpenAtLogin, t }: TvLinkSectionProps) {
  const [status, setStatus] = useState<TvLinkStatus | null>(null);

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
  const canOpenAtLogin = status.openAtLogin !== null && !!setOpenAtLogin;
  if (!status.installed && !canOpenAtLogin) {
    return null;
  }

  const tvText = !status.server
    ? t("settings:tv.unknown")
    : status.tv
      ? t("settings:tv.tvOn")
      : status.tvSeenSecondsAgo === null
        ? t("settings:tv.tvNever")
        : t("settings:tv.tvOff", { ago: ago(status.tvSeenSecondsAgo, t) });

  const hint = !status.installed
    ? null
    : !status.server
      ? t("settings:tv.serverOffHint")
      : !status.tv
        ? t("settings:tv.tvOffHint")
        : null;

  return (
    <section className="grid gap-3 rounded-lg border border-border bg-muted p-3 shadow-2xs">
      <div>
        <h3 className="m-0 text-sm font-semibold text-foreground">
          {t(status.installed ? "settings:tv.title" : "settings:tv.loginTitle")}
        </h3>
        {status.installed ? (
          <p className="mt-1 text-sm font-medium leading-normal text-muted-foreground">
            {t("settings:tv.description")}
          </p>
        ) : null}
      </div>

      {status.installed ? (
        <dl className="m-0 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-sm" aria-live="polite">
          <dt className="font-medium text-muted-foreground">{t("settings:tv.server")}</dt>
          <dd className="m-0 flex items-baseline gap-2 font-medium text-foreground">
            <Dot on={status.server} />
            {status.server
              ? t(status.startsByItself ? "settings:tv.serverOnAuto" : "settings:tv.serverOn")
              : t("settings:tv.serverOff")}
          </dd>

          <dt className="font-medium text-muted-foreground">{t("settings:tv.tv")}</dt>
          <dd className="m-0 flex items-baseline gap-2 font-medium text-foreground">
            <Dot on={status.server && status.tv} />
            {tvText}
          </dd>

          {status.remoteUrl ? (
            <>
              <dt className="font-medium text-muted-foreground">{t("settings:tv.phone")}</dt>
              <dd className="m-0 select-text break-all font-medium text-foreground">{status.remoteUrl}</dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {hint ? <p className="m-0 text-sm font-medium leading-normal text-muted-foreground">{hint}</p> : null}

      {canOpenAtLogin ? (
        <div className="grid gap-1">
          <Checkbox
            label={t("settings:tv.login")}
            checked={status.openAtLogin === true}
            onChange={(on) => {
              void setOpenAtLogin?.(on).then((now) => {
                setStatus((current) => (current ? { ...current, openAtLogin: now } : current));
              });
            }}
          />
          <p className="m-0 text-sm font-medium leading-normal text-muted-foreground">
            {t("settings:tv.loginDescription")}
          </p>
        </div>
      ) : null}
    </section>
  );
}

function Dot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-2 shrink-0 self-center", on ? "bg-primary" : "border border-line-strong")}
    />
  );
}

function ago(seconds: number, t: Translator): string {
  if (seconds < 60) {
    return t("settings:tv.ago.seconds", { count: seconds });
  }
  if (seconds < 3600) {
    return t("settings:tv.ago.minutes", { count: Math.round(seconds / 60) });
  }
  return t("settings:tv.ago.hours", { count: Math.round(seconds / 3600) });
}
