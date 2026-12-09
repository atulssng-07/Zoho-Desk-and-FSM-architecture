/** Errors that map to an HTTP answer. Anything else becomes a 500. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly fields?: Record<string, string>,
    public readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Record') => new HttpError(404, `${what} not found.`);

/** 422 with one message per form field, shown next to that field. */
export const invalid = (fields: Record<string, string>) =>
  new HttpError(422, 'Please fix the fields marked below.', fields);
