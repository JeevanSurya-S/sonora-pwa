import { Router, type Request, type Response, type NextFunction } from 'express';
import type { AppConfig } from '../config.js';
import type { HealthResponse, SearchRecency } from '../../src/shared/types.js';
import { isValidPlaylistId, isValidVideoId, parseYouTubeInput } from '../../src/shared/youtubeUrl.js';
import { AppError } from '../utils/errors.js';
import type { ProcessRunner } from '../services/processRunner.js';
import type { SearchService } from '../services/searchService.js';
import type { StreamService } from '../services/streamService.js';
import type { SponsorBlockService } from '../services/sponsorBlockService.js';
import type { SponsorBlockTempService } from '../services/sponsorBlockTempService.js';
import type { ChannelService } from '../services/channelService.js';
import type { FeedService } from '../services/feedService.js';
import type { CookiesService } from '../services/cookiesService.js';
import { proxyDirectStream, proxyTempFileWithRange } from '../services/rangeProxy.js';

export interface ApiDeps {
  config: AppConfig;
  runner: ProcessRunner;
  searchService: SearchService;
  streamService: StreamService;
  sponsorBlockService: SponsorBlockService;
  sponsorBlockTempService: SponsorBlockTempService;
  channelService: ChannelService;
  feedService: FeedService;
  cookiesService: CookiesService;
  fetchFn?: typeof fetch;
}

function parseCategoriesQuery(raw: unknown): string[] | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  return raw
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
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
    streamService,
    sponsorBlockService,
    sponsorBlockTempService,
    channelService,
    feedService,
    cookiesService,
    fetchFn,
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
        channelCount: channelService.listChannels().length,
        cookiesConfigured: cookiesService.getStatus().configured,
        proxyConfigured: Boolean(config.ytdlpProxy),
      };
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  // Channels API (zero-account subscriptions stored in ./data/channels.json + localStorage sync)
  router.get('/channels', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ channels: channelService.listChannels() });
  });

  router.post('/channels', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as { input?: unknown; url?: unknown } | undefined;
      const input =
        typeof body?.input === 'string'
          ? body.input.trim()
          : typeof body?.url === 'string'
            ? body.url.trim()
            : '';
      if (!input) {
        throw new AppError(400, 'INVALID_CHANNEL', 'Missing channel URL, @handle, video link, or name.', false);
      }

      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);

      try {
        const channel = await channelService.addChannel(input, controller.signal);
        // Kick off an immediate non-blocking feed fetch for the newly added channel
        void feedService
          .refreshChannel(channel, { maxAgeHours: config.feedMaxAgeHours })
          .catch(() => {});
        res.status(201).json({ channel, channels: channelService.listChannels() });
      } finally {
        res.removeListener('close', onClose);
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/channels/sync', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as { channels?: unknown; maxAgeHours?: unknown; excludeShorts?: unknown } | undefined;
      if (!Array.isArray(body?.channels)) {
        throw new AppError(400, 'INVALID_CHANNEL', 'Request body must include a "channels" array.', false);
      }

      const channels = channelService.syncChannels(body.channels);
      const maxAgeHours = parseMaxAgeHours(body.maxAgeHours, config.feedMaxAgeHours);
      const excludeShorts = parseExcludeShorts(body.excludeShorts);

      if (channels.length > 0) {
        void feedService.refreshFeed({ maxAgeHours, excludeShorts });
      }
      res.json({ channels, syncedCount: channels.length });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/channels/:channelId', (req: Request, res: Response, next: NextFunction) => {
    try {
      const channelId = String(req.params.channelId ?? '').trim();
      const result = channelService.removeChannel(channelId);
      feedService.removeChannelItems(channelId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Automatic Feed API with rolling window purge
  router.get('/feed', (req: Request, res: Response) => {
    const maxAgeHours = parseMaxAgeHours(req.query.maxAgeHours, config.feedMaxAgeHours);
    const excludeShorts = parseExcludeShorts(req.query.excludeShorts);
    const channelId = typeof req.query.channelId === 'string' ? req.query.channelId.trim() : undefined;

    res.setHeader('Cache-Control', 'no-store');
    res.json(feedService.getFeed({ maxAgeHours, excludeShorts, channelId }));
  });

  router.post('/feed/refresh', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body ?? {}) as { maxAgeHours?: unknown; excludeShorts?: unknown };
      const maxAgeHours = parseMaxAgeHours(
        body.maxAgeHours ?? req.query.maxAgeHours,
        config.feedMaxAgeHours,
      );
      const excludeShorts = parseExcludeShorts(body.excludeShorts ?? req.query.excludeShorts);

      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once('close', onClose);

      try {
        const feed = await feedService.refreshFeed({
          maxAgeHours,
          excludeShorts,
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

  // Optional cookies.txt management for Settings paste box (never echoes cookie contents)
  router.get('/settings/cookies', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(cookiesService.getStatus());
  });

  router.post('/settings/cookies', (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as { cookies?: unknown } | undefined;
      const raw = typeof body?.cookies === 'string' ? body.cookies : '';
      const status = cookiesService.saveCookies(raw);
      streamService.clearCache();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/settings/cookies', (_req: Request, res: Response) => {
    const status = cookiesService.clearCookies();
    streamService.clearCache();
    res.json(status);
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

  router.get('/segments/:videoId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const videoId = String(req.params.videoId ?? '').trim();
      if (!isValidVideoId(videoId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube video ID.', false);
      }

      const categories = parseCategoriesQuery(req.query.categories);
      const forceRefresh = req.query.refresh === '1';

      const payload = await sponsorBlockService.getSegments(videoId, categories, { forceRefresh });
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  const handleStream = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const videoId = String(req.params.videoId ?? '').trim();
      if (!isValidVideoId(videoId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube video ID.', false);
      }

      const forceRefresh = req.query.refresh === '1';
      const startSecondsRaw = typeof req.query.t === 'string' ? Number.parseFloat(req.query.t) : 0;
      const startSeconds = Number.isFinite(startSecondsRaw) && startSecondsRaw > 0 ? startSecondsRaw : 0;
      const strictSb = req.query.sb === '1';

      if (strictSb) {
        const categories = parseCategoriesQuery(req.query.categories) ?? ['sponsor', 'selfpromo'];
        const segResp = await sponsorBlockService.getSegments(videoId, categories);
        if (segResp.segments.length > 0) {
          const entry = await sponsorBlockTempService.prepareRemovedTrack(videoId, categories, {
            forceRefresh,
          });
          await proxyTempFileWithRange(req, res, entry);
          return;
        }
      }

      await proxyDirectStream(req, res, {
        videoId,
        forceRefresh,
        startSeconds,
        config,
        streamService,
        runner,
        fetchFn,
      });
    } catch (err) {
      next(err);
    }
  };

  router.head('/stream/:videoId', handleStream);
  router.get('/stream/:videoId', handleStream);

  return router;
}
