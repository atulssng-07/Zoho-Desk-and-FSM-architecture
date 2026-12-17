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

// What users see: the Ticket module is called Work Orders on screen
const SHOWN: Record<string, string> = { Ticket: 'Work Order', 'Ticket Category': 'Work Order Category' };
export const shownName = (what: string) => SHOWN[what] ?? what;
export const notFound = (what = 'Record') => new HttpError(404, `${shownName(what)} not found.`);

/** 422 with one message per form field, shown next to that field. */
export const invalid = (fields: Record<string, string>) =>
  new HttpError(422, 'Please fix the fields marked below.', fields);
