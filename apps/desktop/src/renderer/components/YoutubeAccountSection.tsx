import { useEffect, useState } from "react";
import type { BrowserProfiles, SignInStatus, YoutubeSignInStatus } from "../../shared/types";
import type { Translator } from "../lib/types";
import { BrowserProfileChoices, pickedProfile, profileKey } from "./BrowserProfileChoices";
import { SettingsSection } from "./SettingsSection";

interface YoutubeAccountSectionProps {
  /** Which site's account: the texts are `settings:<site>Account.*`. */
  site?: "youtube" | "bilibili";
  /** Settings is open; nothing is asked while it is closed. */
  open: boolean;
  /** All of these are absent in a browser: only the app itself can sign in. */
  loadStatus?: () => Promise<SignInStatus>;
  signIn?: () => Promise<SignInStatus>;
  signOut?: () => Promise<SignInStatus>;
  /** Stops a sign-in under way (YouTube's separate one, which runs in the person's own browser). */
  cancel?: () => Promise<SignInStatus>;
  /** The person's own browser profiles, and signing the site in with one of them. */
  profiles?: () => Promise<BrowserProfiles>;
  useProfile?: (browser: string, dir: string) => Promise<SignInStatus>;
  signInInProfile?: () => Promise<SignInStatus>;
  stopProfileSignIn?: () => Promise<SignInStatus>;
  /** Reads the profile again after Studio could not read its sign-in (`unreadable`). */
  readAgain?: () => Promise<SignInStatus>;
  openFullDiskAccess?: () => Promise<void>;
  t: Translator;
}

/**
 * Settings → YouTube account (or Bilibili account): whether the site's downloads go out signed in.
 * The first way is a profile of the person's own browser (Chrome, Edge, Brave), whose sign-in Studio
 * reads before each download; when that profile is not signed in to the site, the site's sign-in
 * opens in it. The other way is the separate sign-in: YouTube's in a window of the person's own
 * browser on a profile of Studio's (Google refuses windows inside an app; `browser` in the status
 * names it, `null` when there is none), Bilibili's in a window of Studio's own. The first-run setup
 * offers the same, and a song that failed because YouTube asked for an account offers to sign in.
 */
