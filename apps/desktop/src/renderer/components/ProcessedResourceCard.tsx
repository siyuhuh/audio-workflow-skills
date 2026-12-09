import { useTranslation } from "react-i18next";
import { RecordDisc } from "./visual/RecordDisc";

interface ProcessedResourceCardProps {
  title: string;
  canEnter: boolean;
  isSample: boolean;
  hasStems: boolean;
  hasLyrics: boolean;
  playbackSummary: string;
  /** The picture from the song's video page. */
  coverImage: string | null;
  onEnter: () => void;
  onReview: () => void;
  onDelete: () => void;
}

/**
 * One song on the shelf: its disc, its title, and one dim line. The disc is the way in. The line
 * says only what is unusual about the song, and gives way to the two keys when the song is pointed at.
 */
export function ProcessedResourceCard({
  title,
  canEnter,
  isSample,
  hasStems,
  hasLyrics,
  playbackSummary,
  coverImage,
  onEnter,
  onReview,
  onDelete
}: ProcessedResourceCardProps) {
  const { t } = useTranslation();
  const notes = !canEnter
    ? [playbackSummary]
    : [
        isSample ? t("library:tagSample") : "",
        hasStems ? "" : t("package:badges.original"),
        hasLyrics ? "" : t("package:badges.noLyrics")
      ].filter(Boolean);

  return (
    <article className="shelfDisc" data-disabled={!canEnter}>
      <button
        type="button"
        className="shelfDiscPlay"
        disabled={!canEnter}
        onClick={onEnter}
        aria-label={`${t("package:enterKaraoke")}: ${title}`}
      >
        <RecordDisc title={title} imageUrl={coverImage} />
      </button>
      <strong className="shelfDiscTitle" title={title}>
        {title}
      </strong>
      <div className="shelfDiscLine">
        <span className="shelfDiscNote">{notes.join(" · ")}</span>
        <span className="shelfDiscKeys">
          <button type="button" onClick={onReview}>
            {t("library:editPackage")}
          </button>
          <button type="button" data-danger="true" onClick={onDelete}>
            {t("common:actions.remove")}
          </button>
        </span>
      </div>
    </article>
  );
}
