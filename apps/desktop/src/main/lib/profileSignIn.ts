import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AccountSite, ProfileSignIn } from "../../shared/types.js";
import {
  browserById,
  listBrowserProfiles,
  openInProfile,
  profileState,
  readSiteCookies,
  signInStamp,
  type InstalledBrowser,
  type ReadOptions
} from "./browserProfiles.js";
import { askKeychainAgain } from "./chromeCookies.js";
import {
  BILIBILI_SIGN_IN_SITES,
  YOUTUBE_SIGN_IN_SITES,
  bilibiliSignedIn,
  netscapeCookies,
  signedInCookies,
  type CookieLike
} from "./youtubeCookies.js";

/**
 * Signing in to YouTube or Bilibili with one of the person's own browser profiles: Studio remembers
 * which profile (`<userData>/<site>-sign-in/profile.json`), and a job reads that profile's cookies for
 * the site right before it starts (`profileCookieFile`), so it always goes out with the session the
 * browser holds now. Nothing of the account is kept by Studio between jobs. When the profile is not
 * signed in to the site, `signInInProfile` opens the site's sign-in in that profile, in the person's
 * running browser, and waits until the browser has written the sign-in to disk (about 30 s after it
 * happens). No Electron here (`scripts/test-browser-profiles.mjs`).
 */

interface SiteRules {
  sites: readonly string[];
  /** The sign-in cookies, by name, on the site's own domain (values are not readable there). */
  signedInNames: (cookies: Array<{ domain: string; name: string }>) => boolean;
  /** The cookies, values and all, hold a session. */
  signedIn: (cookies: ReadonlyArray<CookieLike>) => boolean;
  signInUrl: string;
  writer: string;
  /** The site and names of the sign-in cookies, to see them renewed (`signInStamp`). */
  stamp: { site: string; names: readonly string[] };
}

const onSite = (domain: string, site: string) => {
  const host = domain.replace(/^\./, "").toLowerCase();
  return host === site || host.endsWith(`.${site}`);
};

const YOUTUBE_NAMES = new Set(["LOGIN_INFO", "SAPISID", "__Secure-3PAPISID"]);

const RULES: Record<AccountSite, SiteRules> = {
  youtube: {
    sites: YOUTUBE_SIGN_IN_SITES,
    signedInNames: (cookies) => cookies.some(({ domain, name }) => onSite(domain, "youtube.com") && YOUTUBE_NAMES.has(name)),
    signedIn: signedInCookies,
    // In the person's own browser, so it may land on YouTube itself.
    signInUrl: `https://accounts.google.com/ServiceLogin?service=youtube&continue=${encodeURIComponent("https://www.youtube.com/")}`,
    writer: "YouTube",
    stamp: { site: "youtube.com", names: [...YOUTUBE_NAMES] }
  },
  bilibili: {
    sites: BILIBILI_SIGN_IN_SITES,
    signedInNames: (cookies) =>
      cookies.some(({ domain, name }) => onSite(domain, "bilibili.com") && name === "SESSDATA") &&
      cookies.some(({ domain, name }) => onSite(domain, "bilibili.com") && name === "DedeUserID"),
    signedIn: bilibiliSignedIn,
    signInUrl: `https://passport.bilibili.com/login?gourl=${encodeURIComponent("https://www.bilibili.com/")}`,
    writer: "Bilibili",
    stamp: { site: "bilibili.com", names: ["SESSDATA", "DedeUserID"] }
  }
};

/** How long Studio waits for a sign-in in the person's browser before it stops looking. */
const SIGN_IN_MINUTES = 15;
const LOOK_EVERY_MS = 3000;
/** How long a read of a profile's values stands for the status before it is read again. */
const READ_AGAIN_MS = 10 * 60_000;

/**
 * The last read of each site's values from its chosen profile: `ok` (a session), `none` (read, no
 * session), `unreadable` (the names say signed in, the values could not be read). The status shows
 * it, so a read that fails is never taken for "not signed in" (which sent Siyu to sign in again,
 * 2026-12-14).
 */
const lastRead = new Map<AccountSite, { key: string; at: number; outcome: "ok" | "none" | "unreadable"; why: string | null }>();

