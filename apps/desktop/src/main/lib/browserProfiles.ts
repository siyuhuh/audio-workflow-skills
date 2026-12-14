import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { BrowserProfile, BrowserProfiles } from "../../shared/types.js";
import { cookieDatabaseIn, cookieNamesIn, isDenied, readProfileCookies, removeProfile, type SignInBrowser } from "./signInBrowser.js";
import { browserCookieKey, cookieKey, cookiesFromRows, isV10, readCookieRows } from "./chromeCookies.js";
import type { CookieLike } from "./youtubeCookies.js";

/**
 * The person's own browser profiles (Chrome, Edge, Brave, Chromium), for signing in to YouTube and
 * Bilibili with the account they already use there (Siyu, 2026-12-13: "这个也符合用户的预期").
 * No Electron here, so it can be tried on its own (`scripts/test-browser-profiles.mjs`).
 *
 * - The profiles come from the browser's `Local State` (`profile.info_cache`: the name shown in the
 *   browser's profile menu and the Google account it is signed in to; `profile.last_used`).
 * - Whether a profile is signed in to a site is read from the names in its cookie database (names are
 *   plain text; the values are encrypted).
 * - The values come from a copy of the profile's cookie database, only the site's own cookies. On
 *   macOS a profile in use for years keeps them as `v10`, whose key is the password in the login
 *   keychain ("Chrome Safe Storage"): Studio decrypts those itself (`chromeCookies.ts`), as yt-dlp
 *   does. The first time, macOS asks whether `security` may use that item; Studio says so first.
 *   Values the browser keeps to itself (`v11`, which a fresh profile writes, and everything on
 *   Windows) are read by the browser: started headless on the copy, asked over a pipe
 *   (`readProfileCookies`). A browser started on a copy cannot read `v10` (Chrome 159, 2026-12-14:
 *   it read none of Siyu's 3,618 cookies), which is why Studio first called her signed out.
 * - On macOS 27 (seen on 27.2, 2026-12-13) the system refuses every other app access to the browsers'
 *   folders, with no prompt (`EPERM`), until the app is allowed under Privacy & Security → Full Disk
 *   Access. `denied` says so, and Studio sends the person there.
 */

interface Family {
  id: string;
  name: string;
  /** `keychain`: the name of the browser's item in the login keychain, `<name> Safe Storage`. */
  mac: { app: string; executable: string; data: string; keychain: string };
  windows: { executable: string; data: string } | null;
  linux: { executables: string[]; data: string };
}

const FAMILIES: readonly Family[] = [
  {
    id: "chrome",
    name: "Google Chrome",
    mac: { app: "Google Chrome.app", executable: "Contents/MacOS/Google Chrome", data: "Google/Chrome", keychain: "Chrome" },
    windows: { executable: "Google\\Chrome\\Application\\chrome.exe", data: "Google\\Chrome\\User Data" },
    linux: { executables: ["/usr/bin/google-chrome"], data: ".config/google-chrome" }
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    mac: { app: "Microsoft Edge.app", executable: "Contents/MacOS/Microsoft Edge", data: "Microsoft Edge", keychain: "Microsoft Edge" },
    windows: { executable: "Microsoft\\Edge\\Application\\msedge.exe", data: "Microsoft\\Edge\\User Data" },
    linux: { executables: ["/usr/bin/microsoft-edge"], data: ".config/microsoft-edge" }
  },
  {
    id: "brave",
    name: "Brave",
    mac: { app: "Brave Browser.app", executable: "Contents/MacOS/Brave Browser", data: "BraveSoftware/Brave-Browser", keychain: "Brave" },
    windows: { executable: "BraveSoftware\\Brave-Browser\\Application\\brave.exe", data: "BraveSoftware\\Brave-Browser\\User Data" },
    linux: { executables: ["/usr/bin/brave-browser"], data: ".config/BraveSoftware/Brave-Browser" }
  },
  {
    id: "chromium",
    name: "Chromium",
    mac: { app: "Chromium.app", executable: "Contents/MacOS/Chromium", data: "Chromium", keychain: "Chromium" },
    windows: null,
    linux: { executables: ["/usr/bin/chromium", "/usr/bin/chromium-browser"], data: ".config/chromium" }
  }
];

