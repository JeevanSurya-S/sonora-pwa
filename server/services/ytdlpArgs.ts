import type { AppConfig } from '../config.js';
import type { CookiesService } from './cookiesService.js';

/**
 * Centralized yt-dlp argument builder hardened for datacenter IPs without cookies.
 * Always passes --js-runtimes node, -4 (force IPv4), --sleep-requests 1, and player_client rotation.
 * Callers must append "--" before any user-controlled URL or search query.
 */
export function buildYtDlpBaseArgs(
  config: AppConfig,
  cookiesService?: CookiesService,
): string[] {
  const args: string[] = [];

  if (config.ytdlpJsRuntime) {
    args.push('--js-runtimes', config.ytdlpJsRuntime);
  }

  // Force IPv4 & gentle request pacing to minimize datacenter bot checks
  args.push('-4', '--sleep-requests', '1');

  if (config.ytdlpPlayerClients) {
    args.push('--extractor-args', `youtube:player_client=${config.ytdlpPlayerClients}`);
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
