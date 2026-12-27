import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AppConfig } from '../config.js';
import type { HealthResponse, SearchRecency } from '../../src/shared/types.js';
import { isValidVideoId, parseYouTubeInput } from '../../src/shared/youtubeUrl.js';
import { AppError } from '../utils/errors.js';
import type { SearchService } from '../services/searchService.js';
import type { ChannelService } from '../services/channelService.js';
import type { FeedService } from '../services/feedService.js';
import type { InstancesService } from '../services/instancesService.js';
import type { RelayService } from '../services/relayService.js';

export interface ApiDeps {
  config: AppConfig;
  searchService: SearchService;
  channelService: ChannelService;
  feedService: FeedService;
  instancesService: InstancesService;
  relayService: RelayService;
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

export function createApiRouter(deps: ApiDeps): Router {
  const router = Router();
  const { config, searchService, channelService, feedService, instancesService, relayService } = deps;

  router.get('/health', (_req: Request, res: Response) => {
    const stats = relayService.getStats();
    const payload: HealthResponse = {
      status: 'ok',
      relayConfigured: stats.configured,
      relayDailyMbCap: stats.dailyMbCap,
      relayUsedBytes: stats.usedBytes,
      relayRemainingBytes: stats.remainingBytes,
      relayDayUtc: stats.dayUtc,
      sabrEnabled: config.sabrEnabled && stats.configured,
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  });

  // Read-only, 24h-cached upstream Piped + Invidious registry merge
  router.get('/instances', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);
      try {
        const result = await instancesService.getInstances({
          force: req.query.force === '1',
          signal: controller.signal,
        });
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.json(result);
      } finally {
        res.removeListener('close', onClose);
      }
    } catch (err) {
      next(err);
    }
  });

  // Read-only channel resolution (zero unauthenticated write endpoints)
  router.get('/channels/resolve', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = typeof req.query.input === 'string' ? req.query.input.trim().slice(0, 300) : '';
      if (!input) {
        throw new AppError(
          400,
          'INVALID_CHANNEL',
          'Missing query parameter "input" (channel URL, @handle, video link, or name).',
          false,
        );
      }

      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);
      try {
        const channel = await channelService.resolveChannel(input, controller.signal);
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.json({ channel });
      } finally {
        res.removeListener('close', onClose);
      }
    } catch (err) {
      next(err);
    }
  });

  // Stateless YouTube Atom RSS feed (max 20 IDs, 72h default, drops undated)
  router.get('/feed', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);
      try {
        const feed = await feedService.getFeed(ids, {
          maxAgeHours: parseMaxAgeHours(req.query.maxAgeHours, config.feedMaxAgeHours),
          excludeShorts: parseExcludeShorts(req.query.excludeShorts),
          force: req.query.force === '1',
          signal: controller.signal,
        });
        res.setHeader('Cache-Control', 'no-store');
        res.json(feed);
      } finally {
        res.removeListener('close', onClose);
      }
    } catch (err) {
      next(err);
    }
  });

  // Newest-first YouTube HTML ytInitialData search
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

  // Lightweight read-only video metadata lookup for pasted links
  router.get('/resolve', async (req: Request, res: Response, next: NextFunction) => {
    try {
      let videoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';

      if (!videoId && rawUrl) {
        const parsed = parseYouTubeInput(rawUrl);
        if (parsed.kind === 'video') {
          videoId = parsed.videoId;
        } else {
          throw new AppError(400, 'INVALID_ID', 'Could not detect a valid YouTube video URL.', false);
        }
      }

      if (!isValidVideoId(videoId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube video ID.', false);
      }

      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);
      try {
        const track = await searchService.resolveVideo(videoId, controller.signal);
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.json({ kind: 'video', track });
      } finally {
        res.removeListener('close', onClose);
      }
    } catch (err) {
      next(err);
    }
  });

  return router;
}
