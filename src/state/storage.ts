import {
  DEFAULT_FEED_SETTINGS,
  DEFAULT_SPONSORBLOCK_SETTINGS,
  SPONSORBLOCK_CATEGORIES,
  type ChannelSubscription,
  type EpisodeQueueItem,
  type FeedSettings,
  type FeedWindowOption,
  type PodcastShow,
  type QueueItem,
  type RepeatMode,
  type SponsorBlockCategory,
  type SponsorBlockSettings,
  type ThemePreference,
  type Track,
} from '../shared/types.ts';

export const STORAGE_KEYS = {
  theme: 'sonora.v1.theme',
  queue: 'sonora.v1.queue',
  currentIndex: 'sonora.v1.currentIndex',
  lastPosition: 'sonora.v1.lastPosition',
  recentSearches: 'sonora.v1.recentSearches',
  recentlyPlayed: 'sonora.v1.recentlyPlayed',
  playbackRate: 'sonora.v1.playbackRate',
  shuffle: 'sonora.v1.shuffle',
  repeat: 'sonora.v1.repeat',
  installBannerDismissed: 'sonora.v1.installBannerDismissed',
  sponsorBlock: 'sonora.v1.sponsorBlock',
  channels: 'sonora.v1.channels',
  heardIds: 'sonora.v1.heardIds',
  feedSettings: 'sonora.v1.feedSettings',
  shows: 'sonora.v1.shows',
  heardEpisodes: 'sonora.v1.heardEpisodes',
  episodePositions: 'sonora.v1.episodePositions',
  episodeQueue: 'sonora.v1.episodeQueue',
  episodeIndex: 'sonora.v1.episodeIndex',
} as const;

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota or private-browsing storage errors
  }
}

export function loadThemePreference(): ThemePreference {
  if (typeof window === 'undefined' || !window.localStorage) return 'system';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.theme);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore
  }
  return 'system';
}

export function saveThemePreference(pref: ThemePreference): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (pref === 'system') {
      window.localStorage.removeItem(STORAGE_KEYS.theme);
    } else {
      window.localStorage.setItem(STORAGE_KEYS.theme, pref);
    }
  } catch {
    // ignore
  }
}

export function loadQueue(): QueueItem[] {
  const data = readJson<unknown>(STORAGE_KEYS.queue, []);
  return Array.isArray(data)
    ? data.filter(
        (item): item is QueueItem =>
          Boolean(
            item &&
              typeof item === 'object' &&
              typeof (item as QueueItem).videoId === 'string' &&
              typeof (item as QueueItem).queueId === 'string',
          ),
      )
    : [];
}

export function saveQueue(queue: QueueItem[]): void {
  writeJson(STORAGE_KEYS.queue, queue.slice(0, 200));
}

export function loadCurrentIndex(): number {
  const idx = readJson<number>(STORAGE_KEYS.currentIndex, -1);
  return typeof idx === 'number' && Number.isInteger(idx) ? idx : -1;
}

export function saveCurrentIndex(idx: number): void {
  writeJson(STORAGE_KEYS.currentIndex, idx);
}

export function loadLastPosition(): number {
  const pos = readJson<number>(STORAGE_KEYS.lastPosition, 0);
  return typeof pos === 'number' && Number.isFinite(pos) && pos >= 0 ? pos : 0;
}

export function saveLastPosition(pos: number): void {
  writeJson(STORAGE_KEYS.lastPosition, Math.max(0, Math.floor(pos)));
}

export function loadRecentSearches(): string[] {
  const items = readJson<unknown>(STORAGE_KEYS.recentSearches, []);
  return Array.isArray(items)
    ? items.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 12)
    : [];
}

export function saveRecentSearches(searches: string[]): void {
  writeJson(STORAGE_KEYS.recentSearches, searches.slice(0, 12));
}

export function loadRecentlyPlayed(): Track[] {
  const items = readJson<unknown>(STORAGE_KEYS.recentlyPlayed, []);
  return Array.isArray(items)
    ? items
        .filter(
          (t): t is Track =>
            Boolean(t && typeof t === 'object' && typeof (t as Track).videoId === 'string'),
        )
        .slice(0, 40)
    : [];
}

export function saveRecentlyPlayed(tracks: Track[]): void {
  writeJson(STORAGE_KEYS.recentlyPlayed, tracks.slice(0, 40));
}

export function loadChannelsMirror(): ChannelSubscription[] {
  const items = readJson<unknown>(STORAGE_KEYS.channels, []);
  return Array.isArray(items)
    ? items
        .filter(
          (c): c is ChannelSubscription =>
            Boolean(
              c &&
                typeof c === 'object' &&
                typeof (c as ChannelSubscription).channelId === 'string' &&
                (c as ChannelSubscription).channelId.startsWith('UC'),
            ),
        )
        .slice(0, 100)
    : [];
}

export function saveChannelsMirror(channels: ChannelSubscription[]): void {
  writeJson(STORAGE_KEYS.channels, channels.slice(0, 100));
}

export function loadHeardIds(): string[] {
  const items = readJson<unknown>(STORAGE_KEYS.heardIds, []);
  return Array.isArray(items)
    ? items.filter((id): id is string => typeof id === 'string' && id.length === 11).slice(0, 500)
    : [];
}

export function saveHeardIds(ids: string[]): void {
  writeJson(STORAGE_KEYS.heardIds, ids.slice(0, 500));
}

export function loadFeedSettings(): FeedSettings {
  const raw = readJson<Partial<FeedSettings>>(STORAGE_KEYS.feedSettings, DEFAULT_FEED_SETTINGS);
  const maxAgeHours: FeedWindowOption =
    raw.maxAgeHours === 72 || raw.maxAgeHours === 168 || raw.maxAgeHours === 0
      ? raw.maxAgeHours
      : DEFAULT_FEED_SETTINGS.maxAgeHours;
  return {
    maxAgeHours,
    excludeShorts:
      typeof raw.excludeShorts === 'boolean' ? raw.excludeShorts : DEFAULT_FEED_SETTINGS.excludeShorts,
  };
}

