import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChannelSubscription,
  CustomInstancesConfig,
  FeedError,
  FeedItem,
  FeedSettings,
  HealthResponse,
  PlayerSettings,
  QueueItem,
  SleepTimerState,
  SponsorBlockSettings,
  ThemePreference,
  Track,
} from './shared/types.ts';
import { ClientApiError, fetchFeed, fetchHealth, resolveChannel } from './lib/api.ts';
import {
  loadChannelsMirror,
  loadCurrentIndex,
  loadCustomInstances,
  loadFeedSettings,
  loadHeardIds,
  loadPlaybackRate,
  loadPlayerSettings,
  loadQueue,
  loadRecentSearches,
  loadSponsorBlockSettings,
  loadThemePreference,
  loadVideoPositions,
  saveChannelsMirror,
  saveCurrentIndex,
  saveCustomInstances,
  saveFeedSettings,
  saveHeardIds,
  savePlaybackRate,
  savePlayerSettings,
  saveQueue,
  saveRecentSearches,
  saveSponsorBlockSettings,
  saveThemePreference,
  saveVideoPosition,
} from './state/storage.ts';
import {
  computeSleepRemainingMs,
  createQueueItem,
  insertNext,
  moveQueueItem,
  removeQueueItem,
} from './state/queueLogic.ts';
import { useAudioEngine } from './hooks/useAudioEngine.ts';
import { Header, type AppTab } from './components/Header.tsx';
import { FeedView } from './components/FeedView.tsx';
import { SearchView } from './components/SearchView.tsx';
import { ChannelsView } from './components/ChannelsView.tsx';
import { MiniPlayer } from './components/MiniPlayer.tsx';
import { NowPlayingSheet } from './components/NowPlayingSheet.tsx';
import { SleepTimerSheet } from './components/SleepTimerSheet.tsx';
import { SettingsSheet } from './components/SettingsSheet.tsx';
import { ToastStack, type ToastMessage } from './components/ToastStack.tsx';

