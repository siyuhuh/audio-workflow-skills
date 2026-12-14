import { useEffect, useState } from "react";
import type { TvLinkStatus } from "../../shared/types";
import type { Translator } from "../lib/types";
import { SettingsSection } from "./SettingsSection";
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
    <SettingsSection
      title={t(status.installed ? "settings:tv.title" : "settings:tv.loginTitle")}
    >
      {status.installed ? (
        <dl className="settingsRows" aria-live="polite">
          <dt>{t("settings:tv.server")}</dt>
          <dd>
            <Dot on={status.server} />
            {status.server
              ? t(status.startsByItself ? "settings:tv.serverOnAuto" : "settings:tv.serverOn")
              : t("settings:tv.serverOff")}
          </dd>

          <dt>{t("settings:tv.tv")}</dt>
          <dd>
            <Dot on={status.server && status.tv} />
            {tvText}
          </dd>

          {status.remoteUrl ? (
            <>
              <dt>{t("settings:tv.phone")}</dt>
              <dd className="select-text">{status.remoteUrl}</dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {hint ? <p className="settingsNote">{hint}</p> : null}

      {canOpenAtLogin ? (
        <div className="settingsCheck">
          <Checkbox
            label={t("settings:tv.login")}
            checked={status.openAtLogin === true}
            onChange={(on) => {
              void setOpenAtLogin?.(on).then((now) => {
                setStatus((current) => (current ? { ...current, openAtLogin: now } : current));
              });
            }}
          />
          <p className="settingsNote">{t("settings:tv.loginDescription")}</p>
        </div>
      ) : null}
    </SettingsSection>
  );
}

function Dot({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className="settingsDot" data-on={on} />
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
