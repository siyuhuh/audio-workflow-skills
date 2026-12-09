import { useState, type CSSProperties } from "react";
import { cn } from "../../lib/cn";
import { coverInitials } from "../../lib/coverInitials";

interface RecordDiscProps {
  title: string;
  /** The song's cover picture, printed over the whole disc. */
  imageUrl: string | null;
  className?: string;
}

/** A number from a title that stays the same between visits, so a disc always lies the same way. */
function seedOf(text: string): number {
  let seed = 0;
  for (const char of text) {
    seed = (seed * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  }
  return seed;
}

/**
 * A song as a picture disc: its cover printed on a record that lies tilted on the page, turns to
 * face you and plays when pointed at. Plain CSS (transforms, gradients, one mask); no canvas.
 * The song's first letters are under the picture and remain when there is none.
 */
export function RecordDisc({ title, imageUrl, className }: RecordDiscProps) {
  // Kept by address, not as a flag that an effect resets: a picture from the cache has loaded
  // before any effect runs, and the reset would hide it again.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const loaded = Boolean(imageUrl) && loadedUrl === imageUrl;
  const failed = Boolean(imageUrl) && failedUrl === imageUrl;

  const seed = seedOf(title);
  const lie = {
    "--disc-tilt-x": `${12 + (seed % 9)}deg`,
    "--disc-tilt-y": `${-(14 + (seed % 11))}deg`,
    "--disc-turn": `${(seed % 25) - 12}deg`
  } as CSSProperties;

  return (
    <span className={cn("recordDisc", className)} data-loaded={loaded} style={lie} aria-hidden="true">
      <span className="recordDiscShadow" />
      <span className="recordDiscBody">
        <span className="recordDiscRim" />
        <span className="recordDiscFace">
          <span className="recordDiscArt">
            <span className="recordDiscInitials">{coverInitials(title)}</span>
            {imageUrl && !failed ? (
              <img
                src={imageUrl}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                ref={(image) => {
                  if (image?.complete && image.naturalWidth > 0 && loadedUrl !== imageUrl) {
                    setLoadedUrl(imageUrl);
                  }
                }}
                onLoad={() => setLoadedUrl(imageUrl)}
                onError={() => setFailedUrl(imageUrl)}
              />
            ) : null}
          </span>
          <span className="recordDiscSheen" />
        </span>
      </span>
    </span>
  );
}
