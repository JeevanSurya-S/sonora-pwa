import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { CookiesStatusResponse } from '../../src/shared/types.js';
import { AppError } from '../utils/errors.js';

const MAX_COOKIES_BYTES = 256 * 1024;

export interface CookiesService {
  getActiveCookiesPath(): { path: string; source: 'env' | 'data-file' } | null;
  getStatus(): CookiesStatusResponse;
  saveCookies(rawText: string): CookiesStatusResponse;
  clearCookies(): CookiesStatusResponse;
}

export function createCookiesService(config: AppConfig): CookiesService {
  const dataCookiesPath = path.join(config.dataDir, 'cookies.txt');

  function fileHasContent(filePath: string): boolean {
    try {
      const stat = fs.statSync(filePath);
      return stat.isFile() && stat.size > 0;
    } catch {
      return false;
    }
  }

  function countLines(filePath: string): number {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return content.split(/\r?\n/).filter((l) => l.trim().length > 0 && !l.trim().startsWith('#')).length;
    } catch {
      return 0;
    }
  }

  function getActiveCookiesPath(): { path: string; source: 'env' | 'data-file' } | null {
    if (config.ytdlpCookiesFile && fileHasContent(config.ytdlpCookiesFile)) {
      return { path: config.ytdlpCookiesFile, source: 'env' };
    }
    if (fileHasContent(dataCookiesPath)) {
      return { path: dataCookiesPath, source: 'data-file' };
    }
    return null;
  }

  return {
    getActiveCookiesPath,

    getStatus(): CookiesStatusResponse {
      const active = getActiveCookiesPath();
      if (!active) {
        return { configured: false, source: 'none', lineCount: 0, updatedAt: null };
      }
      let updatedAt: string | null = null;
      try {
        updatedAt = fs.statSync(active.path).mtime.toISOString();
      } catch {
        // ignore
      }
      return {
        configured: true,
        source: active.source,
        lineCount: countLines(active.path),
        updatedAt,
      };
    },

    saveCookies(rawText: string): CookiesStatusResponse {
      const normalized = rawText.replace(/\r\n/g, '\n').trim();
      if (!normalized) {
        throw new AppError(400, 'INVALID_COOKIES', 'Cookies text cannot be empty.', false);
      }
      if (Buffer.byteLength(normalized, 'utf8') > MAX_COOKIES_BYTES) {
        throw new AppError(400, 'INVALID_COOKIES', 'Cookies payload exceeds 256 KB limit.', false);
      }

      const content = normalized.startsWith('# Netscape HTTP Cookie File')
        ? `${normalized}\n`
        : `# Netscape HTTP Cookie File\n${normalized}\n`;

      fs.mkdirSync(config.dataDir, { recursive: true });
      const tmpPath = `${dataCookiesPath}.tmp.${Date.now()}`;
      fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, dataCookiesPath);

      return this.getStatus();
    },

    clearCookies(): CookiesStatusResponse {
      try {
        if (fs.existsSync(dataCookiesPath)) {
          fs.unlinkSync(dataCookiesPath);
        }
      } catch {
        // ignore
      }
      return this.getStatus();
    },
  };
}