/** Thrown by `profileCookies` when the profile holds a sign-in that could not be read. */
export class ProfileUnreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProfileUnreadable";
  }
}

interface Choice {
  browser: string;
  dir: string;
}

function folder(userData: string, site: AccountSite): string {
  return path.join(userData, `${site}-sign-in`);
}

function choiceFile(userData: string, site: AccountSite): string {
  return path.join(folder(userData, site), "profile.json");
}

export function chosenProfile(userData: string, site: AccountSite): Choice | null {
  try {
    const value = JSON.parse(readFileSync(choiceFile(userData, site), "utf-8")) as Partial<Choice>;
    return typeof value.browser === "string" && typeof value.dir === "string" && value.dir ? { browser: value.browser, dir: value.dir } : null;
  } catch {
    return null;
  }
}

export function chooseProfile(userData: string, site: AccountSite, browser: string, dir: string): void {
  const file = choiceFile(userData, site);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify({ browser, dir })}\n`, { encoding: "utf-8", mode: 0o600 });
}

export function forgetProfile(userData: string, site: AccountSite): void {
  cancelProfileSignIn(site);
  lastRead.delete(site);
  rmSync(choiceFile(userData, site), { force: true });
}

function chosen(userData: string, site: AccountSite): { choice: Choice; browser: InstalledBrowser | null } | null {
  const choice = chosenProfile(userData, site);
  return choice ? { choice, browser: browserById(choice.browser) } : null;
}

/**
 * The chosen profile and whether it holds the site's sign-in now (read from its cookie names, so
 * quick, and no browser is started). `null` when no profile was chosen.
 */
export function profileSignInStatus(userData: string, site: AccountSite): ProfileSignIn | null {
  const found = chosen(userData, site);
  if (!found) return null;
  const { choice, browser } = found;
  if (!browser) {
    return { browser: choice.browser, browserName: choice.browser, dir: choice.dir, name: choice.dir, account: null, state: "gone" };
  }
  const listed = listBrowserProfiles([browser]);
  const profile = listed.profiles.find((item) => item.dir === choice.dir);
  let state: ProfileSignIn["state"] = listed.denied ? "denied" : !profile ? "gone" : profileState(browser, choice.dir, RULES[site].signedInNames);
  const read = lastRead.get(site);
  if (state === "signed-in" && read?.key === readKey(browser, choice.dir) && Date.now() - read.at < READ_AGAIN_MS) {
    if (read.outcome === "unreadable") state = "unreadable";
    else if (read.outcome === "none") state = "signed-out";
  }
  return {
    browser: browser.id,
    browserName: browser.name,
    dir: choice.dir,
    name: profile?.name ?? choice.dir,
    account: profile?.account ?? null,
    state
  };
}

function readKey(browser: InstalledBrowser, dir: string): string {
  return `${browser.id}/${dir}`;
}

/**
 * The site's cookies from the chosen profile, or `null` when there is no profile or no session in it.
 * Throws `ProfileUnreadable` when the profile holds the sign-in by name but its values could not be
 * read (the keychain refused, the browser did not answer).
 */
export async function profileCookies(userData: string, site: AccountSite, options: ReadOptions = {}): Promise<CookieLike[] | null> {
  const found = chosen(userData, site);
  if (!found?.browser) return null;
  const rules = RULES[site];
  if (profileState(found.browser, found.choice.dir, rules.signedInNames) !== "signed-in") return null;
  const key = readKey(found.browser, found.choice.dir);
  try {
    const { cookies, unread, refused } = await readSiteCookies(found.browser, found.choice.dir, rules.sites, options);
    if (rules.signedIn(cookies)) {
      lastRead.set(site, { key, at: Date.now(), outcome: "ok", why: null });
      return cookies;
    }
    if (unread > 0) throw new ProfileUnreadable(refused ?? `${unread} of the site's cookies could not be read.`);
    lastRead.set(site, { key, at: Date.now(), outcome: "none", why: null });
    return null;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    lastRead.set(site, { key, at: Date.now(), outcome: "unreadable", why });
    throw error instanceof ProfileUnreadable ? error : new ProfileUnreadable(why);
  }
}