export function saveFeedSettings(settings: FeedSettings): void {
  writeJson(STORAGE_KEYS.feedSettings, settings);
}

export function loadPlaybackRate(): number {
  const rate = readJson<number>(STORAGE_KEYS.playbackRate, 1);
  return typeof rate === 'number' && rate >= 0.5 && rate <= 2.5 ? rate : 1;
}

export function savePlaybackRate(rate: number): void {
  writeJson(STORAGE_KEYS.playbackRate, rate);
}

export function loadShuffle(): boolean {
  return Boolean(readJson<boolean>(STORAGE_KEYS.shuffle, false));
}

export function saveShuffle(value: boolean): void {
  writeJson(STORAGE_KEYS.shuffle, value);
}

export function loadRepeat(): RepeatMode {
  const mode = readJson<string>(STORAGE_KEYS.repeat, 'off');
  return mode === 'all' || mode === 'one' ? mode : 'off';
}

export function saveRepeat(mode: RepeatMode): void {
  writeJson(STORAGE_KEYS.repeat, mode);
}

export function loadInstallBannerDismissed(): boolean {
  return Boolean(readJson<boolean>(STORAGE_KEYS.installBannerDismissed, false));
}

export function saveInstallBannerDismissed(dismissed: boolean): void {
  writeJson(STORAGE_KEYS.installBannerDismissed, dismissed);
}

export function loadSponsorBlockSettings(): SponsorBlockSettings {
  const raw = readJson<Partial<SponsorBlockSettings>>(
    STORAGE_KEYS.sponsorBlock,
    DEFAULT_SPONSORBLOCK_SETTINGS,
  );
  const validSet = new Set<string>(SPONSORBLOCK_CATEGORIES);
  const categories = Array.isArray(raw.categories)
    ? raw.categories.filter((c): c is SponsorBlockCategory => typeof c === 'string' && validSet.has(c))
    : [...DEFAULT_SPONSORBLOCK_SETTINGS.categories];

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_SPONSORBLOCK_SETTINGS.enabled,
    categories,
    strictLockScreenMode:
      typeof raw.strictLockScreenMode === 'boolean'
        ? raw.strictLockScreenMode
        : DEFAULT_SPONSORBLOCK_SETTINGS.strictLockScreenMode,
  };
}

export function saveSponsorBlockSettings(settings: SponsorBlockSettings): void {
  writeJson(STORAGE_KEYS.sponsorBlock, settings);
}

export function loadFollowedShows(): PodcastShow[] {
  const items = readJson<unknown>(STORAGE_KEYS.shows, []);
  return Array.isArray(items)
    ? items
        .filter(
          (s): s is PodcastShow =>
            Boolean(
              s &&
                typeof s === 'object' &&
                typeof (s as PodcastShow).collectionId === 'string' &&
                /^\d{1,15}$/.test((s as PodcastShow).collectionId) &&
                typeof (s as PodcastShow).title === 'string',
            ),
        )
        .slice(0, 100)
    : [];
}

export function saveFollowedShows(shows: PodcastShow[]): void {
  writeJson(STORAGE_KEYS.shows, shows.slice(0, 100));
}

export function loadHeardEpisodes(): string[] {
  const items = readJson<unknown>(STORAGE_KEYS.heardEpisodes, []);
  return Array.isArray(items)
    ? items.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 1000)
    : [];
}

export function saveHeardEpisodes(ids: string[]): void {
  writeJson(STORAGE_KEYS.heardEpisodes, ids.slice(0, 1000));
}

export function loadEpisodePositions(): Record<string, number> {
  const raw = readJson<unknown>(STORAGE_KEYS.episodePositions, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      clean[k] = Math.floor(v);
    }
  }
  return clean;
}

export function saveEpisodePosition(episodeId: string, positionSeconds: number): void {
  const current = loadEpisodePositions();
  if (positionSeconds <= 1) {
    delete current[episodeId];
  } else {
    current[episodeId] = Math.floor(positionSeconds);
  }
  const keys = Object.keys(current);
  if (keys.length > 200) {
    for (const oldKey of keys.slice(0, keys.length - 200)) {
      delete current[oldKey];
    }
  }
  writeJson(STORAGE_KEYS.episodePositions, current);
}

export function loadEpisodeQueue(): EpisodeQueueItem[] {
  const data = readJson<unknown>(STORAGE_KEYS.episodeQueue, []);
  return Array.isArray(data)
    ? data
        .filter(
          (item): item is EpisodeQueueItem =>
            Boolean(
              item &&
                typeof item === 'object' &&
                typeof (item as EpisodeQueueItem).id === 'string' &&
                typeof (item as EpisodeQueueItem).queueId === 'string' &&
                typeof (item as EpisodeQueueItem).audioUrl === 'string' &&
                /^https:\/\//i.test((item as EpisodeQueueItem).audioUrl),
            ),
        )
        .slice(0, 200)
    : [];
}

export function saveEpisodeQueue(queue: EpisodeQueueItem[]): void {
  writeJson(STORAGE_KEYS.episodeQueue, queue.slice(0, 200));
}

export function loadEpisodeIndex(): number {
  const idx = readJson<number>(STORAGE_KEYS.episodeIndex, -1);
  return typeof idx === 'number' && Number.isInteger(idx) ? idx : -1;
}

export function saveEpisodeIndex(idx: number): void {
  writeJson(STORAGE_KEYS.episodeIndex, idx);
}
