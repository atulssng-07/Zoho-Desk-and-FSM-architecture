/**
 * One place for page hierarchy: breadcrumb labels, parent pages, record names, the module guide
 * shown on the page and the permission needed to link to it. Add a route here, not in the page.
 *
 * Record names come from /api/nav-names (only when the user may read the record), e.g. a ticket
 * number instead of "Details".
 */
import { matchPath } from 'react-router';
import type { Doctype } from '../api';
import { SETTINGS_SECTIONS } from '../pages/settings/sections';

export type NameKind = 'customer' | 'contact' | 'site' | 'asset' | 'amc' | 'ticket' | 'call' | 'report' | 'engineer' | 'policy' | 'category' | 'project';
type Label = string | { kind: NameKind; param: string; fallback: string } | { param: string };
export type RouteNode = { path: string; label: Label; parent?: string; guide?: string; doc?: Doctype };

const R = (path: string, label: Label, parent?: string, guide?: string, doc?: Doctype): RouteNode => ({ path, label, parent, guide, doc });
const name = (kind: NameKind, param: string, fallback: string) => ({ kind, param, fallback });

const NODES: RouteNode[] = [
  R('/home', 'Dashboard', undefined, 'home'),
  R('/my-jobs', 'My Jobs', undefined, 'my-jobs'),
  // Work orders
  R('/tickets', 'Work Orders', undefined, 'tickets', 'Ticket'),
  R('/tickets/new', 'New Work Order', '/tickets', 'ticket-form', 'Ticket'),
  R('/tickets/:ticketId', name('ticket', 'ticketId', 'Work Order'), '/tickets', 'ticket-detail', 'Ticket'),
  R('/tickets/:ticketId/edit', 'Edit', '/tickets/:ticketId', 'ticket-form', 'Ticket'),
  R('/tickets/:ticketId/assign', 'Assign Engineer', '/tickets/:ticketId', 'assign', 'Ticket'),
  // Visits
  R('/planner', 'Call Planner', undefined, 'planner', 'Service Call'),
  R('/call-management', 'Call Management', undefined, undefined, 'Call Management'),
  R('/call-management/workspace', 'My Workspace', '/call-management', undefined, 'Call Management'),
  R('/call-management/logs', 'Call Logs', '/call-management', undefined, 'Call Management'),
  R('/call-management/missed', 'Missed Calls', '/call-management', undefined, 'Call Management'),
  R('/call-management/follow-ups', 'Follow-ups', '/call-management', undefined, 'Call Management'),
  R('/call-management/mappings', 'User Mapping', '/call-management', undefined, 'Call Management'),
  R('/call-management/matching', 'Customer Matching', '/call-management', undefined, 'Call Management'),
  R('/call-management/status', 'Integration Status', '/call-management', undefined, 'Call Management'),
  R('/calls/new', 'New Visit', '/planner', 'planner', 'Service Call'),
  R('/calls/:callId', name('call', 'callId', 'Service Visit'), '/planner', 'call', 'Service Call'),
  R('/calls/:callId/report', 'Service Report', '/calls/:callId', 'service-report-form', 'Service Call'),
  R('/rate-card', 'Rate Card', '/settings', 'rate-card', 'Rate Card'),
  // Reports, feedback, serials
  R('/service-reports', 'Service Reports', undefined, 'service-reports', 'Service Report'),
  R('/service-reports/:reportId', name('report', 'reportId', 'Service Report'), '/service-reports', 'service-reports', 'Service Report'),
  R('/feedback', 'Customer Feedback', undefined, 'feedback', 'Customer Feedback'),
  R('/projects', 'Projects', undefined, 'projects', 'Project'),
  R('/projects/:projectId', name('project', 'projectId', 'Project'), '/projects', 'project-detail', 'Project'),
  R('/serials', 'Serial Numbers', undefined, 'serials', 'Serial Number'),
  R('/serials/:serial', { param: 'serial' }, '/serials', 'serials', 'Serial Number'),
  // Customers
  R('/customers', 'Customers', undefined, 'customers', 'Customer'),
  R('/customers/:customerId', name('customer', 'customerId', 'Customer'), '/customers', 'customer-detail', 'Customer'),
  R('/customers/:customerId/dashboard', 'Dashboard', '/customers/:customerId', 'customer-detail', 'Customer'),
  R('/customers/:customerId/contacts/new', 'New Contact', '/customers/:customerId', 'customer-detail', 'Contact'),
  R('/customers/:customerId/contacts/:contactId/edit', name('contact', 'contactId', 'Contact'), '/customers/:customerId', 'customer-detail', 'Contact'),
  R('/customers/:customerId/sites', 'Sites', '/customers/:customerId', 'sites', 'Site'),
  R('/customers/:customerId/sites/new', 'New Site', '/customers/:customerId/sites', 'sites', 'Site'),
  R('/customers/:customerId/sites/:siteId/edit', name('site', 'siteId', 'Site'), '/customers/:customerId/sites', 'sites', 'Site'),
  R('/customers/:customerId/assets', 'Assets', '/customers/:customerId', 'assets', 'Asset'),
  R('/customers/:customerId/assets/new', 'New Asset', '/customers/:customerId/assets', 'assets', 'Asset'),
  R('/customers/:customerId/assets/:assetId/edit', name('asset', 'assetId', 'Asset'), '/customers/:customerId/assets', 'assets', 'Asset'),
  R('/customers/:customerId/amc', 'AMC Contracts', '/customers/:customerId', 'amc', 'AMC Contract'),
  R('/customers/:customerId/amc/new', 'New AMC Contract', '/customers/:customerId/amc', 'amc', 'AMC Contract'),
  R('/customers/:customerId/amc/:amcId', name('amc', 'amcId', 'AMC Contract'), '/customers/:customerId/amc', 'amc', 'AMC Contract'),
  R('/customers/:customerId/tickets', 'Work Orders', '/customers/:customerId', 'tickets', 'Ticket'),
  R('/customers/:customerId/communications', 'Communication', '/customers/:customerId', 'customer-detail', 'Communication'),
  R('/sites', 'Sites', undefined, 'sites', 'Site'),
  R('/assets', 'Assets', undefined, 'assets', 'Asset'),
  // Field
  R('/engineers', 'Engineers', undefined, 'engineers', 'Engineer'),
  R('/engineers/new', 'New Engineer', '/engineers', 'engineers', 'Engineer'),
  R('/engineers/:engineerId/edit', name('engineer', 'engineerId', 'Engineer'), '/engineers', 'engineers', 'Engineer'),
  R('/engineers/:engineerId/performance', 'Performance Dashboard', '/engineers/:engineerId/edit', 'engineer-performance', 'Engineer'),
  R('/live', 'Live Map', undefined, 'live', 'Live Location'),
  R('/lystloc', 'Attendance', undefined, 'attendance', 'Live Location'),
  R('/lystloc/customers', 'Lystloc Customers', '/lystloc', 'attendance', 'Live Location'),
  R('/lystloc/staff', 'Lystloc Staff', '/lystloc', 'attendance', 'Live Location'),
  R('/performance', 'Performance', undefined, 'performance', 'Engineer Performance'),
  R('/travel', 'Travel', undefined, 'travel', 'Travel Allowance'),
  R('/notifications', 'Notifications', undefined, 'notifications'),
  R('/account', 'My account', undefined, 'account'),
  // Settings
  R('/settings', 'Settings', undefined, 'settings'),
  R('/settings/guides', 'Module Instructions', '/settings', 'guides'),
  R('/users', 'User Management', '/settings', 'users', 'User'),
  R('/permissions', 'Role Permissions', '/settings', 'permissions', 'Role'),
  R('/sla', 'SLA Policies', '/settings', 'sla', 'SLA Policy'),
  R('/sla/new', 'New SLA Policy', '/sla', 'sla', 'SLA Policy'),
  R('/sla/calendar', 'Business Hours & Holidays', '/sla', 'sla', 'SLA Policy'),
  R('/sla/:policyId/edit', name('policy', 'policyId', 'SLA Policy'), '/sla', 'sla', 'SLA Policy'),
  R('/ticket-categories', 'Work Order Categories', '/settings', 'categories', 'Ticket Category'),
  R('/ticket-categories/new', 'New Category', '/ticket-categories', 'categories', 'Ticket Category'),
  R('/ticket-categories/:categoryId/edit', name('category', 'categoryId', 'Category'), '/ticket-categories', 'categories', 'Ticket Category'),
  R('/skills', 'Skills', '/settings', 'skills', 'Skill'),
  R('/zones', 'Service Zones', '/settings', 'zones', 'Zone'),
  R('/sync-log', 'ERPNext Sync', '/settings', 'sync-log', 'Sync Log'),
  R('/options', 'Dropdown Options', '/settings', 'options', 'Dropdown Option'),
];

