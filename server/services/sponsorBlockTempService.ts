import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { SponsorBlockCategory } from '../../src/shared/types.js';
import { isValidVideoId } from '../../src/shared/youtubeUrl.js';
import { AppError, classifyYtDlpError } from '../utils/errors.js';
import type { ProcessRunner } from './processRunner.js';
import type { CookiesService } from './cookiesService.js';
import { buildYtDlpBaseArgs } from './ytdlpArgs.js';
import { sanitizeCategories } from './sponsorBlockService.js';

export interface TempAudioEntry {
  key: string;
  videoId: string;
  categories: SponsorBlockCategory[];
  filePath: string;
  contentLength: number;
  contentType: string;
  createdAt: number;
  expiresAt: number;
}

export interface SponsorBlockTempService {
  prepareRemovedTrack(
    videoId: string,
    categories: readonly string[],
    options?: { forceRefresh?: boolean; signal?: AbortSignal },
  ): Promise<TempAudioEntry>;
  cleanupExpired(now?: number): number;
  cleanupAll(): void;
  getStats(): { count: number; tmpDir: string; keys: string[] };
  dispose(): void;
}

export function createSponsorBlockTempService(
  config: AppConfig,
  runner: ProcessRunner,
  cookiesService?: CookiesService,
): SponsorBlockTempService {
  const entries = new Map<string, TempAudioEntry>();
  const inflight = new Map<string, Promise<TempAudioEntry>>();

  function ensureDir() {
    fs.mkdirSync(config.sponsorBlockTmpDir, { recursive: true });
  }

  function safeUnlink(filePath: string) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Ignore already-deleted files
    }
  }

  function purgeOrphansOnStartup() {
    try {
      if (!fs.existsSync(config.sponsorBlockTmpDir)) return;
      const now = Date.now();
      for (const name of fs.readdirSync(config.sponsorBlockTmpDir)) {
        const fullPath = path.join(config.sponsorBlockTmpDir, name);
        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile()) continue;
          const isTempPart = name.includes('.part') || name.includes('.ytdl') || name.includes('.pending.');
          const isExpired = now - stat.mtimeMs >= config.sponsorBlockTmpTtlMs;
          if (isTempPart || isExpired) {
            safeUnlink(fullPath);
          }
        } catch {
          // Ignore races
        }
      }
    } catch {
      // Ignore missing/unreadable temp dir on boot
    }
  }

  function cleanupExpired(now = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of entries.entries()) {
      if (entry.expiresAt <= now || !fs.existsSync(entry.filePath)) {
        safeUnlink(entry.filePath);
        entries.delete(key);
        removed += 1;
      }
    }

    // Also sweep stray files older than TTL inside the dedicated temp folder
    try {
      if (fs.existsSync(config.sponsorBlockTmpDir)) {
        const trackedPaths = new Set([...entries.values()].map((e) => e.filePath));
        for (const name of fs.readdirSync(config.sponsorBlockTmpDir)) {
          const fullPath = path.join(config.sponsorBlockTmpDir, name);
          if (trackedPaths.has(fullPath)) continue;
          try {
            const stat = fs.statSync(fullPath);
            if (stat.isFile() && now - stat.mtimeMs >= config.sponsorBlockTmpTtlMs) {
              safeUnlink(fullPath);
              removed += 1;
            }
          } catch {
            // Ignore races
          }
        }
      }
    } catch {
      // Ignore fs errors
    }

    return removed;
  }

  function evictIfNeeded() {
    while (entries.size >= config.sponsorBlockTmpMaxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = entries.get(oldestKey);
      if (oldest) safeUnlink(oldest.filePath);
      entries.delete(oldestKey);
    }
  }

  function cleanupAll() {
    for (const entry of entries.values()) {
      safeUnlink(entry.filePath);
    }
    entries.clear();
    try {
      if (fs.existsSync(config.sponsorBlockTmpDir)) {
        for (const name of fs.readdirSync(config.sponsorBlockTmpDir)) {
          safeUnlink(path.join(config.sponsorBlockTmpDir, name));
        }
      }
    } catch {
      // Ignore cleanup errors during shutdown
    }
  }

  purgeOrphansOnStartup();

  const sweepIntervalMs = Math.max(5_000, Math.min(60_000, Math.floor(config.sponsorBlockTmpTtlMs / 2)));
  const sweepTimer = setInterval(() => cleanupExpired(), sweepIntervalMs);
  sweepTimer.unref();

  return {
    async prepareRemovedTrack(videoId, requestedCategories, options = {}): Promise<TempAudioEntry> {
      if (!isValidVideoId(videoId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube video ID.', false);
      }

      const categories = sanitizeCategories(requestedCategories);
      const catHash = crypto.createHash('sha256').update(categories.join(',')).digest('hex').slice(0, 8);
      const key = `${videoId}_${catHash}`;
      const now = Date.now();

      cleanupExpired(now);

      if (!options.forceRefresh) {
        const cached = entries.get(key);
        if (cached && cached.expiresAt > now && fs.existsSync(cached.filePath)) {
          return cached;
        }
      } else {
        const existing = entries.get(key);
        if (existing) {
          safeUnlink(existing.filePath);
          entries.delete(key);
        }
      }

      const pending = inflight.get(key);
      if (pending) return pending;

      const job = (async (): Promise<TempAudioEntry> => {
        ensureDir();
        evictIfNeeded();

        const nonce = crypto.randomBytes(6).toString('hex');
        const outputTemplate = path.join(config.sponsorBlockTmpDir, `${key}.pending.${nonce}.%(ext)s`);
        const expectedM4a = path.join(config.sponsorBlockTmpDir, `${key}.pending.${nonce}.m4a`);
        const finalPath = path.join(config.sponsorBlockTmpDir, `${key}.m4a`);

        const args = [
          ...buildYtDlpBaseArgs(config, cookiesService),
          '--no-playlist',
          '--no-warnings',
          '--no-part',
          '-f',
          'bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio',
          '-x',
          '--audio-format',
          'm4a',
          '--sponsorblock-remove',
          categories.join(','),
          ...(config.ffmpegPath.includes(path.sep) ? ['--ffmpeg-location', config.ffmpegPath] : []),
          '-o',
          outputTemplate,
          '--',
          `https://www.youtube.com/watch?v=${videoId}`,
        ];

        try {
          const result = await runner.run(config.ytdlpPath, args, {
            timeoutMs: Math.max(config.processTimeoutMs, 120_000),
            signal: options.signal,
          });

          if (result.exitCode !== 0) {
            throw classifyYtDlpError(
              result.stderr,
              'Failed to prepare SponsorBlock-trimmed audio stream.',
            );
          }

          if (!fs.existsSync(expectedM4a)) {
            throw new AppError(
              502,
              'EXTRACTOR_ERROR',
              'SponsorBlock trim did not produce an m4a output file.',
              true,
            );
          }

          const statPending = fs.statSync(expectedM4a);
          if (statPending.size <= 0) {
            safeUnlink(expectedM4a);
            throw new AppError(502, 'EXTRACTOR_ERROR', 'Trimmed audio output was empty.', true);
          }

          fs.renameSync(expectedM4a, finalPath);
          const stat = fs.statSync(finalPath);
          const createdAt = Date.now();
          const entry: TempAudioEntry = {
            key,
            videoId,
            categories,
            filePath: finalPath,
            contentLength: stat.size,
            contentType: 'audio/mp4',
            createdAt,
            expiresAt: createdAt + config.sponsorBlockTmpTtlMs,
          };
          entries.set(key, entry);
          return entry;
        } catch (err) {
          safeUnlink(expectedM4a);
          // Clean any stray pending files matching nonce
          try {
            if (fs.existsSync(config.sponsorBlockTmpDir)) {
              for (const name of fs.readdirSync(config.sponsorBlockTmpDir)) {
                if (name.includes(`.pending.${nonce}.`)) {
                  safeUnlink(path.join(config.sponsorBlockTmpDir, name));
                }
              }
            }
          } catch {
            // Ignore cleanup errors
          }
          throw err;
        } finally {
          inflight.delete(key);
        }
      })();

      inflight.set(key, job);
      return job;
    },

    cleanupExpired,
    cleanupAll,

    getStats() {
      return {
        count: entries.size,
        tmpDir: config.sponsorBlockTmpDir,
        keys: [...entries.keys()],
      };
    },

    dispose() {
      clearInterval(sweepTimer);
      cleanupAll();
    },
  };
}
