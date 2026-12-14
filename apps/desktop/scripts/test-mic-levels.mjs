import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The Room's song volume and monitor gain follow the microphone in use (src/renderer/lib/micLevels.ts).
const source = ts.transpileModule(readFileSync(new URL("../src/renderer/lib/micLevels.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;

const store = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value))
  }
};
const { activeMicName, defaultMicLevels, micLevelsFor, saveMicLevels } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const devices = [
  { deviceId: "default", label: "Default - DJI Mic 2 (2ca3:4011)" },
  { deviceId: "a", label: "DJI Mic 2 (2ca3:4011)" },
  { deviceId: "b", label: "Scarlett Solo 4th Gen" },
  { deviceId: "c", label: "MacBook Pro Microphone" }
];

// The system default is named by the device behind it; a chosen input by its own name.
assert.equal(activeMicName(devices, ""), "DJI Mic 2 (2ca3:4011)");
assert.equal(activeMicName(devices, "b"), "Scarlett Solo 4th Gen");
assert.equal(activeMicName([{ deviceId: "default", label: "默认 - 外置麦克风" }], ""), "外置麦克风");
assert.equal(activeMicName([], ""), "");

// A wireless clip-on starts where the Room was tuned with a DJI Mic; a wired microphone at half and half.
assert.deepEqual(defaultMicLevels("DJI Mic 2 (2ca3:4011)"), { backing: 1, monitor: 0.35, reverb: 0.2 });
assert.deepEqual(defaultMicLevels("RØDE Wireless GO II RX"), { backing: 1, monitor: 0.35, reverb: 0.2 });
assert.deepEqual(defaultMicLevels("Scarlett Solo 4th Gen"), { backing: 0.5, monitor: 0.5, reverb: 0.2 });
assert.deepEqual(defaultMicLevels("USB Audio Device"), { backing: 0.5, monitor: 0.5, reverb: 0.2 });
assert.deepEqual(micLevelsFor("Scarlett Solo 4th Gen"), { backing: 0.5, monitor: 0.5, reverb: 0.2 });

// What was set for one microphone comes back for it, and only for it.
saveMicLevels("Scarlett Solo 4th Gen", { backing: 0.48, monitor: 0.75, reverb: 0.45 });
saveMicLevels("DJI Mic 2 (2ca3:4011)", { backing: 0.9, monitor: 0.3, reverb: 0 });
assert.deepEqual(micLevelsFor("scarlett  solo 4th gen"), { backing: 0.48, monitor: 0.75, reverb: 0.45 });
assert.deepEqual(micLevelsFor("DJI Mic 2 (2ca3:4011)"), { backing: 0.9, monitor: 0.3, reverb: 0 });
assert.deepEqual(micLevelsFor("MacBook Pro Microphone"), { backing: 0.5, monitor: 0.5, reverb: 0.2 });

// Out-of-range or broken values fall back instead of reaching the mixer.
saveMicLevels("Scarlett Solo 4th Gen", { backing: 3, monitor: -1, reverb: 2 });
assert.deepEqual(micLevelsFor("Scarlett Solo 4th Gen"), { backing: 1, monitor: 0, reverb: 1 });
store.set("vocalflow:mic-levels", "not json");
assert.deepEqual(micLevelsFor("DJI Mic 2 (2ca3:4011)"), { backing: 1, monitor: 0.35, reverb: 0.2 });

// Levels kept before the Room had reverb get the default reverb.
store.set("vocalflow:mic-levels", JSON.stringify({ "old mic": { backing: 0.7, monitor: 0.4, at: 1 } }));
assert.deepEqual(micLevelsFor("Old Mic"), { backing: 0.7, monitor: 0.4, reverb: 0.2 });

// At most 24 microphones are kept, the most recently set first.
store.clear();
for (let index = 0; index < 30; index += 1) {
  saveMicLevels(`Mic ${index}`, { backing: 0.6, monitor: 0.6, reverb: 0.2 });
}
assert.equal(Object.keys(JSON.parse(store.get("vocalflow:mic-levels"))).length, 24);

console.log("mic levels: all cases pass");
