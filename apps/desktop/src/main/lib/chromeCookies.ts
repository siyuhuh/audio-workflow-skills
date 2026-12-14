import { spawn } from "node:child_process";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { CookieLike } from "./youtubeCookies.js";

/**
 * Reading a Chromium browser's cookie values from (a copy of) its cookie database, on macOS, without
 * starting the browser. No Electron here (`scripts/test-browser-profiles.mjs`).
 *
 * Why (2026-12-14, Siyu: "b站跳转没用"): a Chrome profile in daily use since before Chrome's newer
 * scheme keeps every cookie as `v10`: AES-128-CBC with a key derived from the password Chrome keeps in
 * the login keychain ("Chrome Safe Storage"). A Chrome started on a copy of the database in another
 * folder (`readProfileCookies`) cannot read those (Chrome 159 drops them all as undecryptable), so
 * Studio read no cookies from Siyu's profile and called her signed out of Bilibili. A fresh profile
 * writes `v11`, whose key Chrome keeps to itself; those the browser still reads (`readSiteCookies`).
 *
 * The keychain's password is asked through `/usr/bin/security`, as yt-dlp does. The first time on a
 * Mac, macOS asks whether `security` may use "Chrome Safe Storage" (the login password, then Always
 * Allow); Studio says so before it asks.
 */

/** A row of the `cookies` table, with what is needed to give it back as a cookie. */
export interface CookieRow {
  host: string;
  name: string;
  path: string;
  value: string;
  encrypted: Uint8Array;
  /** Seconds since 1970, `0` for a cookie that ends with the browsing session. */
  expires: number;
  secure: boolean;
  httpOnly: boolean;
}

/** Seconds between Chrome's epoch (1601-01-01) and Unix's. */
const CHROME_EPOCH_SECONDS = 11_644_473_600;

function onSites(host: string, sites: readonly string[]): boolean {
  const bare = host.replace(/^\./, "").toLowerCase();
  return sites.some((site) => bare === site || bare.endsWith(`.${site}`));
}

/** The rows of `sites` in a cookie database, and the database's version (it decides the value's layout). */
export function readCookieRows(database: string, sites: readonly string[]): { version: number; rows: CookieRow[] } {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    let version = 0;
    try {
      version = Number((db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: unknown } | undefined)?.value ?? 0) || 0;
    } catch {
      // A database without `meta` is an old one.
    }
    // `expires_utc` is in microseconds since 1601, too large for a JavaScript number: divided in SQL.
    const rows = db
      .prepare("SELECT host_key, name, path, value, encrypted_value, expires_utc / 1000000 AS expires, is_secure, is_httponly FROM cookies")
      .all() as Array<Record<string, unknown>>;
    return {
      version,
      rows: rows
        .filter((row) => onSites(String(row.host_key ?? ""), sites))
        .map((row) => {
          const expires = Number(row.expires ?? 0);
          return {
            host: String(row.host_key ?? ""),
            name: String(row.name ?? ""),
            path: String(row.path ?? "/") || "/",
            value: typeof row.value === "string" ? row.value : "",
            encrypted: row.encrypted_value instanceof Uint8Array ? row.encrypted_value : new Uint8Array(),
            expires: expires > CHROME_EPOCH_SECONDS ? expires - CHROME_EPOCH_SECONDS : 0,
            secure: Number(row.is_secure ?? 0) === 1,
            httpOnly: Number(row.is_httponly ?? 0) === 1
          };
        })
    };
  } finally {
    db.close();
  }
}

/** The AES key of `v10` values on macOS, from the keychain's password. */
export function macCookieKey(password: string): Buffer {
  return pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
}

/** Whether a value is in the keychain-key form (`v10`). */
export function isV10(row: CookieRow): boolean {
  return row.encrypted.length > 3 && Buffer.from(row.encrypted.subarray(0, 3)).toString("latin1") === "v10";
}

/**
 * A `v10` value in clear, or `null` when the key does not open it. From database version 24 on, the
 * clear text starts with the SHA-256 of the cookie's host, which must match.
 */
