/**
 * Synthetic demo fixtures for Phase 5A Call Management UI.
 * All names, IDs, and phone numbers are strictly fictional.
 * Zero live Runo API calls or real customer records are used.
 */

export type DemoCallDirection = 'incoming' | 'outgoing' | 'missed';
export type DemoMatchStatus = 'matched' | 'unmatched' | 'ambiguous';

export type DemoCallLog = {
  id: number;
  externalCallId: string;
  sourceDate: string;
  startedAt: string;
  durationSeconds: number;
  direction: DemoCallDirection;
  phoneNumber: string;
  normalizedPhone: string | null;
  runoUserId: string;
  employeeName: string | null;
  contactMatchStatus: DemoMatchStatus;
  customerName: string | null;
  contactName: string | null;
  matchedCandidates: number;
  sourceStatus: string | null;
  sourceTag: 'personal' | 'unanswered' | null;
  processName: string;
};

export type DemoUserMapping = {
  runoUserId: string;
  runoDisplayName: string;
  runoPhone: string;
  engineerId: number | null;
  engineerName: string | null;
  status: 'mapped' | 'unmapped';
  reviewedBy: string | null;
  reviewedAt: string | null;
};

export type DemoRunoStatus = {
  state: 'disabled' | 'unconfigured' | 'awaiting_provider_verification';
  configured: boolean;
  connected: boolean;
  automaticSync: boolean;
  lastVerifiedAt: string | null;
};

export const DEMO_CALL_LOGS: DemoCallLog[] = [
  {
    id: 1,
    externalCallId: 'demo-call-1001',
    sourceDate: '2026-12-25',
    startedAt: '2026-12-25T04:15:00.000Z',
    durationSeconds: 245,
    direction: 'incoming',
    phoneNumber: '+91 98000 00101',
    normalizedPhone: '9800000101',
    runoUserId: 'runo-u-01',
    employeeName: 'Demo Engineer A',
    contactMatchStatus: 'matched',
    customerName: 'Demo School North',
    contactName: 'Demo Contact One',
    matchedCandidates: 1,
    sourceStatus: 'Answered',
    sourceTag: null,
    processName: 'Support Desk',
  },
  {
    id: 2,
    externalCallId: 'demo-call-1002',
    sourceDate: '2026-12-25',
    startedAt: '2026-12-25T05:02:00.000Z',
    durationSeconds: 180,
    direction: 'outgoing',
    phoneNumber: '+91 98000 00102',
    normalizedPhone: '9800000102',
    runoUserId: 'runo-u-02',
    employeeName: 'Demo Engineer B',
    contactMatchStatus: 'matched',
    customerName: 'Demo Academy East',
    contactName: 'Demo Contact Two',
    matchedCandidates: 1,
    sourceStatus: 'Completed',
    sourceTag: null,
    processName: 'AMC Renewals',
  },
  {
    id: 3,
    externalCallId: 'demo-call-1003',
    sourceDate: '2026-12-25',
    startedAt: '2026-12-25T05:45:00.000Z',
    durationSeconds: 0,
    direction: 'missed',
    phoneNumber: '+91 98000 00103',
    normalizedPhone: '9800000103',
    runoUserId: 'runo-u-01',
    employeeName: 'Demo Engineer A',
    contactMatchStatus: 'ambiguous',
    customerName: null,
    contactName: null,
    matchedCandidates: 2,
    sourceStatus: 'Missed',
    sourceTag: 'unanswered',
    processName: 'Support Desk',
  },
  {
    id: 4,
    externalCallId: 'demo-call-1004',
    sourceDate: '2026-12-25',
    startedAt: '2026-12-25T06:30:00.000Z',
    durationSeconds: 412,
    direction: 'outgoing',
    phoneNumber: '+91 98000 00104',
    normalizedPhone: '9800000104',
    runoUserId: 'runo-u-03',
    employeeName: null,
    contactMatchStatus: 'unmatched',
    customerName: null,
    contactName: null,
    matchedCandidates: 0,
    sourceStatus: 'Completed',
    sourceTag: null,
    processName: 'Field Dispatch',
  },
  {
    id: 5,
    externalCallId: 'demo-call-1005',
    sourceDate: '2026-12-24',
    startedAt: '2026-12-24T04:50:00.000Z',
    durationSeconds: 95,
    direction: 'incoming',
    phoneNumber: '+91 98000 00105',
    normalizedPhone: '9800000105',
    runoUserId: 'runo-u-02',
    employeeName: 'Demo Engineer B',
    contactMatchStatus: 'matched',
    customerName: 'Demo Campus West',
    contactName: 'Demo Contact Three',
    matchedCandidates: 1,
    sourceStatus: 'Answered',
    sourceTag: null,
    processName: 'Support Desk',
  },
  {
    id: 6,
    externalCallId: 'demo-call-1006',
    sourceDate: '2026-12-24',
    startedAt: '2026-12-24T06:10:00.000Z',
    durationSeconds: 0,
    direction: 'missed',
    phoneNumber: '+1 212 555 0199',
    normalizedPhone: null,
    runoUserId: 'runo-u-01',
    employeeName: 'Demo Engineer A',
    contactMatchStatus: 'unmatched',
    customerName: null,
    contactName: null,
    matchedCandidates: 0,
    sourceStatus: 'Missed',
    sourceTag: 'unanswered',
    processName: 'Support Desk',
  },
  {
    id: 7,
    externalCallId: 'demo-call-1007',
    sourceDate: '2026-12-24',
    startedAt: '2026-12-24T07:20:00.000Z',
    durationSeconds: 318,
    direction: 'incoming',
    phoneNumber: '+91 98000 00107',
    normalizedPhone: '9800000107',
    runoUserId: 'runo-u-01',
    employeeName: 'Demo Engineer A',
    contactMatchStatus: 'ambiguous',
    customerName: null,
    contactName: null,
    matchedCandidates: 3,
    sourceStatus: 'Answered',
    sourceTag: null,
    processName: 'AMC Renewals',
  },
  {
    id: 8,
    externalCallId: 'demo-call-1008',
    sourceDate: '2026-12-23',
    startedAt: '2026-12-23T08:05:00.000Z',
    durationSeconds: 134,
    direction: 'outgoing',
    phoneNumber: '+91 98000 00101',
    normalizedPhone: '9800000101',
    runoUserId: 'runo-u-02',
    employeeName: 'Demo Engineer B',
    contactMatchStatus: 'matched',
    customerName: 'Demo School North',
    contactName: 'Demo Contact One',
    matchedCandidates: 1,
    sourceStatus: 'Completed',
    sourceTag: null,
    processName: 'Support Desk',
  },
  {
    id: 9,
    externalCallId: 'demo-call-1009',
    sourceDate: '2026-12-23',
    startedAt: '2026-12-23T09:15:00.000Z',
    durationSeconds: 0,
    direction: 'missed',
    phoneNumber: '+91 98000 00108',
    normalizedPhone: '9800000108',
    runoUserId: 'runo-u-03',
    employeeName: null,
    contactMatchStatus: 'unmatched',
    customerName: null,
    contactName: null,
    matchedCandidates: 0,
    sourceStatus: 'Missed',
    sourceTag: 'unanswered',
    processName: 'Field Dispatch',
  },
];

