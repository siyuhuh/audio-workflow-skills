import { BrowserWindow, session, shell } from "electron";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SignInStatus } from "../../shared/types.js";
import { forgetProfile, profileCookies, profileSignInStatus, profileSigningIn } from "./profileSignIn.js";
import {
  BILIBILI_SIGN_IN_SITES,
  bilibiliSignedIn,
  cookieHeader,
  netscapeCookies,
  parseNetscapeCookies,
  plainChromeAgent,
  type CookieLike
} from "./youtubeCookies.js";

/**
 * Signing in to Bilibili inside Studio, as YouTube's sign-in does (`youtubeSignIn.ts`): a window
 * with a cookie store of its own on Bilibili's passport page (a QR code for the Bilibili app, or a
 * password or text message), and once the passport has let the account in, its cookies are written
 * to a file only this user can read and the window closes. A Bilibili job then gives that file to
 * yt-dlp (`--cookies`), so videos only signed-in viewers may watch can be made into songs too.
 * Most Bilibili videos need no account; searches and previews stay signed out.
 */
const PARTITION = "persist:bilibili-sign-in";
const SIGN_IN_URL = `https://passport.bilibili.com/login?gourl=${encodeURIComponent("https://www.bilibili.com/")}`;
/** Bilibili's own answer to "who is this": `isLogin` and the account's name. */
const NAV_URL = "https://api.bilibili.com/x/web-interface/nav";

let open: Promise<SignInStatus> | null = null;
let signInWindow: BrowserWindow | null = null;
/** The account's name as Bilibili last said it, so Settings does not ask each time it opens. */
let knownAccount: { file: string; name: string | null } | null = null;
/** The same for the chosen browser profile, kept 10 minutes (reading it starts the browser once). */
let knownProfile: { key: string; at: number; answer: { name: string | null } | "signed-out" | "unknown" | "unreadable" } | null = null;
const PROFILE_ASK_MS = 10 * 60_000;

function cookieFile(userData: string): string {
  return path.join(userData, "bilibili-sign-in", "cookies.txt");
}

/** The cookies file for a Bilibili job, or `null` when nobody is signed in. */
export function bilibiliCookieFile(userData: string): string | null {
  const file = cookieFile(userData);
  try {
    return bilibiliSignedIn(parseNetscapeCookies(readFileSync(file, "utf-8"))) ? file : null;
  } catch {
    return null;
  }
}

/**
 * Whether Bilibili downloads go out signed in, and as whom. The name comes from Bilibili (asked once
 * after each sign-in, 4 s at most); when Bilibili answers that the session is over, the file is
 * removed, since it signs in nobody any more. With a browser profile chosen (`profileSignIn.ts`),
 * that profile's session is asked about instead (read from the profile, once per 10 minutes), and a
 * session Bilibili calls over counts as signed out; the profile is the person's, nothing is removed.
 * A profile whose values could not be read is `unreadable`, never "signed out": calling it signed out
 * sent Siyu to sign in to a Bilibili she was signed in to (2026-12-14).
 */
export async function bilibiliSignInStatus(userData: string): Promise<SignInStatus> {
  const signingIn = open !== null || profileSigningIn("bilibili");
  const profile = profileSignInStatus(userData, "bilibili");
  if (profile) {
    if (profile.state !== "signed-in") {
      knownProfile = null;
      return { signedIn: false, signingIn, account: null, profile };
    }
    const key = `${profile.browser}/${profile.dir}`;
    if (knownProfile?.key !== key || Date.now() - knownProfile.at > PROFILE_ASK_MS) {
      let answer: NonNullable<typeof knownProfile>["answer"];
      try {
        const cookies = await profileCookies(userData, "bilibili");
        answer = cookies ? await askWhoIsThis(cookies) : "signed-out";
      } catch {
        answer = "unreadable";
      }
      knownProfile = { key, at: Date.now(), answer };
    }
    if (knownProfile.answer === "signed-out" || knownProfile.answer === "unreadable") {
      return { signedIn: false, signingIn, account: null, profile: { ...profile, state: knownProfile.answer } };
    }
    return { signedIn: true, signingIn, account: knownProfile.answer === "unknown" ? null : knownProfile.answer.name, profile };
  }
  const file = bilibiliCookieFile(userData);
  if (!file) {
    knownAccount = null;
    return { signedIn: false, signingIn, account: null, profile: null };
  }
  if (knownAccount?.file !== file) {
    const answer = await askWhoIsThis(parseNetscapeCookies(readFileSync(file, "utf-8")));
    if (answer === "signed-out") {
      rmSync(file, { force: true });
      knownAccount = null;
      return { signedIn: false, signingIn, account: null, profile: null };
    }
    knownAccount = { file, name: answer === "unknown" ? null : answer.name };
  }
  return { signedIn: true, signingIn, account: knownAccount.name, profile: null };
}

