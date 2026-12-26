/** Settings centre: every admin and master screen, grouped. A link shows when the user is explicitly authorized. */
import type { Action, Doctype } from '../../api';

export type SettingsLink = { to: string; label: string; hint: string; doc?: Doctype; action?: Action; adminOnly?: boolean };
export type SettingsSection = { title: string; links: SettingsLink[] };

export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    title: 'Company',
    links: [{ to: '/settings/company', label: 'Company & Branding', hint: 'Name, logo, colour, address, GSTIN', adminOnly: true }],
  },
  {
    title: 'Interface Customization',
    links: [{ to: '/settings/guides', label: 'Module Instructions', hint: 'Help boxes on each module: text, on/off, default, reset users\' choices', adminOnly: true }],
  },
  {
    title: 'Service configuration',
    links: [
      { to: '/ticket-categories', label: 'Work Order Categories', hint: 'Categories, sub-categories, default priority and skill', doc: 'Ticket Category' },
      { to: '/sla', label: 'SLA Policies', hint: 'Response and resolution times, business hours, holidays', doc: 'SLA Policy' },
      { to: '/settings/projects', label: 'Projects (ERPNext)', hint: 'Project required on work orders, other-customer projects', adminOnly: true },
      { to: '/settings/feedback', label: 'Customer Feedback', hint: 'Google Review link, link validity, automatic links', doc: 'Customer Feedback', action: 'settings' },
      { to: '/settings/report-photos', label: 'Service Report Photos', hint: 'Which photo categories engineers must add', adminOnly: true },
      { to: '/settings/recommendation', label: 'Engineer Recommendation', hint: 'Skill-based ranking weights and override rules', adminOnly: true },
      { to: '/settings/history', label: 'Repeat Complaint Rules', hint: 'When the work order history says “Repeated Complaint”', adminOnly: true },
      { to: '/rate-card', label: 'Rate Card', hint: 'Visit and service charge rates', doc: 'Rate Card' },
      { to: '/zones', label: 'Service Zones', hint: 'Zones, states and the places in each', doc: 'Zone' },
      { to: '/options', label: 'Dropdown Options', hint: 'Sources, charge types, statuses and other lists', doc: 'Dropdown Option' },
    ],
  },
  {
    title: 'Engineers',
    links: [
      { to: '/skills', label: 'Skills', hint: 'Skills you can give engineers', doc: 'Skill' },
      { to: '/performance-settings', label: 'Performance & Lystloc', hint: 'Visit check radius, check-in source, live tracking', adminOnly: true },
    ],
  },
  {
    title: 'Users & access',
    links: [
      { to: '/users', label: 'Users', hint: 'Logins, roles, active / inactive', doc: 'User' },
    ],
  },
  {
    title: 'Security',
    links: [
      { to: '/permissions', label: 'Role Permissions Manager', hint: 'Rules per role and document, levels, audit log, restore', doc: 'Role' },
      { to: '/permissions?tab=roles', label: 'Roles & Role Profiles', hint: 'Create roles and bundles of roles', doc: 'Role' },
    ],
  },
  {
    title: 'Integrations',
    links: [
      { to: '/sync-log', label: 'ERPNext Sync', hint: 'Customers, contacts, sites, holidays — status and retry', doc: 'Sync Log' },
      { to: '/settings/erp-wo-sync', label: 'ERPNext Work Order Sync', hint: 'Work orders ↔ ERPNext Maintenance Visits: setup, initial sync, log, conflicts', doc: 'Sync Log' },
    ],
  },
];
