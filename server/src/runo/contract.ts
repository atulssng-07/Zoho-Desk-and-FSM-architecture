import { z } from 'zod';

// Public Runo API v1.10.0: https://docs.runo.in/openapi.yaml
// Parse the envelope independently of each record so one malformed call cannot discard its peers.
const positive = z.number().int().nonnegative();
const epoch = positive.max(253402300799); // Unix seconds through year 9999; excludes millisecond epochs.
export const callLog = z.object({
  callId: z.string().min(1).max(140).optional(),
  callerId: z.string().min(1).max(140).optional(),
  calledBy: z.string().optional(),
  name: z.string().optional(),
  customerId: z.string().max(140).nullable().optional(),
  phoneNumber: z.string().max(40),
  startTime: epoch,
  duration: positive.max(2_147_483_647),
  type: z.enum(['incoming', 'outgoing', 'missed']),
  status: z.string().max(140).nullable().optional(),
  tag: z.enum(['personal', 'unanswered']).nullable().optional(),
  createdAt: epoch,
}); // Unknown keys are stripped from the validated projection.

export const callPage = z.object({
  statusCode: z.literal(0),
  message: z.string(),
  data: z.object({
    metadata: z.array(z.object({ total: positive, page: z.number().int().positive() })).length(1),
    data: z.array(z.unknown()).max(100),
  }),
});

export const runoUsers = z.object({
  statusCode: z.literal(0),
  message: z.string(),
  data: z.array(z.object({
    userId: z.string().min(1), name: z.string(), phoneNumber: z.string(),
    email: z.string().optional(), designation: z.string().optional(), process: z.array(z.string()).optional(),
  })),
});
export type RunoCall = z.infer<typeof callLog>;
export type RunoUser = z.infer<typeof runoUsers>['data'][number];

export type RejectedCall = { index: number; reasons: string[] };
export type ValidatedCallPage = { metadata: { total: number; page: number }; valid: { index: number; call: RunoCall }[]; rejected: RejectedCall[] };
const allowedPaths = new Set(['callId', 'callerId', 'calledBy', 'name', 'customerId', 'phoneNumber', 'startTime', 'duration', 'type', 'status', 'tag', 'createdAt']);

export function validateCallPage(input: unknown, requestedPage: number): ValidatedCallPage {
  const envelope = callPage.safeParse(input);
  if (!envelope.success || envelope.data.data.metadata[0]?.page !== requestedPage) {
    throw new RunoContractError('Unexpected Runo call-log page envelope.');
  }
  const valid: ValidatedCallPage['valid'] = [];
  const rejected: RejectedCall[] = [];
  envelope.data.data.data.forEach((record, index) => {
    const parsed = callLog.safeParse(record);
    if (parsed.success) valid.push({ index, call: parsed.data });
    else rejected.push({ index, reasons: [...new Set(parsed.error.issues.map((issue) => {
      const field = String(issue.path[0] ?? 'record');
      return `${allowedPaths.has(field) ? field : 'record'}:${issue.code}`;
    }))].sort() });
  });
  return { metadata: envelope.data.data.metadata[0]!, valid, rejected };
}

/** A policy is deliberately injected, never inferred from a sample of call IDs. */
export type VerifiedIdentityPolicy = { readonly evidence: string; keyFor: (call: RunoCall) => string | null };
export function requireStableCallId(call: RunoCall, policy?: VerifiedIdentityPolicy): string {
  if (!policy?.evidence) throw new RunoContractError('Provider call identity is not verified; record rejected.');
  if (!call.callId) throw new RunoContractError('Call has no verified stable identity; record rejected.');
  const key = policy.keyFor(call);
  if (!key || key.length > 140) throw new RunoContractError('Identity policy rejected call; record rejected.');
  return key;
}

/** Identical repeated IDs are harmless; conflicting payloads are rejected, never merged. */
export function prepareCallBatch(calls: readonly RunoCall[], policy?: VerifiedIdentityPolicy): RunoCall[] {
  const byId = new Map<string, RunoCall>();
  for (const call of calls) {
    const id = requireStableCallId(call, policy);
    const previous = byId.get(id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(call)) throw new RunoContractError('Conflicting records share a Runo call identity; batch rejected.');
    byId.set(id, call);
  }
  return [...byId.values()];
}

export class RunoContractError extends Error {}
