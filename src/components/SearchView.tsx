import { useState } from 'react';
import { ExternalLink, ListEnd, ListStart, Loader2, Play, Search, X } from 'lucide-react';
import type { SearchRecency, Track } from '../shared/types.ts';
import { formatDuration, formatPublishedAt } from '../shared/format.ts';
import { parseYouTubeInput } from '../shared/youtubeUrl.ts';
import { resolveVideo, searchVideos } from '../lib/api.ts';

const RECENCY_OPTIONS: Array<{ value: SearchRecency; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This Week' },
  { value: 'month', label: 'This Month' },
];

interface SearchViewProps {
  recentSearches: string[];
  onSaveSearch: (query: string) => void;
  currentVideoId: string | null;
  onPlayTrack: (track: Track, list: Track[]) => void;
  onPlayNext: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
}

export function SearchView({
  recentSearches,
  onSaveSearch,
  currentVideoId,
  onPlayTrack,
  onPlayNext,
  onAddToQueue,
}: SearchViewProps) {
  const [query, setQuery] = useState('');
  const [recency, setRecency] = useState<SearchRecency>('all');
  const [results, setResults] = useState<Track[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  const runSearch = async (term: string, nextRecency: SearchRecency) => {
    const cleaned = term.trim();
    if (!cleaned) return;
    setIsSearching(true);
    setError(null);
    setHasSearched(true);

    try {
      const parsed = parseYouTubeInput(cleaned);
      if (parsed.kind === 'video') {
        const track = await resolveVideo({ videoId: parsed.videoId });
        setResults([track]);
        return;
      }
      onSaveSearch(cleaned);
      const data = await searchVideos(cleaned, { recency: nextRecency, limit: 20 });
      setResults(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed.');
      setResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <form
        className="search-form"
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch(query, recency);
        }}
      >
        <div className="search-input-wrap">
          <span className="search-leading-icon" aria-hidden="true">
            <Search size={17} />
          </span>
          <input
            id="search-input"
            type="search"
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search YouTube or paste a video link…"
            autoComplete="off"
            aria-label="Search YouTube or paste a video link"
          />
          {query && (
            <button
              type="button"
              className="icon-btn compact"
              style={{ position: 'absolute', right: 6 }}
              aria-label="Clear search"
              onClick={() => setQuery('')}
            >
              <X size={15} />
            </button>
          )}
        </div>
        <button
          id="btn-search-submit"
          type="submit"
          className="search-submit-btn"
          disabled={isSearching || !query.trim()}
        >
          {isSearching ? <Loader2 size={16} className="spinner" /> : <Search size={16} />}
          <span>Search</span>
        </button>
      </form>

      <div className="chip-row" role="group" aria-label="Recency filter">
        {RECENCY_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className={`chip compact-chip ${recency === opt.value ? 'active' : ''}`}
            onClick={() => {
              setRecency(opt.value);
              if (query.trim() && hasSearched) void runSearch(query, opt.value);
            }}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {!hasSearched && recentSearches.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="section-label">Recent</span>
          <div className="chip-row">
            {recentSearches.map((term) => (
              <button
                key={term}
                type="button"
                className="chip compact-chip"
                onClick={() => {
                  setQuery(term);
                  void runSearch(term, recency);
                }}
              >
                {term}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="toast error">
          <span className="toast-msg">{error}</span>
        </div>
      )}

      {hasSearched && !isSearching && results.length === 0 && !error && (
        <div className="empty-state" style={{ paddingTop: 28 }}>
          <p className="empty-desc">No videos found for &ldquo;{query}&rdquo;.</p>
        </div>
      )}

      {results.length > 0 && (
        <ul className="track-list" role="list">
          {results.map((track) => {
            const isCurrent = currentVideoId === track.videoId;
            return (
              <li key={track.videoId} className={`track-row ${isCurrent ? 'active' : ''}`}>
                <button
                  type="button"
                  className="track-main-btn"
                  onClick={() => onPlayTrack(track, results)}
                >
                  <img
                    src={track.thumbnail}
                    alt=""
                    className="track-thumb"
                    width={72}
                    height={54}
                    loading="lazy"
                  />
                  <div className="track-info">
                    <p className="track-title">{track.title}</p>
                    <span className="track-meta tabular">
                      {track.channel}
                      {track.publishedAt ? ` · ${formatPublishedAt(track.publishedAt)}` : ''}
                      {track.duration > 0 ? ` · ${formatDuration(track.duration)}` : ''}
                    </span>
                  </div>
                </button>
                <div className="track-actions">
                  <button
                    type="button"
                    className="icon-btn compact"
                    title="Play"
                    aria-label={`Play ${track.title}`}
                    onClick={() => onPlayTrack(track, results)}
                  >
                    <Play size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn compact"
                    title="Play next"
                    aria-label={`Play ${track.title} next`}
                    onClick={() => onPlayNext(track)}
                  >
                    <ListStart size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn compact"
                    title="Add to queue"
                    aria-label={`Add ${track.title} to queue`}
                    onClick={() => onAddToQueue(track)}
                  >
                    <ListEnd size={16} />
                  </button>
                  <a
                    className="icon-btn compact"
                    href={`https://www.youtube.com/watch?v=${encodeURIComponent(track.videoId)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open in YouTube"
                    aria-label={`Open ${track.title} in YouTube`}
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
