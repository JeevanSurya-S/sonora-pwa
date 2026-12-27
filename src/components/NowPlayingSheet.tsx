import { useState } from 'react';
import {
  ChevronDown,
  Gauge,
  ListMusic,
  Loader2,
  MoonStar,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
} from 'lucide-react';
import type { EpisodeQueueItem, SleepTimerState } from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';
import { QueuePanel } from './QueuePanel.tsx';

interface NowPlayingSheetProps {
  episode: EpisodeQueueItem;
  queue: EpisodeQueueItem[];
  currentIndex: number;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  playbackRate: number;
  sleepTimer: SleepTimerState;
  sleepRemainingMs: number | null;
  playbackError: string | null;
  onClose: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (seconds: number) => void;
  onSkipBy: (delta: number) => void;
  onCycleSpeed: () => void;
  onOpenSleepTimer: () => void;
  onOpenSettings: () => void;
  onRetry: () => void;
  onSelectQueueIndex: (index: number) => void;
  onMoveQueueItem: (from: number, to: number) => void;
  onRemoveQueueItem: (index: number) => void;
  onClearQueue: () => void;
}

export function NowPlayingSheet(props: NowPlayingSheetProps) {
  const {
    episode,
    queue,
    currentIndex,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    bufferedEnd,
    playbackRate,
    sleepTimer,
    sleepRemainingMs,
    playbackError,
    onClose,
    onTogglePlay,
    onPrev,
    onNext,
    onSeek,
    onSkipBy,
    onCycleSpeed,
    onOpenSleepTimer,
    onOpenSettings,
    onRetry,
    onSelectQueueIndex,
    onMoveQueueItem,
    onRemoveQueueItem,
    onClearQueue,
  } = props;

  const [showQueue, setShowQueue] = useState(false);

  const safeDuration = duration > 0 ? duration : episode.duration || 0;
  const progressPct = safeDuration > 0 ? Math.min(100, Math.max(0, (currentTime / safeDuration) * 100)) : 0;
  const bufferedPct = safeDuration > 0 ? Math.min(100, Math.max(0, (bufferedEnd / safeDuration) * 100)) : 0;

  const activeSleepLabel =
    sleepTimer.mode === 'end-of-track'
      ? 'End'
      : sleepRemainingMs !== null
        ? formatDuration(Math.ceil(sleepRemainingMs / 1000))
        : 'Sleep';

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-label="Now Playing">
      <div id="now-playing-sheet" className="now-playing-sheet">
        <div className="sheet-header">
          <button
            id="btn-close-now-playing"
            type="button"
            className="icon-btn"
            aria-label="Collapse Now Playing"
            onClick={onClose}
          >
            <ChevronDown size={24} />
          </button>
          <span className="sheet-grabber-label">Now Playing</span>
          <button
            id="btn-np-settings"
            type="button"
            className="icon-btn"
            aria-label="Open playback settings"
            onClick={onOpenSettings}
          >
            <SlidersHorizontal size={20} />
          </button>
        </div>

        <div className="np-art-stage">
          <div className={`np-art-frame ${isPlaying ? 'is-playing' : 'is-paused'}`}>
            <img
              src={episode.artwork || '/icons/icon-512.png'}
              alt={episode.showTitle}
              className="np-art"
            />
          </div>
        </div>

        <div className="np-meta">
          <h2 className="np-title">{episode.title}</h2>
          <div className="np-channel-row">
            <p className="np-channel">{episode.showTitle}</p>
            <span className="stream-badge">RSS Audio</span>
          </div>
        </div>

        {playbackError && (
          <div className="toast error" style={{ marginBottom: 14 }}>
            <span className="toast-msg">{playbackError}</span>
            <button type="button" className="text-link-btn" onClick={onRetry}>
              Retry
            </button>
          </div>
        )}

        <div className="scrubber-block">
          <div className="scrubber-track-wrap">
            <div className="scrubber-rail">
              <div className="scrubber-buffered" style={{ width: `${bufferedPct}%` }} />
              <div className="scrubber-fill" style={{ width: `${progressPct}%` }} />
            </div>
            <div className="scrubber-thumb" style={{ left: `${progressPct}%` }} />
            <input
              id="np-seek-slider"
              type="range"
              className="scrubber-range-input"
              min={0}
              max={safeDuration || 100}
              step={0.5}
              value={Math.min(currentTime, safeDuration || 100)}
              aria-label="Seek audio position"
              onChange={(e) => onSeek(Number(e.target.value))}
            />
          </div>

          <div className="scrubber-times tabular">
            <span>{formatDuration(currentTime)}</span>
            <span>{safeDuration > 0 ? `-${formatDuration(Math.max(0, safeDuration - currentTime))}` : '--:--'}</span>
          </div>
        </div>

        <div className="transport-row">
          <button
            id="btn-np-back15"
            type="button"
            className="icon-btn skip-label-btn"
            aria-label="Seek back 15 seconds"
            onClick={() => onSkipBy(-15)}
          >
            <RotateCcw size={21} />
            <span className="skip-num tabular">15</span>
          </button>

          <button
            id="btn-np-prev"
            type="button"
            className="icon-btn"
            aria-label="Previous episode"
            onClick={onPrev}
          >
            <SkipBack size={28} fill="currentColor" />
          </button>

          <button
            id="btn-np-playpause"
            type="button"
            className="play-fab"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
          >
            {isBuffering ? (
              <Loader2 size={30} className="spinner" />
            ) : isPlaying ? (
              <Pause size={30} fill="currentColor" />
            ) : (
              <Play size={30} fill="currentColor" style={{ marginLeft: 3 }} />
            )}
          </button>

          <button
            id="btn-np-next"
            type="button"
            className="icon-btn"
            aria-label="Next episode"
            onClick={onNext}
          >
            <SkipForward size={28} fill="currentColor" />
          </button>

          <button
            id="btn-np-fwd30"
            type="button"
            className="icon-btn skip-label-btn"
            aria-label="Seek forward 30 seconds"
            onClick={() => onSkipBy(30)}
          >
            <RotateCw size={21} />
            <span className="skip-num tabular">30</span>
          </button>
        </div>

        <div className="secondary-controls" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
          <button
            id="btn-np-speed"
            type="button"
            className={`control-pill tabular ${playbackRate !== 1 ? 'active' : ''}`}
            aria-label={`Playback speed ${playbackRate}x`}
            onClick={onCycleSpeed}
          >
            <Gauge size={15} />
            <span>{playbackRate}×</span>
          </button>

          <button
            id="btn-np-sleep"
            type="button"
            className={`control-pill tabular ${sleepTimer.mode !== 'off' ? 'active' : ''}`}
            aria-label="Sleep timer"
            onClick={onOpenSleepTimer}
          >
            <MoonStar size={15} />
            <span>{activeSleepLabel}</span>
          </button>

          <button
            id="btn-toggle-np-queue"
            type="button"
            className={`control-pill ${showQueue ? 'active' : ''}`}
            onClick={() => setShowQueue((prev) => !prev)}
          >
            <ListMusic size={15} />
            <span>{showQueue ? 'Hide' : `Queue (${queue.length})`}</span>
          </button>
        </div>

        {showQueue && (
          <div className="sheet-section-card">
            <QueuePanel
              queue={queue}
              currentIndex={currentIndex}
              onSelect={onSelectQueueIndex}
              onMove={onMoveQueueItem}
              onRemove={onRemoveQueueItem}
              onClear={onClearQueue}
            />
          </div>
        )}
      </div>
    </div>
  );
}
