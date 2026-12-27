import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Headphones, History, Trash2 } from 'lucide-react';
import type {
  ChannelSubscription,
  FeedError,
  FeedItem,
  FeedSettings,
  SearchRecency,
  ThemePreference,
  Track,
} from './shared/types.ts';
import { parseYouTubeInput } from './shared/youtubeUrl.ts';
import {
  ClientApiError,
  fetchFeed,
  fetchPlaylist,
  resolveChannel,
  resolveVideoById,
  searchTracks,
} from './lib/api.ts';
import {
  loadChannelsMirror,
  loadFeedSettings,
  loadHeardIds,
  loadRecentlyPlayed,
  loadRecentSearches,
  loadThemePreference,
  saveChannelsMirror,
  saveFeedSettings,
  saveHeardIds,
  saveRecentlyPlayed,
  saveRecentSearches,
  saveThemePreference,
} from './state/storage.ts';
import { Header, type AppTab } from './components/Header.tsx';
import { FeedView } from './components/FeedView.tsx';
import { ChannelsView } from './components/ChannelsView.tsx';
import { TrackList } from './components/TrackList.tsx';
import { SettingsSheet } from './components/SettingsSheet.tsx';
import { ToastStack, type ToastMessage } from './components/ToastStack.tsx';

const FEED_REFRESH_MS = 5 * 60_000;

const SEARCH_RECENCY_OPTIONS: Array<{ value: SearchRecency; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This Week' },
  { value: 'month', label: 'This Month' },
];

function resolveEffectiveTheme(pref: ThemePreference): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

