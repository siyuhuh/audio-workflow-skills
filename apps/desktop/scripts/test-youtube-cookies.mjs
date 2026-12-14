import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

// The cookies file of Studio's YouTube sign-in (src/main/lib/youtubeCookies.ts).
const source = ts.transpileModule(readFileSync(new URL("../src/main/lib/youtubeCookies.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const {
  BILIBILI_SIGN_IN_SITES,
  bilibiliSignedIn,
  cookieHeader,
  isYoutubeUrl,
  netscapeCookies,
  parseNetscapeCookies,
  plainChromeAgent,
  signedInCookies
} = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const cookies = [
  { domain: ".youtube.com", path: "/", secure: true, expirationDate: 1893456000.5, name: "SAPISID", value: "abc/def" },
  { domain: "www.youtube.com", path: "/", secure: true, name: "YSC", value: "session" },
  { domain: ".google.com", path: "/", secure: true, expirationDate: 1893456000, name: "SID", value: "xyz" },
  { domain: ".example.com", path: "/", secure: false, name: "other", value: "not ours" },
  { domain: ".youtube.com", path: "/", secure: true, name: "bad", value: "a\tb" }
];
const text = netscapeCookies(cookies);
assert.ok(text.startsWith("# Netscape HTTP Cookie File\n"));
assert.ok(!text.includes("example.com"), "only YouTube and Google cookies are written");
assert.ok(!text.includes("a\tb"), "a value with a tab is left out");
assert.ok(text.includes(".youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tabc/def"));
assert.ok(text.includes("www.youtube.com\tFALSE\t/\tTRUE\t0\tYSC\tsession"), "a session cookie gets expiry 0");

// Read back, also as yt-dlp leaves it (HttpOnly cookies marked).
assert.equal(parseNetscapeCookies(text).length, 3);
assert.equal(signedInCookies(parseNetscapeCookies(text)), true);
assert.equal(signedInCookies(parseNetscapeCookies("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tv\n")), true);
assert.equal(signedInCookies(parseNetscapeCookies(".google.com\tTRUE\t/\tTRUE\t0\tSID\tx\n")), false, "Google alone is not YouTube");
assert.equal(signedInCookies([{ domain: ".youtube.com", name: "SAPISID", value: "" }]), false);

// Bilibili's sign-in (bilibiliSignIn.ts): only bilibili.com cookies, signed in with SESSDATA and DedeUserID.
const bilibili = [
  { domain: ".bilibili.com", path: "/", secure: true, httpOnly: true, expirationDate: 1893456000, name: "SESSDATA", value: "a%2Cb" },
  { domain: ".bilibili.com", path: "/", secure: false, expirationDate: 1893456000, name: "DedeUserID", value: "42" },
  { domain: "passport.bilibili.com", path: "/", secure: true, name: "bili_jct", value: "t" },
  { domain: ".youtube.com", path: "/", secure: true, name: "SAPISID", value: "not ours" }
];
const bilibiliText = netscapeCookies(bilibili, BILIBILI_SIGN_IN_SITES, "Bilibili");
assert.ok(bilibiliText.includes("Bilibili sign-in") && !bilibiliText.includes("youtube.com"), "only Bilibili's cookies are written");
assert.equal(parseNetscapeCookies(bilibiliText).length, 3);
assert.equal(bilibiliSignedIn(parseNetscapeCookies(bilibiliText)), true);
assert.equal(bilibiliSignedIn(bilibili.filter((cookie) => cookie.name !== "DedeUserID")), false, "the session alone is not enough");
assert.equal(bilibiliSignedIn(bilibili.filter((cookie) => cookie.name !== "SESSDATA")), false);
assert.equal(signedInCookies(parseNetscapeCookies(bilibiliText)), false, "a Bilibili file is not a YouTube sign-in");
assert.equal(cookieHeader(bilibili, BILIBILI_SIGN_IN_SITES), "SESSDATA=a%2Cb; DedeUserID=42; bili_jct=t");

assert.equal(
  plainChromeAgent(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) @vocalflow/desktop/0.8.0-beta.11 Chrome/142.0.7444.59 Electron/44.8.0 Safari/537.36"
  ),
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.59 Safari/537.36"
);

for (const url of ["https://www.youtube.com/watch?v=x", "https://youtu.be/x", "https://m.youtube.com/watch?v=x", "https://music.youtube.com/watch?v=x"]) {
  assert.equal(isYoutubeUrl(url), true, url);
}
for (const url of ["https://www.bilibili.com/video/BV1", "https://notyoutube.com/x", "/Users/me/song.mp3", ""]) {
  assert.equal(isYoutubeUrl(url), false, url);
}

// With the bundled (or development) Python: yt-dlp's own cookie jar takes the file.
const python = process.argv[2];
if (python && existsSync(python)) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "yt-cookies-"));
  try {
    const file = path.join(folder, "cookies.txt");
    writeFileSync(file, text, { mode: 0o600 });
    const loaded = execFileSync(
      python,
      ["-s", "-c", "import sys\nfrom yt_dlp.cookies import YoutubeDLCookieJar\nj = YoutubeDLCookieJar(sys.argv[1]); j.load(); print(len(j))", file],
      { encoding: "utf8", env: { ...process.env, PYTHONNOUSERSITE: "1" } }
    ).trim();
    assert.equal(loaded, "3", "yt-dlp loads every cookie written");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
console.log("youtube cookies: all cases pass");
