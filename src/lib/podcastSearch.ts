import type { PodcastShow } from '../shared/types.ts';

interface ItunesSearchResult {
  collectionId?: number;
  collectionName?: string;
  trackName?: string;
  artistName?: string;
  artworkUrl600?: string;
  artworkUrl100?: string;
  primaryGenreName?: string;
  trackCount?: number;
  feedUrl?: string;
}

function toHttpsUrl(raw: string | undefined): string {
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return parsed.toString();
  } catch {
    // ignore
  }
  return '';
}

/**
 * Searches podcasts directly via iTunes Search API (CORS-enabled, zero API key).
 */
export async function searchItunesPodcasts(
  term: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<PodcastShow[]> {
  const cleaned = term.trim();
  if (!cleaned) return [];

  const limit = Math.max(1, Math.min(30, options.limit ?? 20));
  const url = `https://itunes.apple.com/search?media=podcast&limit=${limit}&term=${encodeURIComponent(cleaned)}`;
  const res = await fetch(url, { signal: options.signal });
  if (!res.ok) {
    throw new Error(`Podcast search failed (HTTP ${res.status}).`);
  }

  const json = (await res.json()) as { results?: ItunesSearchResult[] };
  const nowIso = new Date().toISOString();
  const seen = new Set<string>();
  const shows: PodcastShow[] = [];

  for (const item of json.results ?? []) {
    if (!item || typeof item.collectionId !== 'number') continue;
    const collectionId = String(item.collectionId);
    if (!/^\d{1,15}$/.test(collectionId) || seen.has(collectionId)) continue;
    // Skip entries without an RSS feedUrl (cannot be played directly)
    if (item.feedUrl !== undefined && !item.feedUrl) continue;
    seen.add(collectionId);

    shows.push({
      collectionId,
      title: (item.collectionName ?? item.trackName ?? `Show ${collectionId}`).trim(),
      publisher: (item.artistName ?? 'Unknown publisher').trim(),
      artwork: toHttpsUrl(item.artworkUrl600 ?? item.artworkUrl100),
      genre: typeof item.primaryGenreName === 'string' ? item.primaryGenreName : undefined,
      trackCount: typeof item.trackCount === 'number' ? item.trackCount : undefined,
      addedAt: nowIso,
    });
  }

  return shows;
}

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'of',
  'with',
  'for',
  'podcast',
  'podcasts',
  'show',
  'official',
  'channel',
  'youtube',
  'clips',
  'media',
  'network',
  'audio',
  'tv',
  'radio',
  'live',
  'hd',
]);

function normalizeTokens(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function normalizeCompact(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Picks the strongest matching podcast show for a YouTube channel title,
 * returning null when no candidate is a credible match (avoiding random false positives).
 */
export function pickBestPodcastMatch(
  channelTitle: string,
  candidates: PodcastShow[],
): PodcastShow | null {
  const chanCompact = normalizeCompact(channelTitle);
  const chanTokens = normalizeTokens(channelTitle);
  if (!chanCompact || candidates.length === 0) return null;

  let best: { show: PodcastShow; score: number } | null = null;

  for (const show of candidates) {
    const titleCompact = normalizeCompact(show.title);
    const pubCompact = normalizeCompact(show.publisher);
    const titleTokens = normalizeTokens(show.title);
    const pubTokens = normalizeTokens(show.publisher);

    let score = 0;

    if (titleCompact === chanCompact || titleCompact === `${chanCompact}podcast`) {
      score = 100;
    } else if (pubCompact === chanCompact && titleCompact.includes(chanCompact)) {
      score = 92;
    } else if (pubCompact === chanCompact) {
      score = 78;
    } else if (chanCompact.length >= 5 && (titleCompact.includes(chanCompact) || chanCompact.includes(titleCompact))) {
      score = 70;
    } else if (chanTokens.length > 0) {
      const candidateSet = new Set([...titleTokens, ...pubTokens]);
      let overlap = 0;
      for (const tok of chanTokens) {
        if (candidateSet.has(tok)) overlap += 1;
      }
      const ratio = overlap / chanTokens.length;
      if (overlap >= 1 && ratio >= 0.6) {
        score = Math.round(50 + ratio * 25);
      }
      // Single meaningful token exact match in title
      if (chanTokens.length === 1 && titleTokens.includes(chanTokens[0]!)) {
        score = Math.max(score, 68);
      }
    }

    if (score >= 65 && (!best || score > best.score)) {
      best = { show, score };
    }
  }

  return best?.show ?? null;
}

export async function suggestPodcastForChannel(
  channelTitle: string,
  signal?: AbortSignal,
): Promise<PodcastShow | null> {
  const results = await searchItunesPodcasts(channelTitle, { limit: 6, signal });
  return pickBestPodcastMatch(channelTitle, results);
}
