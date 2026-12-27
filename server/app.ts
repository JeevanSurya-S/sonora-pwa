import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { loadConfig, type AppConfig } from './config.js';
import { createChannelService, type ChannelService } from './services/channelService.js';
import { createFeedService, type FeedService } from './services/feedService.js';
import { createSearchService, type SearchService } from './services/searchService.js';
import { createInstancesService, type InstancesService } from './services/instancesService.js';
import { createRelayService, type RelayService } from './services/relayService.js';
import { createApiRouter } from './routes/api.js';
import { AppError } from './utils/errors.js';

export interface AppOverrides {
  config?: AppConfig;
  channelService?: ChannelService;
  feedService?: FeedService;
  searchService?: SearchService;
  instancesService?: InstancesService;
  relayService?: RelayService;
  fetchFn?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  nowFn?: () => number;
}

export interface CreatedApp {
  app: Express;
  config: AppConfig;
  cleanup: () => void;
}

export function createApp(overrides: AppOverrides = {}): CreatedApp {
  const config = overrides.config ?? loadConfig();
  const fetchFn = overrides.fetchFn ?? fetch;

  const channelService = overrides.channelService ?? createChannelService(fetchFn);
  const feedService = overrides.feedService ?? createFeedService(config, fetchFn, overrides.nowFn);
  const searchService = overrides.searchService ?? createSearchService(fetchFn);
  const instancesService =
    overrides.instancesService ??
    createInstancesService(config, fetchFn, overrides.lookupFn, overrides.nowFn);
  const relayService =
    overrides.relayService ??
    createRelayService({
      config,
      fetchFn,
      lookupFn: overrides.lookupFn,
      nowFn: overrides.nowFn,
    });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (config.allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', config.allowedOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, X-Sonora-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, X-Sonora-Relay-Remaining');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Mount locked-down stateless relay BEFORE express.json() so raw protobuf bodies pass through intact
  app.all(
    '/api/relay',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req: Request, res: Response, next: NextFunction) => {
      relayService.handle(req, res).catch(next);
    },
  );

  app.use(express.json({ limit: '512kb' }));

  app.use(
    '/api',
    createApiRouter({
      config,
      searchService,
      channelService,
      feedService,
      instancesService,
      relayService,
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
    cleanup: () => {},
  };
}