export const DEMO_USER_MAPPINGS: DemoUserMapping[] = [
  {
    runoUserId: 'runo-u-01',
    runoDisplayName: 'Demo Agent One',
    runoPhone: '+91 98000 00001',
    engineerId: 101,
    engineerName: 'Demo Engineer A',
    status: 'mapped',
    reviewedBy: 'Admin (demo)',
    reviewedAt: '2026-12-20T10:00:00.000Z',
  },
  {
    runoUserId: 'runo-u-02',
    runoDisplayName: 'Demo Agent Two',
    runoPhone: '+91 98000 00002',
    engineerId: 102,
    engineerName: 'Demo Engineer B',
    status: 'mapped',
    reviewedBy: 'Admin (demo)',
    reviewedAt: '2026-12-21T11:30:00.000Z',
  },
  {
    runoUserId: 'runo-u-03',
    runoDisplayName: 'Demo Agent Three',
    runoPhone: '+91 98000 00003',
    engineerId: null,
    engineerName: null,
    status: 'unmapped',
    reviewedBy: null,
    reviewedAt: null,
  },
];

// ---- Phase 5B: Service Employee Call Workspace synthetic fixtures ----

export type DemoFollowUpStatus = 'pending' | 'completed' | 'none';

export type DemoEmployeeCall = DemoCallLog & {
  serviceCategory: string;
  followUpStatus: DemoFollowUpStatus;
  followUpAt: string | null;
  followUpNote: string;
  linkedWorkOrder: string | null;
  demoCustomerId: number | null;
};

export type DemoCustomerContext = {
  demoCustomerId: number;
  customerName: string;
  contactName: string;
  contactPhone: string;
  sites: string[];
  equipment: string[];
  amcCoverage: string;
  warrantyStatus: string;
  previousWorkOrders: { no: string; subject: string; status: string }[];
  pendingIssues: string[];
};

