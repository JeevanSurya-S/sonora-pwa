import { Loader2, Pause, Play, SkipForward } from 'lucide-react';
import type { EpisodeQueueItem } from '../shared/types.ts';

interface MiniPlayerProps {
  episode: EpisodeQueueItem;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  onTogglePlay: () => void;
  onNext: () => void;
  onExpand: () => void;
}

export function MiniPlayer({
  episode,
  isPlaying,
  isBuffering,
  currentTime,
  duration,
  onTogglePlay,
  onNext,
  onExpand,
}: MiniPlayerProps) {
  const pct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div className="mini-player-anchor">
      <div id="mini-player" className="mini-player" role="region" aria-label="Mini player">
        <button
          id="btn-mini-expand"
          type="button"
          className="mini-expand-btn"
          aria-label={`Open Now Playing: ${episode.title}`}
          onClick={onExpand}
        >
          <img
            src={episode.artwork || '/icons/icon-192.png'}
            alt=""
            className="mini-art"
            width={46}
            height={46}
          />
          <div className="mini-text">
            <p className="mini-title">{episode.title}</p>
            <p className="mini-subtitle">{episode.showTitle}</p>
          </div>
        </button>

        <div className="mini-controls">
          <button
            id="btn-mini-playpause"
            type="button"
            className="icon-btn"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
          >
            {isBuffering ? (
              <Loader2 size={21} className="spinner" />
            ) : isPlaying ? (
              <Pause size={22} fill="currentColor" />
            ) : (
              <Play size={22} fill="currentColor" />
            )}
          </button>
          <button
            id="btn-mini-next"
            type="button"
            className="icon-btn"
            aria-label="Next episode"
            onClick={onNext}
          >
            <SkipForward size={20} />
          </button>
        </div>

        <div className="mini-progress-track" aria-hidden="true">
          <div className="mini-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      </div>
    </div>
  );
}