export interface InstalledBrowser extends SignInBrowser {
  id: string;
  /** The `.app` on macOS, opened through Launch Services so the browser runs as itself. */
  app: string | null;
  /** The browser's user data folder: `Local State` and one folder per profile. */
  dataDir: string;
  /** macOS: the name of its key's item in the login keychain (see `chromeCookies.ts`). */
  keychain?: string | null;
}

/** The Chromium browsers installed here, Chrome first. */
export function installedBrowsers(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = existsSync,
  home: string = homedir()
): InstalledBrowser[] {
  const found: InstalledBrowser[] = [];
  for (const family of FAMILIES) {
    if (platform === "darwin") {
      for (const folder of ["/Applications", path.join(home, "Applications")]) {
        const app = path.join(folder, family.mac.app);
        const executable = path.join(app, family.mac.executable);
        if (exists(executable)) {
          found.push({
            id: family.id,
            name: family.name,
            executable,
            app,
            dataDir: path.join(home, "Library", "Application Support", family.mac.data),
            keychain: family.mac.keychain
          });
          break;
        }
      }
    } else if (platform === "win32") {
      if (!family.windows || !env.LOCALAPPDATA) continue;
      const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((root): root is string => Boolean(root));
      const executable = roots.map((root) => path.win32.join(root, family.windows!.executable)).find(exists);
      if (executable) found.push({ id: family.id, name: family.name, executable, app: null, dataDir: path.win32.join(env.LOCALAPPDATA, family.windows.data) });
    } else {
      const executable = family.linux.executables.find(exists);
      if (executable) found.push({ id: family.id, name: family.name, executable, app: null, dataDir: path.join(home, family.linux.data) });
    }
  }
  return found;
}

/** The profiles a `Local State` lists, in the browser's own order, and the one used last. */
export function profilesFromLocalState(text: string): { profiles: Array<{ dir: string; name: string; account: string | null }>; lastUsed: string | null } {
  let state: { profile?: { info_cache?: Record<string, { name?: unknown; user_name?: unknown }>; profiles_order?: unknown; last_used?: unknown; last_active_profiles?: unknown } };
  try {
    state = JSON.parse(text) as typeof state;
  } catch {
    return { profiles: [], lastUsed: null };
  }
  const cache = state.profile?.info_cache ?? {};
  const listed = Array.isArray(state.profile?.profiles_order) ? (state.profile.profiles_order as unknown[]).filter((dir): dir is string => typeof dir === "string") : [];
  const dirs = [...listed.filter((dir) => dir in cache), ...Object.keys(cache).filter((dir) => !listed.includes(dir))];
  const profiles = dirs.map((dir) => {
    const info = cache[dir] ?? {};
    const name = typeof info.name === "string" && info.name.trim() ? info.name.trim() : dir;
    const account = typeof info.user_name === "string" && info.user_name.trim() ? info.user_name.trim() : null;
    return { dir, name, account };
  });
  const active = Array.isArray(state.profile?.last_active_profiles) ? (state.profile.last_active_profiles as unknown[]) : [];
  const last = typeof state.profile?.last_used === "string" ? state.profile.last_used : typeof active[0] === "string" ? (active[0] as string) : null;
  return { profiles, lastUsed: last && dirs.includes(last) ? last : dirs.includes("Default") ? "Default" : dirs[0] ?? null };
}

/**
 * Every profile of every browser here. `denied` when the system would not let Studio read a
 * browser's folder (the list is then missing that browser's profiles). The profile used last in the
 * first browser that has profiles is marked, so it can be chosen for the person.
 */
