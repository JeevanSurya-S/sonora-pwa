/**
 * Playback is handed to ytify (https://github.com/n-ce/ytify), which resolves audio in the
 * browser. YouTube blocks server-side extraction from cloud hosts such as Railway.
 */
export function listenUrl(videoId: string): string {
  return `https://ytify.pp.ua/?s=${encodeURIComponent(videoId)}`;
}