export function YoutubeAccountSection({
  site = "youtube",
  open,
  loadStatus,
  signIn,
  signOut,
  cancel,
  profiles: loadProfiles,
  useProfile,
  signInInProfile,
  stopProfileSignIn,
  readAgain,
  openFullDiskAccess,
  t
}: YoutubeAccountSectionProps) {
  const keys = `settings:${site}Account`;
  const siteName = site === "youtube" ? "YouTube" : t("setup:steps.bilibili");
  const [status, setStatus] = useState<YoutubeSignInStatus | null>(null);
  // The profile list, shown when asked for ("Use my browser's account", "Choose another profile").
  const [choosing, setChoosing] = useState(false);
  const [profiles, setProfiles] = useState<BrowserProfiles | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !loadStatus) {
      return;
    }
    let live = true;
    setChoosing(false);
    loadStatus()
      .then((next) => {
        if (live) setStatus(next);
      })
      .catch(() => {
        if (live) setStatus(null);
      });
    return () => {
      live = false;
    };
  }, [open, loadStatus]);

  useEffect(() => {
    if (!open || !choosing || !loadProfiles) {
      return;
    }
    let live = true;
    setProfiles(null);
    loadProfiles()
      .then((next) => {
        if (live) setProfiles(next);
      })
      .catch(() => {
        if (live) setProfiles({ profiles: [], denied: false, browsers: [] });
      });
    return () => {
      live = false;
    };
  }, [open, choosing, loadProfiles]);

  if (!status || !signIn || !signOut) {
    return null;
  }

  const act = (work: () => Promise<SignInStatus>, waiting = false) => {
    setStatus((current) => (current && waiting ? { ...current, signingIn: true } : current));
    void work()
      .then(setStatus)
      .catch(() => undefined);
  };
  const lookAgain = () => {
    if (loadStatus) act(loadStatus);
    if (choosing && loadProfiles) {
      setProfiles(null);
      void loadProfiles()
        .then(setProfiles)
        .catch(() => setProfiles({ profiles: [], denied: false, browsers: [] }));
    }
  };
  const separate = () => {
    setChoosing(false);
    setStatus((current) => (current ? { ...current, signingIn: true, profile: null } : current));
    void signIn()
      .then(setStatus)
      .catch(() => undefined);
  };

  const profile = status.profile ?? null;
  const words = profile ? { browser: profile.browserName, name: profile.name, site: siteName } : null;
  // Only YouTube's status names a browser for the separate sign-in; `null` there means none.
  const noBrowser = site === "youtube" && status.browser === null && !status.signedIn && !status.signingIn;
  const canUseProfiles = Boolean(loadProfiles && useProfile);

  let state: string;
  let main: { label: string; onPress: () => void; disabled?: boolean } | null = null;
  const more: Array<{ label: string; onPress: () => void }> = [];
  let note: string | null = null;

  if (profile && words) {
    if (profile.state === "signed-in") {
      state = t("settings:browserProfile.signedIn", words) + (status.account ? ` · ${status.account}` : "");
      main = { label: t("settings:browserProfile.stop"), onPress: () => act(signOut) };
    } else if (profile.state === "signed-out" && status.signingIn) {
      state = t("settings:browserProfile.waiting", words);
      main = stopProfileSignIn ? { label: t("settings:browserProfile.stopWaiting"), onPress: () => act(stopProfileSignIn) } : null;
      if (signInInProfile) more.push({ label: t("settings:browserProfile.reopen"), onPress: () => void signInInProfile().then(setStatus).catch(() => undefined) });
    } else if (profile.state === "signed-out") {
      state = t("settings:browserProfile.notSignedIn", words);
      main = signInInProfile ? { label: t("settings:browserProfile.signIn", words), onPress: () => act(signInInProfile, true) } : null;
    } else if (profile.state === "unreadable") {
      state = t("settings:browserProfile.unreadableShort", words);
      note = t("settings:browserProfile.unreadable", words);
      main = readAgain ? { label: t("settings:browserProfile.readAgain"), onPress: () => act(readAgain) } : null;
    } else if (profile.state === "denied") {
      state = t("settings:browserProfile.deniedShort", words);
      note = t("settings:browserProfile.denied", words);
      main = openFullDiskAccess ? { label: t("settings:browserProfile.openSettings"), onPress: () => void openFullDiskAccess() } : null;
      more.push({ label: t("settings:browserProfile.recheck"), onPress: lookAgain });
    } else {
      state = t("settings:browserProfile.gone");
    }
    if (!choosing) more.push({ label: t("settings:browserProfile.change"), onPress: () => setChoosing(true) });
    if (profile.state !== "signed-in") more.push({ label: t("settings:browserProfile.stop"), onPress: () => act(signOut) });
  } else if (status.signingIn) {
    state = t(`${keys}.signingIn`, { browser: status.browser ?? "Chrome" });
    main = cancel ? { label: t(`${keys}.cancel`), onPress: () => act(cancel) } : null;
  } else if (status.signedIn) {
    state = status.account ? t(`${keys}.signedInAs`, { name: status.account }) : t(`${keys}.signedIn`);
    main = { label: t(`${keys}.signOut`), onPress: () => act(signOut) };
    if (canUseProfiles && !choosing) more.push({ label: t("settings:browserProfile.useBrowser"), onPress: () => setChoosing(true) });
  } else {
    state = noBrowser ? t(`${keys}.noBrowser`) : t(`${keys}.signedOut`);
    if (canUseProfiles) {
      main = choosing ? null : { label: t("settings:browserProfile.useBrowser"), onPress: () => setChoosing(true) };
      if (!noBrowser) more.push({ label: t("settings:browserProfile.separate"), onPress: separate });
    } else {
      main = { label: t(`${keys}.signIn`), onPress: () => act(signIn, true), disabled: noBrowser };
    }
  }

  const chosen = pickedProfile(profiles, picked, profile);
  const browserName = profiles?.browsers[0] ?? "Chrome";

  return (
    <SettingsSection title={t(`${keys}.title`)} description={t(`${keys}.description`)}>
      <div className="settingsStatusRow">
        <span>{state}</span>
        {main && !profile ? (
          <button type="button" className="settingsAction" disabled={main.disabled} onClick={main.onPress}>
            {main.label}
          </button>
        ) : null}
      </div>
      {note ? <p className="settingsNote">{note}</p> : null}
      {/* With a profile in use the keys name the browser and run long, so they get a row of their own. */}
      {more.length || (main && profile) ? (
        <div className="settingsActions">
          {main && profile ? (
            <button type="button" className="settingsAction" disabled={main.disabled} onClick={main.onPress}>
              {main.label}
            </button>
          ) : null}
          {more.map((key) => (
            <button key={key.label} type="button" className="settingsAction settingsLink" onClick={key.onPress}>
              {key.label}
            </button>
          ))}
        </div>
      ) : null}
      {choosing ? (
        profiles === null ? (
          <p className="settingsNote">{t("settings:browserProfile.finding")}</p>
        ) : profiles.profiles.length === 0 ? (
          <>
            <p className="settingsNote">{profiles.denied ? t("settings:browserProfile.denied", { browser: browserName }) : t("settings:browserProfile.none")}</p>
            <div className="settingsActions">
              {profiles.denied && openFullDiskAccess ? (
                <button type="button" className="settingsAction" onClick={() => void openFullDiskAccess()}>
                  {t("settings:browserProfile.openSettings")}
                </button>
              ) : null}
              {profiles.denied ? (
                <button type="button" className="settingsAction settingsLink" onClick={lookAgain}>
                  {t("settings:browserProfile.recheck")}
                </button>
              ) : null}
              <button type="button" className="settingsAction settingsLink" onClick={() => setChoosing(false)}>
                {t("settings:browserProfile.cancel")}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="settingsNote">{t(`settings:browserProfile.pickNote.${site}`)}</p>
            <BrowserProfileChoices profiles={profiles.profiles} chosen={chosen} onPick={(item) => setPicked(profileKey(item))} t={t} />
            <div className="settingsActions">
              <button
                type="button"
                className="settingsAction"
                disabled={!chosen || !useProfile}
                onClick={() => {
                  if (!chosen || !useProfile) return;
                  setChoosing(false);
                  act(() => useProfile(chosen.browser, chosen.dir));
                }}
              >
                {t("settings:browserProfile.use")}
              </button>
              <button type="button" className="settingsAction settingsLink" onClick={() => setChoosing(false)}>
                {t("settings:browserProfile.cancel")}
              </button>
            </div>
          </>
        )
      ) : null}
    </SettingsSection>
  );
}
