import { and, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Access } from '../auth/permissions.js';
import { canOnTicket } from '../auth/permissions.js';
import type { Db } from '../db/client.js';
import {
  contacts,
  customers,
  engineers,
  runoCallFollowUps,
  runoCallLogs,
  runoUserMappings,
  tickets,
} from '../db/schema.js';
import { HttpError, notFound } from '../lib/errors.js';

export type CallViewer = { id: number; isAdmin: boolean; access?: Access };

export type CallQueryFilters = {
  search?: string;
  direction?: string;
  matchStatus?: string;
  followUpStatus?: string;
  runoUserId?: string;
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
};

export type CallWorkflowPatch = {
  followUpStatus?: 'none' | 'pending' | 'completed';
  followUpAt?: string | null;
  note?: string;
  linkedTicketId?: number | null;
  replaceLink?: boolean;
};

async function mappedRunoUserIds(db: Db, userId: number): Promise<string[]> {
  const rows = await db
    .select({ runoUserId: runoUserMappings.runoUserId })
    .from(runoUserMappings)
    .where(eq(runoUserMappings.userId, userId));
  return rows.map((r) => r.runoUserId);
}

/**
 * List Runo call logs from local PostgreSQL with strict backend row-level isolation:
 * - Admin: company-wide access
 * - Non-admin with Call Management:read: only rows mapped to their own userId in runo_user_mappings
 * - Unmapped non-admin: empty result with mapped=false (never leaks another employee's calls)
 */
