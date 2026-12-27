import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Headphones, History, Trash2 } from 'lucide-react';
import type {
  ChannelSubscription,
  FeedError,
  FeedItem,
  FeedSettings,
  PlaylistResponse,
  QueueItem,
  RepeatMode,
  SearchRecency,
  SleepTimerState,
  SponsorBlockSettings,
  ThemePreference,
  Track,
} from './shared/types.ts';
import { parseYouTubeInput } from './shared/youtubeUrl.ts';
import {
  addChannel,
  ClientApiError,
  fetchChannels,
  fetchFeed,
  fetchPlaylist,
  refreshFeed,
  removeChannel,
  resolveVideoById,
  searchTracks,
  syncChannels,
} from './lib/api.ts';
import {
  loadChannelsMirror,
  loadCurrentIndex,
  loadFeedSettings,
  loadHeardIds,
  loadLastPosition,
  loadPlaybackRate,
  loadQueue,
  loadRecentlyPlayed,
  loadRecentSearches,
  loadRepeat,
  loadShuffle,
  loadSponsorBlockSettings,
  loadThemePreference,
  saveChannelsMirror,
  saveCurrentIndex,
  saveFeedSettings,
  saveHeardIds,
  saveLastPosition,
  savePlaybackRate,
  saveQueue,
  saveRecentlyPlayed,
  saveRecentSearches,
  saveRepeat,
  saveShuffle,
  saveSponsorBlockSettings,
  saveThemePreference,
} from './state/storage.ts';
import {
  buildShuffleOrder,
  computeSleepRemainingMs,
  createQueueItem,
  getNextIndex,
  getPrevIndex,
  insertNext,
  moveQueueItem,
  removeQueueItem,
} from './state/queueLogic.ts';
import { useAudioEngine, type ToastMessage } from './hooks/useAudioEngine.ts';
import { useInstallPrompt } from './hooks/useInstallPrompt.ts';
import { Header, type AppTab } from './components/Header.tsx';
import { InstallBanner } from './components/InstallBanner.tsx';
import { FeedView } from './components/FeedView.tsx';
import { ChannelsView } from './components/ChannelsView.tsx';
import { PlaylistBanner } from './components/PlaylistBanner.tsx';
import { TrackList } from './components/TrackList.tsx';
import { QueuePanel } from './components/QueuePanel.tsx';
import { MiniPlayer } from './components/MiniPlayer.tsx';
import { NowPlayingSheet } from './components/NowPlayingSheet.tsx';
import { SleepTimerSheet } from './components/SleepTimerSheet.tsx';
import { SettingsSheet } from './components/SettingsSheet.tsx';
import { ToastStack } from './components/ToastStack.tsx';

