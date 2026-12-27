import type { ApiErrorBody, ApiErrorCode } from '../../src/shared/types.js';

export class AppError extends Error {
  public readonly status: number;
  public readonly code: ApiErrorCode;
  public readonly retryable: boolean;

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
