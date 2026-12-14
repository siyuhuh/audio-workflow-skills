import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import type { YoutubeSignInStatus } from "../../shared/types.js";
import {
  closeBrowser,
  cookieNamesOnDisk,
  findSignInBrowser,
  openSignInWindow,
  readProfileCookies,
  removeProfile,
  waitForCookies,
  type SignInBrowser
} from "./signInBrowser.js";
import { netscapeCookies, parseNetscapeCookies, signedInCookies } from "./youtubeCookies.js";
import { forgetProfile, profileSignInStatus, profileSigningIn } from "./profileSignIn.js";

/**
 * Signing in to YouTube, for videos YouTube will only hand over to a signed-in account ("Sign in to
 * confirm you're not a bot").
 *
 * Google refuses sign-ins in a window inside an app ("This browser or app may not be secure"; Studio
 * had one until 2026-12-13), so the sign-in opens in the person's own Chrome (or Edge, Brave,
 * Chromium), in a window with a profile of Studio's that holds nothing else (`signInBrowser.ts`).
 * Once that profile holds a signed-in YouTube cookie, Studio quits the browser, reads the cookies of
 * youtube.com and google.com into a file only this user can read, and deletes the profile; a YouTube
 * job then gives that file to yt-dlp (`--cookies`). The page Google returns to is YouTube's
 * robots.txt, which runs no script, so YouTube's own pages never change the cookies before they are
 * read. Signing out removes the file.
 */
// Lands on a page with no script once signed in, so the cookies are taken before YouTube's own
// pages could change them.
const SIGN_IN_URL = `https://accounts.google.com/ServiceLogin?service=youtube&continue=${encodeURIComponent(
  "https://www.youtube.com/robots.txt"
)}`;
/** How long a sign-in may stay open before Studio closes the browser. */
const SIGN_IN_MINUTES = 15;
const SIGNED_IN_NAMES = new Set(["LOGIN_INFO", "SAPISID", "__Secure-3PAPISID"]);

let open: Promise<YoutubeSignInStatus> | null = null;
let running: { browser: SignInBrowser; profile: string; window: ChildProcess; cancel: AbortController } | null = null;

function signInFolder(userData: string): string {
  return path.join(userData, "youtube-sign-in");
}

function cookieFile(userData: string): string {
  return path.join(signInFolder(userData), "cookies.txt");
}

function profileFolder(userData: string): string {
  return path.join(signInFolder(userData), "browser");
}

/** The cookies file for a YouTube job, or `null` when nobody is signed in. */
export function youtubeCookieFile(userData: string): string | null {
  const file = cookieFile(userData);
  try {
    return signedInCookies(parseNetscapeCookies(readFileSync(file, "utf-8"))) ? file : null;
  } catch {
    return null;
  }
}

/**
 * With a browser profile chosen (`profileSignIn.ts`), YouTube is signed in when that profile is;
 * otherwise when the separate sign-in's file holds an account.
 */
export function youtubeSignInStatus(userData: string): YoutubeSignInStatus {
  const profile = profileSignInStatus(userData, "youtube");
  return {
    signedIn: profile ? profile.state === "signed-in" : youtubeCookieFile(userData) !== null,
    signingIn: open !== null || profileSigningIn("youtube"),
    browser: running?.browser.name ?? findSignInBrowser()?.name ?? null,
    profile
  };
}

const signedInOnDisk = (cookies: Array<{ domain: string; name: string }>) =>
  cookies.some(({ domain, name }) => /(^|\.)youtube\.com$/i.test(domain) && SIGNED_IN_NAMES.has(name));

/**
 * Opens Google's sign-in for YouTube in the person's browser and settles once the account's cookies
 * are kept, the browser is quit, the sign-in is canceled, or 15 minutes pass. Asked again while it
 * runs, it opens the sign-in page once more (for someone who closed the window).
 */
export function signInToYoutube(userData: string): Promise<YoutubeSignInStatus> {
  if (open && running) {
    openSignInWindow(running.browser, running.profile, SIGN_IN_URL);
    return open;
  }
  const browser = findSignInBrowser();
  if (!browser) {
    return Promise.resolve(youtubeSignInStatus(userData));
  }
  open = (async () => {
    const profile = profileFolder(userData);
    // A fresh start each time: no account from before is shown, and nothing is left from a sign-in
    // that was cut off.
    await removeProfile(profile);
    const window = openSignInWindow(browser, profile, SIGN_IN_URL);
    const cancel = new AbortController();
    running = { browser, profile, window, cancel };
    try {
      await waitForCookies(profile, window, signedInOnDisk, { timeoutMs: SIGN_IN_MINUTES * 60_000, signal: cancel.signal });
      await closeBrowser(window);
      if (!cancel.signal.aborted && signedInOnDisk(cookieNamesOnDisk(profile))) {
        const cookies = await readProfileCookies(browser, profile);
        if (signedInCookies(cookies)) {
          const file = cookieFile(userData);
          mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
          writeFileSync(file, netscapeCookies(cookies), { encoding: "utf-8", mode: 0o600 });
          chmodSync(file, 0o600);
        }
      }
    } catch {
      // Not signed in; the status says so.
    } finally {
      await closeBrowser(window).catch(() => undefined);
      await removeProfile(profile);
      running = null;
      open = null;
    }
    return youtubeSignInStatus(userData);
  })();
  return open;
}

/** Stops a sign-in under way: the browser window it opened is closed and nothing is kept. */
export async function cancelYoutubeSignIn(userData: string): Promise<YoutubeSignInStatus> {
  const pending = open;
  running?.cancel.abort();
  if (pending) await pending.catch(() => undefined);
  return youtubeSignInStatus(userData);
}

/**
 * Forgets the account on this computer: the separate sign-in's file, and which browser profile to
 * use. It does not end the session at Google, nor touch the person's browser.
 */
export async function signOutOfYoutube(userData: string): Promise<YoutubeSignInStatus> {
  await cancelYoutubeSignIn(userData);
  forgetProfile(userData, "youtube");
  rmSync(cookieFile(userData), { force: true });
  return youtubeSignInStatus(userData);
}
