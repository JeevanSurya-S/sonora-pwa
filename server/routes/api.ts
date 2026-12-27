import { Router, type Request, type Response, type NextFunction } from 'express';
import type { AppConfig } from '../config.js';
import type { HealthResponse } from '../../src/shared/types.js';
import { isValidPlaylistId, isValidVideoId, parseYouTubeInput } from '../../src/shared/youtubeUrl.js';
import { AppError } from '../utils/errors.js';
import type { ProcessRunner } from '../services/processRunner.js';
import type { SearchService } from '../services/searchService.js';
import type { StreamService } from '../services/streamService.js';
import type { SponsorBlockService } from '../services/sponsorBlockService.js';
import type { SponsorBlockTempService } from '../services/sponsorBlockTempService.js';
import { proxyDirectStream, proxyTempFileWithRange } from '../services/rangeProxy.js';

export interface ApiDeps {
  config: AppConfig;
  runner: ProcessRunner;
  searchService: SearchService;
  streamService: StreamService;
  sponsorBlockService: SponsorBlockService;
  sponsorBlockTempService: SponsorBlockTempService;
  fetchFn?: typeof fetch;
}

function parseCategoriesQuery(raw: unknown): string[] | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  return raw
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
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
        youtubeApiConfigured: Boolean(config.youtubeApiKey),
      };
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get('/search', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q) {
        throw new AppError(400, 'INVALID_QUERY', 'Missing search query parameter "q".', false);
      }

      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 15;
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, rawLimit)) : 15;
      const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken.trim() : undefined;

      const controller = new AbortController();
      req.once('close', () => {
        if (!res.writableEnded) controller.abort();
      });

      const result = await searchService.searchVideos(q, {
        limit,
        pageToken,
        signal: controller.signal,
      });

      if (result.fallbackUsed) {
        res.setHeader('X-Search-Fallback', 'yt-dlp');
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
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
        // Skip slow ffmpeg rewrite if SponsorBlock reports zero matching segments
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
