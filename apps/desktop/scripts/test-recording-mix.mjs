import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";

// How a recording is mixed (src/main/lib/recordingMix.ts) and the reverb it shares with the Room
// (src/shared/reverb.ts). With an ffmpeg as argument it also mixes made-up audio with it:
//   node scripts/test-recording-mix.mjs [path/to/ffmpeg]

const load = (file, replace = {}) => {
  let source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  for (const [from, to] of Object.entries(replace)) source = source.replace(from, to);
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
};
const reverbUrl = load("../src/shared/reverb.ts");
const reverb = await import(reverbUrl);
const mix = await import(load("../src/main/lib/recordingMix.ts", { '"../../shared/reverb.js"': JSON.stringify(reverbUrl) }));

// The loudness in ffmpeg's ebur128 summary; silence is no measurement.
const summary = (value) => `[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         ${value} LUFS\n    Threshold: -40.0 LUFS\n`;
assert.equal(mix.loudnessFromEbur128(`t: 1 M: -20 S: -21 I: -30.0 LUFS\n${summary("-23.4")}`), -23.4);
assert.equal(mix.loudnessFromEbur128(summary("-70.0")), null);
assert.equal(mix.loudnessFromEbur128(summary("-inf")), null);
assert.equal(mix.loudnessFromEbur128("no summary"), null);

// The take is lifted to sit 2 dB over the music, within limits; nothing measured, nothing lifted.
// The take is mono and played in both channels, which EBU R128 counts 3 dB louder.
assert.equal(mix.vocalLiftDb(-34, -16), 17);
assert.equal(mix.vocalLiftDb(-60, -10), mix.LIFT_MAX_DB);
assert.equal(mix.vocalLiftDb(-5, -30), mix.LIFT_MIN_DB);
assert.equal(mix.vocalLiftDb(null, -16), 0);
assert.equal(mix.vocalLiftDb(-30, null), 0);

// The sum comes back to about the music's loudness; music alone is not raised.
const voiceOver = 10 ** (mix.VOICE_OVER_MUSIC_DB / 20);
assert.ok(Math.abs(mix.mixMasterGain(1, 1) - 1 / Math.sqrt(1 + voiceOver ** 2)) < 1e-9);
assert.equal(mix.mixMasterGain(0, 1), 1);
assert.equal(mix.mixMasterGain(0, 0), 1);
assert.ok(mix.mixMasterGain(2, 0.25) < mix.mixMasterGain(1, 1));

// The filter: inputs added as they are (amix would halve each), the Room's high-pass and wet gain.
const levels = { vocalGain: 1, musicGain: 1, reverb: 0.2, vocalOffsetMs: 40, liftDb: 18 };
const wet = mix.recordingMixFilter(levels);
assert.equal(wet.usesImpulse, true);
assert.match(wet.filter, /amix=inputs=3:[^;]*normalize=0/);
assert.match(wet.filter, new RegExp(`highpass=f=${reverb.REVERB_LOW_CUT_HZ}:t=q:w=${reverb.REVERB_LOW_CUT_Q}`));
assert.match(wet.filter, /afir=gtype=none:irfmt=input,volume=0\.5000\[wet\]/);
assert.match(wet.filter, /atrim=start=0\.040/);
assert.match(wet.filter, new RegExp(`volume=${(10 ** (18 / 20)).toFixed(4)},pan=stereo`));
assert.match(wet.filter, /alimiter=limit=0\.891:level=0\[mix\]$/);
const dry = mix.recordingMixFilter({ ...levels, reverb: 0, vocalOffsetMs: -30 });
assert.equal(dry.usesImpulse, false);
assert.doesNotMatch(dry.filter, /afir|\[2:a\]/);
assert.match(dry.filter, /adelay=delays=30:all=1/);
assert.match(dry.filter, /amix=inputs=2:[^;]*normalize=0/);
assert.equal(mix.recordingMixFilter({ ...levels, vocalGain: 0 }).usesImpulse, false, "no voice, no reverb");

