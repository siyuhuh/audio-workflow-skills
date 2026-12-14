import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Readable, Writable } from "node:stream";
import type { CookieLike } from "./youtubeCookies.js";

/**
 * Signing in to a site in the person's own Chrome (or Edge, Brave, Chromium), for sites that refuse
 * a window inside an app. No Electron here, so it can be tried on its own
 * (`scripts/test-sign-in-browser.mjs`).
 *
 * Google turns away sign-ins from windows it takes for embedded: Studio's own window got "Couldn't
 * sign you in. This browser or app may not be secure" (2026-12-13), and so does a Chrome started
 * with a DevTools port, which reports itself as automated (`navigator.webdriver`). A plain Chrome
 * window on a profile of its own is let in. So the sign-in runs in two launches of the browser:
 *
 * 1. `openSignInWindow`: the browser with a profile folder of Studio's and nothing else, on the
 *    site's sign-in page. The person signs in there.
 * 2. `waitForCookies` looks into that profile's cookie database (names are plain text there; the
 *    values are encrypted) until a signed-in cookie is written. Chrome writes the database about 30 s
 *    after a change, and at once when it quits.
 * 3. `closeBrowser`, then `readProfileCookies`: the same profile once more, headless, talking
 *    DevTools over a pipe (no port), asked for every cookie. The browser decrypts them itself, so no
 *    Keychain prompt appears.
 *
 * The caller writes what it needs and deletes the profile.
 */

export interface SignInBrowser {
  /** The name people know it by, for the words on screen. */
  name: string;
  executable: string;
}

const MAC_BROWSERS: ReadonlyArray<[string, string]> = [
  ["Google Chrome", "Google Chrome.app/Contents/MacOS/Google Chrome"],
  ["Microsoft Edge", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  ["Brave", "Brave Browser.app/Contents/MacOS/Brave Browser"],
  ["Chromium", "Chromium.app/Contents/MacOS/Chromium"]
];

const WINDOWS_BROWSERS: ReadonlyArray<[string, string]> = [
  ["Google Chrome", "Google\\Chrome\\Application\\chrome.exe"],
  ["Microsoft Edge", "Microsoft\\Edge\\Application\\msedge.exe"],
  ["Brave", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"]
];

const LINUX_BROWSERS: ReadonlyArray<[string, string]> = [
  ["Google Chrome", "/usr/bin/google-chrome"],
  ["Microsoft Edge", "/usr/bin/microsoft-edge"],
  ["Brave", "/usr/bin/brave-browser"],
  ["Chromium", "/usr/bin/chromium"],
  ["Chromium", "/usr/bin/chromium-browser"]
];

/** The first Chromium browser installed here, or `null`. Safari and Firefox cannot be used this way. */
export function findSignInBrowser(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = existsSync
): SignInBrowser | null {
  const candidates: SignInBrowser[] = [];
  if (platform === "darwin") {
    for (const folder of ["/Applications", path.join(homedir(), "Applications")]) {
      for (const [name, inside] of MAC_BROWSERS) candidates.push({ name, executable: path.join(folder, inside) });
    }
  } else if (platform === "win32") {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((root): root is string => Boolean(root));
    for (const [name, inside] of WINDOWS_BROWSERS) {
      for (const root of roots) candidates.push({ name, executable: path.win32.join(root, inside) });
    }
  } else {
    for (const [name, executable] of LINUX_BROWSERS) candidates.push({ name, executable });
  }
  return candidates.find((candidate) => exists(candidate.executable)) ?? null;
}

const QUIET_START = ["--no-first-run", "--no-default-browser-check"];

/**
 * Launch 1: a plain window on the profile, nothing that marks it as driven. Called again while that
 * browser runs, the browser hands the page to the running one, which opens it in a new window (for a
 * person who closed the first).
 */
export function openSignInWindow(browser: SignInBrowser, profile: string, url: string): ChildProcess {
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const child = spawn(browser.executable, [`--user-data-dir=${profile}`, ...QUIET_START, "--new-window", url], {
    stdio: "ignore"
  });
  child.on("error", () => undefined);
  return child;
}

/**
 * The cookie database of one profile folder (`Default`, `Profile 1`, …): `Network/Cookies` since
 * Chrome 96, `Cookies` before; the newer one first, since a migrated profile can keep the old file.
 */
export function cookieDatabaseIn(profileFolder: string): string | null {
  for (const file of [path.join(profileFolder, "Network", "Cookies"), path.join(profileFolder, "Cookies")]) {
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * The cookies a profile folder has written to disk, by host and name (no values: those are
 * encrypted). A folder macOS will not let Studio read throws (`EPERM`); anything else that goes wrong
 * (caught mid-write, no database yet) gives an empty list, and the next look will do.
 */
export function cookieNamesIn(profileFolder: string): Array<{ domain: string; name: string }> {
  const database = cookieDatabaseIn(profileFolder);
  if (!database) return [];
  // The browser keeps the file open and writes to it; a copy is read, as yt-dlp does.
  const copy = path.join(tmpdir(), `vocalflow-cookies-${process.pid}-${Date.now()}.sqlite`);
  try {
    try {
      copyFileSync(database, copy);
    } catch (error) {
      if (isDenied(error)) throw error;
      return [];
    }
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      return (db.prepare("SELECT host_key, name FROM cookies").all() as Array<{ host_key: string; name: string }>).map((row) => ({
        domain: String(row.host_key),
        name: String(row.name)
      }));
    } finally {
      db.close();
    }
  } catch (error) {
    if (isDenied(error)) throw error;
    return [];
  } finally {
    rmSync(copy, { force: true });
  }
}

/** Whether a file error is the system refusing access (macOS 27 guards browsers' folders). */
export function isDenied(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EPERM" || code === "EACCES";
}

/** The cookies a profile of Studio's own (a `--user-data-dir`) has written to disk, by host and name. */
export function cookieNamesOnDisk(profile: string): Array<{ domain: string; name: string }> {
  try {
    return cookieNamesIn(path.join(profile, "Default"));
  } catch {
    return [];
  }
}

export type WaitOutcome = "found" | "closed" | "timeout" | "canceled";

/**
 * Looks every `everyMs` until `found` holds for the cookies on disk. Ends early when the browser
 * quits (the person quit it; it writes its cookies as it goes, so they are looked at once more) or
 * when `signal` aborts.
 */
export async function waitForCookies(
  profile: string,
  browser: ChildProcess,
  found: (cookies: Array<{ domain: string; name: string }>) => boolean,
  { timeoutMs, everyMs = 2000, signal }: { timeoutMs: number; everyMs?: number; signal?: AbortSignal }
): Promise<WaitOutcome> {
  let exited = browser.exitCode !== null || browser.signalCode !== null;
  const onExit = () => {
    exited = true;
  };
  browser.once("exit", onExit);
  const until = Date.now() + timeoutMs;
  try {
    for (;;) {
      if (found(cookieNamesOnDisk(profile))) return "found";
      if (signal?.aborted) return "canceled";
      if (exited) return "closed";
      if (Date.now() >= until) return "timeout";
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, everyMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
        browser.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  } finally {
    browser.off("exit", onExit);
  }
}

/** Asks the browser to quit (it writes its cookies first), and makes it after `graceMs`. */
export function closeBrowser(browser: ChildProcess, graceMs = 15_000): Promise<void> {
  if (browser.exitCode !== null || browser.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => browser.kill("SIGKILL"), graceMs);
    browser.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    browser.kill("SIGTERM");
  });
}

interface DevToolsCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
}

/** DevTools' cookies as the cookie file writer takes them (a session cookie has no expiry). */
export function fromDevToolsCookies(cookies: ReadonlyArray<DevToolsCookie>): CookieLike[] {
  return cookies.map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    expirationDate: cookie.expires > 0 ? cookie.expires : undefined
  }));
}

