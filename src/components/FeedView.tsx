import {
  Check,
  ExternalLink,
  ListEnd,
  ListStart,
  Play,
  Podcast,
  RefreshCw,
} from 'lucide-react';
import type {
  ChannelSubscription,
  EpisodesError,
  FeedError,
  FeedItem,
  PodcastEpisode,
  PodcastShow,
} from '../shared/types.ts';
import { formatDuration, formatPublishedAt } from '../shared/format.ts';

interface FeedViewProps {
  episodes: PodcastEpisode[];
  shows: PodcastShow[];
  selectedShowId: string | null;
  onSelectShowFilter: (collectionId: string | null) => void;
  heardEpisodeIds: Set<string>;
  savedPositions: Record<string, number>;
  currentEpisodeId: string | null;
  isPlaying: boolean;
  isRefreshing: boolean;
  lastRefreshedAt: string | null;
  episodeErrors: EpisodesError[];
  onRefresh: () => void;
  onPlayEpisode: (episode: PodcastEpisode, list: PodcastEpisode[]) => void;
  onPlayAllUnheard: (unheard: PodcastEpisode[]) => void;
  onPlayNext: (episode: PodcastEpisode) => void;
  onAddToQueue: (episode: PodcastEpisode) => void;
  onToggleHeardEpisode: (episodeId: string) => void;
  onGoToShows: () => void;
  onOpenShow: (collectionId: string) => void;

  // Kept YouTube channel uploads (only "Open in YouTube" or confirmed podcast)
  youtubeChannels: ChannelSubscription[];
  youtubeItems: FeedItem[];
  youtubeErrors: FeedError[];
  heardVideoIds: Set<string>;
  onToggleHeardVideo: (videoId: string) => void;
}