export async function listRunoCalls(db: Db, viewer: CallViewer, filters: CallQueryFilters) {
  const page = Math.max(1, Math.trunc(filters.page ?? 1) || 1);
  const pageSize = Math.max(1, Math.min(Math.trunc(filters.pageSize ?? 20) || 20, 100));

  const scopeConditions: SQL[] = [];
  if (!viewer.isAdmin) {
    const allowedIds = await mappedRunoUserIds(db, viewer.id);
    if (!allowedIds.length) {
      return { items: [], total: 0, page, pageSize, pages: 1, mapped: false, employees: [] };
    }
    scopeConditions.push(sql`${runoCallLogs.runoUserId} = ANY(${sql.param(allowedIds)})`);
  }

  const conditions: SQL[] = [...scopeConditions];
  if (filters.runoUserId && filters.runoUserId.trim()) {
    conditions.push(eq(runoCallLogs.runoUserId, filters.runoUserId.trim()));
  }
  if (filters.direction && ['incoming', 'outgoing', 'missed'].includes(filters.direction)) {
    conditions.push(eq(runoCallLogs.direction, filters.direction));
  }
  if (filters.matchStatus && ['matched', 'unmatched', 'ambiguous'].includes(filters.matchStatus)) {
    conditions.push(eq(runoCallLogs.contactMatchStatus, filters.matchStatus));
  }
  if (filters.followUpStatus === 'scheduled') {
    conditions.push(inArray(runoCallFollowUps.followUpStatus, ['pending', 'completed']));
  } else if (filters.followUpStatus && ['pending', 'completed'].includes(filters.followUpStatus)) {
    conditions.push(eq(runoCallFollowUps.followUpStatus, filters.followUpStatus));
  } else if (filters.followUpStatus === 'none') {
    conditions.push(or(sql`${runoCallFollowUps.followUpStatus} is null`, eq(runoCallFollowUps.followUpStatus, 'none'))!);
  }
  if (filters.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.fromDate)) {
    conditions.push(gte(runoCallLogs.sourceDate, filters.fromDate));
  }
  if (filters.toDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.toDate)) {
    conditions.push(lte(runoCallLogs.sourceDate, filters.toDate));
  }
  if (filters.search && filters.search.trim()) {
    const pattern = `%${filters.search.trim()}%`;
    conditions.push(
      or(
        ilike(runoCallLogs.phoneNumber, pattern),
        ilike(runoCallLogs.externalCallId, pattern),
        ilike(customers.customerName, pattern),
        ilike(contacts.contactName, pattern),
        ilike(runoCallLogs.processName, pattern),
        ilike(runoCallFollowUps.note, pattern),
      )!,
    );
  }

  const scopeWhere = scopeConditions.length ? and(...scopeConditions) : undefined;
  const where = conditions.length ? and(...conditions) : undefined;

  const [countRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(runoCallLogs)
    .leftJoin(customers, eq(customers.id, runoCallLogs.customerId))
    .leftJoin(contacts, eq(contacts.id, runoCallLogs.contactId))
    .leftJoin(runoCallFollowUps, eq(runoCallFollowUps.callId, runoCallLogs.id))
    .where(where);
  const total = countRow?.total ?? 0;

  const items = await db
    .select({
      id: runoCallLogs.id,
      externalCallId: runoCallLogs.externalCallId,
      sourceDate: runoCallLogs.sourceDate,
      processName: runoCallLogs.processName,
      runoUserId: runoCallLogs.runoUserId,
      phoneNumber: runoCallLogs.phoneNumber,
      normalizedPhone: runoCallLogs.normalizedPhone,
      contactMatchStatus: runoCallLogs.contactMatchStatus,
      startedAt: runoCallLogs.startedAt,
      durationSeconds: runoCallLogs.durationSeconds,
      direction: runoCallLogs.direction,
      sourceStatus: runoCallLogs.sourceStatus,
      sourceTag: runoCallLogs.sourceTag,
      customerId: runoCallLogs.customerId,
      customerName: customers.customerName,
      contactId: runoCallLogs.contactId,
      contactName: contacts.contactName,
      engineerId: runoCallLogs.engineerId,
      engineerName: engineers.engineerName,
      followUpStatus: sql<'none' | 'pending' | 'completed'>`coalesce(${runoCallFollowUps.followUpStatus}, 'none')`,
      followUpAt: runoCallFollowUps.followUpAt,
      note: sql<string>`coalesce(${runoCallFollowUps.note}, '')`,
      linkedTicketId: runoCallFollowUps.linkedTicketId,
      linkedTicketNo: tickets.ticketNo,
      linkedTicketStatus: tickets.status,
      linkedTicketAgentId: tickets.agentId,
      linkedTicketCreatedBy: tickets.createdBy,
    })
    .from(runoCallLogs)
    .leftJoin(customers, eq(customers.id, runoCallLogs.customerId))
    .leftJoin(contacts, eq(contacts.id, runoCallLogs.contactId))
    .leftJoin(engineers, eq(engineers.id, runoCallLogs.engineerId))
    .leftJoin(runoCallFollowUps, eq(runoCallFollowUps.callId, runoCallLogs.id))
    .leftJoin(tickets, eq(tickets.id, runoCallFollowUps.linkedTicketId))
    .where(where)
    .orderBy(desc(runoCallLogs.startedAt), desc(runoCallLogs.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  // Redact linked Work Order details if the viewer lacks object-level Ticket:read access.
  const sanitizedItems = items.map(({ linkedTicketAgentId, linkedTicketCreatedBy, ...row }) => {
    if (row.linkedTicketId === null) return row;
    const canSeeTicket =
      viewer.isAdmin ||
      (viewer.access
        ? canOnTicket(viewer.access, viewer.id, { agentId: linkedTicketAgentId, createdBy: linkedTicketCreatedBy }, 'read')
        : false);
    if (canSeeTicket) return row;
    return {
      ...row,
      linkedTicketId: null,
      linkedTicketNo: null,
      linkedTicketStatus: null,
    };
  });

  // Distinct authorized employees for filter dropdown (never leaks unauthorized users).
  const empRows = await db
    .select({
      runoUserId: runoCallLogs.runoUserId,
      engineerName: engineers.engineerName,
    })
    .from(runoCallLogs)
    .leftJoin(engineers, eq(engineers.id, runoCallLogs.engineerId))
    .where(scopeWhere)
    .groupBy(runoCallLogs.runoUserId, engineers.engineerName);

  const employees = empRows
    .filter((r) => r.runoUserId)
    .map((r) => ({
      runoUserId: r.runoUserId!,
      label: r.engineerName ?? `Unmapped (${r.runoUserId})`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return {
    items: sanitizedItems,
    total,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(total / pageSize)),
    mapped: true,
    employees,
  };
}

/** Aggregated call summary honoring the exact same row-level isolation rules. */
export async function getRunoSummary(db: Db, viewer: CallViewer) {
  let where: SQL | undefined;
  if (!viewer.isAdmin) {
    const allowedIds = await mappedRunoUserIds(db, viewer.id);
    if (!allowedIds.length) {
      return {
        mapped: false,
        total: 0,
        incoming: 0,
        outgoing: 0,
        missed: 0,
        totalDurationSeconds: 0,
        avgDurationSeconds: 0,
        matched: 0,
        ambiguous: 0,
        unmatched: 0,
        followUpsPending: 0,
        followUpsCompleted: 0,
        linkedWorkOrders: 0,
      };
    }
    where = sql`${runoCallLogs.runoUserId} = ANY(${sql.param(allowedIds)})`;
  }

  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      incoming: sql<number>`count(*) filter (where ${runoCallLogs.direction} = 'incoming')::int`,
      outgoing: sql<number>`count(*) filter (where ${runoCallLogs.direction} = 'outgoing')::int`,
      missed: sql<number>`count(*) filter (where ${runoCallLogs.direction} = 'missed')::int`,
      totalDurationSeconds: sql<number>`coalesce(sum(${runoCallLogs.durationSeconds}), 0)::int`,
      matched: sql<number>`count(*) filter (where ${runoCallLogs.contactMatchStatus} = 'matched')::int`,
      ambiguous: sql<number>`count(*) filter (where ${runoCallLogs.contactMatchStatus} = 'ambiguous')::int`,
      unmatched: sql<number>`count(*) filter (where ${runoCallLogs.contactMatchStatus} = 'unmatched')::int`,
      followUpsPending: sql<number>`count(*) filter (where ${runoCallFollowUps.followUpStatus} = 'pending')::int`,
      followUpsCompleted: sql<number>`count(*) filter (where ${runoCallFollowUps.followUpStatus} = 'completed')::int`,
      linkedWorkOrders: sql<number>`count(*) filter (where ${runoCallFollowUps.linkedTicketId} is not null)::int`,
    })
    .from(runoCallLogs)
    .leftJoin(runoCallFollowUps, eq(runoCallFollowUps.callId, runoCallLogs.id))
    .where(where);

  const connected = (row?.incoming ?? 0) + (row?.outgoing ?? 0);
  const totalDuration = row?.totalDurationSeconds ?? 0;
  return {
    mapped: true,
    total: row?.total ?? 0,
    incoming: row?.incoming ?? 0,
    outgoing: row?.outgoing ?? 0,
    missed: row?.missed ?? 0,
    totalDurationSeconds: totalDuration,
    avgDurationSeconds: connected > 0 ? Math.round(totalDuration / connected) : 0,
    matched: row?.matched ?? 0,
    ambiguous: row?.ambiguous ?? 0,
    unmatched: row?.unmatched ?? 0,
    followUpsPending: row?.followUpsPending ?? 0,
    followUpsCompleted: row?.followUpsCompleted ?? 0,
    linkedWorkOrders: row?.linkedWorkOrders ?? 0,
  };
}

/**
 * Persist local operational follow-up status, due time, internal note, and Work Order link.
 * Enforces strict row-level authorization before any read/write.
 */
export async function upsertRunoCallWorkflow(
  db: Db,
  viewer: CallViewer,
  callId: number,
  patch: CallWorkflowPatch,
) {
  if (!Number.isInteger(callId) || callId <= 0) throw notFound('Call record not found.');

  const [call] = await db
    .select({
      id: runoCallLogs.id,
      runoUserId: runoCallLogs.runoUserId,
      customerId: runoCallLogs.customerId,
    })
    .from(runoCallLogs)
    .where(eq(runoCallLogs.id, callId))
    .limit(1);
  if (!call) throw notFound('Call record not found.');

  if (!viewer.isAdmin) {
    const allowedIds = await mappedRunoUserIds(db, viewer.id);
    if (!call.runoUserId || !allowedIds.includes(call.runoUserId)) {
      throw new HttpError(403, 'You do not have permission to update this call record.');
    }
  }

  const [existing] = await db
    .select()
    .from(runoCallFollowUps)
    .where(eq(runoCallFollowUps.callId, callId))
    .limit(1);

  if (patch.linkedTicketId !== undefined && patch.linkedTicketId !== null) {
    const [ticket] = await db
      .select({
        id: tickets.id,
        ticketNo: tickets.ticketNo,
        customerId: tickets.customerId,
        agentId: tickets.agentId,
        createdBy: tickets.createdBy,
      })
      .from(tickets)
      .where(eq(tickets.id, patch.linkedTicketId))
      .limit(1);
    if (!ticket) throw notFound('Work Order not found.');
    if (!viewer.isAdmin && viewer.access && !canOnTicket(viewer.access, viewer.id, ticket, 'read')) {
      throw new HttpError(403, 'You do not have permission to link this Work Order.');
    }
    if (call.customerId !== null && ticket.customerId !== call.customerId) {
      throw new HttpError(409, 'Work Order customer does not match the call customer.');
    }
    if (existing?.linkedTicketId && existing.linkedTicketId !== patch.linkedTicketId && !patch.replaceLink) {
      throw new HttpError(409, 'This call is already linked to a different Work Order.');
    }
  }

  const followUpStatus = patch.followUpStatus ?? (existing?.followUpStatus as 'none' | 'pending' | 'completed' | undefined) ?? 'none';
  let followUpAt: Date | null = existing?.followUpAt ?? null;
  if (patch.followUpAt !== undefined) {
    if (patch.followUpAt === null || patch.followUpAt === '') {
      followUpAt = null;
    } else {
      const parsed = new Date(patch.followUpAt);
      if (Number.isNaN(parsed.getTime())) {
        throw new HttpError(400, 'Invalid follow-up date/time.');
      }
      followUpAt = parsed;
    }
  }
  const note = patch.note !== undefined ? patch.note.trim() : (existing?.note ?? '');
  const linkedTicketId = patch.linkedTicketId !== undefined ? patch.linkedTicketId : (existing?.linkedTicketId ?? null);

  await db
    .insert(runoCallFollowUps)
    .values({
      callId,
      followUpStatus,
      followUpAt,
      note,
      linkedTicketId,
      updatedBy: viewer.id,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: runoCallFollowUps.callId,
      set: {
        followUpStatus,
        followUpAt,
        note,
        linkedTicketId,
        updatedBy: viewer.id,
        updatedAt: new Date(),
      },
    });

  let linkedTicketNo: string | null = null;
  let linkedTicketStatus: string | null = null;
  if (linkedTicketId !== null) {
    const [t] = await db
      .select({ ticketNo: tickets.ticketNo, status: tickets.status })
      .from(tickets)
      .where(eq(tickets.id, linkedTicketId))
      .limit(1);
    linkedTicketNo = t?.ticketNo ?? null;
    linkedTicketStatus = t?.status ?? null;
  }

  return {
    callId,
    followUpStatus,
    followUpAt: followUpAt ? followUpAt.toISOString() : null,
    note,
    linkedTicketId,
    linkedTicketNo,
    linkedTicketStatus,
  };
}

/** Read-only list of reviewed Runo user mappings. */
export async function listRunoMappings(db: Db, viewer: CallViewer) {
  const where = viewer.isAdmin ? undefined : eq(runoUserMappings.userId, viewer.id);
  return db
    .select({
      runoUserId: runoUserMappings.runoUserId,
      engineerId: runoUserMappings.engineerId,
      engineerName: engineers.engineerName,
      userId: runoUserMappings.userId,
      reviewedAt: runoUserMappings.reviewedAt,
    })
    .from(runoUserMappings)
    .leftJoin(engineers, eq(engineers.id, runoUserMappings.engineerId))
    .where(where);
}