export const DEMO_CUSTOMER_CONTEXTS: Record<number, DemoCustomerContext> = {
  1: {
    demoCustomerId: 1,
    customerName: 'Demo School North',
    contactName: 'Demo Contact One',
    contactPhone: '+91 98000 00101',
    sites: ['North Campus — Main Block', 'North Campus — Hostel Wing'],
    equipment: ['Demo Projector P-100 (SN-DEMO-01)', 'Demo NVR-16 (SN-DEMO-02)'],
    amcCoverage: 'Active AMC (DEMO-AMC-2026-001 · Comprehensive)',
    warrantyStatus: 'In warranty until 2027-06-30',
    previousWorkOrders: [
      { no: 'DEMO-WO-2612-001', subject: 'Projector HDMI port inspection', status: 'Completed' },
      { no: 'DEMO-WO-2612-008', subject: 'NVR camera offline alert', status: 'Open' },
    ],
    pendingIssues: ['Intermittent display flicker in Smart Classroom 2'],
  },
  2: {
    demoCustomerId: 2,
    customerName: 'Demo Academy East',
    contactName: 'Demo Contact Two',
    contactPhone: '+91 98000 00102',
    sites: ['East Wing — Conference Hall'],
    equipment: ['Demo Audio DSP-4 (SN-DEMO-09)'],
    amcCoverage: 'Labour-only AMC (DEMO-AMC-2026-004)',
    warrantyStatus: 'Expired (chargeable parts apply)',
    previousWorkOrders: [
      { no: 'DEMO-WO-2611-014', subject: 'Microphone feedback calibration', status: 'Completed' },
    ],
    pendingIssues: [],
  },
  3: {
    demoCustomerId: 3,
    customerName: 'Demo Campus West',
    contactName: 'Demo Contact Three',
    contactPhone: '+91 98000 00105',
    sites: ['West Lab — Block B'],
    equipment: ['Demo Switch SW-24 (SN-DEMO-15)'],
    amcCoverage: 'No active AMC',
    warrantyStatus: 'In warranty until 2027-03-15',
    previousWorkOrders: [],
    pendingIssues: ['Uplink port reset requested'],
  },
};

export const DEMO_EMPLOYEE_CALLS: DemoEmployeeCall[] = DEMO_CALL_LOGS.map((c) => {
  const byId: Record<number, Pick<DemoEmployeeCall, 'serviceCategory' | 'followUpStatus' | 'followUpAt' | 'followUpNote' | 'linkedWorkOrder' | 'demoCustomerId'>> = {
    1: { serviceCategory: 'AV', followUpStatus: 'none', followUpAt: null, followUpNote: '', linkedWorkOrder: 'DEMO-WO-2612-008', demoCustomerId: 1 },
    2: { serviceCategory: 'AMC', followUpStatus: 'pending', followUpAt: '2026-12-26T09:00:00.000Z', followUpNote: 'Confirm renewal quote approval.', linkedWorkOrder: null, demoCustomerId: 2 },
    3: { serviceCategory: 'AV', followUpStatus: 'pending', followUpAt: '2026-12-26T07:30:00.000Z', followUpNote: 'Missed call — verify which campus contact called.', linkedWorkOrder: null, demoCustomerId: null },
    4: { serviceCategory: 'Field', followUpStatus: 'completed', followUpAt: '2026-12-25T10:00:00.000Z', followUpNote: 'Shared visit schedule update.', linkedWorkOrder: null, demoCustomerId: null },
    5: { serviceCategory: 'Networking', followUpStatus: 'pending', followUpAt: '2026-12-26T11:00:00.000Z', followUpNote: 'Call back with port diagnostics.', linkedWorkOrder: null, demoCustomerId: 3 },
    6: { serviceCategory: 'General', followUpStatus: 'pending', followUpAt: '2026-12-26T08:00:00.000Z', followUpNote: 'Missed call from unsupported format number.', linkedWorkOrder: null, demoCustomerId: null },
    7: { serviceCategory: 'AMC', followUpStatus: 'none', followUpAt: null, followUpNote: '', linkedWorkOrder: null, demoCustomerId: null },
    8: { serviceCategory: 'AV', followUpStatus: 'completed', followUpAt: '2026-12-24T05:30:00.000Z', followUpNote: 'Follow-up complete after HDMI test.', linkedWorkOrder: 'DEMO-WO-2612-001', demoCustomerId: 1 },
    9: { serviceCategory: 'Field', followUpStatus: 'pending', followUpAt: '2026-12-26T12:00:00.000Z', followUpNote: 'Missed call — unmapped agent.', linkedWorkOrder: null, demoCustomerId: null },
  };
  return { ...c, ...byId[c.id]! };
});
