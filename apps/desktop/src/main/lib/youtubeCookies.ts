/**
 * The cookies of Studio's YouTube and Bilibili sign-ins, written as the Netscape cookies file yt-dlp reads
 * with `--cookies`. No Electron here, so it can be tested on its own (`scripts/test-youtube-cookies.mjs`).
 */

export interface CookieLike {
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  name: string;
  value: string;
}

/** Cookies YouTube holds for an account that is signed in. */
const SIGNED_IN_NAMES = new Set(["LOGIN_INFO", "SAPISID", "__Secure-3PAPISID"]);

/** The sites YouTube's sign-in touches; only their cookies go into its file. */
export const YOUTUBE_SIGN_IN_SITES: readonly string[] = ["youtube.com", "google.com"];
/** Bilibili's sign-in: the passport and the site share `.bilibili.com`. */
export const BILIBILI_SIGN_IN_SITES: readonly string[] = ["bilibili.com"];

function belongsTo(domain: string, sites: readonly string[]): boolean {
  const host = domain.replace(/^\./, "").toLowerCase();
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

function isYoutubeDomain(domain: string): boolean {
  const host = domain.replace(/^\./, "").toLowerCase();
  return host === "youtube.com" || host.endsWith(".youtube.com");
}

/** Whether these cookies hold a signed-in YouTube account. */
export function signedInCookies(cookies: ReadonlyArray<CookieLike>): boolean {
  return cookies.some((cookie) => isYoutubeDomain(cookie.domain ?? "") && SIGNED_IN_NAMES.has(cookie.name) && cookie.value !== "");
}

/**
 * Whether these cookies hold a signed-in Bilibili account: the session (`SESSDATA`) and the user
 * id (`DedeUserID`), both set on `.bilibili.com` when the passport lets the account in.
 */
export function bilibiliSignedIn(cookies: ReadonlyArray<CookieLike>): boolean {
  const named = (name: string) =>
    cookies.some((cookie) => belongsTo(cookie.domain ?? "", BILIBILI_SIGN_IN_SITES) && cookie.name === name && cookie.value !== "");
  return named("SESSDATA") && named("DedeUserID");
}

/** The `Cookie` header for a request to a site, from a cookies file's entries for it. */
export function cookieHeader(cookies: ReadonlyArray<CookieLike>, sites: readonly string[]): string {
  return cookies
    .filter((cookie) => belongsTo(cookie.domain ?? "", sites))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

/**
 * The Netscape cookies file (domain, subdomains, path, secure, expiry, name, value; tab-separated).
 * A domain with a leading dot covers its subdomains, as Python's cookie jar insists. A session
 * cookie gets expiry 0. A value with a tab or a line break cannot be written and is left out.
 */
export function netscapeCookies(
  cookies: ReadonlyArray<CookieLike>,
  sites: readonly string[] = YOUTUBE_SIGN_IN_SITES,
  writer = "YouTube"
): string {
  const lines = ["# Netscape HTTP Cookie File", `# Written by VocalFlow Studio's ${writer} sign-in. It signs in as you: keep it private.`, ""];
  for (const cookie of cookies) {
    const domain = cookie.domain ?? "";
    if (!domain || !belongsTo(domain, sites) || /[\t\r\n]/.test(cookie.name + cookie.value)) {
      continue;
    }
    lines.push(
      [
        domain,
        domain.startsWith(".") ? "TRUE" : "FALSE",
        cookie.path || "/",
        cookie.secure ? "TRUE" : "FALSE",
        String(cookie.expirationDate ? Math.floor(cookie.expirationDate) : 0),
        cookie.name,
        cookie.value
      ].join("\t")
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Reads a cookies file back, as yt-dlp leaves it too (it marks HttpOnly cookies `#HttpOnly_`). */
export function parseNetscapeCookies(text: string): CookieLike[] {
  const cookies: CookieLike[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.startsWith("#HttpOnly_") ? raw.slice("#HttpOnly_".length) : raw;
    if (!line.trim() || line.startsWith("#")) {
      continue;
    }
    const fields = line.split("\t");
    if (fields.length < 7) {
      continue;
    }
    const [domain, , cookiePath, secure, expiry, name, ...value] = fields;
    cookies.push({
      domain,
      path: cookiePath,
      secure: secure === "TRUE",
      expirationDate: Number(expiry) || undefined,
      name,
      value: value.join("\t")
    });
  }
  return cookies;
}

/**
 * Electron's user agent without the tokens that name Electron and the app, for Bilibili's sign-in
 * window. It is not enough for Google, which refused Studio's own window with it (2026-12-13:
 * "This browser or app may not be secure"), so YouTube signs in in the person's own browser
 * (`signInBrowser.ts`).
 */
export function plainChromeAgent(agent: string): string {
  return agent.replace(/ (?!(?:AppleWebKit|Chrome|Safari)\/)[^\s()]+\/[^\s()]+/g, "");
}

export function isYoutubeUrl(value: string): boolean {
  try {
    const host = new URL(value.trim()).hostname.toLowerCase();
    return host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com");
  } catch {
    return false;
  }
}
