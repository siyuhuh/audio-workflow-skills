// The colour a record's spine is printed in: taken once from its cover picture and remembered, so
// the stack has its colours at once the next time the app starts.

const STORE_KEY = "vocalflow:cover-tints";
const SIDE = 16;

function loadStored(): Array<[string, string]> {
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, unknown>;
    return Object.entries(stored).filter((pair): pair is [string, string] => /^#[0-9a-f]{6}$/.test(String(pair[1])));
  } catch {
    return [];
  }
}

const tints = new Map<string, string>(loadStored());
let canvas: HTMLCanvasElement | null = null;

export function knownTint(key: string): string | null {
  return tints.get(key) ?? null;
}

/**
 * Reads the picture's colour: the average of its middle square, where a vivid pixel counts for more
 * than a grey one, so a cover with a coloured subject on a dull ground gets the subject's colour.
 * Returns null when the picture cannot be read (it came without permission to read its pixels).
 */
export function sampleTint(image: HTMLImageElement, key: string): string | null {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (!width || !height) {
    return null;
  }
  try {
    canvas ??= document.createElement("canvas");
    canvas.width = SIDE;
    canvas.height = SIDE;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      return null;
    }
    const square = Math.min(width, height);
    context.drawImage(image, (width - square) / 2, (height - square) / 2, square, square, 0, 0, SIDE, SIDE);
    const pixels = context.getImageData(0, 0, SIDE, SIDE).data;
    let red = 0;
    let green = 0;
    let blue = 0;
    let total = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const r = pixels[index];
      const g = pixels[index + 1];
      const b = pixels[index + 2];
      const high = Math.max(r, g, b);
      const low = Math.min(r, g, b);
      const vivid = high === 0 ? 0 : (high - low) / high;
      // Near black and near white say little about a cover; they are mostly bars and titles.
      const usable = high < 28 || low > 236 ? 0.25 : 1;
      const weight = (0.15 + vivid * vivid) * usable;
      red += r * weight;
      green += g * weight;
      blue += b * weight;
      total += weight;
    }
    if (total === 0) {
      return null;
    }
    const hex = [red, green, blue]
      .map((sum) => Math.round(sum / total).toString(16).padStart(2, "0"))
      .join("");
    const tint = `#${hex}`;
    tints.set(key, tint);
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(tints)));
    } catch {
      // Remembering is a convenience; the colour is read again next time.
    }
    return tint;
  } catch {
    return null;
  }
}

/** Black or white, whichever reads on the colour. */
export function inkOn(tint: string): string {
  const value = Number.parseInt(tint.slice(1), 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Where black and white read about equally well, white: it suits a printed spine better.
  return luminance > 0.24 ? "#101211" : "#ffffff";
}
