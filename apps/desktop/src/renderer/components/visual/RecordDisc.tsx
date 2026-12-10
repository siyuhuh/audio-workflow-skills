import { useState } from "react";
import { cn } from "../../lib/cn";
import { coverInitials } from "../../lib/coverInitials";

interface RecordDiscProps {
  title: string;
  /** The song's cover picture, printed over the whole disc. */
  imageUrl: string | null;
  className?: string;
}

/**
 * A song as a picture disc: its cover printed on a record with grooves, a clear hub and one fixed
 * light, the same on every disc. Plain CSS (transforms, gradients, one mask); no canvas. The song's
 * first letters are under the picture and remain when there is none.
 */
export function RecordDisc({ title, imageUrl, className }: RecordDiscProps) {
  // Kept by address, not as a flag that an effect resets: a picture from the cache has loaded
  // before any effect runs, and the reset would hide it again.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const loaded = Boolean(imageUrl) && loadedUrl === imageUrl;
  const failed = Boolean(imageUrl) && failedUrl === imageUrl;

  return (
    <span className={cn("recordDisc", className)} data-loaded={loaded} aria-hidden="true">
      <span className="recordDiscRim" />
      <span className="recordDiscFace">
        <span className="recordDiscArt">
          <span className="recordDiscInitials">{coverInitials(title)}</span>
          {imageUrl && !failed ? (
            <img
              src={imageUrl}
              alt=""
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
        <span className="recordDiscGrooves" />
        <span className="recordDiscSheen" />
        <span className="recordDiscHub" />
      </span>
    </span>
  );
}
