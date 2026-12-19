import { ilike, or } from 'drizzle-orm';
import { tickets } from '../db/schema.js';

/** Keep the stored number in results. Only expand a prefix at the start of an escaped substring query. */
export function matchesTicketNumber(pattern: string) {
  const direct = ilike(tickets.ticketNo, pattern);
  const alias = pattern.replace(/^%(WO|TKT)-/i, prefix => prefix.toUpperCase() === '%WO-' ? '%TKT-' : '%WO-');
  return alias === pattern ? direct : or(direct, ilike(tickets.ticketNo, alias));
}
