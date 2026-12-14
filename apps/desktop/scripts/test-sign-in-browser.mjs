import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

// Signing in in the person's own browser (src/main/lib/signInBrowser.ts), which YouTube's sign-in
// uses because Google refuses windows inside an app.
//   node apps/desktop/scripts/test-sign-in-browser.mjs          the rules only
//   node apps/desktop/scripts/test-sign-in-browser.mjs --live   also both launches with the real
//     browser of this computer: a window opens on youtube.com for about half a minute, no account.
const load = async (file) => {
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
};
const browserTools = await load("../src/main/lib/signInBrowser.ts");
const { closeBrowser, findSignInBrowser, fromDevToolsCookies, openSignInWindow, readProfileCookies, removeProfile, waitForCookies } =
  browserTools;
const { netscapeCookies } = await load("../src/main/lib/youtubeCookies.ts");

// Which browser: Chrome first, then Edge, Brave, Chromium; none gives null.
const only = (...files) => (file) => files.includes(file);
const home = os.homedir();
assert.equal(findSignInBrowser("darwin", {}, () => false), null);
assert.deepEqual(findSignInBrowser("darwin", {}, only("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")), {
  name: "Microsoft Edge",
  executable: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
});
assert.equal(
  findSignInBrowser(
    "darwin",
    {},
    only(
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    )
  ).name,
  "Brave",
  "a browser in /Applications comes before one in ~/Applications"
);
assert.equal(
  findSignInBrowser("win32", { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, only("C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe"))
    .executable,
  "C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe"
);
assert.equal(findSignInBrowser("linux", {}, only("/usr/bin/chromium")).name, "Chromium");

// DevTools' cookies: a session cookie has expires -1 and gets no expiry in the file.
const read = fromDevToolsCookies([
  { name: "SAPISID", value: "a/b", domain: ".youtube.com", path: "/", expires: 1893456000.25, httpOnly: false, secure: true },
  { name: "YSC", value: "s", domain: ".youtube.com", path: "/", expires: -1, httpOnly: true, secure: true }
]);
assert.equal(read[0].expirationDate, 1893456000.25);
assert.equal(read[1].expirationDate, undefined);
assert.ok(netscapeCookies(read).includes(".youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\ta/b"));
assert.ok(netscapeCookies(read).includes(".youtube.com\tTRUE\t/\tTRUE\t0\tYSC\ts"));
console.log("rules: ok");

if (process.argv.includes("--live")) {
  const browser = findSignInBrowser();
  assert.ok(browser, "no Chrome, Edge, Brave or Chromium on this computer");
  const scratch = mkdtempSync(path.join(os.tmpdir(), "vocalflow-sign-in-"));
  const profile = path.join(scratch, "browser");
  try {
    // Quit by the person before anything is written: "closed".
    let window = openSignInWindow(browser, profile, "about:blank");
    setTimeout(() => window.kill("SIGTERM"), 3000);
    assert.equal(await waitForCookies(profile, window, () => false, { timeoutMs: 30_000, everyMs: 500 }), "closed");
    await removeProfile(profile);

    // Canceled: Studio's cancel key.
    window = openSignInWindow(browser, profile, "about:blank");
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 2000);
    assert.equal(await waitForCookies(profile, window, () => false, { timeoutMs: 30_000, signal: cancel.signal }), "canceled");
    await closeBrowser(window);
    await removeProfile(profile);

    // Both launches, with a cookie YouTube sets for anyone (an account's cookies are found the same way).
    const started = Date.now();
    window = openSignInWindow(browser, profile, "https://www.youtube.com/");
    const visitor = (cookies) => cookies.some(({ domain, name }) => /(^|\.)youtube\.com$/.test(domain) && name === "VISITOR_INFO1_LIVE");
    assert.equal(await waitForCookies(profile, window, visitor, { timeoutMs: 90_000 }), "found");
    console.log(`  on disk after ${Math.round((Date.now() - started) / 1000)} s`);
    await closeBrowser(window);
    const cookies = await readProfileCookies(browser, profile);
    const kept = cookies.find((cookie) => cookie.name === "VISITOR_INFO1_LIVE");
    assert.ok(kept && kept.value.length > 0, "the headless launch gives the cookie's value");
    assert.ok(netscapeCookies(cookies).includes("\tVISITOR_INFO1_LIVE\t"));
    await removeProfile(profile);
    assert.ok(!existsSync(profile), "the profile is deleted");
    console.log(`live (${browser.name}): ok, ${cookies.length} cookies read back`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
