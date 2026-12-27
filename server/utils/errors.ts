import type { ApiErrorBody, ApiErrorCode } from '../../src/shared/types.js';

export class AppError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly retryable: boolean;

  constructor(status: number, code: ApiErrorCode, message: string, retryable = false) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }

  toBody(): ApiErrorBody {
    return {
      error: this.message,
      code: this.code,
      retryable: this.retryable,
    };
  }
}

export function classifyYtDlpError(stderr: string, fallbackMessage = 'Failed to extract audio stream.'): AppError {
  const lower = stderr.toLowerCase();

  if (
    lower.includes('this video is drm protected') ||
    lower.includes('drm protected') ||
    lower.includes('widevine') ||
    lower.includes('fairplay') ||
    lower.includes('has_drm')
  ) {
    return new AppError(
      422,
      'DRM_PROTECTED',
      'This video is DRM-protected and cannot be streamed here.',
      false,
    );
  }

  if (
    lower.includes('private video') ||
    lower.includes('members-only') ||
    lower.includes('join this channel') ||
    lower.includes('sign in to view this video')
  ) {
    return new AppError(
      403,
      'PRIVATE_VIDEO',
      'This video is private or restricted to members.',
      false,
    );
  }

  if (
    lower.includes('video unavailable') ||
    lower.includes('has been removed') ||
    lower.includes('not available in your country') ||
    lower.includes('this video is no longer available') ||
    lower.includes('account associated with this video has been terminated') ||
    lower.includes('playlist does not exist') ||
    lower.includes('http error 404')
  ) {
    return new AppError(
      404,
      'UNAVAILABLE',
      'This video is unavailable, removed, or region-restricted.',
      false,
    );
  }

  if (
    lower.includes('sign in to confirm you') ||
    lower.includes('not a bot') ||
    lower.includes('too many requests') ||
    lower.includes('http error 429')
  ) {
    return new AppError(
      429,
      'RATE_LIMITED',
      'YouTube temporarily rate-limited this server. Try again shortly or configure cookies.',
      true,
    );
  }

  if (lower.includes('is_live') || lower.includes('live event will begin')) {
    return new AppError(
      422,
      'LIVE_UNSUPPORTED',
      'Live streams and upcoming premieres are not supported for audio-only seeking.',
      false,
    );
  }

  return new AppError(502, 'EXTRACTOR_ERROR', fallbackMessage, true);
}
