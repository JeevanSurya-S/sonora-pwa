import { ListEnd, ListStart } from 'lucide-react';
import type { Track } from '../shared/types.ts';
import { formatDuration, formatPublishedAt } from '../shared/format.ts';

interface TrackRowProps {
  track: Track;
  isActive: boolean;
  isPlaying: boolean;
  onPlay: (track: Track) => void;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
}

export function TrackRow({
  track,
  isActive,
  isPlaying,
  onPlay,
  onPlayNext,
  onAddToQueue,
}: TrackRowProps) {
  const published = formatPublishedAt(track.publishedAt);

  return (
    <li className={`track-row ${isActive ? 'is-active' : ''}`}>
      <button
        type="button"
        className="track-main-tap"
        onClick={() => onPlay(track)}
        aria-label={`Play ${track.title} by ${track.channel}`}
      >
        <div className="track-thumb-wrap">
          <img
            src={track.thumbnail}
            alt=""
            className="track-thumb"
            loading="lazy"
            decoding="async"
          />
          {isActive ? (
            <div className="track-playing-overlay" aria-hidden="true">
              <div className={`eq-bars ${isPlaying ? '' : 'paused'}`}>
                <span className="eq-bar" />
                <span className="eq-bar" />
                <span className="eq-bar" />
              </div>
            </div>
          ) : (
            track.duration > 0 && (
              <span className="track-duration tabular">{formatDuration(track.duration)}</span>
            )
          )}
        </div>
        <div className="track-info">
          <p className="track-title">{track.title}</p>
          <span className="track-meta">
            {track.channel}
            {published ? <span className="track-age tabular"> · {published}</span> : null}
          </span>
        </div>
      </button>

      <div className="track-actions">
        <button
          type="button"
          className="icon-btn compact"
          title="Play Next"
          aria-label={`Play ${track.title} next`}
          onClick={() => onPlayNext(track)}
        >
          <ListStart size={18} />
        </button>
        <button
          type="button"
          className="icon-btn compact"
          title="Add to Queue"
          aria-label={`Add ${track.title} to queue`}
          onClick={() => onAddToQueue(track)}
        >
          <ListEnd size={18} />
        </button>
      </div>
    </li>
  );
}
