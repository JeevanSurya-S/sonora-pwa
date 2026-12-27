export const SPONSORBLOCK_CATEGORIES = [
  'sponsor',
  'selfpromo',
  'interaction',
  'intro',
  'outro',
  'music_offtopic',
] as const;

export type SponsorBlockCategory = (typeof SPONSORBLOCK_CATEGORIES)[number];

export interface SponsorBlockCategoryMeta {
  id: SponsorBlockCategory;
  label: string;
  shortLabel: string;
  description: string;
  color: string;
}

export const SPONSORBLOCK_CATEGORY_META: Record<SponsorBlockCategory, SponsorBlockCategoryMeta> = {
  sponsor: {
    id: 'sponsor',
    label: 'Sponsor',
    shortLabel: 'Sponsor',
    description: 'Paid promotion, ad reads, and sponsor spots',
    color: '#22C55E',
  },
  selfpromo: {
    id: 'selfpromo',
    label: 'Self-Promotion',
    shortLabel: 'Promo',
    description: 'Unpaid merch, Patreon, or channel plugs',
    color: '#EAB308',
  },
  interaction: {
    id: 'interaction',
    label: 'Interaction Reminder',
    shortLabel: 'Subscribe',
    description: 'Like, subscribe, and comment reminders',
    color: '#D946EF',
  },
  intro: {
    id: 'intro',
    label: 'Intermission / Intro',
    shortLabel: 'Intro',
    description: 'Opening animation or silent title card',
    color: '#06B6D4',
  },
  outro: {
    id: 'outro',
    label: 'Endcards / Outro',
    shortLabel: 'Outro',
    description: 'Credits, end cards, and closing chatter',
    color: '#3B82F6',
  },
  music_offtopic: {
    id: 'music_offtopic',
    label: 'Non-Music Section',
    shortLabel: 'Non-Music',
    description: 'Skits, talking, or silence inside music videos',
    color: '#F97316',
  },
};

export interface SponsorSegment {
  uuid: string;
  category: SponsorBlockCategory;
  start: number;
  end: number;
  actionType: string;
  votes: number;
  videoDuration: number;
}

export interface Track {
  videoId: string;
  title: string;
  channel: string;
  duration: number;
  thumbnail: string;
  publishedAt: string | null;
  ageSeconds?: number | null;
}

export type SearchRecency = 'all' | 'today' | 'week' | 'month';

export interface QueueItem extends Track {
  queueId: string;
}

export interface ChannelSubscription {
  channelId: string;
  handle: string | null;
  title: string;
  avatar: string;
  url: string;
  addedAt: string;
}

export interface FeedItem extends Track {
  channelId: string;
  channelHandle: string | null;
  channelAvatar: string;
  isShort?: boolean;
}

export interface FeedError {
  channelId: string;
  title: string;
  error: string;
}

export interface FeedResponse {
  items: FeedItem[];
  lastRefreshedAt: string | null;
  maxAgeHours: number;
  excludeShorts: boolean;
  channelCount: number;
  errors: FeedError[];
}

export interface SearchResponse {
  query: string;
  source: 'youtube-html';
  recency: SearchRecency;
  items: Track[];
  nextPageToken: string | null;
  hasMore: boolean;
  limit: number;
}

export type InstanceKind = 'piped' | 'invidious' | 'cobalt';

export interface PoolInstanceCandidate {
  kind: InstanceKind;
  url: string;
  name: string;
  apiEnabled: boolean;
  cors: boolean | null;
  region?: string;
  source: 'registry' | 'docs' | 'custom';
}

export interface InstancesResponse {
  instances: PoolInstanceCandidate[];
  fetchedAt: string;
  cached: boolean;
  warnings: string[];
}

export interface InstanceHealthRecord {
  url: string;
  kind: InstanceKind;
  ewmaMs: number | null;
  successes: number;
  failures: number;
  consecutiveFailures: number;
  quarantinedUntilMs: number;
  lastError: string | null;
  lastStatus: number | null;
  lastCheckedAtMs: number;
}

export type ActiveEngine = 'pool' | 'relay' | 'opfs' | null;

export type LockScreenControlMode = 'skip' | 'track';

export interface PlayerSettings {
  lockScreenMode: LockScreenControlMode;
  cacheAudioFirst: boolean;
  opfsEnabled: boolean;
  relayKey: string;
}

export const DEFAULT_PLAYER_SETTINGS: PlayerSettings = {
  lockScreenMode: 'skip',
  cacheAudioFirst: false,
  opfsEnabled: true,
  relayKey: '',
};

export interface CustomInstancesConfig {
  piped: string[];
  invidious: string[];
  cobalt: string[];
}

export const DEFAULT_CUSTOM_INSTANCES: CustomInstancesConfig = {
  piped: [],
  invidious: [],
  cobalt: [],
};

export type ApiErrorCode =
  | 'INVALID_ID'
  | 'INVALID_URL'
  | 'INVALID_QUERY'
  | 'INVALID_CHANNEL'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'RELAY_DISABLED'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'UPSTREAM_ERROR';

export interface ApiErrorBody {
  error: string;
  code: ApiErrorCode;
  retryable: boolean;
}

export type RepeatMode = 'off' | 'all' | 'one';

export type ThemePreference = 'system' | 'light' | 'dark';

export type SleepTimerMode = 'off' | 'end-of-track' | 'countdown';

export interface SleepTimerState {
  mode: SleepTimerMode;
  endsAtMs: number | null;
  durationMinutes: number | null;
}

export type FeedWindowOption = 72 | 168 | 0;

export interface FeedSettings {
  maxAgeHours: FeedWindowOption;
  excludeShorts: boolean;
}

export const DEFAULT_FEED_SETTINGS: FeedSettings = {
  maxAgeHours: 72,
  excludeShorts: true,
};

export interface SponsorBlockSettings {
  enabled: boolean;
  categories: SponsorBlockCategory[];
}

export const DEFAULT_SPONSORBLOCK_SETTINGS: SponsorBlockSettings = {
  enabled: true,
  categories: ['sponsor', 'selfpromo'],
};

export interface HealthResponse {
  status: 'ok';
  relayConfigured: boolean;
  relayDailyMbCap: number;
  relayUsedBytes: number;
  relayRemainingBytes: number;
  relayDayUtc: string;
  sabrEnabled: boolean;
}
