import fs from 'node:fs';
import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import type { AppConfig } from '../config.js';
import { AppError } from '../utils/errors.js';
import type { ProcessRunner } from './processRunner.js';
import type { ResolvedStream, StreamService } from './streamService.js';
import type { TempAudioEntry } from './sponsorBlockTempService.js';

export interface ParsedByteRange {
  start: number;
  end: number;
  length: number;
}

/**
 * Parses a single HTTP Range header of the form "bytes=start-end", "bytes=start-", or "bytes=-suffix".
 * Returns null if the header is invalid or unsatisfiable for the given totalSize.
 */
export function parseByteRange(rangeHeader: string, totalSize: number): ParsedByteRange | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return null;

  let start: number;
  let end: number;

  if (rawStart === '') {
    const suffix = Number.parseInt(rawEnd ?? '', 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart ?? '', 10);
    end = rawEnd === '' ? totalSize - 1 : Number.parseInt(rawEnd ?? '', 10);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    if (start >= totalSize || end < start) return null;
    end = Math.min(end, totalSize - 1);
  }

  return {
    start,
    end,
    length: end - start + 1,
  };
}

function normalizeAudioContentType(upstreamType: string | null, fallback: string): string {
  if (!upstreamType) return fallback;
  const cleaned = upstreamType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!cleaned || cleaned === 'application/octet-stream' || cleaned === 'binary/octet-stream') {
    return fallback;
  }
  return cleaned;
}

function createDisconnectController(req: Request, res: Response): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  req.once('aborted', onClose);
  res.once('close', onClose);
  return {
    controller,
    cleanup: () => {
      req.removeListener('aborted', onClose);
      res.removeListener('close', onClose);
    },
  };
}

export async function proxyDirectStream(
  req: Request,
  res: Response,
  params: {
    videoId: string;
    forceRefresh: boolean;
    startSeconds: number;
    config: AppConfig;
    streamService: StreamService;
    runner: ProcessRunner;
    fetchFn?: typeof fetch;
  },
): Promise<void> {
  const fetchFn = params.fetchFn ?? fetch;
  const { controller, cleanup } = createDisconnectController(req, res);

  try {
    let streamInfo = await params.streamService.resolveStream(params.videoId, {
      forceRefresh: params.forceRefresh,
      signal: controller.signal,
    });

    if (!streamInfo.isIosNativeM4a) {
      await proxyFfmpegAdtsFallback(req, res, {
        streamInfo,
        startSeconds: params.startSeconds,
        config: params.config,
        runner: params.runner,
        controller,
      });
      return;
    }

    const clientRange = req.headers.range;
    const isHead = req.method === 'HEAD';

    // Validate explicit byte range against known contentLength upfront
    if (clientRange && streamInfo.contentLength !== null) {
      const parsed = parseByteRange(clientRange, streamInfo.contentLength);
      if (!parsed) {
        res.status(416);
        res.setHeader('Content-Range', `bytes */${streamInfo.contentLength}`);
        res.setHeader('Accept-Ranges', 'bytes');
        res.end();
        return;
      }
    }

    const attemptUpstream = async (info: ResolvedStream): Promise<globalThis.Response> => {
      const headers: Record<string, string> = {
        ...info.headers,
        'Accept-Encoding': 'identity',
      };
      if (clientRange) {
        headers.Range = clientRange;
      }
      if (typeof req.headers['if-range'] === 'string') {
        headers['If-Range'] = req.headers['if-range'];
      }
      return fetchFn(info.url, {
        method: isHead ? 'HEAD' : 'GET',
        headers,
        signal: controller.signal,
      });
    };

    let upstreamRes = await attemptUpstream(streamInfo);

    // Retry once on expired/forbidden signed CDN URL
    if ((upstreamRes.status === 403 || upstreamRes.status === 410) && !controller.signal.aborted) {
      try {
        await upstreamRes.body?.cancel();
      } catch {
        // Ignore cancel failure
      }
      params.streamService.invalidate(params.videoId);
      streamInfo = await params.streamService.resolveStream(params.videoId, {
        forceRefresh: true,
        signal: controller.signal,
      });
      upstreamRes = await attemptUpstream(streamInfo);
    }

    if (upstreamRes.status === 416) {
      res.status(416);
      const cr = upstreamRes.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      res.setHeader('Accept-Ranges', 'bytes');
      res.end();
      return;
    }

    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      try {
        await upstreamRes.body?.cancel();
      } catch {
        // Ignore
      }
      throw new AppError(
        502,
        'UPSTREAM_ERROR',
        `Upstream audio CDN returned HTTP ${upstreamRes.status}.`,
        true,
      );
    }

    const contentType = normalizeAudioContentType(
      upstreamRes.headers.get('content-type'),
      streamInfo.contentType,
    );
    const contentRange = upstreamRes.headers.get('content-range');
    const contentLength = upstreamRes.headers.get('content-length');

    res.status(upstreamRes.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Stream-Mode', 'direct-m4a');
    if (streamInfo.duration > 0) {
      res.setHeader('X-Stream-Duration', String(streamInfo.duration));
    }
    if (contentRange) {
      res.setHeader('Content-Range', contentRange);
    }
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    } else if (!isHead && upstreamRes.status === 200 && streamInfo.contentLength !== null) {
      res.setHeader('Content-Length', String(streamInfo.contentLength));
    }

    if (isHead || !upstreamRes.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstreamRes.body as Parameters<typeof Readable.fromWeb>[0]);
    await new Promise<void>((resolve, reject) => {
      nodeStream.on('error', (err) => {
        if (controller.signal.aborted) resolve();
        else reject(err);
      });
      res.on('close', () => {
        nodeStream.destroy();
        resolve();
      });
      res.on('finish', resolve);
      nodeStream.pipe(res);
    });
  } finally {
    cleanup();
  }
}

