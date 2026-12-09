/** Indian mobile number handling, used by every module that stores a phone. */

export const MOBILE_RE = /^[6-9]\d{9}$/;

/**
 * "+91 98765-43210", "098765 43210" or "919876543210" -> "9876543210".
 * Anything that is not a valid mobile is returned trimmed and unchanged
 * (max 20 characters), so no data is lost; isValidMobile() tells them apart.
 */
export function normalizePhone(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value).trim();
  if (!text) return '';

  let digits = text.replace(/\D+/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);

  return MOBILE_RE.test(digits) ? digits : text.slice(0, 20);
}

export function isValidMobile(value: string | null | undefined): boolean {
  return !!value && MOBILE_RE.test(value);
}