// Every other Settings link becomes a child of Settings (one list: Settings → sections.ts)
for (const l of SETTINGS_SECTIONS.flatMap((s) => s.links)) {
  const path = l.to.split('?')[0]!;
  if (!NODES.some((n) => n.path === path)) NODES.push(R(path, l.label, '/settings', 'settings-page', l.doc));
}

/** Static paths before ":param" paths, so /tickets/new never reads as ticket "new". */
const ORDERED = [...NODES].sort((a, b) => (a.path.includes(':') ? 1 : 0) - (b.path.includes(':') ? 1 : 0));

export function findNode(pathname: string) {
  for (const n of ORDERED) {
    const m = matchPath({ path: n.path, end: true }, pathname);
    if (m) return { node: n, params: m.params as Record<string, string> };
  }
  return null;
}
const byPath = (path: string) => NODES.find((n) => n.path === path);
const fill = (path: string, params: Record<string, string>) => path.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(params[k] ?? ''));

export type Crumb = { label: string; to: string; doc?: Doctype; pending?: boolean };

/** Chain of pages from the top to this one, with record names where known. */
export function crumbsFor(pathname: string, names: Record<string, string | null | undefined>): { crumbs: Crumb[]; guide: string | null; kinds: Record<string, string> } {
  const hit = findNode(pathname);
  if (!hit) return { crumbs: [], guide: null, kinds: {} };
  const kinds: Record<string, string> = {};
  const chain: RouteNode[] = [];
  for (let n: RouteNode | undefined = hit.node; n; n = n.parent ? byPath(n.parent) : undefined) chain.unshift(n);
  const crumbs = chain.map((n) => {
    let label: string;
    let pending = false;
    if (typeof n.label === 'string') label = n.label;
    else if ('kind' in n.label) {
      const id = hit.params[n.label.param]!;
      kinds[n.label.kind] = id;
      const v = names[`${n.label.kind}:${id}`];
      pending = v === undefined;
      label = v || n.label.fallback;
    } else label = decodeURIComponent(hit.params[n.label.param] ?? '');
    return { label, to: fill(n.path, hit.params), doc: n.doc, pending };
  });
  return { crumbs, guide: hit.node.guide ?? null, kinds };
}