/** Forgets what Bilibili said about the chosen profile's session, so the next status asks again. */
export function forgetBilibiliAnswer(): void {
  knownProfile = null;
}

async function askWhoIsThis(cookies: ReadonlyArray<CookieLike>): Promise<{ name: string | null } | "signed-out" | "unknown"> {
  try {
    const response = await fetch(NAV_URL, {
      headers: {
        Cookie: cookieHeader(cookies, BILIBILI_SIGN_IN_SITES),
        Referer: "https://www.bilibili.com/",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
      },
      signal: AbortSignal.timeout(4000)
    });
    const body = (await response.json()) as { code?: number; data?: { isLogin?: boolean; uname?: string } };
    if (body.code === -101 || body.data?.isLogin === false) {
      return "signed-out";
    }
    if (body.code === 0 && body.data?.isLogin) {
      return { name: typeof body.data.uname === "string" && body.data.uname ? body.data.uname : null };
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

/** Opens the sign-in window (or brings the open one forward) and settles when it closes. */
export function signInToBilibili(userData: string, parent: BrowserWindow | null): Promise<SignInStatus> {
  if (open) {
    signInWindow?.focus();
    return open;
  }
  open = new Promise<SignInStatus>((resolve) => {
    const store = session.fromPartition(PARTITION);
    store.setUserAgent(plainChromeAgent(store.getUserAgent()));
    const window = new BrowserWindow({
      parent: parent ?? undefined,
      // The passport page is 1101 px wide (measured 2026-12-13), the QR code beside the password form.
      width: 1120,
      height: 700,
      title: "Bilibili",
      autoHideMenuBar: true,
      backgroundColor: "#ffffff",
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    signInWindow = window;
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });

    let saved = false;
    const save = async (): Promise<boolean> => {
      const cookies = await store.cookies.get({});
      if (!bilibiliSignedIn(cookies)) {
        return false;
      }
      const file = cookieFile(userData);
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, netscapeCookies(cookies, BILIBILI_SIGN_IN_SITES, "Bilibili"), { encoding: "utf-8", mode: 0o600 });
      chmodSync(file, 0o600);
      knownAccount = null;
      saved = true;
      return true;
    };
    // A scan of the QR code signs in without the page moving, so the cookies are watched, not the
    // address. The passport sets several at once; a moment's wait lets the rest arrive.
    let pending: NodeJS.Timeout | null = null;
    const onCookie = (_event: unknown, cookie: Electron.Cookie, _cause: string, removed: boolean) => {
      if (saved || removed || (cookie.name !== "SESSDATA" && cookie.name !== "DedeUserID")) {
        return;
      }
      if (pending) clearTimeout(pending);
      pending = setTimeout(() => {
        void save().then((done) => {
          if (done && !window.isDestroyed()) window.close();
        });
      }, 800);
    };
    store.cookies.on("changed", onCookie);
    window.on("closed", () => {
      store.cookies.removeListener("changed", onCookie);
      if (pending) clearTimeout(pending);
      const settle = () => {
        open = null;
        signInWindow = null;
        void bilibiliSignInStatus(userData).then(resolve);
      };
      if (saved) settle();
      else void save().catch(() => false).finally(settle);
    });

    void store
      .clearStorageData()
      .catch(() => undefined)
      .then(() => window.loadURL(SIGN_IN_URL))
      .catch(() => undefined);
  });
  return open;
}

/** Forgets the account on this computer: the file, the window's store and which browser profile to use. */
export async function signOutOfBilibili(userData: string): Promise<SignInStatus> {
  rmSync(cookieFile(userData), { force: true });
  forgetProfile(userData, "bilibili");
  knownAccount = null;
  knownProfile = null;
  await session
    .fromPartition(PARTITION)
    .clearStorageData()
    .catch(() => undefined);
  return bilibiliSignInStatus(userData);
}