export function listBrowserProfiles(browsers: InstalledBrowser[] = installedBrowsers()): BrowserProfiles {
  const profiles: BrowserProfile[] = [];
  let denied = false;
  let marked = false;
  for (const browser of browsers) {
    let text: string;
    try {
      text = readFileSync(path.join(browser.dataDir, "Local State"), "utf-8");
    } catch (error) {
      if (isDenied(error)) denied = true;
      continue;
    }
    const { profiles: found, lastUsed } = profilesFromLocalState(text);
    for (const profile of found) {
      const last = !marked && profile.dir === lastUsed;
      profiles.push({ browser: browser.id, browserName: browser.name, dir: profile.dir, name: profile.name, account: profile.account, lastUsed: last });
    }
    if (found.length) marked = true;
  }
  return { profiles, denied, browsers: browsers.map((browser) => browser.name) };
}

export function browserById(id: string, browsers: InstalledBrowser[] = installedBrowsers()): InstalledBrowser | null {
  return browsers.find((browser) => browser.id === id) ?? null;
}

/** The folder of one profile, or `null` for a name that could leave the browser's folder. */
export function profileFolder(browser: InstalledBrowser, dir: string): string | null {
  if (!dir || dir.includes("/") || dir.includes("\\") || dir === "." || dir === "..") return null;
  return path.join(browser.dataDir, dir);
}

export type ProfileState = "signed-in" | "signed-out" | "denied" | "gone";

/** Whether a profile holds a site's sign-in, from its cookie names. */
export function profileState(
  browser: InstalledBrowser,
  dir: string,
  signedIn: (cookies: Array<{ domain: string; name: string }>) => boolean
): ProfileState {
  const folder = profileFolder(browser, dir);
  if (!folder) return "gone";
  try {
    if (!statSync(folder).isDirectory()) return "gone";
    // The folder itself can be listed by name while what is inside is refused; read the database.
    return signedIn(cookieNamesIn(folder)) ? "signed-in" : "signed-out";
  } catch (error) {
    return isDenied(error) ? "denied" : "gone";
  }
}

export interface SiteCookies {
  /** The site's cookies with their values. */
  cookies: CookieLike[];
  /** The site's cookies that neither Studio nor the browser could read. */
  unread: number;
  /** Why the keychain gave no key, when it was needed and did not. */
  refused: string | null;
}

export interface ReadOptions {
  platform?: NodeJS.Platform;
  /** The key of `v10` values (macOS), by the browser's keychain name. */
  key?: (keychainName: string) => Promise<Buffer>;
  /** The browser's own read of a copied profile folder (`readProfileCookies`). */
  browserRead?: (browser: InstalledBrowser, copy: string) => Promise<CookieLike[]>;
}

/**
 * A site's cookies from a profile, values and all, from a copy of the profile's cookie database (the
 * browser can stay open meanwhile). Values Studio can read itself are read here (`v10` with the key
 * from the keychain, on macOS); the rest by the browser, started once, headless, on the copy (a second
 * or two). Only cookies of `sites` are given back.
 */