// The impulse for ffmpeg is the Room's, scaled as Chromium's convolver scales it (measured with a
// click through a ConvolverNode in Electron: 0.0079904 at 48 kHz).
const rate = mix.MIX_SAMPLE_RATE;
const channels = reverb.reverbImpulse(rate);
const scale = reverb.convolverScale(channels, rate);
assert.ok(Math.abs(20 * Math.log10(scale / 0.0079904)) < 0.1, `scale ${scale}`);
const wav = reverb.reverbImpulseWav(rate);
const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
assert.equal(String.fromCharCode(...wav.subarray(0, 4)), "RIFF");
assert.equal(view.getUint16(20, true), 3, "float");
assert.equal(view.getUint16(22, true), 2, "two channels");
assert.equal(view.getUint32(24, true), rate);
assert.equal(view.getUint32(40, true), channels[0].length * 2 * 4);
const at = Math.round(reverb.KTV_ROOM.preDelay * rate) + 500;
assert.ok(Math.abs(view.getFloat32(44 + at * 8, true) - channels[0][at] * scale) < 1e-9);
assert.ok(Math.abs(view.getFloat32(44 + at * 8 + 4, true) - channels[1][at] * scale) < 1e-9);

const ffmpeg = process.argv[2];
if (ffmpeg) {
  // Made-up music (noise at about -17 LUFS) and a quiet take (a tone sung in phrases, about -35),
  // mixed as Studio mixes them; the voice should come out near the music, not 20 dB under it.
  const folder = mkdtempSync(path.join(tmpdir(), "recording-mix-"));
  try {
    const run = (args) => {
      const result = spawnSync(ffmpeg, ["-hide_banner", "-nostats", "-y", ...args], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr.slice(-400));
      return result.stderr;
    };
    const lufs = (file, filter = "anull") => mix.loudnessFromEbur128(run(["-i", file, "-af", `${filter},ebur128=framelog=quiet`, "-f", "null", "-"]));
    const music = path.join(folder, "music.wav");
    const take = path.join(folder, "take.wav");
    const impulse = path.join(folder, "room.wav");
    writeFileSync(impulse, wav);
    run(["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.8:duration=12:sample_rate=44100", "-ac", "2", music]);
    run(["-f", "lavfi", "-i", "sine=frequency=330:duration=12:sample_rate=48000", "-af", "volume=0.25,volume='if(lt(mod(t,3),2),1,0)':eval=frame", "-ac", "1", "-c:a", "pcm_s24le", take]);
    const musicLufs = lufs(music);
    const takeLufs = lufs(take);
    const liftDb = mix.vocalLiftDb(takeLufs, musicLufs);
    const render = (out, mixLevels) => {
      const { filter, usesImpulse } = mix.recordingMixFilter({ ...mixLevels, liftDb });
      run(["-i", music, "-i", take, ...(usesImpulse ? ["-i", impulse] : []), "-filter_complex", filter, "-map", "[mix]", "-t", "12", "-c:a", "pcm_f32le", out]);
    };
    const full = path.join(folder, "full.wav");
    const voiceOnly = path.join(folder, "voice.wav");
    const musicOnly = path.join(folder, "music-only.wav");
    render(full, { vocalGain: 1, musicGain: 1, reverb: 0.2, vocalOffsetMs: 0 });
    render(voiceOnly, { vocalGain: 1, musicGain: 0, reverb: 0, vocalOffsetMs: 0 });
    render(musicOnly, { vocalGain: 0, musicGain: 1, reverb: 0, vocalOffsetMs: 0 });
    const voiceOut = lufs(voiceOnly);
    const musicOut = lufs(musicOnly);
    const fullOut = lufs(full);
    console.log(`music ${musicLufs} LUFS, take ${takeLufs} → lift ${liftDb} dB; out: voice ${voiceOut}, music ${musicOut}, both ${fullOut}`);
    assert.ok(Math.abs(musicOut - musicLufs) < 0.5, "music alone keeps its level");
    assert.ok(liftDb > 10 && liftDb < mix.LIFT_MAX_DB, `a quiet take is lifted (${liftDb} dB)`);
    const voiceExpected = musicLufs + mix.VOICE_OVER_MUSIC_DB + 20 * Math.log10(mix.mixMasterGain(1, 0));
    assert.ok(Math.abs(voiceOut - voiceExpected) < 1, "the voice is levelled against the music");
    assert.ok(fullOut < musicLufs + 1.5, "the mix is about as loud as the music");
    const peak = Number(/Overall[\s\S]*?Peak level dB:\s*(-?[\d.]+)/.exec(run(["-i", full, "-af", "astats=measure_perchannel=0:measure_overall=Peak_level", "-f", "null", "-"]))?.[1]);
    assert.ok(peak <= -0.9, `peaks stop at -1 dBFS (${peak})`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

console.log(`recording mix: all cases pass${ffmpeg ? " (with ffmpeg)" : ""}`);
