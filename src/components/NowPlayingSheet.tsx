import { useState } from 'react';
import {
  ChevronDown,
  Gauge,
  ListMusic,
  Loader2,
  MoonStar,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
} from 'lucide-react';
import {
  SPONSORBLOCK_CATEGORY_META,
  type QueueItem,
  type RepeatMode,
  type SleepTimerState,
  type SponsorBlockCategory,
  type SponsorSegment,
} from '../shared/types.ts';
import { formatDuration } from '../shared/format.ts';
import { buildYouTubeThumbnail } from '../shared/youtubeUrl.ts';
import { QueuePanel } from './QueuePanel.tsx';

interface NowPlayingSheetProps {
  track: QueueItem;
  queue: QueueItem[];
  currentIndex: number;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  playbackRate: number;
  shuffle: boolean;
  repeat: RepeatMode;
  sleepTimer: SleepTimerState;
  sleepRemainingMs: number | null;
  streamError: string | null;
  streamModeLabel: string;
  segments: SponsorSegment[];
  strictApplied: boolean;
  sponsorBlockEnabled: boolean;
  onClose: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (seconds: number) => void;
  onSkipBy: (delta: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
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
    queue,
    currentIndex,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    bufferedEnd,
    playbackRate,
    shuffle,
    repeat,
    sleepTimer,
    sleepRemainingMs,
    streamError,
    streamModeLabel,
    segments,
    strictApplied,
    sponsorBlockEnabled,
    onClose,
    onTogglePlay,
    onPrev,
    onNext,
    onSeek,
    onSkipBy,
    onToggleShuffle,
    onCycleRepeat,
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
  const [artSrc, setArtSrc] = useState<string>(buildYouTubeThumbnail(track.videoId, 'maxres'));
  const [lastVideoId, setLastVideoId] = useState(track.videoId);

  if (lastVideoId !== track.videoId) {
    setLastVideoId(track.videoId);
    setArtSrc(buildYouTubeThumbnail(track.videoId, 'maxres'));
  }

  const safeDuration = duration > 0 ? duration : track.duration || 0;
  const progressPct = safeDuration > 0 ? Math.min(100, Math.max(0, (currentTime / safeDuration) * 100)) : 0;
  const bufferedPct = safeDuration > 0 ? Math.min(100, Math.max(0, (bufferedEnd / safeDuration) * 100)) : 0;

  const activeSleepLabel =
    sleepTimer.mode === 'end-of-track'
      ? 'End'
      : sleepRemainingMs !== null
        ? formatDuration(Math.ceil(sleepRemainingMs / 1000))
        : 'Sleep';

  const uniqueCategories: SponsorBlockCategory[] = [...new Set(segments.map((s) => s.category))];

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Now Playing"
    >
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
            aria-label="Open SponsorBlock and playback settings"
            onClick={onOpenSettings}
          >
            <SlidersHorizontal size={20} />
          </button>
        </div>

        <div className="np-art-stage">
          <div className={`np-art-frame ${isPlaying ? 'is-playing' : 'is-paused'}`}>
            <img
              src={artSrc}
              alt={track.title}
              className="np-art"
              onError={() => {
                if (artSrc !== track.thumbnail) setArtSrc(track.thumbnail);
              }}
            />
          </div>
        </div>

        <div className="np-meta">
          <h2 className="np-title">{track.title}</h2>
          <div className="np-channel-row">
            <p className="np-channel">{track.channel}</p>
            <span className={`stream-badge ${strictApplied ? 'strict' : ''}`}>
              {strictApplied && (
                <ShieldCheck size={11} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />
              )}
              {streamModeLabel}
            </span>
          </div>
        </div>

        {streamError && (
          <div className="toast error" style={{ marginBottom: 14 }}>
            <span className="toast-msg">{streamError}</span>
            <button type="button" className="text-link-btn" onClick={onRetry}>
              Retry
            </button>
          </div>
        )}

        <div className="scrubber-block">
          <div className="scrubber-track-wrap">
            <div className="scrubber-rail">
              <div className="scrubber-buffered" style={{ width: `${bufferedPct}%` }} />
              {sponsorBlockEnabled &&
                !strictApplied &&
                safeDuration > 0 &&
                segments.map((seg) => {
                  const left = Math.max(0, Math.min(100, (seg.start / safeDuration) * 100));
                  const width = Math.max(0.8, Math.min(100 - left, ((seg.end - seg.start) / safeDuration) * 100));
                  return (
                    <span
                      key={seg.uuid}
                      className="scrubber-segment"
                      style={{
                        left: `${left}%`,
                        width: `${width}%`,
                        backgroundColor: SPONSORBLOCK_CATEGORY_META[seg.category].color,
                      }}
                      title={`${SPONSORBLOCK_CATEGORY_META[seg.category].label}: ${formatDuration(seg.start)}–${formatDuration(seg.end)}`}
                    />
                  );
                })}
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

          {sponsorBlockEnabled && uniqueCategories.length > 0 && (
            <div className="segment-legend">
              {strictApplied ? (
                <span className="segment-pill">
                  <ShieldCheck size={12} color="var(--success)" />
                  <span>{segments.length} SponsorBlock segment(s) trimmed server-side</span>
                </span>
              ) : (
                uniqueCategories.map((cat) => (
                  <span key={cat} className="segment-pill">
                    <span
                      className="segment-dot"
                      style={{ backgroundColor: SPONSORBLOCK_CATEGORY_META[cat].color }}
                    />
                    <span>{SPONSORBLOCK_CATEGORY_META[cat].shortLabel}</span>
                  </span>
                ))
              )}
            </div>
          )}
        </div>

        <div className="transport-row">
          <button
            id="btn-np-back15"
            type="button"
            className="icon-btn"
            aria-label="Seek back 15 seconds"
            onClick={() => onSkipBy(-15)}
          >
            <RotateCcw size={22} />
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
            className="icon-btn"
            aria-label="Seek forward 15 seconds"
            onClick={() => onSkipBy(15)}
          >
            <RotateCw size={22} />
          </button>
        </div>

        <div className="secondary-controls">
          <button
            id="btn-np-shuffle"
            type="button"
            className={`control-pill ${shuffle ? 'active' : ''}`}
            aria-pressed={shuffle}
            onClick={onToggleShuffle}
          >
            <Shuffle size={15} />
            <span>Shuffle</span>
          </button>

          <button
            id="btn-np-repeat"
            type="button"
            className={`control-pill ${repeat !== 'off' ? 'active' : ''}`}
            aria-label={`Repeat mode: ${repeat}`}
            onClick={onCycleRepeat}
          >
            {repeat === 'one' ? <Repeat1 size={15} /> : <Repeat size={15} />}
            <span>{repeat === 'one' ? 'One' : repeat === 'all' ? 'All' : 'Off'}</span>
          </button>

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
        </div>

        <div className="sheet-tabs">
          <button
            id="btn-toggle-np-queue"
            type="button"
            className={`control-pill ${showQueue ? 'active' : ''}`}
            style={{ width: '100%' }}
            onClick={() => setShowQueue((prev) => !prev)}
          >
            <ListMusic size={16} />
            <span>{showQueue ? 'Hide Queue' : `Queue (${queue.length})`}</span>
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