export async function readSiteCookies(browser: InstalledBrowser, dir: string, sites: readonly string[], options: ReadOptions = {}): Promise<SiteCookies> {
  const platform = options.platform ?? process.platform;
  const folder = profileFolder(browser, dir);
  if (!folder) throw new Error("No such profile.");
  const database = cookieDatabaseIn(folder);
  if (!database) return { cookies: [], unread: 0, refused: null };
  const copy = mkdtempSync(path.join(tmpdir(), "vocalflow-profile-"));
  try {
    const target = path.join(copy, "Default", path.relative(folder, database));
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    copyFileSync(database, target);
    const { version, rows } = readCookieRows(target, sites);
    let key: Buffer | null = null;
    let refused: string | null = null;
    if (platform === "darwin" && browser.keychain && rows.some(isV10)) {
      try {
        key = await (options.key ?? browserCookieKey)(browser.keychain);
      } catch (error) {
        refused = error instanceof Error ? error.message : String(error);
      }
    }
    const { cookies, rest } = cookiesFromRows(rows, version, key);
    if (rest.length === 0) return { cookies, unread: 0, refused };
    // Windows keeps the key that the cookies are encrypted with in `Local State`; macOS and Linux
    // keep it in the system's keychain, so their `Local State` is not copied (it also names the
    // person's other profiles, which the copy has no use for).
    if (platform === "win32") copyFileSync(path.join(browser.dataDir, "Local State"), path.join(copy, "Local State"));
    let fromBrowser: CookieLike[] = [];
    try {
      fromBrowser = await (options.browserRead ?? readProfileCookies)(browser, copy);
    } catch (error) {
      if (!cookies.length) throw error;
    }
    const have = new Set(cookies.map(cookieKey));
    const byKey = new Map(fromBrowser.filter((cookie) => onSites(cookie.domain ?? "", sites)).map((cookie) => [cookieKey(cookie), cookie]));
    let unread = 0;
    for (const row of rest) {
      const found = byKey.get(cookieKey({ domain: row.host, name: row.name, path: row.path }));
      if (found && !have.has(cookieKey(found))) {
        cookies.push(found);
        have.add(cookieKey(found));
      } else if (!found) {
        unread += 1;
      }
    }
    return { cookies, unread, refused };
  } finally {
    await removeProfile(copy);
  }
}

function onSites(domain: string, sites: readonly string[]): boolean {
  const host = domain.replace(/^\./, "").toLowerCase();
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

/**
 * A fingerprint of a site's sign-in cookies as the profile holds them now (`null` when it holds none),
 * so a sign-in that renews cookies already there can be told from no change at all. Throws as
 * `profileState` reads, when the system refuses the folder.
 */
export function signInStamp(browser: InstalledBrowser, dir: string, site: string, names: readonly string[]): string | null {
  const folder = profileFolder(browser, dir);
  const database = folder ? cookieDatabaseIn(folder) : null;
  if (!database) return null;
  const copy = path.join(tmpdir(), `vocalflow-stamp-${process.pid}-${Date.now()}.sqlite`);
  try {
    copyFileSync(database, copy);
    const rows = readCookieRows(copy, [site]).rows.filter((row) => names.includes(row.name));
    if (!rows.length) return null;
    const hash = createHash("sha256");
    for (const row of rows.sort((a, b) => cookieKey({ domain: a.host, name: a.name, path: a.path }).localeCompare(cookieKey({ domain: b.host, name: b.name, path: b.path })))) {
      hash.update(`${row.host}\t${row.name}\t${row.path}\t${row.value}\t`).update(row.encrypted).update("\n");
    }
    return hash.digest("hex");
  } catch (error) {
    if (isDenied(error)) throw error;
    return null;
  } finally {
    rmSync(copy, { force: true });
  }
}

/**
 * Opens a page in one of the person's profiles, in their running browser (or starts it). On macOS
 * through `open -n`, so the browser is started by Launch Services as itself: a browser started as
 * Studio's child would count as Studio for the system's guard on its own folder. A browser already
 * running takes the page over from that second start, which then quits.
 */
export function openInProfile(browser: InstalledBrowser, dir: string, url: string): void {
  if (!profileFolder(browser, dir)) return;
  const args = [`--profile-directory=${dir}`, url];
  const child =
    process.platform === "darwin" && browser.app
      ? spawn("/usr/bin/open", ["-n", "-a", browser.app, "--args", ...args], { stdio: "ignore", detached: true })
      : spawn(browser.executable, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

/** macOS's Privacy & Security → Full Disk Access, where Studio must be let in to read a browser's profiles. */
export const FULL_DISK_ACCESS_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";
