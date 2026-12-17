/**
 * Every dropdown in HelpDesk Pro, in one place.
 *  - EDITABLE lists: Admin adds, renames, hides, deletes and reorders values
 *    (Setup → Dropdown Options). `locked` values are used by program rules and stay fixed.
 *  - FIXED lists: workflow states and codes the rules are built on. Shown read-only.
 * `starting` is only the first set of values (seeded by migration 0018).
 */
import {
  AMC_CONTRACT_TYPES,
  APPROVAL_METHODS,
  APPROVAL_STATUSES,
  ASSET_CATEGORIES,
  ASSET_STATUSES,
  CALL_STATUSES,
  CALL_TYPES,
  CHARGE_LINE_TYPES,
  CHARGEABLE_TYPES,
  COVERAGES,
  CUSTOMER_STATUSES,
  ENGINEER_STATUSES,
  INVOICE_STATUSES,
  MATERIAL_STATUSES,
  PAYMENT_STATUSES,
  PRIORITIES,
  RESOLUTION_TYPES,
  SITE_STATUSES,
  SLA_STATUSES,
  TICKET_SOURCES,
  TICKET_STATUSES,
  FREE_CHARGE_TYPES,
} from '../db/schema.js';
import { INDIAN_STATES } from '../sites/constants.js';

/** Where a list's values are stored, for "used in N records" and rename. */
export type Usage = { table: string; column: string; array?: boolean; label: string };

export type EditableList = {
  label: string;
  module: string;
  help: string;
  maxLength: number;
  starting: readonly string[];
  locked: Record<string, string>; // value -> why it is fixed
  usage: Usage[];
};

export const RATE_UNITS = ['per visit', 'per hour', 'per km', 'per item', 'lump sum'] as const;

export const EDITABLE_LISTS = {
  ticketSources: {
    label: 'Work Order Source',
    module: 'Work Orders',
    help: 'Where a call came from.',
    maxLength: 20,
    starting: TICKET_SOURCES,
    locked: {},
    usage: [{ table: 'tickets', column: 'source', label: 'tickets' }],
  },
  resolutionTypes: {
    label: 'Resolution Type',
    module: 'Work Orders',
    help: 'How a work order was resolved.',
    maxLength: 30,
    starting: RESOLUTION_TYPES,
    locked: {},
    usage: [{ table: 'tickets', column: 'resolution_type', label: 'tickets' }],
  },
  callTypes: {
    label: 'Call Type',
    module: 'Call Planner',
    help: 'Kind of site visit.',
    maxLength: 30,
    starting: CALL_TYPES,
    locked: {
      Complaint: 'A Complaint visit must come from a work order.',
      Warranty: 'A Warranty visit is free under warranty.',
    },
    usage: [{ table: 'service_calls', column: 'call_type', label: 'service calls' }],
  },
  chargeTypes: {
    label: 'Charge Type',
    module: 'Work Orders',
    help: 'How chargeable work is billed (work order and call). Free (AMC) / Free (Warranty) are set by coverage.',
    maxLength: 40,
    starting: CHARGEABLE_TYPES,
    locked: { 'Visit charge': 'Copied to the visit as its charge line.' },
    usage: [
      { table: 'tickets', column: 'charge_type', label: 'tickets' },
      { table: 'service_calls', column: 'charge_type', label: 'service calls' },
    ],
  },
  chargeLineTypes: {
    label: 'Charge Line Type',
    module: 'Call Planner',
    help: 'Lines on a call\'s charges and on the Rate Card.',
    maxLength: 20,
    starting: CHARGE_LINE_TYPES,
    locked: {
      'Visit charge': 'Copied from the work order\'s service charge.',
      Discount: 'Taken off the total, not added.',
    },
    usage: [
      { table: 'service_charge_lines', column: 'line_type', label: 'charge lines' },
      { table: 'charge_rates', column: 'line_type', label: 'Rate Card rows' },
    ],
  },
  approvalMethods: {
    label: 'Approval Method',
    module: 'Call Planner',
    help: 'How the customer approved the charges.',
    maxLength: 20,
    starting: APPROVAL_METHODS,
    locked: {},
    usage: [{ table: 'service_calls', column: 'approval_method', label: 'service calls' }],
  },
  rateUnits: {
    label: 'Rate Unit',
    module: 'Call Planner',
    help: 'Unit of a Rate Card rate.',
    maxLength: 20,
    starting: RATE_UNITS,
    locked: {},
    usage: [{ table: 'charge_rates', column: 'unit', label: 'Rate Card rows' }],
  },
  assetCategories: {
    label: 'Asset Category',
    module: 'Assets',
    help: 'Used by assets, skills and AMC contracts.',
    maxLength: 40,
    starting: ASSET_CATEGORIES,
    locked: {},
    usage: [
      { table: 'assets', column: 'category', label: 'assets' },
      { table: 'skills', column: 'category', label: 'skills' },
      { table: 'amc_contracts', column: 'categories', array: true, label: 'AMC contracts' },
    ],
  },
  assetStatuses: {
    label: 'Asset Status',
    module: 'Assets',
    help: 'Condition of an installed asset.',
    maxLength: 20,
    starting: ASSET_STATUSES,
    locked: {
      Active: 'Default for new assets.',
      Replaced: 'Left out of AMC asset linking.',
      Scrapped: 'Left out of AMC asset linking.',
    },
    usage: [{ table: 'assets', column: 'status', label: 'assets' }],
  },
  amcContractTypes: {
    label: 'AMC Contract Type',
    module: 'AMC',
    help: 'Kind of AMC contract.',
    maxLength: 30,
    starting: AMC_CONTRACT_TYPES,
    locked: { 'Labour only': 'A Labour only contract cannot cover parts.' },
    usage: [{ table: 'amc_contracts', column: 'contract_type', label: 'AMC contracts' }],
  },
  engineerStatuses: {
    label: 'Engineer Status',
    module: 'Engineers',
    help: 'Availability of an engineer.',
    maxLength: 20,
    starting: ENGINEER_STATUSES,
    locked: {
      Active: 'Only Active engineers get jobs.',
      Left: 'Left engineers are hidden from dispatch.',
    },
    usage: [{ table: 'engineers', column: 'status', label: 'engineers' }],
  },
  states: {
    label: 'State',
    module: 'Sites',
    help: 'State in a site address.',
    maxLength: 60,
    starting: INDIAN_STATES,
    locked: {},
    usage: [{ table: 'sites', column: 'state', label: 'sites' }],
  },
} satisfies Record<string, EditableList>;