export function App() {
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => loadThemePreference());
  const [effectiveTheme, setEffectiveTheme] = useState<'light' | 'dark'>(() =>
    resolveEffectiveTheme(loadThemePreference()),
  );
  const [activeTab, setActiveTab] = useState<AppTab>('feed');
  const [settingsOpen, setSettingsOpen] = useState(false);

  // The subscription list lives only on this phone.
  const [channels, setChannels] = useState<ChannelSubscription[]>(() => loadChannelsMirror());
  const [isAddingChannel, setIsAddingChannel] = useState(false);
  const [feedItems, setFeedItems] = useState<FeedItem[]>([]);
  const [feedErrors, setFeedErrors] = useState<FeedError[]>([]);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [isRefreshingFeed, setIsRefreshingFeed] = useState(false);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [feedSettings, setFeedSettings] = useState<FeedSettings>(() => loadFeedSettings());
  const [heardIdList, setHeardIdList] = useState<string[]>(() => loadHeardIds());
  const heardIds = useMemo(() => new Set(heardIdList), [heardIdList]);

  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [searchRecency, setSearchRecency] = useState<SearchRecency>('all');
  const [results, setResults] = useState<Track[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());
  const [recentlyPlayed, setRecentlyPlayed] = useState<Track[]>(() => loadRecentlyPlayed());
  const activeQueryIsTextRef = useRef(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastCounterRef = useRef(0);
  const feedRequestRef = useRef(0);

  const unheardCount = useMemo(
    () => feedItems.filter((item) => !heardIds.has(item.videoId)).length,
    [feedItems, heardIds],
  );

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    toastCounterRef.current += 1;
    const id = `toast-${toastCounterRef.current}`;
    setToasts((prev) => [...prev.slice(-2), { ...toast, id }]);
    const duration = toast.actionLabel ? 6000 : toast.kind === 'error' ? 6500 : 3200;
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, duration);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const markHeard = useCallback((videoId: string) => {
    setHeardIdList((prev) => {
      if (prev.includes(videoId)) return prev;
      const next = [videoId, ...prev].slice(0, 500);
      saveHeardIds(next);
      return next;
    });
  }, []);

  const toggleHeard = useCallback((videoId: string) => {
    setHeardIdList((prev) => {
      const next = prev.includes(videoId)
        ? prev.filter((id) => id !== videoId)
        : [videoId, ...prev].slice(0, 500);
      saveHeardIds(next);
      return next;
    });
  }, []);

  const listen = (track: Track) => {
    markHeard(track.videoId);
    setRecentlyPlayed((prev) => {
      const next = [track, ...prev.filter((t) => t.videoId !== track.videoId)].slice(0, 40);
      saveRecentlyPlayed(next);
      return next;
    });
  };

  const loadFeed = useCallback(
    async (force = false) => {
      const requestId = ++feedRequestRef.current;
      if (channels.length === 0) {
        setFeedItems([]);
        setFeedErrors([]);
        return;
      }
      setIsRefreshingFeed(true);
      try {
        const feed = await fetchFeed(
          channels.map((c) => c.channelId),
          { maxAgeHours: feedSettings.maxAgeHours, excludeShorts: feedSettings.excludeShorts, force },
        );
        if (requestId !== feedRequestRef.current) return;
        const titles = new Map(channels.map((c) => [c.channelId, c.title]));
        setFeedItems(feed.items);
        setFeedErrors(feed.errors.map((e) => ({ ...e, title: titles.get(e.channelId) ?? e.title })));
        setLastRefreshedAt(feed.lastRefreshedAt);
      } catch (err) {
        if (force) {
          pushToast({
            kind: 'error',
            text: err instanceof ClientApiError ? err.message : 'Failed to refresh feed.',
          });
        }
      } finally {
        if (requestId === feedRequestRef.current) setIsRefreshingFeed(false);
      }
    },
    [channels, feedSettings, pushToast],
  );

  // Load on open and on change, then every 5 minutes while visible and on each return.
  useEffect(() => {
    void loadFeed();
    const tick = () => {
      if (document.visibilityState === 'visible') void loadFeed();
    };
    const timer = window.setInterval(tick, FEED_REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [loadFeed]);

  useEffect(() => saveFeedSettings(feedSettings), [feedSettings]);

  // Theme application
  useEffect(() => {
    const apply = () => {
      const next = resolveEffectiveTheme(themePreference);
      setEffectiveTheme(next);
      document.documentElement.setAttribute('data-theme', next);
    };
    apply();
    saveThemePreference(themePreference);

    if (themePreference !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener?.('change', apply);
    return () => mq.removeEventListener?.('change', apply);
  }, [themePreference]);

  const handleAddChannel = async (input: string): Promise<boolean> => {
    setIsAddingChannel(true);
    try {
      const channel = await resolveChannel(input);
      setChannels((prev) => {
        const next = [channel, ...prev.filter((c) => c.channelId !== channel.channelId)].slice(0, 100);
        saveChannelsMirror(next);
        return next;
      });
      pushToast({ kind: 'info', text: `Following ${channel.title}.` });
      return true;
    } catch (err) {
      pushToast({
        kind: 'error',
        text: err instanceof ClientApiError ? err.message : 'Could not follow channel.',
      });
      return false;
    } finally {
      setIsAddingChannel(false);
    }
  };

  const handleRemoveChannel = (channelId: string) => {
    setChannels((prev) => {
      const next = prev.filter((c) => c.channelId !== channelId);
      saveChannelsMirror(next);
      return next;
    });
    setFeedItems((prev) => prev.filter((item) => item.channelId !== channelId));
    if (selectedChannelId === channelId) setSelectedChannelId(null);
    pushToast({ kind: 'info', text: 'Channel unfollowed.' });
  };

  const recordRecentSearch = (term: string) => {
    const cleaned = term.trim();
    if (!cleaned) return;
    setRecentSearches((prev) => {
      const next = [cleaned, ...prev.filter((s) => s.toLowerCase() !== cleaned.toLowerCase())].slice(0, 12);
      saveRecentSearches(next);
      return next;
    });
  };

  const executeSearch = async (raw: string, recencyOverride?: SearchRecency) => {
    const trimmed = raw.trim();
    if (!trimmed) return;

    const effectiveRecency = recencyOverride ?? searchRecency;
    setActiveTab('search');
    const parsed = parseYouTubeInput(trimmed);

    if (parsed.kind === 'playlist') {
      activeQueryIsTextRef.current = false;
      setIsSearching(true);
      try {
        const pl = await fetchPlaylist(parsed.playlistId);
        setResults(pl.items);
        setActiveQuery(pl.title);
        setHasMore(false);
        setNextPageToken(null);
        pushToast({ kind: 'info', text: `Loaded ${pl.items.length} videos from playlist.` });
      } catch (err) {
        pushToast({
          kind: 'error',
          text: err instanceof ClientApiError ? err.message : 'Failed to load playlist.',
        });
      } finally {
        setIsSearching(false);
      }
      return;
    }

    if (parsed.kind === 'video') {
      activeQueryIsTextRef.current = false;
      setIsSearching(true);
      try {
        const track = await resolveVideoById(parsed.videoId);
        setResults([track]);
        setActiveQuery(track.title);
        setHasMore(false);
        setNextPageToken(null);
      } catch (err) {
        pushToast({
          kind: 'error',
          text: err instanceof ClientApiError ? err.message : 'Failed to resolve YouTube URL.',
        });
      } finally {
        setIsSearching(false);
      }
      return;
    }

    activeQueryIsTextRef.current = true;
    setIsSearching(true);
    setActiveQuery(trimmed);
    recordRecentSearch(trimmed);
    try {
      const resp = await searchTracks(trimmed, { limit: 15, recency: effectiveRecency });
      setResults(resp.items);
      setNextPageToken(resp.nextPageToken);
      setHasMore(resp.hasMore);
    } catch (err) {
      pushToast({
        kind: 'error',
        text: err instanceof ClientApiError ? err.message : 'Search failed. Check server connection.',
      });
    } finally {
      setIsSearching(false);
    }
  };

  const handleSelectRecency = (next: SearchRecency) => {
    setSearchRecency(next);
    if (activeQueryIsTextRef.current && activeQuery) {
      void executeSearch(activeQuery, next);
    }
  };

  const handleLoadMore = async () => {
    if (!activeQuery || !nextPageToken || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const resp = await searchTracks(activeQuery, {
        limit: 15,
        pageToken: nextPageToken,
        recency: searchRecency,
      });
      setResults((prev) => {
        const seen = new Set(prev.map((t) => t.videoId));
        return [...prev, ...resp.items.filter((t) => !seen.has(t.videoId))];
      });
      setNextPageToken(resp.nextPageToken);
      setHasMore(resp.hasMore);
    } catch (err) {
      pushToast({
        kind: 'error',
        text: err instanceof ClientApiError ? err.message : 'Failed to load more results.',
      });
    } finally {
      setIsLoadingMore(false);
    }
  };

  return (
    <div className="app-shell">
      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      <Header
        query={query}
        onQueryChange={setQuery}
        onSubmit={() => void executeSearch(query)}
        onClear={() => {
          setQuery('');
          setResults([]);
        }}
        isLoading={isSearching}
        effectiveTheme={effectiveTheme}
        themePreference={themePreference}
        onToggleTheme={() => setThemePreference(effectiveTheme === 'dark' ? 'light' : 'dark')}
        onOpenSettings={() => setSettingsOpen(true)}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        unheardCount={unheardCount}
        channelCount={channels.length}
      />

      <main className="app-main no-player">
        {activeTab === 'feed' && (
          <FeedView
            items={feedItems}
            channels={channels}
            selectedChannelId={selectedChannelId}
            onSelectChannel={setSelectedChannelId}
            heardIds={heardIds}
            isRefreshing={isRefreshingFeed}
            lastRefreshedAt={lastRefreshedAt}
            feedSettings={feedSettings}
            feedErrors={feedErrors}
            onRefresh={() => void loadFeed(true)}
            onToggleExcludeShorts={() =>
              setFeedSettings((prev) => ({ ...prev, excludeShorts: !prev.excludeShorts }))
            }
            onListen={(videoId) => {
              const item = feedItems.find((i) => i.videoId === videoId);
              if (item) listen(item);
            }}
            onToggleHeard={toggleHeard}
            onGoToChannels={() => setActiveTab('channels')}
          />
        )}

        {activeTab === 'channels' && (
          <ChannelsView
            channels={channels}
            isAdding={isAddingChannel}
            onAddChannel={handleAddChannel}
            onRemoveChannel={handleRemoveChannel}
            onOpenChannelInFeed={(id) => {
              setSelectedChannelId(id);
              setActiveTab('feed');
            }}
          />
        )}

        {activeTab === 'search' && (
          <>
            {recentSearches.length > 0 && !isSearching && (
              <section className="chips-section" aria-label="Recent searches">
                <div className="section-header">
                  <h2 className="section-label">Recent Searches</h2>
                  <button
                    type="button"
                    className="text-link-btn"
                    onClick={() => {
                      setRecentSearches([]);
                      saveRecentSearches([]);
                    }}
                  >
                    Clear
                  </button>
                </div>
                <div className="chips-row">
                  {recentSearches.map((term) => (
                    <button
                      key={term}
                      type="button"
                      className="chip"
                      onClick={() => {
                        setQuery(term);
                        void executeSearch(term);
                      }}
                    >
                      <Clock size={13} />
                      <span>{term}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <div className="h-chips-scroll" role="group" aria-label="Filter search results by upload date">
                {SEARCH_RECENCY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    id={`btn-search-recency-${opt.value}`}
                    type="button"
                    className={`chip compact-chip ${searchRecency === opt.value ? 'active' : ''}`}
                    aria-pressed={searchRecency === opt.value}
                    onClick={() => handleSelectRecency(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

            {isSearching && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} aria-label="Searching">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="skeleton-row">
                    <div className="skeleton-box skeleton-thumb" />
                    <div className="skeleton-lines">
                      <div className="skeleton-box skeleton-line" />
                      <div className="skeleton-box skeleton-line short" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!isSearching && results.length > 0 && (
              <>
                <div className="meta-bar">
                  <span>
                    {results.length} result{results.length === 1 ? '' : 's'}
                    {activeQuery ? ` for “${activeQuery}”` : ''}
                  </span>
                  {activeQueryIsTextRef.current && (
                    <span className="source-tag">Newest first</span>
                  )}
                </div>
                <TrackList
                  tracks={results}
                  onListen={listen}
                  hasMore={hasMore}
                  isLoadingMore={isLoadingMore}
                  onLoadMore={() => void handleLoadMore()}
                />
              </>
            )}

            {!isSearching &&
              results.length === 0 &&
              (recentlyPlayed.length > 0 ? (
                <>
                  <div className="section-header">
                    <h2 className="section-label">
                      <History size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
                      Recently Opened
                    </h2>
                    <button
                      type="button"
                      className="text-link-btn"
                      onClick={() => {
                        setRecentlyPlayed([]);
                        saveRecentlyPlayed([]);
                      }}
                    >
                      <Trash2 size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
                      Clear
                    </button>
                  </div>
                  <TrackList tracks={recentlyPlayed} onListen={listen} />
                </>
              ) : (
                <div className="empty-state">
                  <div className="empty-icon" aria-hidden="true">
                    <Headphones size={26} />
                  </div>
                  <h2 className="empty-title">Search YouTube</h2>
                  <p className="empty-desc">
                    Search, or paste a video or playlist link. Tapping a result opens it as audio in ytify.
                  </p>
                </div>
              ))}
          </>
        )}
      </main>

      {settingsOpen && (
        <SettingsSheet
          themePreference={themePreference}
          onThemeChange={setThemePreference}
          feedSettings={feedSettings}
          onFeedSettingsChange={setFeedSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
