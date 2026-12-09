import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// artistSongs.ts imports the character table by a relative path; build both into one module.
const load = (file) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
const table = load("../src/shared/hanSimplify.ts");
const tableUrl = `data:text/javascript;base64,${Buffer.from(table).toString("base64")}`;
const source = load("../src/main/lib/artistSongs.ts").replace("../../shared/hanSimplify.js", tableUrl);
const { artistSongs, comparableName, pickArtist, songTitles } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);
const { toSimplified } = await import(tableUrl);

assert.equal(toSimplified("周杰倫 擱淺 Mojito"), "周杰伦 搁浅 Mojito");
assert.equal(comparableName(" Taylor  Swift "), "taylorswift");

const jay = { artistId: 1, artistName: "周杰倫" };
const others = [jay, { artistId: 2, artistName: "林俊傑" }, { artistId: 3, artistName: "周杰伦战队" }];
// The whole name, typed in either form.
assert.equal(pickArtist("周杰伦", others), jay);
assert.equal(pickArtist("周杰倫", others), jay);
assert.equal(pickArtist("TAYLOR swift", [{ artistId: 4, artistName: "Taylor Swift" }])?.artistId, 4);
// One space-separated part of a name, for Chinese text only.
const gem = { artistId: 5, artistName: "G.E.M. 鄧紫棋" };
assert.equal(pickArtist("邓紫棋", [gem]), gem);
assert.equal(pickArtist("taylor", [{ artistId: 4, artistName: "Taylor Swift" }]), null);
// The exact name wins over a longer name that contains it.
const mayday = { artistId: 6, artistName: "五月天" };
assert.equal(pickArtist("五月天", [{ artistId: 7, artistName: "五月天 阿信" }, mayday]), mayday);
// Not a name at all.
assert.equal(pickArtist("放大镜", []), null);
assert.equal(pickArtist("晴天", others), null);
assert.equal(pickArtist("周", others), null);

const track = (trackName, extra = {}) => ({ wrapperType: "track", kind: "song", trackName, ...extra });
assert.deepEqual(
  songTitles(
    [
      { wrapperType: "artist" },
      track("告白氣球"),
      track("晴天 (Live)"),
      track("晴天"),
      track("千里之外 (feat. 費玉清)"),
      track("孤勇者 (《英雄聯盟:雙城之戰》動畫劇集中文主題曲)"),
      track("抱一抱 (Live版伴奏)"),
      track("Love Story (Taylor’s Version) [Remix]"),
      track("Love Story (Taylor’s Version)"),
      track("MV", { kind: "music-video" })
    ],
    true
  ),
  ["告白气球", "晴天", "千里之外", "孤勇者", "Love Story"]
);
assert.deepEqual(songTitles([track("擱淺")], false), ["擱淺"]);

// Things that are never looked up.
assert.equal(await artistSongs(""), null);
assert.equal(await artistSongs("https://www.youtube.com/watch?v=abc"), null);
assert.equal(await artistSongs("x".repeat(41)), null);

// With --live, ask the real catalogue.
if (process.argv.includes("--live")) {
  for (const name of process.argv.slice(process.argv.indexOf("--live") + 1)) {
    const found = await artistSongs(name);
    console.log(name, "→", found ? `${found.artist}: ${found.songs.length} songs, ${found.songs.slice(0, 10).join(" / ")}` : "no list");
  }
}
console.log("artist songs: ok");
