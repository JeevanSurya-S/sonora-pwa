import { useState } from 'react';
import {
  ChevronDown,
  ExternalLink,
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
import {
  SPONSORBLOCK_CATEGORY_META,
  type ActiveEngine,
  type QueueItem,
  type SleepTimerState,
  type SponsorSegment,
} from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';
import { QueuePanel } from './QueuePanel.tsx';

interface NowPlayingSheetProps {
  track: QueueItem;
  activeEngine: ActiveEngine;
  activeInstanceLabel: string | null;
  sponsorSegments: SponsorSegment[];
  queue: QueueItem[];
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
  allEnginesFailed: boolean;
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
    track,
    activeEngine,
    activeInstanceLabel,
    sponsorSegments,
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
    allEnginesFailed,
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

  const safeDuration = duration > 0 ? duration : track.duration || 0;
  const progressPct = safeDuration > 0 ? Math.min(100, Math.max(0, (currentTime / safeDuration) * 100)) : 0;
  const bufferedPct = safeDuration > 0 ? Math.min(100, Math.max(0, (bufferedEnd / safeDuration) * 100)) : 0;

  const engineBadge =
    activeEngine === 'relay'
      ? 'Relay'
      : activeEngine === 'opfs'
        ? 'OPFS'
        : activeEngine === 'pool'
          ? 'Pool'
          : 'Idle';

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
              src={track.thumbnail || '/icons/icon-512.png'}
              alt={track.channel}
              className="np-art"
            />
          </div>
        </div>

        <div className="np-meta">
          <h2 className="np-title">{track.title}</h2>
          <div className="np-channel-row" style={{ flexWrap: 'wrap', gap: 6 }}>
            <p className="np-channel">{track.channel}</p>
            <span className="stream-badge" title={activeInstanceLabel ?? undefined}>
              {engineBadge}
              {activeInstanceLabel ? ` · ${activeInstanceLabel}` : ''}
            </span>
          </div>
        </div>

        {(playbackError || allEnginesFailed) && (
          <div className="toast error" style={{ marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
            <span className="toast-msg">{playbackError ?? 'All playback engines failed.'}</span>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="text-link-btn" onClick={onRetry}>
                Retry
              </button>
              <a
                className="text-link-btn"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, textDecoration: 'none' }}
                href={`https://www.youtube.com/watch?v=${encodeURIComponent(track.videoId)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={13} />
                Open in YouTube
              </a>
            </div>
          </div>
        )}

        <div className="scrubber-block">
          <div className="scrubber-track-wrap">
            <div className="scrubber-rail" style={{ position: 'relative' }}>
              <div className="scrubber-buffered" style={{ width: `${bufferedPct}%` }} />
              <div className="scrubber-fill" style={{ width: `${progressPct}%` }} />
              {safeDuration > 0 &&
                sponsorSegments.map((seg) => {
                  const left = Math.max(0, Math.min(100, (seg.start / safeDuration) * 100));
                  const width = Math.max(0.8, Math.min(100 - left, ((seg.end - seg.start) / safeDuration) * 100));
                  const color = SPONSORBLOCK_CATEGORY_META[seg.category]?.color ?? '#22C55E';
                  return (
                    <span
                      key={seg.uuid}
                      title={`${SPONSORBLOCK_CATEGORY_META[seg.category]?.label ?? seg.category}: ${formatDuration(seg.start)}–${formatDuration(seg.end)}`}
                      style={{
                        position: 'absolute',
                        top: 0,
                        bottom: 0,
                        left: `${left}%`,
                        width: `${width}%`,
                        background: color,
                        opacity: 0.75,
                        borderRadius: 2,
                        pointerEvents: 'none',
                      }}
                    />
                  );
                })}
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
            aria-label="Previous track"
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
            aria-label="Next track"
            onClick={onNext}
          >
            <SkipForward size={28} fill="currentColor" />
          </button>

          <button
            id="btn-np-fwd15"
            type="button"
            className="icon-btn skip-label-btn"
            aria-label="Seek forward 15 seconds"
            onClick={() => onSkipBy(15)}
          >
            <RotateCw size={21} />
            <span className="skip-num tabular">15</span>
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
