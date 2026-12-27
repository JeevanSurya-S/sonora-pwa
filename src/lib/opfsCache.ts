/**
 * Lightweight browser OPFS audio cache for active tracks (with Blob URL fallback).
 * Keeps brief mobile network drops from stalling iOS lock-screen playback.
 */
const CACHE_DIR = 'sonora-audio-cache';
const MAX_CACHED_BYTES = 120 * 1024 * 1024; // 120 MB cap
const blobUrls = new Map<string, string>();

export function isOpfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage) &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

function safeFileName(videoId: string): string {
  return `${videoId.replace(/[^A-Za-z0-9_-]/g, '_')}.m4a`;
}

async function getCacheDir(): Promise<FileSystemDirectoryHandle | null> {
  if (!isOpfsSupported()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(CACHE_DIR, { create: true });
  } catch {
    return null;
  }
}

export async function getCachedAudioBlobUrl(videoId: string): Promise<string | null> {
  const existing = blobUrls.get(videoId);
  if (existing) return existing;

  const dir = await getCacheDir();
  if (!dir) return null;

  try {
    const fh = await dir.getFileHandle(safeFileName(videoId));
    const file = await fh.getFile();
    if (file.size < 1024) return null;
    const url = URL.createObjectURL(file);
    blobUrls.set(videoId, url);
    return url;
  } catch {
    return null;
  }
}

export async function cacheReadableStreamToOpfs(
  videoId: string,
  stream: ReadableStream<Uint8Array>,
  mimeType = 'audio/mp4',
  onProgress?: (bytes: number) => void,
): Promise<string> {
  const existing = blobUrls.get(videoId);
  if (existing) {
    URL.revokeObjectURL(existing);
    blobUrls.delete(videoId);
  }

  const reader = stream.getReader();
  const dir = await getCacheDir();
  let total = 0;

  if (dir) {
    try {
      const fh = await dir.getFileHandle(safeFileName(videoId), { create: true });
      const writable = await fh.createWritable();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > MAX_CACHED_BYTES) {
            throw new Error('Audio cache size cap reached (120 MB).');
          }
          await writable.write(value as unknown as BufferSource);
          onProgress?.(total);
        }
        await writable.close();
        const file = await fh.getFile();
        const url = URL.createObjectURL(file);
        blobUrls.set(videoId, url);
        return url;
      } catch (err) {
        await writable.abort().catch(() => {});
        await dir.removeEntry(safeFileName(videoId)).catch(() => {});
        throw err;
      }
    } finally {
      reader.releaseLock();
    }
  }

  // Fallback: in-memory Blob URL if OPFS is unavailable
  const chunks: BlobPart[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > MAX_CACHED_BYTES) {
        throw new Error('Audio buffer cap reached (120 MB).');
      }
      chunks.push(new Uint8Array(value));
      onProgress?.(total);
    }
  } finally {
    reader.releaseLock();
  }
  const url = URL.createObjectURL(new Blob(chunks, { type: mimeType }));
  blobUrls.set(videoId, url);
  return url;
}

export async function cacheUrlToOpfs(
  videoId: string,
  sourceUrl: string,
  signal?: AbortSignal,
  mimeType = 'audio/mp4',
): Promise<string | null> {
  if (!isOpfsSupported()) return null;
  try {
    const res = await fetch(sourceUrl, { signal });
    if (!res.ok || !res.body) return null;
    const len = Number.parseInt(res.headers.get('content-length') ?? '', 10);
    if (Number.isFinite(len) && len > MAX_CACHED_BYTES) return null;
    return await cacheReadableStreamToOpfs(videoId, res.body, mimeType);
  } catch {
    return null;
  }
}

export async function clearOpfsAudioCache(): Promise<void> {
  for (const url of blobUrls.values()) {
    URL.revokeObjectURL(url);
  }
  blobUrls.clear();
  const dir = await getCacheDir();
  if (!dir) return;
  try {
    // @ts-expect-error FileSystemDirectoryHandle.keys() exists on Chromium/Safari OPFS
    for await (const name of dir.keys()) {
      await dir.removeEntry(name).catch(() => {});
    }
  } catch {
    // ignore
  }
}
