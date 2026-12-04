export class HttpError extends Error {
  constructor(status, message, code = 'error', details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message = 'Invalid request', code = 'bad_request') => new HttpError(400, message, code);
export const unauthorized = (message = 'Please sign in to continue', code = 'unauthorized') =>
  new HttpError(401, message, code);
export const forbidden = (message = 'You do not have access to this resource', code = 'forbidden') =>
  new HttpError(403, message, code);
export const notFound = (message = 'Not found', code = 'not_found') => new HttpError(404, message, code);
export const conflict = (message = 'Already exists', code = 'conflict') => new HttpError(409, message, code);
export const tooLarge = (message = 'File is too large', code = 'file_too_large') => new HttpError(413, message, code);
export const unsupported = (message = 'Unsupported file type', code = 'unsupported_type') =>
  new HttpError(415, message, code);
export const insufficientStorage = (message = 'Not enough free disk space', code = 'insufficient_storage') =>
  new HttpError(507, message, code);

export function asyncHandler(fn) {
  return (req, res, next) => {
    try {
      const result = fn(req, res, next);
      if (result && typeof result.catch === 'function') result.catch(next);
    } catch (error) {
      next(error);
    }
  };
}
