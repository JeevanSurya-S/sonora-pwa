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

function normalizeCookiesContent(rawText: string): string {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  return normalized.startsWith('# Netscape HTTP Cookie File')
    ? `${normalized}\n`
    : `# Netscape HTTP Cookie File\n${normalized}\n`;
}

function writeSecretFileAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, targetPath);
  fs.chmodSync(targetPath, 0o600);
}

function decodeBase64Cookies(rawB64: string): string | null {
  const compact = rawB64.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 === 1) {
    return null;
  }
  try {
    const decoded = Buffer.from(compact, 'base64').toString('utf8').trim();
    if (!decoded) return null;
    if (Buffer.byteLength(decoded, 'utf8') > MAX_COOKIES_BYTES) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function createCookiesService(config: AppConfig): CookiesService {
  const dataCookiesPath = path.join(config.dataDir, 'cookies.txt');
  let b64CookiesPath: string | null = null;

  // Decode YTDLP_COOKIES_B64 on startup into /tmp/sonora-cookies.txt (0600) so cookies survive sleeps/redeploys
  if (config.ytdlpCookiesB64) {
    const decoded = decodeBase64Cookies(config.ytdlpCookiesB64);
    if (!decoded) {
      console.warn('[sonora] YTDLP_COOKIES_B64 is set but invalid or oversized; ignoring.');
    } else {
      try {
        const target = config.ytdlpCookiesB64Path || '/tmp/sonora-cookies.txt';
        writeSecretFileAtomic(target, normalizeCookiesContent(decoded));
        b64CookiesPath = target;
        console.log('[sonora] decoded YTDLP_COOKIES_B64 to cookies file (mode 0600).');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'write failed';
        console.warn(`[sonora] failed to write decoded YTDLP_COOKIES_B64: ${msg}`);
      }
    }
  }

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
    if (b64CookiesPath && fileHasContent(b64CookiesPath)) {
      return { path: b64CookiesPath, source: 'env' };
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

      writeSecretFileAtomic(dataCookiesPath, normalizeCookiesContent(normalized));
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