export function decryptV10(row: CookieRow, key: Buffer, version: number): string | null {
  if (!isV10(row)) return null;
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    let clear = Buffer.concat([decipher.update(row.encrypted.subarray(3)), decipher.final()]);
    if (version >= 24) {
      if (clear.length < 32 || !clear.subarray(0, 32).equals(createHash("sha256").update(row.host).digest())) return null;
      clear = clear.subarray(32);
    }
    return clear.toString("utf8");
  } catch {
    return null;
  }
}

/**
 * The rows as cookies where Studio can read them itself (plain values, and `v10` ones when `key` is
 * given); `rest` are the rows only the browser can read (`v11`, or a key that did not fit).
 */
export function cookiesFromRows(rows: readonly CookieRow[], version: number, key: Buffer | null): { cookies: CookieLike[]; rest: CookieRow[] } {
  const cookies: CookieLike[] = [];
  const rest: CookieRow[] = [];
  for (const row of rows) {
    const value = row.encrypted.length === 0 ? row.value : key ? decryptV10(row, key, version) : null;
    if (value === null) {
      rest.push(row);
      continue;
    }
    cookies.push({
      name: row.name,
      value,
      domain: row.host,
      path: row.path,
      secure: row.secure,
      httpOnly: row.httpOnly,
      expirationDate: row.expires > 0 ? row.expires : undefined
    });
  }
  return { cookies, rest };
}

/** The same cookie (host, name, path), whatever its value. */
export function cookieKey(cookie: { domain?: string; name: string; path?: string }): string {
  return `${(cookie.domain ?? "").toLowerCase()}\t${cookie.name}\t${cookie.path || "/"}`;
}

/** The keychain's answer when Studio may not (or could not) have the browser's password. */
export class KeychainRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeychainRefused";
  }
}

/** One question to the keychain at a time per item; the key is kept for the rest of Studio's run. */
const keys = new Map<string, Buffer>();
const asking = new Map<string, Promise<Buffer>>();
/** A refusal is remembered until the person asks again (`askKeychainAgain`), so macOS does not ask on every look. */
const refused = new Map<string, string>();
/** Long enough for someone to type the login password into macOS's question. */
const KEYCHAIN_WAIT_MS = 120_000;

/**
 * The key of a browser's `v10` cookies (`<name> Safe Storage`, account `<name>`: "Chrome",
 * "Microsoft Edge", "Brave", "Chromium"). Throws `KeychainRefused` when macOS says no, nobody answers
 * its question in two minutes, or the item is not there.
 */
export function browserCookieKey(keychainName: string, ask: (service: string, account: string) => Promise<string> = askKeychain): Promise<Buffer> {
  const known = keys.get(keychainName);
  if (known) return Promise.resolve(known);
  const refusal = refused.get(keychainName);
  if (refusal) return Promise.reject(new KeychainRefused(refusal));
  const running = asking.get(keychainName);
  if (running) return running;
  const question = ask(`${keychainName} Safe Storage`, keychainName)
    .then((password) => {
      const key = macCookieKey(password);
      keys.set(keychainName, key);
      return key;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      refused.set(keychainName, message);
      throw new KeychainRefused(message);
    })
    .finally(() => asking.delete(keychainName));
  asking.set(keychainName, question);
  return question;
}

/** Lets the next read ask the keychain again after a refusal (the person pressed a key for it). */
export function askKeychainAgain(): void {
  refused.clear();
}

/** The password of a generic keychain item, through `security` (the same way yt-dlp asks). */
export function askKeychain(service: string, account: string, timeoutMs = KEYCHAIN_WAIT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", ["find-generic-password", "-w", "-s", service, "-a", account], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const password = out.replace(/\n$/, "");
      if (code === 0 && password) resolve(password);
      else if (signal) reject(new Error(`No answer from the keychain about "${service}".`));
      // Exit 44: no such item. 51 or 128: refused or canceled at macOS's question.
      else reject(new Error(code === 44 ? `"${service}" is not in the keychain.` : `The keychain refused "${service}" (${err.trim() || `exit ${code}`}).`));
    });
  });
}
