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

export interface SegmentsResponse {
  videoId: string;
  categories: SponsorBlockCategory[];
  segments: SponsorSegment[];
  cached: boolean;
  fallback: 'not_found' | 'timeout' | 'error' | null;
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

export interface ChannelPodcastLink {
  status: 'confirmed' | 'none';
  collectionId?: string;
  title?: string;
  publisher?: string;
  artwork?: string;
}

export interface ChannelSubscription {
  channelId: string;
  handle: string | null;
  title: string;
  avatar: string;
  url: string;
  addedAt: string;
  podcast?: ChannelPodcastLink;
}

export interface PodcastShow {
  collectionId: string;
  title: string;
  publisher: string;
  artwork: string;
  genre?: string;
  trackCount?: number;
  addedAt: string;
}

export interface PodcastEpisode {
  id: string;
  collectionId: string;
  showTitle: string;
  publisher: string;
  title: string;
  publishedAt: string | null;
  duration: number;
  artwork: string;
  audioUrl: string;
  audioType: string;
}

export interface EpisodeQueueItem extends PodcastEpisode {
  queueId: string;
}

export interface EpisodesError {
  collectionId: string;
  title: string;
  error: string;
}

export interface EpisodesResponse {
  episodes: PodcastEpisode[];
  shows: Record<string, PodcastShow>;
  fetchedAt: string;
  maxAgeHours: number;
  limitPerShow: number | null;
  errors: EpisodesError[];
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
  polling: boolean;
  maxAgeHours: number;
  excludeShorts: boolean;
  channelCount: number;
  errors: FeedError[];
}

export interface ChannelsResponse {
  channels: ChannelSubscription[];
}

export interface CookiesStatusResponse {
  configured: boolean;
  source: 'env' | 'data-file' | 'none';
  lineCount: number;
  updatedAt: string | null;
}

export interface SearchResponse {
  query: string;
  source: 'youtube-html' | 'yt-dlp';
  recency?: SearchRecency;
  items: Track[];
  nextPageToken: string | null;
  hasMore: boolean;
  limit: number;
}

export interface PlaylistResponse {
  playlistId: string;
  title: string;
  channel: string;
  items: Track[];
  truncated: boolean;
  totalCount: number;
}

export type ApiErrorCode =
  | 'INVALID_ID'
  | 'INVALID_URL'
  | 'INVALID_QUERY'
  | 'INVALID_CHANNEL'
  | 'INVALID_COOKIES'
  | 'DRM_PROTECTED'
  | 'PRIVATE_VIDEO'
  | 'UNAVAILABLE'
  | 'LIVE_UNSUPPORTED'
  | 'RATE_LIMITED'
  | 'EXTRACTOR_ERROR'
  | 'UPSTREAM_ERROR'
  | 'RANGE_NOT_SATISFIABLE';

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
  strictLockScreenMode: boolean;
}

export const DEFAULT_SPONSORBLOCK_SETTINGS: SponsorBlockSettings = {
  enabled: true,
  categories: ['sponsor', 'selfpromo'],
  strictLockScreenMode: false,
};

export interface HealthResponse {
  status: 'ok';
  ytdlp: boolean;
  ytdlpVersion: string | null;
  ffmpeg: boolean;
  ffmpegVersion: string | null;
  cookiesConfigured: boolean;
  proxyConfigured: boolean;
}
