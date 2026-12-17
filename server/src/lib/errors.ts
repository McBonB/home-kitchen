import { ERROR_CODES, ERROR_STATUS, ErrorCode } from '../../../shared/constants';

export interface ErrorBody {
  ok: false;
  error: { code: ErrorCode; message: string; details?: unknown };
}

/** 业务错误：携带统一错误码，由 error-handler 统一转成 { ok:false, error:{ code, message, details? } }。 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown, status?: number) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status ?? ERROR_STATUS[code];
    this.details = details;
  }

  static unauthorized(message = '未登录或登录已过期'): AppError {
    return new AppError(ERROR_CODES.UNAUTHORIZED, message);
  }
  static forbiddenRole(message = '需要大厨权限'): AppError {
    return new AppError(ERROR_CODES.FORBIDDEN_ROLE, message);
  }
  static notFound(message = '资源不存在'): AppError {
    return new AppError(ERROR_CODES.NOT_FOUND, message);
  }
  static validation(message: string, details?: unknown): AppError {
    return new AppError(ERROR_CODES.VALIDATION_ERROR, message, details);
  }
  static conflict(code: ErrorCode, message: string, details?: unknown): AppError {
    return new AppError(code, message, details);
  }
}

export function ok<Data>(data: Data): { ok: true; data: Data } {
  return { ok: true, data };
}

export function errorBody(code: ErrorCode, message: string, details?: unknown): ErrorBody {
  const err: ErrorBody['error'] = { code, message };
  if (details !== undefined) err.details = details;
  return { ok: false, error: err };
}
