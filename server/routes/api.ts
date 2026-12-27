import { Router, type Request, type Response, type NextFunction } from 'express';
import type { AppConfig } from '../config.js';
import type { HealthResponse, SearchRecency } from '../../src/shared/types.js';
import { isValidPlaylistId, isValidVideoId, parseYouTubeInput } from '../../src/shared/youtubeUrl.js';
import { AppError } from '../utils/errors.js';
import type { ProcessRunner } from '../services/processRunner.js';
import type { SearchService } from '../services/searchService.js';
import type { ChannelService } from '../services/channelService.js';
import type { FeedService } from '../services/feedService.js';
import type { PodcastService } from '../services/podcastService.js';
import type { CookiesService } from '../services/cookiesService.js';

export interface ApiDeps {
  config: AppConfig;
  runner: ProcessRunner;
  searchService: SearchService;
  channelService: ChannelService;
  feedService: FeedService;
  podcastService: PodcastService;
  cookiesService: CookiesService;
}

function parseMaxAgeHours(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return fallback;
}

function parseExcludeShorts(raw: unknown): boolean | undefined {
  if (raw === true || raw === '1' || raw === 'true') return true;
  if (raw === false || raw === '0' || raw === 'false') return false;
  return undefined;
}

function parseSearchRecency(raw: unknown): SearchRecency {
  if (raw === 'today' || raw === 'week' || raw === 'month') return raw;
  return 'all';
}

async function probeVersion(runner: ProcessRunner, binary: string, args: string[]): Promise<string | null> {
  try {
    const res = await runner.run(binary, args, { timeoutMs: 4000 });
    if (res.exitCode !== 0) return null;
    const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0]?.trim() ?? '';
    return firstLine || 'installed';
  } catch {
    return null;
  }
}

export function createApiRouter(deps: ApiDeps): Router {
  const router = Router();
  const {
    config,
    runner,
    searchService,
    channelService,
    feedService,
    podcastService,
    cookiesService,
  } = deps;

  router.get('/health', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const [ytdlpVersion, ffmpegVersion] = await Promise.all([
        probeVersion(runner, config.ytdlpPath, ['--version']),
        probeVersion(runner, config.ffmpegPath, ['-version']),
      ]);

      const payload: HealthResponse = {
        status: 'ok',
        ytdlp: Boolean(ytdlpVersion),
        ytdlpVersion,
        ffmpeg: Boolean(ffmpegVersion),
        ffmpegVersion,
        cookiesConfigured: cookiesService.getStatus().configured,
        proxyConfigured: Boolean(config.ytdlpProxy),
      };
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  // Read-only podcast episodes lookup by iTunes collectionId (never accepts raw URLs)
  router.get('/episodes', async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.query.url !== undefined || req.query.feedUrl !== undefined) {
        throw new AppError(400, 'INVALID_QUERY', 'Raw URLs are not accepted; pass iTunes collectionIds via "ids".', false);
      }

      const rawIds = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
      const maxAgeHours = parseMaxAgeHours(req.query.maxAgeHours, config.feedMaxAgeHours);
      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : NaN;
      const limitPerShow = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, rawLimit) : null;

      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);

      try {
        const result = await podcastService.getEpisodes(rawIds, {
          maxAgeHours,
          limitPerShow,
          signal: controller.signal,
        });
        res.setHeader('Cache-Control', 'public, max-age=60');
        res.json(result);
      } finally {
        res.removeListener('close', onClose);
      }
    } catch (err) {
      next(err);
    }
  });

  // The server keeps no subscriptions and takes no writes: the list lives on the phone.
  router.post('/channels/resolve', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as { input?: unknown } | undefined;
      const input = typeof body?.input === 'string' ? body.input.trim().slice(0, 300) : '';
      if (!input) {
        throw new AppError(400, 'INVALID_CHANNEL', 'Missing channel URL, @handle, video link, or name.', false);
      }

      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);
      try {
        res.json({ channel: await channelService.resolveChannel(input, controller.signal) });
      } finally {
        res.removeListener('close', onClose);
      }
    } catch (err) {
      next(err);
    }
  });

  router.get('/feed', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
      const feed = await feedService.getFeed(ids, {
        maxAgeHours: parseMaxAgeHours(req.query.maxAgeHours, config.feedMaxAgeHours),
        excludeShorts: parseExcludeShorts(req.query.excludeShorts),
        force: req.query.force === '1',
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(feed);
    } catch (err) {
      next(err);
    }
  });

  // Search, Resolve & Playlist (zero API key — YouTube HTML + yt-dlp fallback)
  router.get('/search', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q) {
        throw new AppError(400, 'INVALID_QUERY', 'Missing search query parameter "q".', false);
      }

      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 15;
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, rawLimit)) : 15;
      const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken.trim() : undefined;
      const recency = parseSearchRecency(req.query.recency);

      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);

      try {
        const result = await searchService.searchVideos(q, {
          limit,
          pageToken,
          recency,
          signal: controller.signal,
        });

        res.setHeader('Cache-Control', 'no-store');
        res.json(result);
      } finally {
        res.removeListener('close', onClose);
      }
    } catch (err) {
      next(err);
    }
  });

  router.get('/resolve', async (req: Request, res: Response, next: NextFunction) => {
    try {
      let videoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';

      if (!videoId && rawUrl) {
        const parsed = parseYouTubeInput(rawUrl);
        if (parsed.kind === 'video') {
          videoId = parsed.videoId;
        } else if (parsed.kind === 'playlist') {
          const playlist = await searchService.resolvePlaylist(parsed.playlistId);
          res.json({ kind: 'playlist', playlist });
          return;
        } else {
          throw new AppError(400, 'INVALID_ID', 'Could not detect a valid YouTube video or playlist URL.', false);
        }
      }

      if (!isValidVideoId(videoId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube video ID.', false);
      }

      const track = await searchService.resolveVideo(videoId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ kind: 'video', track });
    } catch (err) {
      next(err);
    }
  });

  router.get('/playlist', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const listParam = typeof req.query.list === 'string' ? req.query.list.trim() : '';
      if (!isValidPlaylistId(listParam)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube playlist ID.', false);
      }

      const playlist = await searchService.resolvePlaylist(listParam);
      res.setHeader('Cache-Control', 'no-store');
      res.json(playlist);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
