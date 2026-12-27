import type { AppConfig } from '../config.js';
import type { CookiesService } from './cookiesService.js';

export interface YtDlpArgsOptions {
  /** Override player_client strategy (omit/empty/'default' uses yt-dlp's built-in default strategy). */
  playerClients?: string;
}

/**
 * Centralized yt-dlp argument builder hardened for datacenter IPs.
 * Passes --js-runtimes node, -4 (force IPv4), --sleep-requests 1, and lets yt-dlp use its
 * built-in default client strategy (with bundled bgutil PO token HTTP provider on 127.0.0.1:4416)
 * unless an explicit playerClients override is requested.
 * Callers must append "--" before any user-controlled URL or search query.
 */
export function buildYtDlpBaseArgs(
  config: AppConfig,
  cookiesService?: CookiesService,
  options?: YtDlpArgsOptions,
): string[] {
  const args: string[] = [];

  if (config.ytdlpJsRuntime) {
    args.push('--js-runtimes', config.ytdlpJsRuntime);
  }

  // Force IPv4 & gentle request pacing to minimize datacenter bot checks
  args.push('-4', '--sleep-requests', '1');

  const requestedClients = (options?.playerClients ?? config.ytdlpPlayerClients).trim();
  if (requestedClients && requestedClients.toLowerCase() !== 'default') {
    args.push('--extractor-args', `youtube:player_client=${requestedClients}`);
  }

  if (config.ytdlpProxy) {
    args.push('--proxy', config.ytdlpProxy);
  }

  const activeCookies = cookiesService?.getActiveCookiesPath();
  if (activeCookies) {
    args.push('--cookies', activeCookies.path);
  } else if (config.ytdlpCookiesFile) {
    args.push('--cookies', config.ytdlpCookiesFile);
  }

  return args;
}
