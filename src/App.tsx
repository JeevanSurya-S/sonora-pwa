import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, Headphones, History, Radio, Trash2 } from 'lucide-react';
import type {
  PlaylistResponse,
  QueueItem,
  RepeatMode,
  SleepTimerState,
  SponsorBlockSettings,
  ThemePreference,
  Track,
} from './shared/types.ts';
import { parseYouTubeInput } from './shared/youtubeUrl.ts';
import { ClientApiError, fetchPlaylist, resolveVideoById, searchTracks } from './lib/api.ts';
import {
  loadCurrentIndex,
  loadLastPosition,
  loadPlaybackRate,
  loadQueue,
  loadRecentlyPlayed,
  loadRecentSearches,
  loadRepeat,
  loadShuffle,
  loadSponsorBlockSettings,
  loadThemePreference,
  saveCurrentIndex,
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
import { Header } from './components/Header.tsx';
import { InstallBanner } from './components/InstallBanner.tsx';
import { PlaylistBanner } from './components/PlaylistBanner.tsx';
import { TrackList } from './components/TrackList.tsx';
import { QueuePanel } from './components/QueuePanel.tsx';
import { MiniPlayer } from './components/MiniPlayer.tsx';
import { NowPlayingSheet } from './components/NowPlayingSheet.tsx';
import { SleepTimerSheet } from './components/SleepTimerSheet.tsx';
import { SettingsSheet } from './components/SettingsSheet.tsx';
import { ToastStack } from './components/ToastStack.tsx';

const SPEED_CYCLE = [0.75, 1, 1.25, 1.5, 1.75, 2];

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

  // Navigation & Sheets
  const [activeTab, setActiveTab] = useState<'search' | 'history' | 'queue'>('search');
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [sleepSheetOpen, setSleepSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Search state
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [searchSource, setSearchSource] = useState<'youtube-api' | 'yt-dlp' | null>(null);
  const [searchFallback, setSearchFallback] = useState(false);
  const [results, setResults] = useState<Track[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [playlistPreview, setPlaylistPreview] = useState<PlaylistResponse | null>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());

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

  // Keep refs for synchronous ended/next/prev callbacks inside useAudioEngine
  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  const repeatRef = useRef(repeat);
  const shuffleRef = useRef(shuffle);
  const shuffleOrderRef = useRef(shuffleOrder);
  queueRef.current = queue;
  currentIndexRef.current = currentIndex;
  repeatRef.current = repeat;
  shuffleRef.current = shuffle;
  shuffleOrderRef.current = shuffleOrder;

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] ?? null : null;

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

  // Rebuild shuffle order when queue length changes and shuffle is enabled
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

  const recordRecentSearch = (term: string) => {
    const cleaned = term.trim();
    if (!cleaned) return;
    setRecentSearches((prev) => {
      const next = [cleaned, ...prev.filter((s) => s.toLowerCase() !== cleaned.toLowerCase())].slice(0, 12);
      saveRecentSearches(next);
      return next;
    });
  };

  const executeSearch = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;

    setActiveTab('search');
    const parsed = parseYouTubeInput(trimmed);

    if (parsed.kind === 'playlist') {
      setIsSearching(true);
      setPlaylistPreview(null);
      try {
        const pl = await fetchPlaylist(parsed.playlistId);
        setPlaylistPreview(pl);
        setResults(pl.items);
        setActiveQuery(pl.title);
        setHasMore(false);
        setNextPageToken(null);
        setSearchSource('yt-dlp');
        setSearchFallback(false);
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
      setIsSearching(true);
      try {
        const track = await resolveVideoById(parsed.videoId);
        setPlaylistPreview(null);
        setResults([track]);
        setActiveQuery(track.title);
        setHasMore(false);
        setNextPageToken(null);
        setSearchSource(null);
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

    setIsSearching(true);
    setPlaylistPreview(null);
    setActiveQuery(trimmed);
    recordRecentSearch(trimmed);
    try {
      const resp = await searchTracks(trimmed, { limit: 15 });
      setResults(resp.items);
      setNextPageToken(resp.nextPageToken);
      setHasMore(resp.hasMore);
      setSearchSource(resp.source);
      setSearchFallback(resp.fallbackUsed);
    } catch (err) {
      pushToast({
        kind: 'error',
        text: err instanceof ClientApiError ? err.message : 'Search failed. Check server connection.',
      });
    } finally {
      setIsSearching(false);
    }
  };

  const handleLoadMore = async () => {
    if (!activeQuery || !nextPageToken || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const resp = await searchTracks(activeQuery, { limit: 15, pageToken: nextPageToken });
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
      {/* Single persistent native HTML5 <audio> element — NEVER unmounted, NO <video>, NO AudioContext */}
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
        historyCount={recentlyPlayed.length}
        sponsorBlockEnabled={sponsorBlock.enabled}
      />

      <main className={`app-main ${currentTrack ? '' : 'no-player'}`}>
        {installPrompt.showBanner && <InstallBanner onDismiss={installPrompt.dismiss} />}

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
                  {searchSource && (
                    <span className="source-tag">
                      <Radio size={11} />
                      {searchSource === 'youtube-api'
                        ? 'YouTube API'
                        : searchFallback
                          ? 'yt-dlp fallback'
                          : 'yt-dlp'}
                    </span>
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
              <div className="empty-state">
                <div className="empty-icon" aria-hidden="true">
                  <Headphones size={26} />
                </div>
                <h2 className="empty-title">Listen with your screen locked</h2>
                <p className="empty-desc">
                  Search podcasts, mixes, lectures, or paste any YouTube video or playlist link to stream
                  audio-only M4A with iOS lock-screen controls and SponsorBlock skipping.
                </p>
              </div>
            )}
          </>
        )}

        {activeTab === 'history' && (
          <>
            {recentlyPlayed.length > 0 ? (
              <>
                <div className="section-header">
                  <h2 className="section-label">Recently Played</h2>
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
                  <History size={26} />
                </div>
                <h2 className="empty-title">No playback history yet</h2>
                <p className="empty-desc">
                  Tracks you play are saved locally on this device so you can jump back in anytime.
                </p>
              </div>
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
          sponsorBlock={sponsorBlock}
          onSponsorBlockChange={setSponsorBlock}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
