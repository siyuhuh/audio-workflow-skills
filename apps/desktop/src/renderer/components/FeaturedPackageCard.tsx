import { useTranslation } from "react-i18next";
import type { SavedJobHistory } from "../../shared/types";
import { Button } from "./ui/Button";
import { Eyebrow } from "./ui/Eyebrow";
import { Icon } from "./ui/Icon";
import { RecordDisc } from "./visual/RecordDisc";

interface FeaturedPackageCardProps {
  entry: SavedJobHistory;
  variant: "continue" | "sample";
  onEnter: () => void;
  onOpen: () => void;
  onDelete: () => void;
  title: string;
  canEnter: boolean;
  /** The picture from the song's video page. */
  coverImage: string | null;
  playbackSummary: string;
}

/** The song to go on with: a large disc that runs off the page, its title, and the one primary key. */
export function FeaturedPackageCard({
  entry: _entry,
  variant,
  onEnter,
  onOpen,
  onDelete,
  title,
  canEnter,
  coverImage,
  playbackSummary
}: FeaturedPackageCardProps) {
  const { t } = useTranslation();
  const eyebrowKey = variant === "continue" ? "library:continueHeader" : "library:sampleHeader";
  const enterLabel =
    variant === "continue" ? t("common:actions.enterKaraoke") : t("common:actions.tryInKaraoke");

  return (
    <article className="heroRecord" data-variant={variant} data-enabled={canEnter}>
      <div className="heroRecordText">
        <Eyebrow>{t(eyebrowKey)}</Eyebrow>
        <h2 className="heroRecordTitle" title={title}>
          {title}
        </h2>
        {canEnter ? null : <p className="heroRecordNote">{playbackSummary}</p>}
        <div className="heroRecordKeys">
          <Button variant="primary" onClick={onEnter} disabled={!canEnter} className="gap-2">
            <Icon name="mic" />
            {enterLabel}
          </Button>
          <Button onClick={onOpen}>{t("library:editPackage")}</Button>
          <Button onClick={onDelete}>{t("common:actions.remove")}</Button>
        </div>
      </div>
      <button
        type="button"
        className="heroRecordDisc"
        disabled={!canEnter}
        onClick={onEnter}
        aria-label={`${enterLabel}: ${title}`}
      >
        <RecordDisc title={title} imageUrl={coverImage} />
      </button>
    </article>
  );
}