const FEED_REFRESH_MS = 5 * 60_000;
const SPEED_CYCLE = [0.75, 1, 1.25, 1.5, 1.75, 2];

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
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [sleepSheetOpen, setSleepSheetOpen] = useState(false);

  const [healthInfo, setHealthInfo] = useState<HealthResponse | null>(null);

  // Channels & feed (stored only in localStorage)
  const [channels, setChannels] = useState<ChannelSubscription[]>(() => loadChannelsMirror());
  const [isAddingChannel, setIsAddingChannel] = useState(false);
  const [feedItems, setFeedItems] = useState<FeedItem[]>([]);
  const [feedErrors, setFeedErrors] = useState<FeedError[]>([]);
  const [feedSettings, setFeedSettings] = useState<FeedSettings>(() => loadFeedSettings());
  const [heardList, setHeardList] = useState<string[]>(() => loadHeardIds());
  const heardIds = useMemo(() => new Set(heardList), [heardList]);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [isRefreshingFeed, setIsRefreshingFeed] = useState(false);

  // Search history
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());

  // Settings
  const [playerSettings, setPlayerSettings] = useState<PlayerSettings>(() => loadPlayerSettings());
  const [sponsorBlockSettings, setSponsorBlockSettings] = useState<SponsorBlockSettings>(() =>
    loadSponsorBlockSettings(),
  );
  const [customInstances, setCustomInstances] = useState<CustomInstancesConfig>(() =>
    loadCustomInstances(),
  );
  const [playbackRate, setPlaybackRate] = useState<number>(() => loadPlaybackRate());

  // Queue & resume positions
  const [savedPositions, setSavedPositions] = useState<Record<string, number>>(() =>
    loadVideoPositions(),
  );
  const savedPositionsRef = useRef(savedPositions);
  savedPositionsRef.current = savedPositions;

  const [queue, setQueue] = useState<QueueItem[]>(() => loadQueue());
  const [currentIndex, setCurrentIndex] = useState<number>(() => {
    const q = loadQueue();
    const saved = loadCurrentIndex();
    return saved >= 0 && saved < q.length ? saved : q.length > 0 ? 0 : -1;
  });
  const [initialPosition] = useState<number>(() => {
    const q = loadQueue();
    const idx = loadCurrentIndex();
    const t = idx >= 0 && idx < q.length ? q[idx] : q[0];
    if (!t) return 0;
    return loadVideoPositions()[t.videoId] ?? 0;
  });

  const [sleepTimer, setSleepTimer] = useState<SleepTimerState>({
    mode: 'off',
    endsAtMs: null,
    durationMinutes: null,
  });
  const [sleepRemainingMs, setSleepRemainingMs] = useState<number | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeqRef = useRef(0);

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    toastSeqRef.current += 1;
    const id = `toast-${toastSeqRef.current}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, toast.actionLabel ? 6000 : 4000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Theme sync
  useEffect(() => {
    const eff = resolveEffectiveTheme(themePreference);
    setEffectiveTheme(eff);
    document.documentElement.dataset.theme = eff;
    saveThemePreference(themePreference);
  }, [themePreference]);

  // Persist localStorage state
  useEffect(() => saveChannelsMirror(channels), [channels]);
  useEffect(() => saveFeedSettings(feedSettings), [feedSettings]);
  useEffect(() => saveHeardIds(heardList), [heardList]);
  useEffect(() => saveRecentSearches(recentSearches), [recentSearches]);
  useEffect(() => savePlayerSettings(playerSettings), [playerSettings]);
  useEffect(() => saveSponsorBlockSettings(sponsorBlockSettings), [sponsorBlockSettings]);
  useEffect(() => saveCustomInstances(customInstances), [customInstances]);
  useEffect(() => savePlaybackRate(playbackRate), [playbackRate]);
  useEffect(() => saveQueue(queue), [queue]);
  useEffect(() => saveCurrentIndex(currentIndex), [currentIndex]);

  // Load server health / relay availability
  useEffect(() => {
    fetchHealth()
      .then((h) => setHealthInfo(h))
      .catch(() => {});
  }, [settingsOpen]);

  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  queueRef.current = queue;
  currentIndexRef.current = currentIndex;

  const currentTrack = currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex]! : null;
  const nextTrack =
    currentIndex >= 0 && currentIndex + 1 < queue.length ? queue[currentIndex + 1]! : null;

  const handleSavePosition = useCallback((videoId: string, seconds: number) => {
    saveVideoPosition(videoId, seconds);
    setSavedPositions((prev) => {
      if (seconds <= 1) {
        if (!(videoId in prev)) return prev;
        const next = { ...prev };
        delete next[videoId];
        return next;
      }
      const rounded = Math.floor(seconds);
      if (prev[videoId] === rounded) return prev;
      return { ...prev, [videoId]: rounded };
    });
  }, []);

  const handleMarkHeard = useCallback((videoId: string) => {
    setHeardList((prev) => (prev.includes(videoId) ? prev : [videoId, ...prev].slice(0, 500)));
  }, []);

  const handleToggleHeard = useCallback((videoId: string) => {
    setHeardList((prev) =>
      prev.includes(videoId) ? prev.filter((id) => id !== videoId) : [videoId, ...prev].slice(0, 500),
    );
  }, []);

  const handleAdvanceNext = useCallback((): QueueItem | null => {
    const q = queueRef.current;
    const idx = currentIndexRef.current;
    if (q.length === 0 || idx + 1 >= q.length) return null;
    const nextIdx = idx + 1;
    currentIndexRef.current = nextIdx;
    setCurrentIndex(nextIdx);
    return q[nextIdx] ?? null;
  }, []);

  const handleAdvancePrev = useCallback((): QueueItem | null => {
    const q = queueRef.current;
    const idx = currentIndexRef.current;
    if (q.length === 0) return null;
    const prevIdx = idx > 0 ? idx - 1 : 0;
    currentIndexRef.current = prevIdx;
    setCurrentIndex(prevIdx);
    return q[prevIdx] ?? null;
  }, []);

  const audio = useAudioEngine({
    currentTrack,
    nextTrack,
    playbackRate,
    lockScreenMode: playerSettings.lockScreenMode,
    playerSettings,
    sabrServerEnabled: Boolean(healthInfo?.sabrEnabled),
    sponsorBlockSettings,
    sleepEndOfTrack: sleepTimer.mode === 'end-of-track',
    onConsumeSleepEndOfTrack: () =>
      setSleepTimer({ mode: 'off', endsAtMs: null, durationMinutes: null }),
    onAdvanceNext: handleAdvanceNext,
    onAdvancePrev: handleAdvancePrev,
    onSavePosition: handleSavePosition,
    onMarkHeard: handleMarkHeard,
    onPushToast: pushToast,
    getSavedPosition: (videoId) => savedPositionsRef.current[videoId] ?? 0,
    initialPosition,
  });

  // Sleep timer countdown
  useEffect(() => {
    if (sleepTimer.mode !== 'countdown' || sleepTimer.endsAtMs === null) {
      setSleepRemainingMs(null);
      return;
    }
    const tick = () => {
      const rem = computeSleepRemainingMs(sleepTimer);
      setSleepRemainingMs(rem);
      if (rem !== null && rem <= 0) {
        setSleepTimer({ mode: 'off', endsAtMs: null, durationMinutes: null });
        audio.stopForSleepTimer();
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [sleepTimer, audio.stopForSleepTimer]);

  // Fetch YouTube RSS feed (on open, visibilitychange, every 5 min while visible, manual refresh)
  const refreshFeed = useCallback(
    async (force = false) => {
      if (channels.length === 0) {
        setFeedItems([]);
        setFeedErrors([]);
        return;
      }
      setIsRefreshingFeed(true);
      try {
        const res = await fetchFeed(
          channels.map((c) => c.channelId),
          {
            maxAgeHours: feedSettings.maxAgeHours,
            excludeShorts: feedSettings.excludeShorts,
            force,
          },
        );
        setFeedItems(res.items);
        setFeedErrors(res.errors);
        setLastRefreshedAt(res.lastRefreshedAt);
      } catch (err) {
        pushToast({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Could not refresh channel feed.',
        });
      } finally {
        setIsRefreshingFeed(false);
      }
    },
    [channels, feedSettings, pushToast],
  );

  useEffect(() => {
    void refreshFeed(false);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshFeed(false);
    }, FEED_REFRESH_MS);
    const onVis = () => {
      if (document.visibilityState === 'visible') void refreshFeed(false);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [refreshFeed]);

  // Handlers
  const handlePlayTrack = useCallback(
    (track: Track, list: Track[]) => {
      const items = list.length > 0 ? list.map(createQueueItem) : [createQueueItem(track)];
      const idx = Math.max(
        0,
        items.findIndex((i) => i.videoId === track.videoId),
      );
      queueRef.current = items;
      currentIndexRef.current = idx;
      setQueue(items);
      setCurrentIndex(idx);
      audio.playTrackSync(items[idx]!, savedPositionsRef.current[items[idx]!.videoId] ?? 0);
      setNowPlayingOpen(true);
    },
    [audio],
  );

  const handlePlayAllUnheard = useCallback(
    (list: Track[]) => {
      if (list.length === 0) return;
      handlePlayTrack(list[0]!, list);
    },
    [handlePlayTrack],
  );

  const handlePlayNext = useCallback(
    (track: Track) => {
      const res = insertNext(queueRef.current, currentIndexRef.current, track);
      setQueue(res.queue);
      setCurrentIndex(res.currentIndex);
      pushToast({ kind: 'success', text: `Queued next: ${track.title}` });
    },
    [pushToast],
  );

  const handleAddToQueue = useCallback(
    (track: Track) => {
      const item = createQueueItem(track);
      setQueue((prev) => [...prev, item]);
      if (currentIndexRef.current < 0) setCurrentIndex(0);
      pushToast({ kind: 'success', text: `Added to queue: ${track.title}` });
    },
    [pushToast],
  );

  const handleAddChannel = useCallback(
    async (input: string): Promise<boolean> => {
      setIsAddingChannel(true);
      try {
        const ch = await resolveChannel(input);
        setChannels((prev) => {
          if (prev.some((c) => c.channelId === ch.channelId)) return prev;
          return [ch, ...prev].slice(0, 20);
        });
        pushToast({ kind: 'success', text: `Followed ${ch.title}` });
        return true;
      } catch (err) {
        pushToast({
          kind: 'error',
          text:
            err instanceof ClientApiError
              ? err.message
              : err instanceof Error
                ? err.message
                : 'Could not add channel.',
        });
        return false;
      } finally {
        setIsAddingChannel(false);
      }
    },
    [pushToast],
  );

  const handleRemoveChannel = useCallback((channelId: string) => {
    setChannels((prev) => prev.filter((c) => c.channelId !== channelId));
  }, []);

  const handleImportChannels = useCallback((imported: ChannelSubscription[]) => {
    setChannels((prev) => {
      const byId = new Map(prev.map((c) => [c.channelId, c]));
      for (const ch of imported) byId.set(ch.channelId, ch);
      return [...byId.values()].slice(0, 20);
    });
  }, []);

  const handleSaveSearch = useCallback((query: string) => {
    setRecentSearches((prev) => [query, ...prev.filter((s) => s !== query)].slice(0, 10));
  }, []);

  const handleCycleSpeed = useCallback(() => {
    setPlaybackRate((prev) => {
      const idx = SPEED_CYCLE.indexOf(prev);
      return SPEED_CYCLE[(idx + 1) % SPEED_CYCLE.length] ?? 1;
    });
  }, []);

  const unheardCount = feedItems.filter((item) => !heardIds.has(item.videoId)).length;

  return (
    <div className="app-shell">
      {/* Single persistent HTML5 <audio> element for iOS Safari lock-screen playback */}
      <audio ref={audio.audioRef} id="sonora-audio-engine" playsInline preload="auto" />

      <Header
        effectiveTheme={effectiveTheme}
        themePreference={themePreference}
        onToggleTheme={() =>
          setThemePreference(effectiveTheme === 'dark' ? 'light' : 'dark')
        }
        onOpenSettings={() => setSettingsOpen(true)}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        unheardCount={unheardCount}
        channelCount={channels.length}
      />

      <main className="main-content">
        {activeTab === 'feed' && (
          <FeedView
            channels={channels}
            items={feedItems}
            errors={feedErrors}
            feedSettings={feedSettings}
            lastRefreshedAt={lastRefreshedAt}
            isRefreshing={isRefreshingFeed}
            heardIds={heardIds}
            savedPositions={savedPositions}
            currentVideoId={currentTrack?.videoId ?? null}
            isPlaying={audio.isPlaying}
            onRefresh={() => void refreshFeed(true)}
            onPlayTrack={handlePlayTrack}
            onPlayAllUnheard={handlePlayAllUnheard}
            onPlayNext={handlePlayNext}
            onAddToQueue={handleAddToQueue}
            onToggleHeard={handleToggleHeard}
            onGoToChannels={() => setActiveTab('channels')}
          />
        )}

        {activeTab === 'search' && (
          <SearchView
            recentSearches={recentSearches}
            onSaveSearch={handleSaveSearch}
            currentVideoId={currentTrack?.videoId ?? null}
            onPlayTrack={handlePlayTrack}
            onPlayNext={handlePlayNext}
            onAddToQueue={handleAddToQueue}
          />
        )}

        {activeTab === 'channels' && (
          <ChannelsView
            channels={channels}
            isAdding={isAddingChannel}
            onAddChannel={handleAddChannel}
            onRemoveChannel={handleRemoveChannel}
          />
        )}
      </main>

      {currentTrack && !nowPlayingOpen && (
        <MiniPlayer
          track={currentTrack}
          activeEngine={audio.activeEngine}
          isPlaying={audio.isPlaying}
          isBuffering={audio.isBuffering}
          currentTime={audio.currentTime}
          duration={audio.duration}
          onTogglePlay={audio.playPause}
          onNext={() => {
            const next = handleAdvanceNext();
            if (next) audio.playTrackSync(next, savedPositionsRef.current[next.videoId] ?? 0);
          }}
          onExpand={() => setNowPlayingOpen(true)}
        />
      )}

      {currentTrack && nowPlayingOpen && (
        <NowPlayingSheet
          track={currentTrack}
          activeEngine={audio.activeEngine}
          activeInstanceLabel={audio.activeInstanceLabel}
          sponsorSegments={audio.sponsorSegments}
          queue={queue}
          currentIndex={currentIndex}
          isPlaying={audio.isPlaying}
          isBuffering={audio.isBuffering}
          currentTime={audio.currentTime}
          duration={audio.duration}
          bufferedEnd={audio.bufferedEnd}
          playbackRate={playbackRate}
          sleepTimer={sleepTimer}
          sleepRemainingMs={sleepRemainingMs}
          playbackError={audio.playbackError}
          allEnginesFailed={audio.allEnginesFailed}
          onClose={() => setNowPlayingOpen(false)}
          onTogglePlay={audio.playPause}
          onPrev={() => {
            if (audio.currentTime > 4) {
              audio.seekTo(0);
              return;
            }
            const prev = handleAdvancePrev();
            if (prev) audio.playTrackSync(prev, savedPositionsRef.current[prev.videoId] ?? 0);
          }}
          onNext={() => {
            const next = handleAdvanceNext();
            if (next) audio.playTrackSync(next, savedPositionsRef.current[next.videoId] ?? 0);
          }}
          onSeek={audio.seekTo}
          onSkipBy={audio.skipBy}
          onCycleSpeed={handleCycleSpeed}
          onOpenSleepTimer={() => setSleepSheetOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onRetry={audio.retryCurrent}
          onSelectQueueIndex={(idx) => {
            const target = queue[idx];
            if (!target) return;
            setCurrentIndex(idx);
            audio.playTrackSync(target, savedPositionsRef.current[target.videoId] ?? 0);
          }}
          onMoveQueueItem={(from, to) => {
            const res = moveQueueItem(queue, currentIndex, from, to);
            setQueue(res.queue);
            setCurrentIndex(res.currentIndex);
          }}
          onRemoveQueueItem={(idx) => {
            const res = removeQueueItem(queue, currentIndex, idx);
            setQueue(res.queue);
            setCurrentIndex(res.currentIndex);
          }}
          onClearQueue={() => {
            setQueue([]);
            setCurrentIndex(-1);
          }}
        />
      )}

      {sleepSheetOpen && (
        <SleepTimerSheet
          timer={sleepTimer}
          remainingMs={sleepRemainingMs}
          onStartCountdown={(mins) => {
            setSleepTimer({
              mode: 'countdown',
              endsAtMs: Date.now() + mins * 60_000,
              durationMinutes: mins,
            });
            setSleepSheetOpen(false);
          }}
          onEndOfTrack={() => {
            setSleepTimer({ mode: 'end-of-track', endsAtMs: null, durationMinutes: null });
            setSleepSheetOpen(false);
          }}
          onCancel={() => {
            setSleepTimer({ mode: 'off', endsAtMs: null, durationMinutes: null });
            setSleepSheetOpen(false);
          }}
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
          playerSettings={playerSettings}
          onPlayerSettingsChange={setPlayerSettings}
          sponsorBlockSettings={sponsorBlockSettings}
          onSponsorBlockChange={setSponsorBlockSettings}
          customInstances={customInstances}
          onCustomInstancesChange={setCustomInstances}
          channels={channels}
          onImportChannels={handleImportChannels}
          healthInfo={healthInfo}
          onPushToast={pushToast}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
export default App;
