import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { loadConfig, type AppConfig } from './config.js';
import { defaultProcessRunner, type ProcessRunner } from './services/processRunner.js';
import { createCookiesService, type CookiesService } from './services/cookiesService.js';
import { createChannelService, type ChannelService } from './services/channelService.js';
import { createFeedService, type FeedService } from './services/feedService.js';
import { createSearchService, type SearchService } from './services/searchService.js';
import { createStreamService, type StreamService } from './services/streamService.js';
import { createSponsorBlockService, type SponsorBlockService } from './services/sponsorBlockService.js';
import {
  createSponsorBlockTempService,
  type SponsorBlockTempService,
} from './services/sponsorBlockTempService.js';
import { createApiRouter } from './routes/api.js';
import { AppError } from './utils/errors.js';

export interface AppOverrides {
  config?: AppConfig;
  runner?: ProcessRunner;
  cookiesService?: CookiesService;
  channelService?: ChannelService;
  feedService?: FeedService;
  searchService?: SearchService;
  streamService?: StreamService;
  sponsorBlockService?: SponsorBlockService;
  sponsorBlockTempService?: SponsorBlockTempService;
  fetchFn?: typeof fetch;
  enablePoller?: boolean;
}

export interface CreatedApp {
  app: Express;
  config: AppConfig;
  cleanup: () => void;
}

export function createApp(overrides: AppOverrides = {}): CreatedApp {
  const config = overrides.config ?? loadConfig();
  const runner = overrides.runner ?? defaultProcessRunner;
  const fetchFn = overrides.fetchFn ?? fetch;

  const cookiesService = overrides.cookiesService ?? createCookiesService(config);
  const channelService = overrides.channelService ?? createChannelService(config, runner, cookiesService, fetchFn);
  const feedService = overrides.feedService ?? createFeedService(config, channelService, runner, cookiesService, fetchFn);
  const searchService = overrides.searchService ?? createSearchService(config, runner, cookiesService, fetchFn);
  const streamService = overrides.streamService ?? createStreamService(config, runner, cookiesService);
  const sponsorBlockService = overrides.sponsorBlockService ?? createSponsorBlockService(config, fetchFn);
  const sponsorBlockTempService =
    overrides.sponsorBlockTempService ?? createSponsorBlockTempService(config, runner, cookiesService);

  if (overrides.enablePoller) {
    feedService.startPoller();
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  // Lightweight security & CORS headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (config.allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', config.allowedOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, X-Stream-Mode');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(
    '/api',
    createApiRouter({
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
    }),
  );

  // Unknown API route -> JSON 404 (never fall through to SPA HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'API endpoint not found.',
      code: 'UNAVAILABLE',
      retryable: false,
    });
  });

  // Serve built frontend static assets with strict Service Worker & Manifest headers
  const staticDir = config.staticDir;
  if (fs.existsSync(staticDir)) {
    app.use(
      express.static(staticDir, {
        index: false,
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (base === 'sw.js') {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Service-Worker-Allowed', '/');
          } else if (base === 'manifest.webmanifest') {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (base === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );

    // Express 5-safe SPA fallback middleware
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexFile = path.join(staticDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexFile);
        return;
      }
      next();
    });
  }

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof AppError) {
      res.status(err.status).json(err.toBody());
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error.';
    res.status(500).json({
      error: message,
      code: 'UPSTREAM_ERROR',
      retryable: true,
    });
  });

  return {
    app,
    config,
    cleanup: () => {
      feedService.stopPoller();
      sponsorBlockTempService.dispose();
    },
  };
}
