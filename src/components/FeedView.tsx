import { Check, ListEnd, ListStart, Play, Plus, Radio, RefreshCw } from 'lucide-react';
import type { ChannelSubscription, FeedError, FeedItem, FeedSettings, Track } from '../shared/types.ts';
import { formatDuration, formatPublishedAt } from '../shared/format.ts';

interface FeedViewProps {
  items: FeedItem[];
  channels: ChannelSubscription[];
  selectedChannelId: string | null;
  onSelectChannel: (channelId: string | null) => void;
  heardIds: Set<string>;
  currentVideoId: string | null;
  isPlaying: boolean;
  isRefreshing: boolean;
  lastRefreshedAt: string | null;
  feedSettings: FeedSettings;
  feedErrors: FeedError[];
  onRefresh: () => void;
  onToggleExcludeShorts: () => void;
  onPlayAllUnheard: (unheardItems: FeedItem[]) => void;
  onPlay: (track: Track) => void;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onToggleHeard: (videoId: string) => void;
  onGoToChannels: () => void;
}

export function FeedView(props: FeedViewProps) {
  const {
    items,
    channels,
    selectedChannelId,
    onSelectChannel,
    heardIds,
    currentVideoId,
    isPlaying,
    isRefreshing,
    lastRefreshedAt,
    feedSettings,
    feedErrors,
    onRefresh,
    onToggleExcludeShorts,
    onPlayAllUnheard,
    onPlay,
    onPlayNext,
    onAddToQueue,
    onToggleHeard,
    onGoToChannels,
  } = props;

  if (channels.length === 0) {
    return (
      <div className="empty-state">
        <div className="empty-icon" aria-hidden="true">
          <Radio size={26} />
        </div>
        <h2 className="empty-title">Follow channels for your audio feed</h2>
        <p className="empty-desc">
          Zero Google login or API key needed. Add YouTube @handles, channel URLs, or video links to get a
          rolling 3-day audio feed.
        </p>
        <button id="btn-empty-add-channels" type="button" className="btn-primary" style={{ maxWidth: 220, marginTop: 6 }} onClick={onGoToChannels}>
          <Plus size={16} />
          <span>Add Channels</span>
        </button>
      </div>
    );
  }

  const visibleItems = items.filter((item) => {
    if (selectedChannelId && item.channelId !== selectedChannelId) return false;
    if (feedSettings.maxAgeHours === 0 && heardIds.has(item.videoId)) return false;
    return true;
  });

  const unheardItems = visibleItems.filter((item) => !heardIds.has(item.videoId));
  const windowLabel =
    feedSettings.maxAgeHours === 0
      ? 'Keep until heard'
      : feedSettings.maxAgeHours === 168
        ? 'Last 7 days'
        : 'Last 3 days';
  const updatedText = lastRefreshedAt ? formatPublishedAt(lastRefreshedAt) : '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="feed-toolbar">
        <button
          id="btn-play-all-unheard"
          type="button"
          className="btn-primary"
          disabled={unheardItems.length === 0}
          onClick={() => onPlayAllUnheard(unheardItems)}
        >
          <Play size={15} fill="currentColor" />
          <span>Play All Unheard ({unheardItems.length})</span>
        </button>
        <button
          id="btn-feed-refresh"
          type="button"
          className="btn-secondary feed-refresh-btn"
          disabled={isRefreshing}
          aria-label="Refresh feed"
          onClick={onRefresh}
        >
          <RefreshCw size={15} className={isRefreshing ? 'spinner' : ''} />
          <span>{isRefreshing ? 'Refreshing' : 'Refresh'}</span>
        </button>
      </div>

      <div className="meta-bar" style={{ flexWrap: 'wrap' }}>
        <span className="tabular">
          {windowLabel} · {unheardItems.length} new
          {updatedText ? ` · updated ${updatedText}` : ''}
        </span>
        <button
          id="btn-toggle-exclude-shorts"
          type="button"
          className={`chip compact-chip ${feedSettings.excludeShorts ? 'active' : ''}`}
          aria-pressed={feedSettings.excludeShorts}
          onClick={onToggleExcludeShorts}
        >
          {feedSettings.excludeShorts ? 'Shorts hidden' : 'Exclude Shorts'}
        </button>
      </div>

      {/* Horizontal channel filter chips */}
      <div className="h-chips-scroll" role="tablist" aria-label="Filter feed by channel">
        <button
          type="button"
          className={`chip compact-chip ${selectedChannelId === null ? 'active' : ''}`}
          aria-pressed={selectedChannelId === null}
          onClick={() => onSelectChannel(null)}
        >
          All
        </button>
        {channels.map((ch) => (
          <button
            key={ch.channelId}
            type="button"
            className={`chip compact-chip ${selectedChannelId === ch.channelId ? 'active' : ''}`}
            aria-pressed={selectedChannelId === ch.channelId}
            onClick={() => onSelectChannel(ch.channelId)}
          >
            {ch.avatar && (
              <img src={ch.avatar} alt="" className="chip-avatar" width={18} height={18} />
            )}
            <span className="chip-label-trunc">{ch.title}</span>
          </button>
        ))}
      </div>

      {feedErrors.length > 0 && (
        <div className="feed-warn-note" role="status">
          {feedErrors.length} channel{feedErrors.length === 1 ? '' : 's'} couldn&apos;t refresh right now (
          {feedErrors[0]?.title}: {feedErrors[0]?.error}).
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="empty-state" style={{ paddingTop: 28, paddingBottom: 28 }}>
          <p className="empty-title">You&apos;re all caught up</p>
          <p className="empty-desc">
            {feedSettings.maxAgeHours === 0
              ? 'No unheard uploads waiting right now.'
              : `No uploads from the ${windowLabel.toLowerCase()} for this filter.`}
          </p>
        </div>
      ) : (
        <ul className="track-list" role="list">
          {visibleItems.map((item) => {
            const isActive = currentVideoId === item.videoId;
            const isHeard = heardIds.has(item.videoId);
            const age = formatPublishedAt(item.publishedAt);

            return (
              <li
                key={item.videoId}
                className={`track-row ${isActive ? 'is-active' : ''} ${isHeard && !isActive ? 'is-heard' : ''}`}
              >
                <button
                  type="button"
                  className="track-main-tap"
                  onClick={() => onPlay(item)}
                  aria-label={`Play ${item.title} by ${item.channel}`}
                >
                  <div className="track-thumb-wrap">
                    <img
                      src={item.thumbnail}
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
                      item.duration > 0 && (
                        <span className="track-duration tabular">{formatDuration(item.duration)}</span>
                      )
                    )}
                  </div>
                  <div className="track-info">
                    <div className="feed-badge-row">
                      <span className={`status-badge ${isHeard ? 'heard' : 'new'}`}>
                        {isHeard ? 'Heard' : 'New'}
                      </span>
                      {age && <span className="track-age tabular">{age}</span>}
                    </div>
                    <p className="track-title">{item.title}</p>
                    <span className="track-meta">{item.channel}</span>
                  </div>
                </button>

                <div className="track-actions">
                  <button
                    type="button"
                    className={`icon-btn compact ${isHeard ? 'active' : ''}`}
                    title={isHeard ? 'Mark as New' : 'Mark as Heard'}
                    aria-label={isHeard ? `Mark ${item.title} as New` : `Mark ${item.title} as Heard`}
                    onClick={() => onToggleHeard(item.videoId)}
                  >
                    <Check size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn compact"
                    title="Play Next"
                    aria-label={`Play ${item.title} next`}
                    onClick={() => onPlayNext(item)}
                  >
                    <ListStart size={17} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn compact"
                    title="Add to Queue"
                    aria-label={`Add ${item.title} to queue`}
                    onClick={() => onAddToQueue(item)}
                  >
                    <ListEnd size={17} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
