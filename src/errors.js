/**
 * An error whose message is safe to show in the local console.
 * Unknown errors are deliberately replaced by a generic message.
 */
export class AppError extends Error {
  constructor(code, message, { status = 400, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AppError';
    this.code = code;
    this.status = status;
  }
}

export function appError(code, message, status = 400, cause) {
  return new AppError(code, message, { status, cause });
}

export function publicError(error) {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message };
  }
  return {
    code: 'INTERNAL_ERROR',
    message: '操作没有成功。请稍后重试，或查看启动终端的日志。',
  };
}

