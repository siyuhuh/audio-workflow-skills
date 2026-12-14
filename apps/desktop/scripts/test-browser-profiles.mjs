import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createCipheriv, createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// Signing in with a profile of the person's own browser (src/main/lib/browserProfiles.ts and
// profileSignIn.ts).
//   node apps/desktop/scripts/test-browser-profiles.mjs          the rules, on made-up profiles
//   node apps/desktop/scripts/test-browser-profiles.mjs --live   also with this computer's Chrome on
//     a browser folder of the test's own (never the person's): Chrome opens YouTube in one profile,
//     a second start hands Bilibili to the running Chrome in another profile, and the cookies are read
//     back from a copy while Chrome is open. About a minute; windows show meanwhile.
//   It also says what the person's own Chrome looks like to it (profiles, or that the system refused).

// The modules import each other, so they are written out as .js beside each other and imported.
const built = mkdtempSync(path.join(os.tmpdir(), "vocalflow-test-profiles-"));
for (const name of ["browserProfiles", "chromeCookies", "profileSignIn", "signInBrowser", "youtubeCookies"]) {
  const source = readFileSync(new URL(`../src/main/lib/${name}.ts`, import.meta.url), "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(path.join(built, `${name}.js`), output);
}
const load = (name) => import(pathToFileURL(path.join(built, `${name}.js`)).href);
const profiles = await load("browserProfiles");
const signIn = await load("profileSignIn");
const crypt = await load("chromeCookies");
const { installedBrowsers, listBrowserProfiles, profileFolder, profileState, profilesFromLocalState, readSiteCookies } = profiles;

const scratch = mkdtempSync(path.join(os.tmpdir(), "vocalflow-test-profiles-data-"));
const cleanUp = () => {
  rmSync(built, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
};

try {
  // Which browsers: Chrome first, its .app and data folder; none gives none.
  const home = "/Users/someone";
  const only = (...files) => (file) => files.includes(file);
  assert.deepEqual(installedBrowsers("darwin", {}, () => false, home), []);
  const [chrome] = installedBrowsers("darwin", {}, only("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), home);
  assert.equal(chrome.id, "chrome");
  assert.equal(chrome.app, "/Applications/Google Chrome.app");
  assert.equal(chrome.dataDir, "/Users/someone/Library/Application Support/Google/Chrome");
  assert.deepEqual(
    installedBrowsers(
      "darwin",
      {},
      only("/Users/someone/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
      home
    ).map((browser) => browser.id),
    ["chrome", "brave"]
  );
  const [edge] = installedBrowsers(
    "win32",
    { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" },
    only("C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"),
    home
  );
  assert.equal(edge.dataDir, "C:\\Users\\a\\AppData\\Local\\Microsoft\\Edge\\User Data");

  // Local State: the browser's order, the name and Google account of each, the one used last.
  const state = {
    profile: {
      info_cache: {
        "Profile 2": { name: "Work", user_name: "" },
        Default: { name: "Person 1", user_name: "someone@example.com" },
        "Profile 3": { name: "  " }
      },
      profiles_order: ["Default", "Profile 2"],
      last_used: "Profile 2"
    }
  };
  assert.deepEqual(profilesFromLocalState(JSON.stringify(state)), {
    profiles: [
      { dir: "Default", name: "Person 1", account: "someone@example.com" },
      { dir: "Profile 2", name: "Work", account: null },
      { dir: "Profile 3", name: "Profile 3", account: null }
    ],
    lastUsed: "Profile 2"
  });
  assert.equal(profilesFromLocalState(JSON.stringify({ profile: { ...state.profile, last_used: "Gone" } })).lastUsed, "Default");
  assert.deepEqual(profilesFromLocalState("not json"), { profiles: [], lastUsed: null });

  // A made-up browser folder: two browsers, the second one's Local State refused by the system.
  const made = (id, name) => ({ id, name, executable: "/bin/false", app: null, dataDir: path.join(scratch, id) });
  const first = made("chrome", "Google Chrome");
  const second = made("brave", "Brave");
  mkdirSync(path.join(first.dataDir, "Default", "Network"), { recursive: true });
  mkdirSync(path.join(first.dataDir, "Profile 2"), { recursive: true });
  writeFileSync(path.join(first.dataDir, "Local State"), JSON.stringify(state));
  mkdirSync(second.dataDir, { recursive: true });
  writeFileSync(path.join(second.dataDir, "Local State"), JSON.stringify(state));
  const listed = listBrowserProfiles([first]);
  assert.equal(listed.denied, false);
  assert.deepEqual(listed.profiles.map((profile) => [profile.browser, profile.dir, profile.lastUsed]), [
    ["chrome", "Default", false],
    ["chrome", "Profile 2", true],
    ["chrome", "Profile 3", false]
  ]);
  chmodSync(path.join(second.dataDir, "Local State"), 0o000);
  const refused = listBrowserProfiles([first, second]);
  assert.equal(refused.denied, true, "a Local State the system refuses says so");
  assert.equal(refused.profiles.length, 3, "and the other browser's profiles are still listed");
  chmodSync(path.join(second.dataDir, "Local State"), 0o600);
  assert.equal(listBrowserProfiles([second, first]).profiles.filter((profile) => profile.lastUsed).length, 1, "one profile is marked");

  // A profile name never leaves the browser's folder.
  assert.equal(profileFolder(first, "../x"), null);
  assert.equal(profileFolder(first, ".."), null);
  assert.equal(profileFolder(first, "Profile 2"), path.join(first.dataDir, "Profile 2"));

  // Signed in or not, from the cookie names; a folder the system refuses says so.
  const database = new DatabaseSync(path.join(first.dataDir, "Default", "Network", "Cookies"));
  database.exec("CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)");
  database.exec("INSERT INTO cookies VALUES ('.youtube.com', 'VISITOR_INFO1_LIVE', x'00'), ('.bilibili.com', 'SESSDATA', x'00')");
  database.close();
  const youtubeNames = (cookies) => cookies.some(({ domain, name }) => /youtube\.com$/.test(domain) && name === "SAPISID");
  assert.equal(profileState(first, "Default", youtubeNames), "signed-out");
  const again = new DatabaseSync(path.join(first.dataDir, "Default", "Network", "Cookies"));
  again.exec("INSERT INTO cookies VALUES ('.youtube.com', 'SAPISID', x'00')");
  again.close();
  assert.equal(profileState(first, "Default", youtubeNames), "signed-in");
  assert.equal(profileState(first, "Nobody", youtubeNames), "gone");
  assert.equal(profileState(first, "Profile 2", youtubeNames), "signed-out", "a profile with no cookies yet");
  chmodSync(path.join(first.dataDir, "Default", "Network", "Cookies"), 0o000);
  assert.equal(profileState(first, "Default", youtubeNames), "denied");
  chmodSync(path.join(first.dataDir, "Default", "Network", "Cookies"), 0o600);

  // Which profile a site uses is kept per site and forgotten on sign-out.
  const userData = path.join(scratch, "userData");
  assert.equal(signIn.chosenProfile(userData, "youtube"), null);
  signIn.chooseProfile(userData, "youtube", "chrome", "Profile 2");
  assert.deepEqual(signIn.chosenProfile(userData, "youtube"), { browser: "chrome", dir: "Profile 2" });
  assert.equal(signIn.chosenProfile(userData, "bilibili"), null);
  assert.equal((Number.parseInt(spawnSync("stat", ["-f", "%Lp", path.join(userData, "youtube-sign-in", "profile.json")]).stdout, 8) & 0o077) === 0, true);
  signIn.forgetProfile(userData, "youtube");
  assert.equal(signIn.chosenProfile(userData, "youtube"), null);
  console.log("rules: ok");

  // Values: a profile in use for years keeps them as `v10` (macOS: AES-128-CBC, the key from the
  // keychain's password; from database version 24 the clear text starts with the SHA-256 of the
  // host). Siyu's Chrome holds only those, and a browser started on a copy reads none of them
  // (2026-12-14), so Studio decrypts them itself; `v11` ones are left to the browser.
  const password = "test-password";
  const key = crypt.macCookieKey(password);
  const v10 = (host, value, withHash = true) => {
    const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    const clear = Buffer.concat([withHash ? createHash("sha256").update(host).digest() : Buffer.alloc(0), Buffer.from(value)]);
    return Buffer.concat([Buffer.from("v10"), cipher.update(clear), cipher.final()]);
  };
  const expiresUnix = 1_800_000_000;
  const valuesBrowser = { id: "chrome", name: "Google Chrome", executable: "/bin/false", app: null, dataDir: path.join(scratch, "values"), keychain: "Test" };
  const makeDatabase = (dir, version, rows) => {
    mkdirSync(path.join(valuesBrowser.dataDir, dir), { recursive: true });
    const file = path.join(valuesBrowser.dataDir, dir, "Cookies");
    rmSync(file, { force: true });
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE meta (key TEXT, value TEXT)");
    db.prepare("INSERT INTO meta VALUES ('version', ?)").run(String(version));
    db.exec(
      "CREATE TABLE cookies (host_key TEXT, name TEXT, path TEXT, value TEXT, encrypted_value BLOB, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER)"
    );
    const insert = db.prepare(`INSERT INTO cookies VALUES (?, ?, '/', ?, ?, (? + 11644473600) * 1000000, 1, 0)`);
    for (const [host, name, value, encrypted, expires] of rows) insert.run(host, name, value, encrypted, expires);
    db.close();
  };
  const v11 = Buffer.concat([Buffer.from("v11"), Buffer.alloc(32, 7)]);
  makeDatabase("Default", 24, [
    [".bilibili.com", "SESSDATA", "", v10(".bilibili.com", "session-value"), expiresUnix],
    [".bilibili.com", "DedeUserID", "", v10(".bilibili.com", "12345"), expiresUnix],
    ["www.bilibili.com", "plain", "plain-value", Buffer.alloc(0), 0],
    [".bilibili.com", "newer", "", v11, expiresUnix],
    [".youtube.com", "SAPISID", "", v10(".youtube.com", "not-this-site"), expiresUnix]
  ]);
  const browserGives = async () => [{ name: "newer", value: "from-the-browser", domain: ".bilibili.com", path: "/" }];
  const good = { platform: "darwin", key: async (name) => (assert.equal(name, "Test"), key), browserRead: browserGives };
  const read = await profiles.readSiteCookies(valuesBrowser, "Default", ["bilibili.com"], good);
  const byName = Object.fromEntries(read.cookies.map((cookie) => [cookie.name, cookie]));
  assert.deepEqual(Object.keys(byName).sort(), ["DedeUserID", "SESSDATA", "newer", "plain"], "only the site's cookies");
  assert.equal(byName.SESSDATA.value, "session-value", "a v10 value is decrypted");
  assert.equal(byName.SESSDATA.expirationDate, expiresUnix, "its expiry in Unix seconds");
  assert.equal(byName.plain.value, "plain-value");
  assert.equal(byName.plain.expirationDate, undefined, "a session cookie has no expiry");
  assert.equal(byName.newer.value, "from-the-browser", "a v11 value comes from the browser");
  assert.equal(read.unread, 0);
  assert.equal(read.refused, null);
  // Nothing left for the browser: it is not started.
  makeDatabase("Profile 2", 24, [[".bilibili.com", "SESSDATA", "", v10(".bilibili.com", "s"), expiresUnix]]);
  let started = 0;
  const alone = await profiles.readSiteCookies(valuesBrowser, "Profile 2", ["bilibili.com"], { ...good, browserRead: async () => (started++, []) });
  assert.equal(alone.cookies.length, 1);
  assert.equal(started, 0, "the browser is not started when Studio read everything");
  // A wrong key, or a keychain that says no: those values are counted as unread, never dropped silently.
  const wrong = await profiles.readSiteCookies(valuesBrowser, "Default", ["bilibili.com"], { ...good, key: async () => crypt.macCookieKey("other") });
  assert.deepEqual(wrong.cookies.map((cookie) => cookie.name).sort(), ["newer", "plain"]);
  assert.equal(wrong.unread, 2);
  const no = await profiles.readSiteCookies(valuesBrowser, "Default", ["bilibili.com"], {
    ...good,
    key: async () => {
      throw new Error("The keychain refused it.");
    }
  });
  assert.equal(no.unread, 2);
  assert.equal(no.refused, "The keychain refused it.");
  // Not macOS: no keychain; the browser reads what Studio cannot.
  const elsewhere = await profiles.readSiteCookies(valuesBrowser, "Default", ["bilibili.com"], { ...good, platform: "win32", key: async () => assert.fail("no keychain there") }).catch((error) => error);
  assert.ok(elsewhere instanceof Error || elsewhere.unread === 2);
  // Before version 24 there is no host hash; a hash that does not match the host is refused.
  const row = (host, encrypted) => ({ host, name: "n", path: "/", value: "", encrypted, expires: 0, secure: false, httpOnly: false });
  assert.equal(crypt.decryptV10(row(".bilibili.com", v10(".bilibili.com", "old", false)), key, 23), "old");
  assert.equal(crypt.decryptV10(row(".example.com", v10(".bilibili.com", "moved")), key, 24), null);
  assert.equal(crypt.decryptV10(row(".bilibili.com", v11), key, 24), null);
  // The keychain is asked once; a refusal is kept until the person asks again.
  let asked = 0;
  const ask = async () => (asked++, password);
  const [first1, second1] = await Promise.all([crypt.browserCookieKey("Once", ask), crypt.browserCookieKey("Once", ask)]);
  assert.ok(first1.equals(key) && second1.equals(key));
  await crypt.browserCookieKey("Once", ask);
  assert.equal(asked, 1, "one question to the keychain per run");
  let refusals = 0;
  const refuse = async () => {
    refusals++;
    throw new Error("User canceled.");
  };
  await assert.rejects(crypt.browserCookieKey("Refuse", refuse), (error) => error.name === "KeychainRefused");
  await assert.rejects(crypt.browserCookieKey("Refuse", refuse));
  assert.equal(refusals, 1, "not asked again on every look");
  crypt.askKeychainAgain();
  await assert.rejects(crypt.browserCookieKey("Refuse", refuse));
  assert.equal(refusals, 2, "asked again once the person pressed for it");

  // A renewed sign-in is told from no change (the sign-in cookies' fingerprint).
  const stamp = () => profiles.signInStamp(valuesBrowser, "Default", "bilibili.com", ["SESSDATA", "DedeUserID"]);
  const before = stamp();
  assert.ok(before);
  assert.equal(stamp(), before, "the same cookies give the same stamp");
  makeDatabase("Default", 24, [
    [".bilibili.com", "SESSDATA", "", v10(".bilibili.com", "a-new-session"), expiresUnix],
    [".bilibili.com", "DedeUserID", "", v10(".bilibili.com", "12345"), expiresUnix]
  ]);
  assert.notEqual(stamp(), before, "a new session changes it");
  assert.equal(profiles.signInStamp(valuesBrowser, "Profile 2", "bilibili.com", ["DedeUserID"]), null, "no sign-in cookies, no stamp");

  // The status: a profile whose sign-in cannot be read is "unreadable", never "signed out".
  // (profileSignIn finds the browser among those installed, so this needs Chrome in Applications.)
  const realChrome = installedBrowsers().find((browser) => browser.id === "chrome");
  if (realChrome) {
    const home = process.env.HOME;
    process.env.HOME = path.join(scratch, "home");
    try {
      const chromeData = path.join(process.env.HOME, "Library", "Application Support", "Google", "Chrome");
      mkdirSync(path.join(chromeData, "Default"), { recursive: true });
      writeFileSync(path.join(chromeData, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Person 1" } } } }));
      const source = path.join(valuesBrowser.dataDir, "Default", "Cookies");
      writeFileSync(path.join(chromeData, "Default", "Cookies"), readFileSync(source));
      const data = path.join(scratch, "userData-values");
      signIn.chooseProfile(data, "bilibili", "chrome", "Default");
      assert.equal(signIn.profileSignInStatus(data, "bilibili").state, "signed-in", "by the names");
      const refusedKey = { platform: "darwin", key: async () => Promise.reject(new Error("The keychain refused it.")), browserRead: async () => [] };
      await assert.rejects(signIn.profileCookies(data, "bilibili", refusedKey), (error) => error.name === "ProfileUnreadable");
      assert.equal(signIn.profileSignInStatus(data, "bilibili").state, "unreadable");
      assert.equal(signIn.profileReadProblem("bilibili"), "The keychain refused it.");
      const cookies = await signIn.profileCookies(data, "bilibili", { platform: "darwin", key: async () => key, browserRead: async () => [] });
      assert.equal(cookies.find((cookie) => cookie.name === "SESSDATA").value, "a-new-session");
      assert.equal(signIn.profileSignInStatus(data, "bilibili").state, "signed-in");
      signIn.forgetProfile(data, "bilibili");
    } finally {
      process.env.HOME = home;
    }
  }
  console.log("values: ok");

  // What the person's own browsers look like to this process (nothing is read but the names).
  const mine = listBrowserProfiles();
  console.log(
    `this computer: ${mine.browsers.join(", ") || "no Chromium browser"}; ` +
      (mine.denied ? "the system refused to let this process read a browser's profiles; " : "") +
      `${mine.profiles.length} profile(s) readable`
  );

  if (process.argv.includes("--live")) {
    const [real] = installedBrowsers();
    assert.ok(real?.app, "the live test needs Chrome, Edge, Brave or Chromium in Applications");
    const browserHome = path.join(scratch, "browser");
    const test = { ...real, dataDir: browserHome };
    const start = (dir, url) =>
      spawnSync("/usr/bin/open", ["-n", "-a", real.app, "--args", `--user-data-dir=${browserHome}`, "--no-first-run", "--no-default-browser-check", `--profile-directory=${dir}`, url]);
    const has = (dir, site, name) => {
      try {
        return profiles.profileState(test, dir, (cookies) => cookies.some((cookie) => cookie.domain.endsWith(site) && (!name || cookie.name === name))) === "signed-in";
      } catch {
        return false;
      }
    };
    const until = async (what, test, seconds) => {
      const end = Date.now() + seconds * 1000;
      while (!test()) {
        assert.ok(Date.now() < end, `${what} within ${seconds} s`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return Math.round((seconds * 1000 - (end - Date.now())) / 1000);
    };
    // Matched without the leading dashes, which pgrep and pkill would read as an option of theirs.
    const pattern = `user-data-dir=${browserHome}`;
    const quit = () => spawnSync("/usr/bin/pkill", ["-TERM", "-f", pattern]);
    try {
      start("Profile 1", "https://www.youtube.com/");
      const first = await until("YouTube's cookies on disk in Profile 1", () => has("Profile 1", "youtube.com", "VISITOR_INFO1_LIVE"), 90);
      console.log(`live: Profile 1 has YouTube's visitor cookie on disk after about ${first} s`);
      // A second start with another profile hands the page to the running browser and quits.
      start("Profile 2", "https://www.bilibili.com/");
      const second = await until("Bilibili's cookies on disk in Profile 2", () => has("Profile 2", "bilibili.com", null), 90);
      console.log(`live: the running browser opened Bilibili in Profile 2; on disk after about ${second} s`);
      const browsers = spawnSync("/usr/bin/pgrep", ["-f", pattern]).stdout.toString().trim().split("\n").filter(Boolean);
      assert.ok(browsers.length > 0, "the browser is still running");
      // Read while that browser stays open, from a copy, by the browser itself.
      const { cookies } = await readSiteCookies(test, "Profile 1", ["youtube.com", "google.com"]);
      const visitor = cookies.find((cookie) => cookie.name === "VISITOR_INFO1_LIVE");
      assert.ok(visitor?.value, "the visitor cookie comes back with its value");
      assert.ok(cookies.every((cookie) => /(^|\.)(youtube|google)\.com$/.test(cookie.domain.replace(/^\./, ""))), "only the site's cookies");
      const { cookies: bilibili } = await readSiteCookies(test, "Profile 2", ["bilibili.com"]);
      assert.ok(bilibili.length > 0 && bilibili.every((cookie) => cookie.value !== ""), "Bilibili's cookies come back with values");
      const list = listBrowserProfiles([test]);
      assert.deepEqual(list.profiles.map((profile) => profile.dir).sort(), ["Profile 1", "Profile 2"]);
      console.log(`live: read ${cookies.length} YouTube/Google and ${bilibili.length} Bilibili cookies with values while the browser ran; profiles listed: ${list.profiles.length}`);
    } finally {
      quit();
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    assert.equal(spawnSync("/usr/bin/pgrep", ["-f", pattern]).status, 1, "the test's browser has quit");
    console.log("live: ok");
  }
} finally {
  cleanUp();
}
assert.ok(!existsSync(built));
