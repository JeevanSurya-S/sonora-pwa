import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChannelSubscription,
  EpisodeQueueItem,
  EpisodesError,
  FeedError,
  FeedItem,
  FeedSettings,
  PodcastEpisode,
  PodcastShow,
  SleepTimerState,
  ThemePreference,
} from './shared/types.ts';
import { ClientApiError, fetchEpisodes, fetchFeed, resolveChannel } from './lib/api.ts';
import {
  loadChannelsMirror,
  loadEpisodeIndex,
  loadEpisodePositions,
  loadEpisodeQueue,
  loadFeedSettings,
  loadFollowedShows,
  loadHeardEpisodes,
  loadHeardIds,
  loadPlaybackRate,
  loadThemePreference,
  saveChannelsMirror,
  saveEpisodeIndex,
  saveEpisodePosition,
  saveEpisodeQueue,
  saveFeedSettings,
  saveFollowedShows,
  saveHeardEpisodes,
  saveHeardIds,
  savePlaybackRate,
  saveThemePreference,
} from './state/storage.ts';
import { computeSleepRemainingMs } from './state/queueLogic.ts';
import { useAudioEngine } from './hooks/useAudioEngine.ts';
import { Header, type AppTab } from './components/Header.tsx';
import { FeedView } from './components/FeedView.tsx';
import { ShowsView } from './components/ShowsView.tsx';
import { ChannelsView } from './components/ChannelsView.tsx';
import { MiniPlayer } from './components/MiniPlayer.tsx';
import { NowPlayingSheet } from './components/NowPlayingSheet.tsx';
import { SleepTimerSheet } from './components/SleepTimerSheet.tsx';
import { SettingsSheet } from './components/SettingsSheet.tsx';
import { ToastStack, type ToastMessage } from './components/ToastStack.tsx';

const FEED_REFRESH_MS = 5 * 60_000;
const SPEED_CYCLE = [0.75, 1, 1.25, 1.5, 1.75, 2];