/**
 * Reads the chosen profile's values for the status, at most once per 10 minutes (so macOS's keychain
 * question comes once, when the person picks the profile, not on every look).
 */
export async function refreshProfileRead(userData: string, site: AccountSite): Promise<void> {
  const found = chosen(userData, site);
  if (!found?.browser) return;
  const read = lastRead.get(site);
  if (read?.key === readKey(found.browser, found.choice.dir) && Date.now() - read.at < READ_AGAIN_MS) return;
  await profileCookies(userData, site).catch(() => null);
}

/** Why the last read of the chosen profile failed, for the log. */
export function profileReadProblem(site: AccountSite): string | null {
  const read = lastRead.get(site);
  return read?.outcome === "unreadable" ? read.why : null;
}

/**
 * Forgets the last read, so the next status reads the profile again; with `askAgain`, a keychain
 * refusal is forgotten too (the person pressed "Read again" and is ready for macOS's question).
 */
export function forgetProfileRead(site: AccountSite, askAgain = false): void {
  lastRead.delete(site);
  if (askAgain) askKeychainAgain();
}

/**
 * A cookies file for one job (or check), written fresh from the chosen profile: only the site's
 * cookies, readable by this user alone. The caller deletes it when the job ends. `null` when no
 * profile is chosen or it holds no session.
 */
export async function profileCookieFile(userData: string, site: AccountSite, name: string): Promise<string | null> {
  const cookies = await profileCookies(userData, site);
  if (!cookies) return null;
  const file = path.join(folder(userData, site), `${name.replace(/[^a-zA-Z0-9_-]/g, "_")}.txt`);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, netscapeCookies(cookies, RULES[site].sites, `${RULES[site].writer} (browser profile)`), { encoding: "utf-8", mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

const waiting = new Map<AccountSite, { done: Promise<"found" | "timeout" | "canceled" | "denied" | "none">; cancel: AbortController }>();

export function profileSigningIn(site: AccountSite): boolean {
  return waiting.has(site);
}

/**
 * Opens the site's sign-in in the chosen profile, in the person's browser, and settles once the
 * profile holds the sign-in (`found`; when its sign-in cookies were there already, once they are
 * renewed, since the site called that session over), after 15 minutes, when canceled, or at once when there is no
 * profile to open (`none`) or it cannot be read (`denied`). Asked again meanwhile, it opens the page
 * once more and waits on as before.
 */
export function signInInProfile(userData: string, site: AccountSite): Promise<"found" | "timeout" | "canceled" | "denied" | "none"> {
  const found = chosen(userData, site);
  if (!found?.browser) return Promise.resolve("none");
  const { choice, browser } = found;
  const rules = RULES[site];
  openInProfile(browser, choice.dir, rules.signInUrl);
  const running = waiting.get(site);
  if (running) return running.done;
  const cancel = new AbortController();
  // The sign-in cookies may be there already from a session that has ended (the site says signed
  // out), and would be found at once: then the sign-in counts only once they are renewed.
  const stamp = (fallback: string | null) => {
    try {
      return signInStamp(browser, choice.dir, rules.stamp.site, rules.stamp.names);
    } catch {
      return fallback;
    }
  };
  const before = profileState(browser, choice.dir, rules.signedInNames) === "signed-in" ? stamp(null) : null;
  const done = (async () => {
    const until = Date.now() + SIGN_IN_MINUTES * 60_000;
    try {
      for (;;) {
        const state = profileState(browser, choice.dir, rules.signedInNames);
        if (state === "signed-in" && (before === null || stamp(before) !== before)) {
          lastRead.delete(site);
          return "found" as const;
        }
        if (state === "denied") return "denied" as const;
        if (cancel.signal.aborted) return "canceled" as const;
        if (Date.now() >= until) return "timeout" as const;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, LOOK_EVERY_MS);
          cancel.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
      }
    } finally {
      waiting.delete(site);
    }
  })();
  waiting.set(site, { done, cancel });
  return done;
}

/** Stops waiting for a sign-in in the person's browser. The browser's window stays as it is: it is theirs. */
export function cancelProfileSignIn(site: AccountSite): void {
  waiting.get(site)?.cancel.abort();
}
