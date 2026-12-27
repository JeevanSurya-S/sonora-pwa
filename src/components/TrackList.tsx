import { Loader2 } from 'lucide-react';
import type { Track } from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';
import { listenUrl } from '../lib/listen.ts';

interface TrackListProps {
  tracks: Track[];
  onListen: (track: Track) => void;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  onLoadMore?: () => void;
}

export function TrackList({ tracks, onListen, hasMore, isLoadingMore, onLoadMore }: TrackListProps) {
  return (
    <>
      <ul className="track-list" role="list">
        {tracks.map((track) => (
          <li key={track.videoId} className="track-row">
            <a
              className="track-main-tap"
              href={listenUrl(track.videoId)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => onListen(track)}
              aria-label={`Listen to ${track.title} by ${track.channel}`}
            >
              <div className="track-thumb-wrap">
                <img src={track.thumbnail} alt="" className="track-thumb" loading="lazy" decoding="async" />
                {track.duration > 0 && (
                  <span className="track-duration tabular">{formatDuration(track.duration)}</span>
                )}
              </div>
              <div className="track-info">
                <p className="track-title">{track.title}</p>
                <span className="track-meta">{track.channel}</span>
              </div>
            </a>
          </li>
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