export async function proxyFfmpegAdtsFallback(
  req: Request,
  res: Response,
  params: {
    streamInfo: ResolvedStream;
    startSeconds: number;
    config: AppConfig;
    runner: ProcessRunner;
    controller: AbortController;
  },
): Promise<void> {
  const { streamInfo, startSeconds, config, runner, controller } = params;

  // Progressive ADTS AAC is natively playable by iOS Safari AVFoundation over HTTP 200
  // without requiring a seekable moov atom or Content-Length upfront.
  res.status(200);
  res.setHeader('Content-Type', 'audio/aac');
  res.setHeader('Accept-Ranges', 'none');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Stream-Mode', 'ffmpeg-adts-aac');
  if (streamInfo.duration > 0) {
    res.setHeader('X-Stream-Duration', String(streamInfo.duration));
  }

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '5',
  ];

  const headerLines = Object.entries(streamInfo.headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\r\n');
  if (headerLines) {
    args.push('-headers', `${headerLines}\r\n`);
  }
  if (Number.isFinite(startSeconds) && startSeconds > 0) {
    args.push('-ss', startSeconds.toFixed(2));
  }

  args.push(
    '-i',
    streamInfo.url,
    '-vn',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-ac',
    '2',
    '-ar',
    '44100',
    '-f',
    'adts',
    'pipe:1',
  );

  const child = runner.spawnStream(config.ffmpegPath, args, { signal: controller.signal });

  await new Promise<void>((resolve, reject) => {
    let stderrBuf = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (!res.headersSent) reject(new AppError(502, 'EXTRACTOR_ERROR', `ffmpeg failed: ${err.message}`, true));
      else {
        res.destroy();
        resolve();
      }
    });

    child.on('close', (code) => {
      if (!controller.signal.aborted && code !== 0 && !res.headersSent) {
        reject(new AppError(502, 'EXTRACTOR_ERROR', `ffmpeg transcode failed: ${stderrBuf || code}`, true));
      } else {
        if (!res.writableEnded) res.end();
        resolve();
      }
    });

    res.once('close', () => {
      if (!child.killed) child.kill('SIGKILL');
      resolve();
    });

    child.stdout.pipe(res);
  });
}

export async function proxyTempFileWithRange(
  req: Request,
  res: Response,
  entry: TempAudioEntry,
): Promise<void> {
  const isHead = req.method === 'HEAD';
  const total = entry.contentLength;
  const rangeHeader = req.headers.range;

  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, total);
    if (!parsed) {
      res.status(416);
      res.setHeader('Content-Range', `bytes */${total}`);
      res.setHeader('Accept-Ranges', 'bytes');
      res.end();
      return;
    }

    res.status(206);
    res.setHeader('Content-Type', entry.contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Range', `bytes ${parsed.start}-${parsed.end}/${total}`);
    res.setHeader('Content-Length', String(parsed.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Stream-Mode', 'sponsorblock-strict-m4a');

    if (isHead) {
      res.end();
      return;
    }

    const rs = fs.createReadStream(entry.filePath, { start: parsed.start, end: parsed.end });
    await new Promise<void>((resolve, reject) => {
      res.once('close', () => {
        rs.destroy();
        resolve();
      });
      rs.on('error', reject);
      res.on('finish', resolve);
      rs.pipe(res);
    });
    return;
  }

  res.status(200);
  res.setHeader('Content-Type', entry.contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Length', String(total));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Stream-Mode', 'sponsorblock-strict-m4a');

  if (isHead) {
    res.end();
    return;
  }

  const rs = fs.createReadStream(entry.filePath);
  await new Promise<void>((resolve, reject) => {
    res.once('close', () => {
      rs.destroy();
      resolve();
    });
    rs.on('error', reject);
    res.on('finish', resolve);
    rs.pipe(res);
  });
}