const SPEED_CYCLE = [0.75, 1, 1.25, 1.5, 1.75, 2];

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
  // Theme
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => loadThemePreference());
  const [effectiveTheme, setEffectiveTheme] = useState<'light' | 'dark'>(() =>
    resolveEffectiveTheme(loadThemePreference()),
  );

  // Navigation & Sheets — Feed is default tab
  const [activeTab, setActiveTab] = useState<AppTab>('feed');
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [sleepSheetOpen, setSleepSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Channels & Feed state (mirrored in localStorage for sleep/redeploy resilience)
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

  // Search state
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [searchRecency, setSearchRecency] = useState<SearchRecency>('all');
  const [results, setResults] = useState<Track[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [playlistPreview, setPlaylistPreview] = useState<PlaylistResponse | null>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());
  const activeQueryIsTextRef = useRef(false);

  // Queue & History state (persisted in localStorage)
  const [queue, setQueue] = useState<QueueItem[]>(() => loadQueue());
  const [currentIndex, setCurrentIndex] = useState<number>(() => {
    const q = loadQueue();
    const saved = loadCurrentIndex();
    return saved >= 0 && saved < q.length ? saved : q.length > 0 ? 0 : -1;
  });
  const [initialPosition] = useState<number>(() => loadLastPosition());
  const [recentlyPlayed, setRecentlyPlayed] = useState<Track[]>(() => loadRecentlyPlayed());
  const [playbackRate, setPlaybackRate] = useState<number>(() => loadPlaybackRate());
  const [shuffle, setShuffle] = useState<boolean>(() => loadShuffle());
  const [shuffleOrder, setShuffleOrder] = useState<number[]>([]);
  const [repeat, setRepeat] = useState<RepeatMode>(() => loadRepeat());
  const [sponsorBlock, setSponsorBlock] = useState<SponsorBlockSettings>(() => loadSponsorBlockSettings());

  // Sleep Timer (drift-free wall-clock)
  const [sleepTimer, setSleepTimer] = useState<SleepTimerState>({
    mode: 'off',
    endsAtMs: null,
    durationMinutes: null,
  });
  const [sleepRemainingMs, setSleepRemainingMs] = useState<number | null>(null);

  // Toasts
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastCounterRef = useRef(0);

  const installPrompt = useInstallPrompt();

  // Refs for synchronous ended/next/prev/wake callbacks
  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  const repeatRef = useRef(repeat);
  const shuffleRef = useRef(shuffle);
  const shuffleOrderRef = useRef(shuffleOrder);
  const channelsRef = useRef(channels);
  const feedSettingsRef = useRef(feedSettings);
  queueRef.current = queue;
  currentIndexRef.current = currentIndex;
  repeatRef.current = repeat;
  shuffleRef.current = shuffle;
  shuffleOrderRef.current = shuffleOrder;
  channelsRef.current = channels;
  feedSettingsRef.current = feedSettings;

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] ?? null : null;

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

  const recordRecentlyPlayed = useCallback((track: Track) => {
    setRecentlyPlayed((prev) => {
      const next = [track, ...prev.filter((t) => t.videoId !== track.videoId)].slice(0, 40);
      saveRecentlyPlayed(next);
      return next;
    });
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

  // Reconcile server channels with localStorage mirror + refresh feed
  const hydrateAndSyncChannels = useCallback(async (forceFeedRefresh = false) => {
    const fsSettings = feedSettingsRef.current;
    try {
      let serverChannels = await fetchChannels();
      const localMirror = loadChannelsMirror();
      if (serverChannels.length === 0 && localMirror.length > 0) {
        serverChannels = await syncChannels(localMirror, {
          maxAgeHours: fsSettings.maxAgeHours,
          excludeShorts: fsSettings.excludeShorts,
        });
      }
      setChannels(serverChannels);
      saveChannelsMirror(serverChannels);

      if (serverChannels.length > 0) {
        if (forceFeedRefresh) {
          setIsRefreshingFeed(true);
          try {
            const refreshed = await refreshFeed({
              maxAgeHours: fsSettings.maxAgeHours,
              excludeShorts: fsSettings.excludeShorts,
            });
            setFeedItems(refreshed.items);
            setLastRefreshedAt(refreshed.lastRefreshedAt);
            setFeedErrors(refreshed.errors);
          } finally {
            setIsRefreshingFeed(false);
          }
        } else {
          const feed = await fetchFeed({
            maxAgeHours: fsSettings.maxAgeHours,
            excludeShorts: fsSettings.excludeShorts,
          });
          setFeedItems(feed.items);
          setLastRefreshedAt(feed.lastRefreshedAt);
          setFeedErrors(feed.errors);
          if (feed.items.length === 0 && !feed.lastRefreshedAt) {
            setIsRefreshingFeed(true);
            try {
              const refreshed = await refreshFeed({
                maxAgeHours: fsSettings.maxAgeHours,
                excludeShorts: fsSettings.excludeShorts,
              });
              setFeedItems(refreshed.items);
              setLastRefreshedAt(refreshed.lastRefreshedAt);
              setFeedErrors(refreshed.errors);
            } finally {
              setIsRefreshingFeed(false);
            }
          }
        }
      } else {
        setFeedItems([]);
      }
    } catch {
      // Keep localStorage mirror intact if temporarily offline
    }
  }, []);

  const handleManualFeedRefresh = useCallback(async () => {
    if (isRefreshingFeed) return;
    setIsRefreshingFeed(true);
    try {
      const feed = await refreshFeed({
        maxAgeHours: feedSettingsRef.current.maxAgeHours,
        excludeShorts: feedSettingsRef.current.excludeShorts,
      });
      setFeedItems(feed.items);
      setLastRefreshedAt(feed.lastRefreshedAt);
      setFeedErrors(feed.errors);
    } catch (err) {
      pushToast({
        kind: 'error',
        text: err instanceof ClientApiError ? err.message : 'Failed to refresh feed.',
      });
    } finally {
      setIsRefreshingFeed(false);
    }
  }, [isRefreshingFeed, pushToast]);

  // Startup hydrate + visibilitychange wake sync/refresh
  useEffect(() => {
    void hydrateAndSyncChannels(false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void hydrateAndSyncChannels(true);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [hydrateAndSyncChannels]);

  // Re-fetch feed when rolling window or excludeShorts changes
  const firstFeedSettingRef = useRef(true);
  useEffect(() => {
    saveFeedSettings(feedSettings);
    if (firstFeedSettingRef.current) {
      firstFeedSettingRef.current = false;
      return;
    }
    if (channelsRef.current.length === 0) return;
    void refreshFeed({
      maxAgeHours: feedSettings.maxAgeHours,
      excludeShorts: feedSettings.excludeShorts,
    })
      .then((feed) => {
        setFeedItems(feed.items);
        setLastRefreshedAt(feed.lastRefreshedAt);
        setFeedErrors(feed.errors);
      })
      .catch(() => {});
  }, [feedSettings]);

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

  // Persist queue/settings
  useEffect(() => saveQueue(queue), [queue]);
  useEffect(() => saveCurrentIndex(currentIndex), [currentIndex]);
  useEffect(() => savePlaybackRate(playbackRate), [playbackRate]);
  useEffect(() => saveShuffle(shuffle), [shuffle]);
  useEffect(() => saveRepeat(repeat), [repeat]);
  useEffect(() => saveSponsorBlockSettings(sponsorBlock), [sponsorBlock]);

  useEffect(() => {
    if (shuffle && queue.length > 0 && shuffleOrder.length !== queue.length) {
      setShuffleOrder(buildShuffleOrder(queue.length, currentIndex));
    }
  }, [shuffle, queue.length, currentIndex, shuffleOrder.length]);

  const advanceNext = useCallback(
    (fromEnded: boolean): QueueItem | null => {
      const q = queueRef.current;
      const nextIdx = getNextIndex({
        length: q.length,
        currentIndex: currentIndexRef.current,
        repeat: repeatRef.current,
        shuffle: shuffleRef.current,
        shuffleOrder: shuffleOrderRef.current,
        fromEnded,
      });
      if (nextIdx === null) return null;
      const nextTrack = q[nextIdx] ?? null;
      if (!nextTrack) return null;
      currentIndexRef.current = nextIdx;
      setCurrentIndex(nextIdx);
      recordRecentlyPlayed(nextTrack);
      return nextTrack;
    },
    [recordRecentlyPlayed],
  );

  const advancePrev = useCallback((): QueueItem | null => {
    const q = queueRef.current;
    const prevIdx = getPrevIndex({
      length: q.length,
      currentIndex: currentIndexRef.current,
      repeat: repeatRef.current,
      shuffle: shuffleRef.current,
      shuffleOrder: shuffleOrderRef.current,
    });
    if (prevIdx === null) return null;
    const prevTrack = q[prevIdx] ?? null;
    if (!prevTrack) return null;
    currentIndexRef.current = prevIdx;
    setCurrentIndex(prevIdx);
    recordRecentlyPlayed(prevTrack);
    return prevTrack;
  }, [recordRecentlyPlayed]);

  const consumeSleepEndOfTrack = useCallback(() => {
    setSleepTimer({ mode: 'off', endsAtMs: null, durationMinutes: null });
    setSleepRemainingMs(null);
  }, []);

  const audio = useAudioEngine({
    currentTrack,
    currentIndex,
    queueLength: queue.length,
    repeat,
    playbackRate,
    sponsorBlock,
    sleepEndOfTrack: sleepTimer.mode === 'end-of-track',
    onConsumeSleepEndOfTrack: consumeSleepEndOfTrack,
    onAdvanceNext: advanceNext,
    onAdvancePrev: advancePrev,
    onSavePosition: saveLastPosition,
    onMarkHeard: markHeard,
    onPushToast: pushToast,
    initialPosition,
  });

  // Drift-free wall-clock sleep timer ticker + visibilitychange check for iOS
  useEffect(() => {
    if (sleepTimer.mode !== 'countdown' || sleepTimer.endsAtMs === null) {
      setSleepRemainingMs(null);
      return;
    }

    const check = () => {
      const rem = computeSleepRemainingMs(sleepTimer, Date.now());
      setSleepRemainingMs(rem);
      if (rem !== null && rem <= 0) {
        setSleepTimer({ mode: 'off', endsAtMs: null, durationMinutes: null });
        setSleepRemainingMs(null);
        audio.stopForSleepTimer();
      }
    };

    check();
    const interval = window.setInterval(check, 1000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
    };
  }, [sleepTimer, audio.stopForSleepTimer]);

  const handleAddChannel = async (input: string): Promise<boolean> => {
    setIsAddingChannel(true);
    try {
      const res = await addChannel(input);
      setChannels(res.channels);
      saveChannelsMirror(res.channels);
      pushToast({ kind: 'info', text: `Following ${res.channel.title}.` });
      void refreshFeed({
        maxAgeHours: feedSettingsRef.current.maxAgeHours,
        excludeShorts: feedSettingsRef.current.excludeShorts,
      })
        .then((feed) => {
          setFeedItems(feed.items);
          setLastRefreshedAt(feed.lastRefreshedAt);
          setFeedErrors(feed.errors);
        })
        .catch(() => {});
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

  const handleRemoveChannel = async (channelId: string) => {
    try {
      const next = await removeChannel(channelId);
      setChannels(next);
      saveChannelsMirror(next);
      setFeedItems((prev) => prev.filter((item) => item.channelId !== channelId));
      if (selectedChannelId === channelId) setSelectedChannelId(null);
      pushToast({ kind: 'info', text: 'Channel unfollowed.' });
    } catch (err) {
      pushToast({
        kind: 'error',
        text: err instanceof ClientApiError ? err.message : 'Failed to unfollow channel.',
      });
    }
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
      setPlaylistPreview(null);
      try {
        const pl = await fetchPlaylist(parsed.playlistId);
        setPlaylistPreview(pl);
        setResults(pl.items);
        setActiveQuery(pl.title);
        setHasMore(false);
        setNextPageToken(null);
        pushToast({ kind: 'info', text: `Loaded ${pl.items.length} tracks from playlist.` });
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
        setPlaylistPreview(null);
        setResults([track]);
        setActiveQuery(track.title);
        setHasMore(false);
        setNextPageToken(null);
        playTrackNow(track);
        if (parsed.playlistId) {
          fetchPlaylist(parsed.playlistId)
            .then((pl) => setPlaylistPreview(pl))
            .catch(() => {});
        }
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
    setPlaylistPreview(null);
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

  const playTrackNow = (track: Track) => {
    const existingIdx = queueRef.current.findIndex((item) => item.videoId === track.videoId);
    if (existingIdx >= 0) {
      setCurrentIndex(existingIdx);
      recordRecentlyPlayed(track);
      audio.playCurrent();
      return;
    }
    const newItem = createQueueItem(track);
    const nextQueue = [...queueRef.current];
    const insertAt = currentIndexRef.current >= 0 ? currentIndexRef.current + 1 : 0;
    nextQueue.splice(insertAt, 0, newItem);
    setQueue(nextQueue);
    setCurrentIndex(insertAt);
    recordRecentlyPlayed(track);
  };

  const handlePlayAllUnheard = (unheard: FeedItem[]) => {
    if (unheard.length === 0) return;
    const nextQueue = unheard.map(createQueueItem);
    setQueue(nextQueue);
    setCurrentIndex(0);
    setShuffleOrder(shuffle ? buildShuffleOrder(nextQueue.length, 0) : []);
    recordRecentlyPlayed(unheard[0]!);
    pushToast({ kind: 'info', text: `Playing ${nextQueue.length} unheard item${nextQueue.length === 1 ? '' : 's'}.` });
  };

  const handlePlayNext = (track: Track) => {
    const updated = insertNext(queue, currentIndex, track);
    setQueue(updated.queue);
    setCurrentIndex(updated.currentIndex);
    pushToast({ kind: 'info', text: `Playing next: ${track.title}` });
  };

  const handleAddToQueue = (track: Track) => {
    const item = createQueueItem(track);
    setQueue((prev) => {
      const next = [...prev, item];
      if (currentIndex < 0) setCurrentIndex(0);
      return next;
    });
    pushToast({ kind: 'info', text: `Queued: ${track.title}` });
  };

  const handlePlayPlaylistAll = () => {
    if (!playlistPreview || playlistPreview.items.length === 0) return;
    const nextQueue = playlistPreview.items.map(createQueueItem);
    setQueue(nextQueue);
    setCurrentIndex(0);
    setShuffleOrder(shuffle ? buildShuffleOrder(nextQueue.length, 0) : []);
    recordRecentlyPlayed(playlistPreview.items[0]!);
    pushToast({ kind: 'info', text: `Playing ${nextQueue.length} tracks from playlist.` });
  };

  const handleQueuePlaylistAll = () => {
    if (!playlistPreview || playlistPreview.items.length === 0) return;
    const items = playlistPreview.items.map(createQueueItem);
    setQueue((prev) => {
      const next = [...prev, ...items];
      if (currentIndex < 0) setCurrentIndex(0);
      return next;
    });
    pushToast({ kind: 'info', text: `Added ${items.length} tracks to queue.` });
  };

  const handleMoveQueue = (from: number, to: number) => {
    const updated = moveQueueItem(queue, currentIndex, from, to);
    setQueue(updated.queue);
    setCurrentIndex(updated.currentIndex);
  };

  const handleRemoveQueue = (idx: number) => {
    const updated = removeQueueItem(queue, currentIndex, idx);
    setQueue(updated.queue);
    setCurrentIndex(updated.currentIndex);
  };

  const handleClearQueue = () => {
    setQueue([]);
    setCurrentIndex(-1);
    setShuffleOrder([]);
    setNowPlayingOpen(false);
  };

  const handleToggleShuffle = () => {
    setShuffle((prev) => {
      const next = !prev;
      if (next) {
        setShuffleOrder(buildShuffleOrder(queue.length, currentIndex));
      } else {
        setShuffleOrder([]);
      }
      return next;
    });
  };

  const handleCycleRepeat = () => {
    setRepeat((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  };

  const handleCycleSpeed = () => {
    const idx = SPEED_CYCLE.indexOf(playbackRate);
    const next = SPEED_CYCLE[(idx + 1) % SPEED_CYCLE.length] ?? 1;
    setPlaybackRate(next);
  };

  return (
    <div className="app-shell">
      {/* Single persistent native HTML5 <audio> element */}
      <audio
        ref={audio.audioRef}
        id="sonora-audio-engine"
        playsInline
        preload="auto"
        aria-hidden="true"
        style={{ display: 'none' }}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      <Header
        query={query}
        onQueryChange={setQuery}
        onSubmit={() => void executeSearch(query)}
        onClear={() => {
          setQuery('');
          setPlaylistPreview(null);
        }}
        isLoading={isSearching}
        effectiveTheme={effectiveTheme}
        themePreference={themePreference}
        onToggleTheme={() =>
          setThemePreference(effectiveTheme === 'dark' ? 'light' : 'dark')
        }
        onOpenSettings={() => setSettingsOpen(true)}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        queueCount={queue.length}
        unheardCount={unheardCount}
        channelCount={channels.length}
        sponsorBlockEnabled={sponsorBlock.enabled}
      />

      <main className={`app-main ${currentTrack ? '' : 'no-player'}`}>
        {installPrompt.showBanner && <InstallBanner onDismiss={installPrompt.dismiss} />}

        {activeTab === 'feed' && (
          <FeedView
            items={feedItems}
            channels={channels}
            selectedChannelId={selectedChannelId}
            onSelectChannel={setSelectedChannelId}
            heardIds={heardIds}
            currentVideoId={currentTrack?.videoId ?? null}
            isPlaying={audio.isPlaying}
            isRefreshing={isRefreshingFeed}
            lastRefreshedAt={lastRefreshedAt}
            feedSettings={feedSettings}
            feedErrors={feedErrors}
            onRefresh={() => void handleManualFeedRefresh()}
            onToggleExcludeShorts={() =>
              setFeedSettings((prev) => ({ ...prev, excludeShorts: !prev.excludeShorts }))
            }
            onPlayAllUnheard={handlePlayAllUnheard}
            onPlay={playTrackNow}
            onPlayNext={handlePlayNext}
            onAddToQueue={handleAddToQueue}
            onToggleHeard={toggleHeard}
            onGoToChannels={() => setActiveTab('channels')}
          />
        )}

        {activeTab === 'channels' && (
          <ChannelsView
            channels={channels}
            isAdding={isAddingChannel}
            onAddChannel={handleAddChannel}
            onRemoveChannel={(id) => void handleRemoveChannel(id)}
            onOpenChannelInFeed={(id) => {
              setSelectedChannelId(id);
              setActiveTab('feed');
            }}
          />
        )}

        {activeTab === 'search' && (
          <>
            {playlistPreview && (
              <PlaylistBanner
                playlist={playlistPreview}
                onPlayAll={handlePlayPlaylistAll}
                onQueueAll={handleQueuePlaylistAll}
                onDismiss={() => setPlaylistPreview(null)}
              />
            )}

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

            {!playlistPreview && (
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
            )}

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
                  currentVideoId={currentTrack?.videoId ?? null}
                  isPlaying={audio.isPlaying}
                  onPlay={playTrackNow}
                  onPlayNext={handlePlayNext}
                  onAddToQueue={handleAddToQueue}
                  hasMore={hasMore}
                  isLoadingMore={isLoadingMore}
                  onLoadMore={() => void handleLoadMore()}
                />
              </>
            )}

            {!isSearching && results.length === 0 && (
              <>
                {recentlyPlayed.length > 0 ? (
                  <>
                    <div className="section-header">
                      <h2 className="section-label">
                        <History size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
                        Recently Played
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
                    <TrackList
                      tracks={recentlyPlayed}
                      currentVideoId={currentTrack?.videoId ?? null}
                      isPlaying={audio.isPlaying}
                      onPlay={playTrackNow}
                      onPlayNext={handlePlayNext}
                      onAddToQueue={handleAddToQueue}
                    />
                  </>
                ) : (
                  <div className="empty-state">
                    <div className="empty-icon" aria-hidden="true">
                      <Headphones size={26} />
                    </div>
                    <h2 className="empty-title">Search any YouTube audio</h2>
                    <p className="empty-desc">
                      Search podcasts, mixes, or paste any YouTube video or playlist link to stream M4A audio
                      with lock-screen controls and SponsorBlock skipping.
                    </p>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {activeTab === 'queue' && (
          <QueuePanel
            queue={queue}
            currentIndex={currentIndex}
            onSelect={(idx) => {
              setCurrentIndex(idx);
              const item = queue[idx];
              if (item) recordRecentlyPlayed(item);
            }}
            onMove={handleMoveQueue}
            onRemove={handleRemoveQueue}
            onClear={handleClearQueue}
          />
        )}
      </main>

      {currentTrack && !nowPlayingOpen && (
        <MiniPlayer
          track={currentTrack}
          isPlaying={audio.isPlaying}
          isBuffering={audio.isBuffering}
          currentTime={audio.currentTime}
          duration={audio.duration || currentTrack.duration}
          onTogglePlay={audio.playPause}
          onNext={() => {
            const next = advanceNext(false);
            if (!next) pushToast({ kind: 'info', text: 'End of queue reached.' });
          }}
          onExpand={() => setNowPlayingOpen(true)}
        />
      )}

      {currentTrack && nowPlayingOpen && (
        <NowPlayingSheet
          track={currentTrack}
          queue={queue}
          currentIndex={currentIndex}
          isPlaying={audio.isPlaying}
          isBuffering={audio.isBuffering}
          currentTime={audio.currentTime}
          duration={audio.duration}
          bufferedEnd={audio.bufferedEnd}
          playbackRate={playbackRate}
          shuffle={shuffle}
          repeat={repeat}
          sleepTimer={sleepTimer}
          sleepRemainingMs={sleepRemainingMs}
          streamError={audio.streamError}
          streamModeLabel={audio.streamModeLabel}
          segments={audio.segments}
          strictApplied={audio.strictApplied}
          sponsorBlockEnabled={sponsorBlock.enabled}
          onClose={() => setNowPlayingOpen(false)}
          onTogglePlay={audio.playPause}
          onPrev={() => {
            if (audio.currentTime > 4) {
              audio.seekTo(0, true);
            } else {
              advancePrev();
            }
          }}
          onNext={() => {
            const next = advanceNext(false);
            if (!next) pushToast({ kind: 'info', text: 'End of queue reached.' });
          }}
          onSeek={(sec) => audio.seekTo(sec, true)}
          onSkipBy={(delta) => audio.skipBy(delta)}
          onToggleShuffle={handleToggleShuffle}
          onCycleRepeat={handleCycleRepeat}
          onCycleSpeed={handleCycleSpeed}
          onOpenSleepTimer={() => setSleepSheetOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onRetry={audio.retryCurrent}
          onSelectQueueIndex={(idx) => {
            setCurrentIndex(idx);
            const item = queue[idx];
            if (item) recordRecentlyPlayed(item);
          }}
          onMoveQueueItem={handleMoveQueue}
          onRemoveQueueItem={handleRemoveQueue}
          onClearQueue={handleClearQueue}
        />
      )}

      {sleepSheetOpen && (
        <SleepTimerSheet
          timer={sleepTimer}
          remainingMs={sleepRemainingMs}
          onStartCountdown={(mins) => {
            setSleepTimer({
              mode: 'countdown',
              durationMinutes: mins,
              endsAtMs: Date.now() + mins * 60_000,
            });
            pushToast({ kind: 'info', text: `Sleep timer set for ${mins} minutes.` });
          }}
          onEndOfTrack={() => {
            setSleepTimer({ mode: 'end-of-track', durationMinutes: null, endsAtMs: null });
            pushToast({ kind: 'info', text: 'Playback will stop after this track.' });
          }}
          onCancel={consumeSleepEndOfTrack}
          onClose={() => setSleepSheetOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsSheet
          themePreference={themePreference}
          onThemeChange={setThemePreference}
          playbackRate={playbackRate}
          onSpeedChange={setPlaybackRate}
          feedSettings={feedSettings}
          onFeedSettingsChange={setFeedSettings}
          sponsorBlock={sponsorBlock}
          onSponsorBlockChange={setSponsorBlock}
          onNotify={(kind, text) => pushToast({ kind, text })}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