let episodeQueueSeq = 0;
function createEpisodeQueueItem(episode: PodcastEpisode): EpisodeQueueItem {
  episodeQueueSeq += 1;
  return {
    ...episode,
    queueId: `${episode.id}-${Date.now().toString(36)}-${episodeQueueSeq}`,
  };
}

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

  // Followed podcast shows (stored only in phone's localStorage)
  const [shows, setShows] = useState<PodcastShow[]>(() => loadFollowedShows());
  const [selectedShowFilter, setSelectedShowFilter] = useState<string | null>(null);
  const [detailShowId, setDetailShowId] = useState<string | null>(null);
  const [episodes, setEpisodes] = useState<PodcastEpisode[]>([]);
  const [episodeErrors, setEpisodeErrors] = useState<EpisodesError[]>([]);
  const [heardEpisodeList, setHeardEpisodeList] = useState<string[]>(() => loadHeardEpisodes());
  const heardEpisodeIds = useMemo(() => new Set(heardEpisodeList), [heardEpisodeList]);
  const [savedPositions, setSavedPositions] = useState<Record<string, number>>(() => loadEpisodePositions());
  const savedPositionsRef = useRef(savedPositions);
  savedPositionsRef.current = savedPositions;

  // Existing saved YouTube channels (kept in phone's localStorage)
  const [channels, setChannels] = useState<ChannelSubscription[]>(() => loadChannelsMirror());
  const [isAddingChannel, setIsAddingChannel] = useState(false);
  const [youtubeItems, setYoutubeItems] = useState<FeedItem[]>([]);
  const [youtubeErrors, setYoutubeErrors] = useState<FeedError[]>([]);
  const [feedSettings, setFeedSettings] = useState<FeedSettings>(() => loadFeedSettings());
  const [heardVideoList, setHeardVideoList] = useState<string[]>(() => loadHeardIds());
  const heardVideoIds = useMemo(() => new Set(heardVideoList), [heardVideoList]);

  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [isRefreshingFeed, setIsRefreshingFeed] = useState(false);

  // Persistent audio queue & playback state (stored in localStorage)
  const [queue, setQueue] = useState<EpisodeQueueItem[]>(() => loadEpisodeQueue());
  const [currentIndex, setCurrentIndex] = useState<number>(() => {
    const q = loadEpisodeQueue();
    const saved = loadEpisodeIndex();
    return saved >= 0 && saved < q.length ? saved : q.length > 0 ? 0 : -1;
  });
  const [initialPosition] = useState<number>(() => {
    const q = loadEpisodeQueue();
    const idx = loadEpisodeIndex();
    const ep = idx >= 0 && idx < q.length ? q[idx] : q[0];
    if (!ep) return 0;
    return loadEpisodePositions()[ep.id] ?? 0;
  });
  const [playbackRate, setPlaybackRate] = useState<number>(() => loadPlaybackRate());

  const [sleepTimer, setSleepTimer] = useState<SleepTimerState>({
    mode: 'off',
    endsAtMs: null,
    durationMinutes: null,
  });
  const [sleepRemainingMs, setSleepRemainingMs] = useState<number | null>(null);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastCounterRef = useRef(0);
  const feedRequestRef = useRef(0);

  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  queueRef.current = queue;
  currentIndexRef.current = currentIndex;

  const currentEpisode =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] ?? null : null;

  const unheardCount = useMemo(
    () => episodes.filter((ep) => !heardEpisodeIds.has(ep.id)).length,
    [episodes, heardEpisodeIds],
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

  const markEpisodeHeard = useCallback((episodeId: string) => {
    setHeardEpisodeList((prev) => {
      if (prev.includes(episodeId)) return prev;
      const next = [episodeId, ...prev].slice(0, 1000);
      saveHeardEpisodes(next);
      return next;
    });
  }, []);

  const toggleEpisodeHeard = useCallback((episodeId: string) => {
    setHeardEpisodeList((prev) => {
      const next = prev.includes(episodeId)
        ? prev.filter((id) => id !== episodeId)
        : [episodeId, ...prev].slice(0, 1000);
      saveHeardEpisodes(next);
      return next;
    });
  }, []);

  const toggleVideoHeard = useCallback((videoId: string) => {
    setHeardVideoList((prev) => {
      const next = prev.includes(videoId)
        ? prev.filter((id) => id !== videoId)
        : [videoId, ...prev].slice(0, 500);
      saveHeardIds(next);
      return next;
    });
  }, []);

  const persistEpisodePosition = useCallback((episodeId: string, seconds: number) => {
    saveEpisodePosition(episodeId, seconds);
    const rounded = seconds <= 1 ? 0 : Math.floor(seconds);
    setSavedPositions((prev) => {
      if ((prev[episodeId] ?? 0) === rounded) return prev;
      if (rounded === 0) {
        const next = { ...prev };
        delete next[episodeId];
        return next;
      }
      return { ...prev, [episodeId]: rounded };
    });
  }, []);

  const getSavedPosition = useCallback((episodeId: string) => {
    return savedPositionsRef.current[episodeId] ?? 0;
  }, []);

  // Persist queue, index, rate, feed settings
  useEffect(() => saveEpisodeQueue(queue), [queue]);
  useEffect(() => saveEpisodeIndex(currentIndex), [currentIndex]);
  useEffect(() => savePlaybackRate(playbackRate), [playbackRate]);
  useEffect(() => saveFeedSettings(feedSettings), [feedSettings]);

  const advanceNext = useCallback((): EpisodeQueueItem | null => {
    const q = queueRef.current;
    const nextIdx = currentIndexRef.current + 1;
    if (nextIdx >= 0 && nextIdx < q.length) {
      const next = q[nextIdx] ?? null;
      if (next) {
        currentIndexRef.current = nextIdx;
        setCurrentIndex(nextIdx);
        return next;
      }
    }
    return null;
  }, []);

  const advancePrev = useCallback((): EpisodeQueueItem | null => {
    const q = queueRef.current;
    const prevIdx = currentIndexRef.current - 1;
    if (prevIdx >= 0 && prevIdx < q.length) {
      const prev = q[prevIdx] ?? null;
      if (prev) {
        currentIndexRef.current = prevIdx;
        setCurrentIndex(prevIdx);
        return prev;
      }
    }
    return null;
  }, []);

  const consumeSleepEndOfTrack = useCallback(() => {
    setSleepTimer({ mode: 'off', endsAtMs: null, durationMinutes: null });
    setSleepRemainingMs(null);
  }, []);

  const audio = useAudioEngine({
    currentEpisode,
    playbackRate,
    sleepEndOfTrack: sleepTimer.mode === 'end-of-track',
    onConsumeSleepEndOfTrack: consumeSleepEndOfTrack,
    onAdvanceNext: advanceNext,
    onAdvancePrev: advancePrev,
    onSavePosition: persistEpisodePosition,
    onMarkHeard: markEpisodeHeard,
    onPushToast: pushToast,
    getSavedPosition,
    initialPosition,
  });

  // Drift-free wall-clock sleep timer ticker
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

  // Load 3-day podcast episodes + kept YouTube upload feed
  const loadFeed = useCallback(
    async (force = false) => {
      const requestId = ++feedRequestRef.current;
      if (shows.length === 0 && channels.length === 0) {
        setEpisodes([]);
        setEpisodeErrors([]);
        setYoutubeItems([]);
        setYoutubeErrors([]);
        return;
      }

      setIsRefreshingFeed(true);
      try {
        const podcastPromise =
          shows.length > 0
            ? fetchEpisodes(
                shows.map((s) => s.collectionId),
                { maxAgeHours: 72 },
              )
            : Promise.resolve(null);

        const ytPromise =
          channels.length > 0
            ? fetchFeed(
                channels.map((c) => c.channelId),
                { maxAgeHours: feedSettings.maxAgeHours, excludeShorts: feedSettings.excludeShorts, force },
              )
            : Promise.resolve(null);

        const [podResp, ytResp] = await Promise.all([
          podcastPromise.catch((err) => {
            if (force) {
              pushToast({
                kind: 'error',
                text: err instanceof ClientApiError ? err.message : 'Failed to load podcast episodes.',
              });
            }
            return null;
          }),
          ytPromise.catch(() => null),
        ]);

        if (requestId !== feedRequestRef.current) return;

        if (podResp) {
          setEpisodes(podResp.episodes);
          setEpisodeErrors(podResp.errors);
          setLastRefreshedAt(podResp.fetchedAt);
        }
        if (ytResp) {
          const titles = new Map(channels.map((c) => [c.channelId, c.title]));
          setYoutubeItems(ytResp.items);
          setYoutubeErrors(ytResp.errors.map((e) => ({ ...e, title: titles.get(e.channelId) ?? e.title })));
          if (!podResp) setLastRefreshedAt(ytResp.lastRefreshedAt);
        }
      } finally {
        if (requestId === feedRequestRef.current) setIsRefreshingFeed(false);
      }
    },
    [shows, channels, feedSettings, pushToast],
  );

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

  // Synchronous play handler: sets audio.src and calls audio.play() inside tap gesture!
  const handlePlayEpisode = (episode: PodcastEpisode, list: PodcastEpisode[]) => {
    const existingIdx = list.findIndex((e) => e.id === episode.id);
    const items = (existingIdx >= 0 ? list : [episode, ...list]).map(createEpisodeQueueItem);
    const targetIdx = existingIdx >= 0 ? existingIdx : 0;
    const targetItem = items[targetIdx]!;

    queueRef.current = items;
    currentIndexRef.current = targetIdx;
    audio.playEpisodeSync(targetItem, getSavedPosition(targetItem.id));

    setQueue(items);
    setCurrentIndex(targetIdx);
  };

  const handlePlayAllUnheard = (unheard: PodcastEpisode[]) => {
    if (unheard.length === 0) return;
    const items = unheard.map(createEpisodeQueueItem);
    queueRef.current = items;
    currentIndexRef.current = 0;
    audio.playEpisodeSync(items[0]!, getSavedPosition(items[0]!.id));
    setQueue(items);
    setCurrentIndex(0);
    pushToast({ kind: 'info', text: `Playing ${items.length} unheard episode${items.length === 1 ? '' : 's'}.` });
  };

  const handlePlayNext = (episode: PodcastEpisode) => {
    const item = createEpisodeQueueItem(episode);
    setQueue((prev) => {
      if (prev.length === 0 || currentIndex < 0) {
        setCurrentIndex(0);
        return [item, ...prev];
      }
      const insertAt = Math.min(prev.length, currentIndex + 1);
      return [...prev.slice(0, insertAt), item, ...prev.slice(insertAt)];
    });
    pushToast({ kind: 'info', text: `Playing next: ${episode.title}` });
  };

  const handleAddToQueue = (episode: PodcastEpisode) => {
    const item = createEpisodeQueueItem(episode);
    setQueue((prev) => {
      const next = [...prev, item];
      if (currentIndex < 0) setCurrentIndex(0);
      return next;
    });
    pushToast({ kind: 'info', text: `Queued: ${episode.title}` });
  };

  const handleFollowShow = (show: PodcastShow) => {
    setShows((prev) => {
      const next = [show, ...prev.filter((s) => s.collectionId !== show.collectionId)].slice(0, 100);
      saveFollowedShows(next);
      return next;
    });
    pushToast({ kind: 'info', text: `Following ${show.title}.` });
  };

  const handleUnfollowShow = (collectionId: string) => {
    setShows((prev) => {
      const next = prev.filter((s) => s.collectionId !== collectionId);
      saveFollowedShows(next);
      return next;
    });
    setEpisodes((prev) => prev.filter((ep) => ep.collectionId !== collectionId));
    if (selectedShowFilter === collectionId) setSelectedShowFilter(null);
    pushToast({ kind: 'info', text: 'Show unfollowed.' });
  };

  const handleOpenShow = (collectionId: string) => {
    setDetailShowId(collectionId);
    setActiveTab('shows');
  };

  const handleAddChannel = async (input: string): Promise<boolean> => {
    setIsAddingChannel(true);
    try {
      const channel = await resolveChannel(input);
      setChannels((prev) => {
        const existing = prev.find((c) => c.channelId === channel.channelId);
        const merged = existing ? { ...channel, podcast: existing.podcast } : channel;
        const next = [merged, ...prev.filter((c) => c.channelId !== channel.channelId)].slice(0, 100);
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
    setYoutubeItems((prev) => prev.filter((item) => item.channelId !== channelId));
    pushToast({ kind: 'info', text: 'Channel unfollowed.' });
  };

  const handleConfirmPodcast = (channelId: string, show: PodcastShow) => {
    setChannels((prev) => {
      const next = prev.map((c) =>
        c.channelId === channelId
          ? {
              ...c,
              podcast: {
                status: 'confirmed' as const,
                collectionId: show.collectionId,
                title: show.title,
                publisher: show.publisher,
                artwork: show.artwork,
              },
            }
          : c,
      );
      saveChannelsMirror(next);
      return next;
    });
    setShows((prev) => {
      const next = [show, ...prev.filter((s) => s.collectionId !== show.collectionId)].slice(0, 100);
      saveFollowedShows(next);
      return next;
    });
    pushToast({ kind: 'info', text: `Linked & following ${show.title}.` });
  };

  const handleMarkNoPodcast = (channelId: string) => {
    setChannels((prev) => {
      const next = prev.map((c) =>
        c.channelId === channelId ? { ...c, podcast: { status: 'none' as const } } : c,
      );
      saveChannelsMirror(next);
      return next;
    });
  };

  const handleClearPodcastLink = (channelId: string) => {
    setChannels((prev) => {
      const next = prev.map((c) => {
        if (c.channelId !== channelId) return c;
        const copy = { ...c };
        delete copy.podcast;
        return copy;
      });
      saveChannelsMirror(next);
      return next;
    });
  };

  const handleMoveQueue = (from: number, to: number) => {
    setQueue((prev) => {
      if (from < 0 || to < 0 || from >= prev.length || to >= prev.length || from === to) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      if (!moved) return prev;
      next.splice(to, 0, moved);
      if (currentIndex === from) setCurrentIndex(to);
      else if (from < currentIndex && to >= currentIndex) setCurrentIndex(currentIndex - 1);
      else if (from > currentIndex && to <= currentIndex) setCurrentIndex(currentIndex + 1);
      return next;
    });
  };

  const handleRemoveQueue = (idx: number) => {
    setQueue((prev) => {
      if (idx < 0 || idx >= prev.length) return prev;
      const next = prev.filter((_, i) => i !== idx);
      if (next.length === 0) setCurrentIndex(-1);
      else if (idx < currentIndex) setCurrentIndex(currentIndex - 1);
      else if (idx === currentIndex) setCurrentIndex(Math.min(currentIndex, next.length - 1));
      return next;
    });
  };

  const handleClearQueue = () => {
    setQueue([]);
    setCurrentIndex(-1);
    setNowPlayingOpen(false);
  };

  const handleCycleSpeed = () => {
    const idx = SPEED_CYCLE.indexOf(playbackRate);
    const next = SPEED_CYCLE[(idx + 1) % SPEED_CYCLE.length] ?? 1;
    setPlaybackRate(next);
  };

  return (
    <div className="app-shell">
      {/* Single persistent HTML5 <audio> element playing podcast enclosure URLs directly */}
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
        effectiveTheme={effectiveTheme}
        themePreference={themePreference}
        onToggleTheme={() => setThemePreference(effectiveTheme === 'dark' ? 'light' : 'dark')}
        onOpenSettings={() => setSettingsOpen(true)}
        activeTab={activeTab}
        onTabChange={(tab) => {
          setActiveTab(tab);
          if (tab === 'shows' && detailShowId) {
            // Keep selected show open when returning to Shows
          }
        }}
        unheardCount={unheardCount}
        showCount={shows.length}
        channelCount={channels.length}
      />

      <main className={`app-main ${currentEpisode ? '' : 'no-player'}`}>
        {activeTab === 'feed' && (
          <FeedView
            episodes={episodes}
            shows={shows}
            selectedShowId={selectedShowFilter}
            onSelectShowFilter={setSelectedShowFilter}
            heardEpisodeIds={heardEpisodeIds}
            savedPositions={savedPositions}
            currentEpisodeId={currentEpisode?.id ?? null}
            isPlaying={audio.isPlaying}
            isRefreshing={isRefreshingFeed}
            lastRefreshedAt={lastRefreshedAt}
            episodeErrors={episodeErrors}
            onRefresh={() => void loadFeed(true)}
            onPlayEpisode={handlePlayEpisode}
            onPlayAllUnheard={handlePlayAllUnheard}
            onPlayNext={handlePlayNext}
            onAddToQueue={handleAddToQueue}
            onToggleHeardEpisode={toggleEpisodeHeard}
            onGoToShows={() => {
              setDetailShowId(null);
              setActiveTab('shows');
            }}
            onOpenShow={handleOpenShow}
            youtubeChannels={channels}
            youtubeItems={youtubeItems}
            youtubeErrors={youtubeErrors}
            heardVideoIds={heardVideoIds}
            onToggleHeardVideo={toggleVideoHeard}
          />
        )}

        {activeTab === 'shows' && (
          <ShowsView
            followedShows={shows}
            selectedShowId={detailShowId}
            onSelectShow={setDetailShowId}
            onFollowShow={handleFollowShow}
            onUnfollowShow={handleUnfollowShow}
            heardEpisodeIds={heardEpisodeIds}
            savedPositions={savedPositions}
            currentEpisodeId={currentEpisode?.id ?? null}
            isPlaying={audio.isPlaying}
            onPlayEpisode={handlePlayEpisode}
            onPlayNext={handlePlayNext}
            onAddToQueue={handleAddToQueue}
            onToggleHeardEpisode={toggleEpisodeHeard}
          />
        )}

        {activeTab === 'channels' && (
          <ChannelsView
            channels={channels}
            isAdding={isAddingChannel}
            onAddChannel={handleAddChannel}
            onRemoveChannel={handleRemoveChannel}
            onConfirmPodcast={handleConfirmPodcast}
            onMarkNoPodcast={handleMarkNoPodcast}
            onClearPodcastLink={handleClearPodcastLink}
            onOpenShow={handleOpenShow}
          />
        )}
      </main>

      {currentEpisode && !nowPlayingOpen && (
        <MiniPlayer
          episode={currentEpisode}
          isPlaying={audio.isPlaying}
          isBuffering={audio.isBuffering}
          currentTime={audio.currentTime}
          duration={audio.duration || currentEpisode.duration}
          onTogglePlay={audio.playPause}
          onNext={() => {
            const next = advanceNext();
            if (next) audio.playEpisodeSync(next, getSavedPosition(next.id));
            else pushToast({ kind: 'info', text: 'End of queue reached.' });
          }}
          onExpand={() => setNowPlayingOpen(true)}
        />
      )}

      {currentEpisode && nowPlayingOpen && (
        <NowPlayingSheet
          episode={currentEpisode}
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
          onClose={() => setNowPlayingOpen(false)}
          onTogglePlay={audio.playPause}
          onPrev={() => {
            if (audio.currentTime > 4) {
              audio.seekTo(0);
            } else {
              const prev = advancePrev();
              if (prev) audio.playEpisodeSync(prev, getSavedPosition(prev.id));
            }
          }}
          onNext={() => {
            const next = advanceNext();
            if (next) audio.playEpisodeSync(next, getSavedPosition(next.id));
            else pushToast({ kind: 'info', text: 'End of queue reached.' });
          }}
          onSeek={(sec) => audio.seekTo(sec)}
          onSkipBy={(delta) => audio.skipBy(delta)}
          onCycleSpeed={handleCycleSpeed}
          onOpenSleepTimer={() => setSleepSheetOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onRetry={audio.retryCurrent}
          onSelectQueueIndex={(idx) => {
            const item = queue[idx];
            if (!item) return;
            currentIndexRef.current = idx;
            setCurrentIndex(idx);
            audio.playEpisodeSync(item, getSavedPosition(item.id));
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
            pushToast({ kind: 'info', text: 'Playback will stop after this episode.' });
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
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
