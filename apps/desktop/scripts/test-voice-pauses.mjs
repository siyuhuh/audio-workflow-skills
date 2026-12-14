import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Where a song has no singing, and where lyric lines end (src/shared/voicePauses.ts), and that the
// song server's copy (apps/tv/server/vocalflow_tv_server.py) gives the same answers.
// Usage: node scripts/test-voice-pauses.mjs [original backing]   (two real tracks: both copies must agree)
const source = ts.transpileModule(readFileSync(new URL("../src/shared/voicePauses.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const rule = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const serverDir = fileURLToPath(new URL("../../tv/server/", import.meta.url));

// A made-up song: a backing track of noise, the original is the backing plus what its encoding
// leaves (12 dB under it) plus a voice where someone sings.
function madeUpSong(seconds, sung, rate = rule.VOICE_RATE) {
  let seed = 12345;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648 - 0.5;
  };
  const count = seconds * rate;
  const original = new Int16Array(count);
  const backing = new Int16Array(count);
  for (let index = 0; index < count; index += 1) {
    const time = index / rate;
    const music = Math.round(random() * 6000);
    const residue = Math.round(random() * 1500);
    const voice = sung.some(([from, to]) => time >= from && time < to) ? Math.round(Math.sin(index * 0.07) * 6000) : 0;
    backing[index] = music;
    original[index] = Math.max(-32768, Math.min(32767, music + residue + voice));
  }
  return { original, backing };
}

const song = madeUpSong(60, [
  [5, 15],
  [18, 25],
  [40, 50]
]);
const found = rule.findVoicePauses(song.original, song.backing);
assert.equal(found.duration, 60);
const expected = [
  [0, 5],
  [15, 18],
  [25, 40],
  [50, 60]
];
assert.equal(found.pauses.length, expected.length, JSON.stringify(found.pauses));
found.pauses.forEach(([from, to], index) => {
  assert.ok(Math.abs(from - expected[index][0]) <= 0.35, `pause ${index} starts at ${from}`);
  assert.ok(Math.abs(to - expected[index][1]) <= 0.35, `pause ${index} ends at ${to}`);
});
// A gap under PAUSE_MIN_SEC is not a pause.
const short = rule.findVoicePauses(
  ...Object.values(madeUpSong(30, [
    [3, 10],
    [11.5, 20]
  ]))
);
assert.deepEqual(
  short.pauses.map(([from, to]) => [Math.round(from), Math.round(to)]),
  [
    [0, 3],
    [20, 30]
  ]
);

// Line ends.
const voice = { duration: 60, pauses: [[20, 40]] };
assert.deepEqual(rule.lineEnds([10, 15, 41], voice), [15, 20.3, 53], "the line before the interlude ends with the singing");
assert.deepEqual(rule.lineEnds([10, 15], { duration: 30, pauses: [[12, 14.6]] }), [15, 27], "too little time left after a short gap");
assert.deepEqual(rule.lineEnds([2, 30], { duration: 40, pauses: [[0, 8], [12, 29]] }), [12.3, 40], "a line timed in the intro is sung from the intro's end");
assert.deepEqual(rule.lineEnds([2, 30], { duration: 40, pauses: [[0, 29.5]] }), [14, 40], "a stray line before the singing lasts at most 12 s");
assert.deepEqual(rule.lineEnds([0, 30], { duration: 40, pauses: [] }), [12, 40], "no line lasts longer than 12 s");
assert.deepEqual(rule.lineEnds([90], { duration: 100, pauses: [[95, 100]] }), [95.3], "the last line ends with the singing");
assert.deepEqual(rule.lineEnds([1, 20, 22], null), [13, 22, 28], "without the two tracks");

// The song server's copy gives the same answers.
const python = process.env.PYTHON || "python3";
function serverAnswer(code, input) {
  const result = spawnSync(python, ["-c", code], { cwd: serverDir, input: JSON.stringify(input), encoding: "utf8" });
  if (result.error || result.status !== 0) {
    throw new Error(`${python}: ${result.error?.message || result.stderr}`);
  }
  return JSON.parse(result.stdout);
}
const lineCases = [
  [[10, 15, 41], voice],
  [[10, 15], { duration: 30, pauses: [[12, 14.6]] }],
  [[2, 30], { duration: 40, pauses: [[0, 8], [12, 29]] }],
  [[2, 30], { duration: 40, pauses: [[0, 29.5]] }],
  [[0, 30], { duration: 40, pauses: [] }],
  [[90], { duration: 100, pauses: [[95, 100]] }],
  [[1, 20, 22], null]
];
assert.deepEqual(
  serverAnswer(
    "import json, sys\nfrom vocalflow_tv_server import line_ends\nprint(json.dumps([line_ends(s, v) for s, v in json.load(sys.stdin)]))",
    lineCases
  ),
  lineCases.map(([starts, pauses]) => rule.lineEnds(starts, pauses))
);
const scratch = mkdtempSync(join(tmpdir(), "voice-pauses-"));
try {
  const write = (name, samples) => {
    const path = join(scratch, name);
    writeFileSync(path, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    return path;
  };
  const pythonPauses = serverAnswer(
    [
      "import array, json, sys",
      "from vocalflow_tv_server import find_voice_pauses",
      "def read(path):",
      "    samples = array.array('h')",
      "    samples.frombytes(open(path, 'rb').read())",
      "    if sys.byteorder != 'little':",
      "        samples.byteswap()",
      "    return samples",
      "paths = json.load(sys.stdin)",
      "print(json.dumps(find_voice_pauses(read(paths[0]), read(paths[1]))))"
    ].join("\n"),
    [write("original.raw", song.original), write("backing.raw", song.backing)]
  );
  assert.deepEqual(pythonPauses, found);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// Two real tracks: decode them as both copies do and compare.
const [originalPath, backingPath] = process.argv.slice(2);
if (originalPath && backingPath) {
  const ffmpeg = process.env.FFMPEG || "ffmpeg";
  const decode = (path) => {
    const result = spawnSync(ffmpeg, ["-v", "error", "-nostdin", "-i", path, "-ac", "1", "-ar", String(rule.VOICE_RATE), "-f", "s16le", "-"], {
      maxBuffer: 1 << 30
    });
    if (result.status !== 0) {
      throw new Error(`${ffmpeg}: ${result.stderr}`);
    }
    const bytes = result.stdout;
    return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.byteLength & ~1)));
  };
  const started = Date.now();
  const ours = rule.findVoicePauses(decode(originalPath), decode(backingPath));
  const seconds = (Date.now() - started) / 1000;
  const theirs = serverAnswer(
    "import json, sys\nfrom pathlib import Path\nfrom vocalflow_tv_server import decoded_samples, find_voice_pauses\np = json.load(sys.stdin)\nprint(json.dumps(find_voice_pauses(decoded_samples(Path(p[0])), decoded_samples(Path(p[1])))))",
    [originalPath, backingPath]
  );
  console.log(`${ours.duration} s, ${ours.pauses.length} pauses (${seconds.toFixed(1)} s): ${ours.pauses.map(([a, b]) => `${a}–${b}`).join(", ")}`);
  assert.deepEqual(theirs, ours, "the song server's copy finds the same pauses");
}
console.log("voice pauses: ok");
