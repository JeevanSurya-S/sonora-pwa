import { Loader2 } from 'lucide-react';
import type { Track } from '../shared/types.ts';
import { TrackRow } from './TrackRow.tsx';

interface TrackListProps {
  tracks: Track[];
  currentVideoId: string | null;
  isPlaying: boolean;
  onPlay: (track: Track) => void;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  onLoadMore?: () => void;
}

export function TrackList({
  tracks,
  currentVideoId,
  isPlaying,
  onPlay,
  onPlayNext,
  onAddToQueue,
  hasMore,
  isLoadingMore,
  onLoadMore,
}: TrackListProps) {
  return (
    <>
      <ul className="track-list" role="list">
        {tracks.map((track) => (
          <TrackRow
            key={track.videoId}
            track={track}
            isActive={currentVideoId === track.videoId}
            isPlaying={currentVideoId === track.videoId && isPlaying}
            onPlay={onPlay}
            onPlayNext={onPlayNext}
            onAddToQueue={onAddToQueue}
          />
        ))}
      </ul>

      {hasMore && onLoadMore && (
        <button
          id="btn-load-more"
          type="button"
          className="btn-secondary full-width"
          onClick={onLoadMore}
          disabled={isLoadingMore}
        >
          {isLoadingMore ? (
            <>
              <Loader2 size={16} className="spinner" />
              <span>Loading more…</span>
            </>
          ) : (
            <span>Load more results</span>
          )}
        </button>
      )}
    </>
  );
}
