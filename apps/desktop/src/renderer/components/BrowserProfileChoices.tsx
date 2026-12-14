import type { BrowserProfile, BrowserProfiles, ProfileSignIn } from "../../shared/types";
import type { Translator } from "../lib/types";

export const profileKey = (profile: { browser: string; dir: string }) => `${profile.browser}/${profile.dir}`;

/**
 * The profile to show as chosen: the one picked in the list, else the one a site already uses, else
 * the one the browser used last, else the first.
 */
export function pickedProfile(
  profiles: BrowserProfiles | null,
  picked: string | null,
  current: ProfileSignIn | null | undefined
): BrowserProfile | null {
  const list = profiles?.profiles ?? [];
  const key = picked ?? (current ? profileKey(current) : null);
  return list.find((profile) => profileKey(profile) === key) ?? list.find((profile) => profile.lastUsed) ?? list[0] ?? null;
}

/**
 * The person's browser profiles as one choice each (DESIGN.md, "Before the first song"): the name
 * they gave it, the Google account it is signed in to, the browser, and which one was used last. Used
 * by the first-run setup and Settings → the site's account.
 */
export function BrowserProfileChoices({
  profiles,
  chosen,
  onPick,
  t
}: {
  profiles: BrowserProfile[];
  chosen: BrowserProfile | null;
  onPick: (profile: BrowserProfile) => void;
  t: Translator;
}) {
  const browsers = [...new Set(profiles.map((profile) => profile.browserName))];
  return (
    <div role="radiogroup" aria-label={t("settings:browserProfile.label", { browser: browsers.join(", ") })} className="settingsOptions setupOptions">
      {profiles.map((profile) => (
        <div key={profileKey(profile)} className="settingsOptionItem">
          <button
            type="button"
            role="radio"
            aria-checked={chosen ? profileKey(chosen) === profileKey(profile) : false}
            className="settingsOption"
            onClick={() => onPick(profile)}
          >
            <span className="settingsOptionText">
              <span className="settingsOptionTitle">
                {profile.name}
                {profile.lastUsed ? <span className="setupTag">{t("settings:browserProfile.lastUsed")}</span> : null}
              </span>
              {profile.account ? <span className="settingsOptionNote">{profile.account}</span> : null}
            </span>
            {browsers.length > 1 ? <span className="settingsOptionMeta">{profile.browserName}</span> : null}
          </button>
        </div>
      ))}
    </div>
  );
}
