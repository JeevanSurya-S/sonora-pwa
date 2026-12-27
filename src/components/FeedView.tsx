import {
  AlertTriangle,
  Check,
  ExternalLink,
  ListEnd,
  ListStart,
  Loader2,
  Play,
  RefreshCw,
  Rss,
} from 'lucide-react';
import type { ChannelSubscription, FeedError, FeedItem, FeedSettings, Track } from '../shared/types.ts';
import { formatDuration, formatPublishedAt } from '../shared/format.ts';

interface FeedViewProps {
  channels: ChannelSubscription[];
  items: FeedItem[];
  errors: FeedError[];
  feedSettings: FeedSettings;
  lastRefreshedAt: string | null;
  isRefreshing: boolean;
  heardIds: Set<string>;
  savedPositions: Record<string, number>;
  currentVideoId: string | null;
  isPlaying: boolean;
  onRefresh: () => void;
  onPlayTrack: (track: Track, list: Track[]) => void;
  onPlayAllUnheard: (list: Track[]) => void;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onToggleHeard: (videoId: string) => void;
  onGoToChannels: () => void;
}

export function FeedView(props: FeedViewProps) {
  const {
    channels,
    items,
    errors,
    feedSettings,
    lastRefreshedAt,
    isRefreshing,
    heardIds,
    savedPositions,
    currentVideoId,
    isPlaying,
    onRefresh,
    onPlayTrack,
    onPlayAllUnheard,
    onPlayNext,
    onAddToQueue,
    onToggleHeard,
    onGoToChannels,
  } = props;

  const channelById = new Map(channels.map((c) => [c.channelId, c]));
  const unheardItems = items.filter((item) => !heardIds.has(item.videoId));
  const windowLabel =
    feedSettings.maxAgeHours === 0
      ? 'All'
      : feedSettings.maxAgeHours === 168
        ? 'Last 7 days'
        : 'Last 3 days';

  if (channels.length === 0) {
    return (
      <div className="empty-state">
        <div className="empty-icon" aria-hidden="true">
          <Rss size={24} />
        </div>
        <h2 className="empty-title">No channels followed yet</h2>
        <p className="empty-desc">
          Follow YouTube channels to get their newest uploads from the last 3 days, stored only on this device.
        </p>
        <button type="button" className="btn-primary" onClick={onGoToChannels}>
          Add Channels
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="section-header" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h2 className="section-label">
            {windowLabel} · {unheardItems.length} new
          </h2>
          {lastRefreshedAt && (
            <p className="setting-desc" style={{ margin: '2px 0 0' }}>
              Updated {formatPublishedAt(lastRefreshedAt)}
            </p>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {unheardItems.length > 0 && (
            <button
              id="btn-play-unheard"
              type="button"
              className="chip active compact-chip"
              onClick={() => onPlayAllUnheard(unheardItems)}
            >
              <Play size={13} fill="currentColor" />
              <span>Play New</span>
            </button>
          )}
          <button
            id="btn-refresh-feed"
            type="button"
            className="chip compact-chip"
            disabled={isRefreshing}
            onClick={onRefresh}
          >
            {isRefreshing ? <Loader2 size={13} className="spinner" /> : <RefreshCw size={13} />}
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {errors.length > 0 && (
        <div
          className="toast"
          style={{
            background: 'var(--bg-elevated)',
            borderColor: 'var(--accent)',
            fontSize: '0.8rem',
          }}
        >
          <AlertTriangle size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span className="toast-msg">
            {errors.length === 1
              ? `${channelById.get(errors[0]!.channelId)?.title ?? errors[0]!.channelId}: ${errors[0]!.error}`
              : `${errors.length} channels had feed warnings (cached items kept when available).`}
          </span>
        </div>
      )}

      {items.length === 0 ? (
        <div className="empty-state" style={{ paddingTop: 28 }}>
          <p className="empty-title">All quiet in the last {windowLabel.toLowerCase()}</p>
          <p className="empty-desc">
            No uploads found inside your current window. Try Search or tap Refresh.
          </p>
        </div>
      ) : (
        <ul className="track-list" role="list">
          {items.map((item) => {
            const meta = channelById.get(item.channelId);
            const isHeard = heardIds.has(item.videoId);
            const isCurrent = currentVideoId === item.videoId;
            const resumeSec = savedPositions[item.videoId] ?? 0;

            return (
              <li key={item.videoId} className={`track-row ${isCurrent ? 'active' : ''}`}>
                <button
                  type="button"
                  className="track-main-btn"
                  onClick={() => onPlayTrack(item, items)}
                >
                  <img
                    src={item.thumbnail}
                    alt=""
                    className="track-thumb"
                    width={72}
                    height={54}
                    loading="lazy"
                  />
                  <div className="track-info">
                    <p className="track-title" style={{ opacity: isHeard ? 0.68 : 1 }}>
                      {item.title}
                    </p>
                    <span className="track-meta tabular">
                      {meta?.title ?? item.channel}
                      {item.publishedAt ? ` · ${formatPublishedAt(item.publishedAt)}` : ''}
                      {item.duration > 0 ? ` · ${formatDuration(item.duration)}` : ''}
                      {resumeSec > 5 ? ` · ${formatDuration(resumeSec)} saved` : ''}
                    </span>
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      {isCurrent && isPlaying ? (
                        <span className="status-badge new">Playing</span>
                      ) : isHeard ? (
                        <span className="status-badge heard">Heard</span>
                      ) : (
                        <span className="status-badge new">New</span>
                      )}
                    </div>
                  </div>
                </button>
                <div className="track-actions">
                  <button
                    type="button"
                    className="icon-btn compact"
                    title={isHeard ? 'Mark unheard' : 'Mark heard'}
                    aria-label={isHeard ? `Mark ${item.title} unheard` : `Mark ${item.title} heard`}
                    onClick={() => onToggleHeard(item.videoId)}
                  >
                    <Check size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn compact"
                    title="Play next"
                    aria-label={`Play ${item.title} next`}
                    onClick={() => onPlayNext(item)}
                  >
                    <ListStart size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn compact"
                    title="Add to queue"
                    aria-label={`Add ${item.title} to queue`}
                    onClick={() => onAddToQueue(item)}
                  >
                    <ListEnd size={16} />
                  </button>
                  <a
                    className="icon-btn compact"
                    href={`https://www.youtube.com/watch?v=${encodeURIComponent(item.videoId)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open in YouTube"
                    aria-label={`Open ${item.title} in YouTube`}
                  >
                    <ExternalLink size={15} />
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
