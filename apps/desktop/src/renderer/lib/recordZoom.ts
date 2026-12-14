/**
 * The cover of a chosen record opens to fill the window, then gives way to the Room: the record
 * becomes the stage instead of the page cutting to it. The cover is copied into a layer over the
 * whole window. That layer starts squeezed into the box the cover takes on screen, which is wide
 * and low because the record lies tipped away in the pile, so the copy starts as the cover is
 * seen and straightens as it grows. The Room opens under it once it is full size, and the layer
 * fades out. Nothing happens when motion is reduced or the cover has not loaded.
 */

const GROW_MS = 520;
const HOLD_MS = 140;
const FADE_MS = 420;
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";

let opening = false;

export function openRecord(face: Element | null, enter: () => void): void {
  if (opening) {
    return;
  }
  const image = face?.querySelector("img");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!face || !image || !image.complete || image.naturalWidth === 0 || reduced) {
    enter();
    return;
  }
  const from = face.getBoundingClientRect();
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (from.width < 8 || from.height < 4) {
    enter();
    return;
  }
  opening = true;

  const layer = document.createElement("div");
  layer.className = "recordZoom";
  layer.setAttribute("aria-hidden", "true");
  const picture = image.cloneNode() as HTMLImageElement;
  picture.removeAttribute("style");
  layer.append(picture);
  document.body.append(layer);

  const start = `translate(${from.left}px, ${from.top}px) scale(${from.width / width}, ${from.height / height})`;
  const grow = layer.animate([{ transform: start }, { transform: "translate(0, 0) scale(1, 1)" }], {
    duration: GROW_MS,
    easing: EASE,
    fill: "forwards"
  });
  // Grown, the picture dims towards the Room's dark stage.
  picture.animate([{ filter: "brightness(1)" }, { filter: "brightness(0.42)" }], {
    duration: GROW_MS + HOLD_MS,
    easing: "ease-in",
    fill: "forwards"
  });

  const finish = () => {
    enter();
    window.setTimeout(() => {
      const fade = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: "ease-out", fill: "forwards" });
      fade.onfinish = () => {
        layer.remove();
        opening = false;
      };
    }, HOLD_MS);
  };
  grow.onfinish = finish;
  grow.oncancel = () => {
    layer.remove();
    opening = false;
    enter();
  };
}
