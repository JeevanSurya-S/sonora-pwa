import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ListEnd,
  ListStart,
  Loader2,
  Play,
  Plus,
  Podcast,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { PodcastEpisode, PodcastShow } from '../shared/types.ts';
import { formatDuration, formatPublishedAt } from '../shared/format.ts';
import { searchItunesPodcasts } from '../lib/podcastSearch.ts';
import { fetchEpisodes } from '../lib/api.ts';

interface ShowsViewProps {
  followedShows: PodcastShow[];
  selectedShowId: string | null;
  onSelectShow: (collectionId: string | null) => void;
  onFollowShow: (show: PodcastShow) => void;
  onUnfollowShow: (collectionId: string) => void;
  heardEpisodeIds: Set<string>;
  savedPositions: Record<string, number>;
  currentEpisodeId: string | null;
  isPlaying: boolean;
  onPlayEpisode: (episode: PodcastEpisode, list: PodcastEpisode[]) => void;
  onPlayNext: (episode: PodcastEpisode) => void;
  onAddToQueue: (episode: PodcastEpisode) => void;
  onToggleHeardEpisode: (episodeId: string) => void;
}

export function ShowsView(props: ShowsViewProps) {
  const {
    followedShows,
    selectedShowId,
    onSelectShow,
    onFollowShow,
    onUnfollowShow,
    heardEpisodeIds,
    savedPositions,
    currentEpisodeId,
    isPlaying,
    onPlayEpisode,
    onPlayNext,
    onAddToQueue,
    onToggleHeardEpisode,
  } = props;

  const [term, setTerm] = useState('');
  const [searchResults, setSearchResults] = useState<PodcastShow[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  const [showEpisodes, setShowEpisodes] = useState<PodcastEpisode[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [episodesError, setEpisodesError] = useState<string | null>(null);
  const [detailShowMeta, setDetailShowMeta] = useState<PodcastShow | null>(null);

  const followedIds = new Set(followedShows.map((s) => s.collectionId));
  const selectedShow = selectedShowId
    ? followedShows.find((s) => s.collectionId === selectedShowId) ??
      searchResults.find((s) => s.collectionId === selectedShowId) ??
      detailShowMeta
    : null;

  useEffect(() => {
    if (!selectedShowId) {
      setShowEpisodes([]);
      setEpisodesError(null);
      setDetailShowMeta(null);
      return;
    }

    const controller = new AbortController();
    setLoadingEpisodes(true);
    setEpisodesError(null);

    fetchEpisodes([selectedShowId], {
      maxAgeHours: 0,
      limit: 10,
      signal: controller.signal,
    })
      .then((resp) => {
        if (controller.signal.aborted) return;
        setShowEpisodes(resp.episodes.slice(0, 10));
        if (resp.shows[selectedShowId]) {
          setDetailShowMeta(resp.shows[selectedShowId]);
        }
        if (resp.errors.length > 0 && resp.episodes.length === 0) {
          setEpisodesError(resp.errors[0]?.error ?? 'Could not load episodes.');
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setEpisodesError(err instanceof Error ? err.message : 'Failed to load episodes.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingEpisodes(false);
      });

    return () => controller.abort();
  }, [selectedShowId]);

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = term.trim();
    if (!cleaned) return;
    setIsSearching(true);
    setSearchError(null);
    setHasSearched(true);
    try {
      const results = await searchItunesPodcasts(cleaned, { limit: 20 });
      setSearchResults(results);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Podcast search failed.');
    } finally {
      setIsSearching(false);
    }
  };

  // Show Detail Page (latest 10 episodes, even if older than 3 days)
  if (selectedShowId) {
    const isFollowed = followedIds.has(selectedShowId);
    const displayTitle = selectedShow?.title ?? `Show ${selectedShowId}`;
    const displayPublisher = selectedShow?.publisher ?? '';
    const displayArtwork = selectedShow?.artwork || '/icons/icon-192.png';

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <button
          id="btn-show-back"
          type="button"
          className="text-link-btn"
          style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 5, paddingLeft: 0 }}
          onClick={() => onSelectShow(null)}
        >
          <ArrowLeft size={16} />
          <span>Back to Shows</span>
        </button>

        <div className="show-detail-header">
          <img src={displayArtwork} alt="" className="show-detail-art" width={82} height={82} />
          <div className="show-detail-meta">
            <h2 className="show-detail-title">{displayTitle}</h2>
            {displayPublisher && <p className="track-meta">{displayPublisher}</p>}
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              {isFollowed ? (
                <button
                  type="button"
                  className="chip compact-chip active"
                  onClick={() => onUnfollowShow(selectedShowId)}
                >
                  <Check size={14} />
                  <span>Following</span>
                </button>
              ) : (
                selectedShow && (
                  <button
                    type="button"
                    className="btn-primary compact-btn"
                    onClick={() => onFollowShow(selectedShow)}
                  >
                    <Plus size={14} />
                    <span>Follow</span>
                  </button>
                )
              )}
              {showEpisodes.length > 0 && (
                <button
                  type="button"
                  className="chip compact-chip"
                  onClick={() => onPlayEpisode(showEpisodes[0]!, showEpisodes)}
                >
                  <Play size={13} fill="currentColor" />
                  <span>Play Latest</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="section-header">
          <h3 className="section-label">Latest 10 Episodes</h3>
        </div>

        {loadingEpisodes && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton-row">
                <div className="skeleton-box skeleton-thumb" style={{ width: 52, height: 52 }} />
                <div className="skeleton-lines">
                  <div className="skeleton-box skeleton-line" />
                  <div className="skeleton-box skeleton-line short" />
                </div>
              </div>
            ))}
          </div>
        )}

        {episodesError && (
          <div className="feed-warn-note" role="alert">
            {episodesError}
          </div>
        )}

        {!loadingEpisodes && !episodesError && showEpisodes.length === 0 && (
          <div className="empty-state" style={{ paddingTop: 24 }}>
            <p className="empty-title">No playable episodes found</p>
            <p className="empty-desc">This feed did not return any HTTPS audio enclosures.</p>
          </div>
        )}

        {!loadingEpisodes && showEpisodes.length > 0 && (
          <ul className="track-list" role="list">
            {showEpisodes.map((ep) => {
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
                    onClick={() => onPlayEpisode(ep, showEpisodes)}
                    aria-label={`Play ${ep.title}`}
                  >
                    <div className="track-thumb-wrap square-thumb">
                      <img
                        src={ep.artwork || displayArtwork}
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
                        {isHeard ? (
                          <span className="status-badge heard">Heard</span>
                        ) : (
                          <span className="status-badge new">New</span>
                        )}
                        {age && <span className="track-age tabular">{age}</span>}
                        {ep.duration > 0 && (
                          <span className="track-age tabular">· {formatDuration(ep.duration)}</span>
                        )}
                      </div>
                      <p className="track-title">{ep.title}</p>
                      {savedPos > 5 && !isHeard && (
                        <span className="track-meta" style={{ color: 'var(--accent)' }}>
                          Resume at {formatDuration(savedPos)}
                        </span>
                      )}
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
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <form className="channel-add-card" onSubmit={(e) => void handleSearchSubmit(e)}>
        <label htmlFor="podcast-search-input" className="section-label">
          Search Podcasts
        </label>
        <div className="search-form">
          <div className="search-input-wrap">
            <span className="search-leading-icon" aria-hidden="true">
              <Search size={17} />
            </span>
            <input
              id="podcast-search-input"
              type="search"
              className={`search-input ${term ? 'has-value' : ''}`}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Podcast title, host, or topic…"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
              aria-label="Search podcasts on Apple Podcasts directory"
            />
            {term && (
              <button
                type="button"
                className="search-clear-btn"
                aria-label="Clear podcast search"
                onClick={() => {
                  setTerm('');
                  setSearchResults([]);
                  setHasSearched(false);
                  setSearchError(null);
                }}
              >
                <X size={16} />
              </button>
            )}
          </div>
          <button
            id="btn-podcast-search"
            type="submit"
            className="search-submit-btn"
            disabled={isSearching || !term.trim()}
          >
            {isSearching ? <Loader2 size={16} className="spinner" /> : 'Search'}
          </button>
        </div>
        <p className="setting-desc" style={{ margin: 0 }}>
          Free RSS playback directly in Safari — works with your iPhone screen locked.
        </p>
      </form>

      {searchError && (
        <div className="feed-warn-note" role="alert">
          {searchError}
        </div>
      )}

      {isSearching && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-row">
              <div className="skeleton-box skeleton-thumb" style={{ width: 52, height: 52 }} />
              <div className="skeleton-lines">
                <div className="skeleton-box skeleton-line" />
                <div className="skeleton-box skeleton-line short" />
              </div>
            </div>
          ))}
        </div>
      )}

      {!isSearching && hasSearched && searchResults.length === 0 && !searchError && (
        <div className="empty-state" style={{ paddingTop: 20, paddingBottom: 20 }}>
          <p className="empty-title">No podcasts found</p>
          <p className="empty-desc">Try a shorter show title or the host&apos;s name.</p>
        </div>
      )}

      {!isSearching && searchResults.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }} aria-label="Podcast search results">
          <div className="section-header">
            <h2 className="section-label">Results · {searchResults.length}</h2>
          </div>
          <ul className="track-list" role="list">
            {searchResults.map((show) => {
              const isFollowed = followedIds.has(show.collectionId);
              return (
                <li key={show.collectionId} className="track-row">
                  <button
                    type="button"
                    className="track-main-tap"
                    onClick={() => onSelectShow(show.collectionId)}
                    aria-label={`View episodes for ${show.title}`}
                  >
                    <img
                      src={show.artwork || '/icons/icon-192.png'}
                      alt=""
                      className="show-art"
                      width={52}
                      height={52}
                      loading="lazy"
                    />
                    <div className="track-info">
                      <p className="track-title">{show.title}</p>
                      <span className="track-meta">{show.publisher}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className={`chip compact-chip ${isFollowed ? 'active' : ''}`}
                    aria-pressed={isFollowed}
                    onClick={() =>
                      isFollowed ? onUnfollowShow(show.collectionId) : onFollowShow(show)
                    }
                  >
                    {isFollowed ? (
                      <>
                        <Check size={14} />
                        <span>Following</span>
                      </>
                    ) : (
                      <>
                        <Plus size={14} />
                        <span>Follow</span>
                      </>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }} aria-label="Followed shows">
        <div className="section-header">
          <h2 className="section-label">Following · {followedShows.length}</h2>
        </div>

        {followedShows.length === 0 ? (
          <div className="empty-state" style={{ paddingTop: 24, paddingBottom: 24 }}>
            <div className="empty-icon" aria-hidden="true">
              <Podcast size={24} />
            </div>
            <h3 className="empty-title">No podcasts followed yet</h3>
            <p className="empty-desc">
              Search above by name and tap Follow. Your followed shows stay in this phone&apos;s storage.
            </p>
          </div>
        ) : (
          <ul className="track-list" role="list">
            {followedShows.map((show) => (
              <li key={show.collectionId} className="track-row">
                <button
                  type="button"
                  className="track-main-tap"
                  onClick={() => onSelectShow(show.collectionId)}
                  aria-label={`Open ${show.title}`}
                >
                  <img
                    src={show.artwork || '/icons/icon-192.png'}
                    alt=""
                    className="show-art"
                    width={52}
                    height={52}
                    loading="lazy"
                  />
                  <div className="track-info">
                    <p className="track-title">{show.title}</p>
                    <span className="track-meta">{show.publisher}</span>
                  </div>
                </button>
                <button
                  type="button"
                  className="icon-btn compact"
                  aria-label={`Unfollow ${show.title}`}
                  onClick={() => onUnfollowShow(show.collectionId)}
                >
                  <Trash2 size={17} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