/** Launch 2: every cookie of the profile, read through DevTools in a headless start of the browser. */
export function readProfileCookies(browser: SignInBrowser, profile: string, timeoutMs = 30_000): Promise<CookieLike[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      browser.executable,
      [
        `--user-data-dir=${profile}`,
        "--profile-directory=Default",
        "--headless=new",
        "--remote-debugging-pipe",
        ...QUIET_START,
        "--disable-extensions",
        "--disable-sync",
        "--no-service-autorun",
        "about:blank"
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
    );
    const input = child.stdio[3] as Writable;
    const output = child.stdio[4] as Readable;
    let settled = false;
    const finish = (error: Error | null, cookies?: CookieLike[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Asked to close; made to when it does not within a few seconds.
      try {
        input.write(`${JSON.stringify({ id: 2, method: "Browser.close" })}\0`);
      } catch {
        // Already gone.
      }
      void closeBrowser(child, 5000).then(() => (error ? reject(error) : resolve(cookies ?? [])));
    };
    const timer = setTimeout(() => finish(new Error("The browser did not answer.")), timeoutMs);
    child.on("error", (error) => finish(error));
    child.on("exit", () => finish(new Error("The browser closed before it gave the cookies.")));
    input.on("error", () => undefined);
    output.setEncoding("utf8");
    let buffer = "";
    output.on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\0"); end >= 0; end = buffer.indexOf("\0")) {
        const message = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const answer = JSON.parse(message) as { id?: number; result?: { cookies?: DevToolsCookie[] }; error?: { message?: string } };
          if (answer.id !== 1) continue;
          if (answer.error || !answer.result?.cookies) finish(new Error(answer.error?.message ?? "No cookies in the answer."));
          else finish(null, fromDevToolsCookies(answer.result.cookies));
        } catch {
          // Not a message of ours.
        }
      }
    });
    input.write(`${JSON.stringify({ id: 1, method: "Storage.getCookies" })}\0`);
  });
}

/** Deletes the profile; the browser's helpers can hold it a moment after it quits. */
export async function removeProfile(profile: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      rmSync(profile, { recursive: true, force: true });
      if (!existsSync(profile)) return;
    } catch {
      // Still held.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