export function FeedView(props: FeedViewProps) {
  const {
    episodes,
    shows,
    selectedShowId,
    onSelectShowFilter,
    heardEpisodeIds,
    savedPositions,
    currentEpisodeId,
    isPlaying,
    isRefreshing,
    lastRefreshedAt,
    episodeErrors,
    onRefresh,
    onPlayEpisode,
    onPlayAllUnheard,
    onPlayNext,
    onAddToQueue,
    onToggleHeardEpisode,
    onGoToShows,
    onOpenShow,
    youtubeChannels,
    youtubeItems,
    youtubeErrors,
    heardVideoIds,
    onToggleHeardVideo,
  } = props;

  const visibleEpisodes = episodes.filter(
    (ep) => !selectedShowId || ep.collectionId === selectedShowId,
  );
  const unheardEpisodes = visibleEpisodes.filter((ep) => !heardEpisodeIds.has(ep.id));
  const updatedText = lastRefreshedAt ? formatPublishedAt(lastRefreshedAt) : '';
  const channelMap = new Map(youtubeChannels.map((c) => [c.channelId, c]));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Podcast Episodes (Last 3 days, newest first) */}
      {shows.length === 0 ? (
        <div className="empty-state" style={{ paddingTop: 28, paddingBottom: 24 }}>
          <div className="empty-icon" aria-hidden="true">
            <Podcast size={26} />
          </div>
          <h2 className="empty-title">Follow podcasts to listen locked</h2>
          <p className="empty-desc">
            Search and follow shows in the Shows tab. New episodes from the last 3 days play directly in
            Safari with lock-screen and headphone controls.
          </p>
          <button
            id="btn-empty-add-shows"
            type="button"
            className="btn-primary"
            style={{ maxWidth: 220, marginTop: 6 }}
            onClick={onGoToShows}
          >
            <Podcast size={16} />
            <span>Browse Shows</span>
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="feed-toolbar">
            <button
              id="btn-play-all-unheard"
              type="button"
              className="btn-primary"
              disabled={unheardEpisodes.length === 0}
              onClick={() => onPlayAllUnheard(unheardEpisodes)}
            >
              <Play size={15} fill="currentColor" />
              <span>Play Unheard ({unheardEpisodes.length})</span>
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
              Last 3 days · {unheardEpisodes.length} new
              {updatedText ? ` · updated ${updatedText}` : ''}
            </span>
          </div>

          <div className="h-chips-scroll" role="tablist" aria-label="Filter feed by show">
            <button
              type="button"
              className={`chip compact-chip ${selectedShowId === null ? 'active' : ''}`}
              aria-pressed={selectedShowId === null}
              onClick={() => onSelectShowFilter(null)}
            >
              All
            </button>
            {shows.map((s) => (
              <button
                key={s.collectionId}
                type="button"
                className={`chip compact-chip ${selectedShowId === s.collectionId ? 'active' : ''}`}
                aria-pressed={selectedShowId === s.collectionId}
                onClick={() => onSelectShowFilter(s.collectionId)}
              >
                {s.artwork && (
                  <img src={s.artwork} alt="" className="chip-avatar" width={18} height={18} />
                )}
                <span className="chip-label-trunc">{s.title}</span>
              </button>
            ))}
          </div>

          {episodeErrors.length > 0 && (
            <div className="feed-warn-note" role="status">
              {episodeErrors.length} show{episodeErrors.length === 1 ? '' : 's'} couldn&apos;t refresh (
              {episodeErrors[0]?.title}: {episodeErrors[0]?.error}).
            </div>
          )}

          {visibleEpisodes.length === 0 ? (
            <div className="empty-state" style={{ paddingTop: 22, paddingBottom: 22 }}>
              <p className="empty-title">No episodes in the last 3 days</p>
              <p className="empty-desc">
                Open a show in the Shows tab to see its latest 10 episodes, even if older.
              </p>
            </div>
          ) : (
            <ul className="track-list" role="list">
              {visibleEpisodes.map((ep) => {
                const isActive = currentEpisodeId === ep.id;
                const isHeard = heardEpisodeIds.has(ep.id);
                const age = formatPublishedAt(ep.publishedAt);
                const savedPos = savedPositions[ep.id] ?? 0;

                return (
                  <li
                    key={ep.id}
                    className={`track-row ${isActive ? 'is-active' : ''} ${isHeard && !isActive ? 'is-heard' : ''}`}
                  >
                    <button
                      type="button"
                      className="track-main-tap"
                      onClick={() => onPlayEpisode(ep, visibleEpisodes)}
                      aria-label={`Play ${ep.title} from ${ep.showTitle}`}
                    >
                      <div className="track-thumb-wrap square-thumb">
                        <img
                          src={ep.artwork || '/icons/icon-192.png'}
                          alt=""
                          className="track-thumb"
                          loading="lazy"
                          decoding="async"
                        />
                        {isActive && (
                          <div className="track-playing-overlay" aria-hidden="true">
                            <div className={`eq-bars ${isPlaying ? '' : 'paused'}`}>
                              <span className="eq-bar" />
                              <span className="eq-bar" />
                              <span className="eq-bar" />
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="track-info">
                        <div className="feed-badge-row">
                          <span className={`status-badge ${isHeard ? 'heard' : 'new'}`}>
                            {isHeard ? 'Heard' : 'New'}
                          </span>
                          {age && <span className="track-age tabular">{age}</span>}
                          {ep.duration > 0 && (
                            <span className="track-age tabular">· {formatDuration(ep.duration)}</span>
                          )}
                        </div>
                        <p className="track-title">{ep.title}</p>
                        <span className="track-meta">
                          {ep.showTitle}
                          {savedPos > 5 && !isHeard ? ` · Resume ${formatDuration(savedPos)}` : ''}
                        </span>
                      </div>
                    </button>

                    <div className="track-actions">
                      <button
                        type="button"
                        className={`icon-btn compact ${isHeard ? 'active' : ''}`}
                        title={isHeard ? 'Mark as New' : 'Mark as Heard'}
                        aria-label={isHeard ? `Mark ${ep.title} as New` : `Mark ${ep.title} as Heard`}
                        onClick={() => onToggleHeardEpisode(ep.id)}
                      >
                        <Check size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn compact"
                        title="Play Next"
                        aria-label={`Play ${ep.title} next`}
                        onClick={() => onPlayNext(ep)}
                      >
                        <ListStart size={17} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn compact"
                        title="Add to Queue"
                        aria-label={`Add ${ep.title} to queue`}
                        onClick={() => onAddToQueue(ep)}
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
      )}

      {/* Existing YouTube Channel Upload Feed */}
      {youtubeChannels.length > 0 && (
        <section
          style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}
          aria-label="YouTube channel uploads"
        >
          <div className="section-header">
            <h2 className="section-label">YouTube Uploads · Last 3 days</h2>
            {shows.length === 0 && (
              <button
                type="button"
                className="text-link-btn"
                disabled={isRefreshing}
                onClick={onRefresh}
              >
                {isRefreshing ? 'Refreshing…' : 'Refresh'}
              </button>
            )}
          </div>

          {youtubeErrors.length > 0 && (
            <div className="feed-warn-note" role="status">
              {youtubeErrors.length} YouTube channel{youtubeErrors.length === 1 ? '' : 's'} couldn&apos;t refresh.
            </div>
          )}

          {youtubeItems.length === 0 ? (
            <p className="setting-desc" style={{ margin: 0 }}>
              No new YouTube uploads in the last 3 days from your saved channels.
            </p>
          ) : (
            <ul className="track-list" role="list">
              {youtubeItems.map((item) => {
                const isHeard = heardVideoIds.has(item.videoId);
                const age = formatPublishedAt(item.publishedAt);
                const chan = channelMap.get(item.channelId);
                const confirmedPodcastId =
                  chan?.podcast?.status === 'confirmed' ? chan.podcast.collectionId : undefined;
                const ytUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(item.videoId)}`;

                return (
                  <li key={item.videoId} className={`track-row ${isHeard ? 'is-heard' : ''}`}>
                    <a
                      className="track-main-tap"
                      href={ytUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${item.title} in YouTube`}
                    >
                      <div className="track-thumb-wrap">
                        <img
                          src={item.thumbnail}
                          alt=""
                          className="track-thumb"
                          loading="lazy"
                          decoding="async"
                        />
                      </div>
                      <div className="track-info">
                        <div className="feed-badge-row">
                          <span className={`status-badge ${isHeard ? 'heard' : 'new'}`}>
                            {isHeard ? 'Heard' : 'YouTube'}
                          </span>
                          {age && <span className="track-age tabular">{age}</span>}
                        </div>
                        <p className="track-title">{item.title}</p>
                        <span className="track-meta">
                          {chan?.title ?? item.channel} · Open in YouTube
                        </span>
                      </div>
                    </a>

                    <div className="track-actions">
                      {confirmedPodcastId ? (
                        <button
                          type="button"
                          className="icon-btn compact"
                          title="Open podcast version"
                          aria-label={`Open podcast for ${chan?.title ?? item.channel}`}
                          onClick={() => onOpenShow(confirmedPodcastId)}
                        >
                          <Podcast size={16} />
                        </button>
                      ) : (
                        <a
                          className="icon-btn compact"
                          href={ytUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open in YouTube"
                          aria-label={`Open ${item.title} in YouTube`}
                        >
                          <ExternalLink size={16} />
                        </a>
                      )}
                      <button
                        type="button"
                        className={`icon-btn compact ${isHeard ? 'active' : ''}`}
                        title={isHeard ? 'Mark as New' : 'Mark as Heard'}
                        aria-label={isHeard ? `Mark ${item.title} as New` : `Mark ${item.title} as Heard`}
                        onClick={() => onToggleHeardVideo(item.videoId)}
                      >
                        <Check size={16} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