export type ListKey = keyof typeof EDITABLE_LISTS;
export const LIST_KEYS = Object.keys(EDITABLE_LISTS) as ListKey[];
export const isListKey = (k: string): k is ListKey => k in EDITABLE_LISTS;

export const FIXED_LISTS: Record<string, { label: string; module: string; values: readonly (string | number)[]; reason: string }> = {
  priorities: { label: 'Priority', module: 'Work Orders', values: PRIORITIES, reason: 'SLA times are set per priority.' },
  ticketStatuses: { label: 'Work Order Status', module: 'Work Orders', values: TICKET_STATUSES, reason: 'The work order workflow (allowed moves, SLA, close, reopen).' },
  coverages: { label: 'Coverage', module: 'Work Orders', values: COVERAGES, reason: 'Decides free or chargeable work.' },
  freeChargeTypes: { label: 'Free Charge Type', module: 'Work Orders', values: FREE_CHARGE_TYPES, reason: 'Set by coverage (AMC / Warranty).' },
  slaStatuses: { label: 'SLA Status', module: 'Work Orders', values: SLA_STATUSES, reason: 'Worked out by the SLA clock.' },
  callStatuses: { label: 'Call Status', module: 'Call Planner', values: CALL_STATUSES, reason: 'The call workflow (dispatch, approval, billing).' },
  materialStatuses: { label: 'Material Status', module: 'Call Planner', values: MATERIAL_STATUSES, reason: 'Moves a call to Awaiting Material.' },
  approvalStatuses: { label: 'Approval Status', module: 'Call Planner', values: APPROVAL_STATUSES, reason: 'Work cannot start until Approved.' },
  invoiceStatuses: { label: 'Invoice Status', module: 'Call Planner', values: INVOICE_STATUSES, reason: 'Billing rules.' },
  paymentStatuses: { label: 'Payment Status', module: 'Call Planner', values: PAYMENT_STATUSES, reason: 'Billing rules.' },
  customerStatuses: { label: 'Customer Status', module: 'Customers', values: CUSTOMER_STATUSES, reason: 'Comes from ERPNext (Disabled = Blocked).' },
  siteStatuses: { label: 'Site Status', module: 'Sites', values: SITE_STATUSES, reason: 'Inactive sites cannot get new work orders.' },
};
