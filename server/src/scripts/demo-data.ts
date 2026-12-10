/**
 * npm run demo-data              add sample customers + contacts
 * npm run demo-data -- --remove  remove them again
 *
 * Lets the screens be seen before the ERPNext keys are set.
 * Every demo ERPNext ID starts with DEMO-.
 */
import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { writeContact } from '../customers/contacts.service.js';
import { createDatabase } from '../db/client.js';
import { amcContractSites, amcContracts, assets, contacts, customers, engineerSkills, engineers, sites, skills, slaPolicies, slaPolicyRules, tickets, users, zones } from '../db/schema.js';
import { todayIn } from '../assets/assets.service.js';

type DemoContact = [name: string, designation: string, mobile: string, email: string, primary: boolean, fromErpnext: boolean];
const DEMO: [string, string, string, string, string, 'Active' | 'Blocked', DemoContact[]][] = [
  ['DEMO-0001', 'Demo Engineering College', 'Education', '05AAAAA1111A1Z1', 'Main Campus\nRoorkee\nUttarakhand 247667', 'Active', [
    ['Rakesh Kumar', 'Estate Officer', '9876543210', 'estate@demo-college.in', true, true],
    ['Anita Rawat', 'IT Head', '9876543211', 'it@demo-college.in', false, true],
    ['Security Desk', 'Security Supervisor', '9876543212', '', false, false],
  ]],
  ['DEMO-0002', 'Demo Boarding School', 'Education', '', 'Tons Bridge Road\nDehradun\nUttarakhand 248001', 'Active', [
    ['Vikas Sharma', 'Bursar', '9812345670', 'bursar@demo-school.in', true, true],
  ]],
  ['DEMO-0003', 'Demo Hotel and Resort', 'Hospitality', '05BBBBB2222B1Z2', 'Rajpur Road\nDehradun\nUttarakhand 248009', 'Active', [
    ['Priya Negi', 'Front Office Manager', '9823456781', 'fom@demo-hotel.in', true, false],
    ['Maintenance Team', 'Chief Engineer', '98234 56782', '', false, false],
  ]],
  ['DEMO-0004', 'Demo Pharma Plant', 'Manufacturing', '05CCCCC3333C1Z3', 'Selaqui Industrial Area\nDehradun\nUttarakhand 248011', 'Active', []],
  ['DEMO-0005', 'Old Demo Client', 'Commercial', '', '', 'Blocked', [
    ['Sanjay Gupta', 'Owner', '12345', '', true, true],
  ]],
];

type DemoSite = { customer: string; siteName: string; address: string; city: string; pincode: string; zone: string; latitude: number; longitude: number; contact?: string; status?: 'Active' | 'Inactive' };
const DEMO_SITES: DemoSite[] = [
  { customer: 'DEMO-0001', siteName: 'Main Campus', address: 'Haridwar Road', city: 'Roorkee', pincode: '247667', zone: 'Rishikesh-Haridwar', latitude: 29.8649, longitude: 77.8966, contact: 'Rakesh Kumar' },
  { customer: 'DEMO-0001', siteName: 'Hostel Block', address: 'Ganga Bhawan', city: 'Roorkee', pincode: '247667', zone: 'Rishikesh-Haridwar', latitude: 29.8681, longitude: 77.8932, contact: 'Security Desk' },
  { customer: 'DEMO-0002', siteName: 'Academic Block', address: 'Tons Bridge Road', city: 'Dehradun', pincode: '248001', zone: 'Dehradun', latitude: 30.3346, longitude: 78.0144, contact: 'Vikas Sharma' },
  { customer: 'DEMO-0003', siteName: 'Hotel Building', address: 'Rajpur Road', city: 'Dehradun', pincode: '248009', zone: 'Dehradun', latitude: 30.3524, longitude: 78.0656, contact: 'Priya Negi' },
  { customer: 'DEMO-0004', siteName: 'Plant 1', address: 'Selaqui Industrial Area', city: 'Dehradun', pincode: '248011', zone: 'Dehradun', latitude: 30.3626, longitude: 77.8577, status: 'Inactive' },
];

type DemoAsset = { site: string; key: string; parent?: string; category: 'CCTV' | 'Network' | 'Fire Alarm' | 'AV'; brand: string; modelNo: string; serialNo: string; locationDetail: string; ipAddress?: string; installedOn?: string; warrantyEnd?: string; status?: 'Active' | 'Under repair' };
const DEMO_ASSETS: DemoAsset[] = [
  { site: 'Main Campus', key: 'nvr', category: 'CCTV', brand: 'Hikvision', modelNo: 'DS-7616NI-K2', serialNo: 'DEMO-NVR-001', locationDetail: 'Server room, Admin block', ipAddress: '192.168.1.10', installedOn: '2025-03-15', warrantyEnd: '2028-03-14' },
  { site: 'Main Campus', key: 'cam1', parent: 'nvr', category: 'CCTV', brand: 'Hikvision', modelNo: 'DS-2CD1023G0', serialNo: 'DEMO-CAM-001', locationDetail: 'Main gate', ipAddress: '192.168.1.64', installedOn: '2025-03-15', warrantyEnd: '2026-03-14' },
  { site: 'Main Campus', key: 'cam2', parent: 'nvr', category: 'CCTV', brand: 'Hikvision', modelNo: 'DS-2CD1023G0', serialNo: 'DEMO-CAM-002', locationDetail: 'Library entrance', ipAddress: '192.168.1.65', installedOn: '2025-03-15', warrantyEnd: '2026-03-14', status: 'Under repair' },
  { site: 'Main Campus', key: 'sw1', category: 'Network', brand: 'Cisco', modelNo: 'C1000-24P', serialNo: 'DEMO-SW-001', locationDetail: 'Rack 1, Admin block', ipAddress: '192.168.1.2', installedOn: '2025-03-10', warrantyEnd: '2030-03-09' },
  { site: 'Academic Block', key: 'fa1', category: 'Fire Alarm', brand: 'Honeywell', modelNo: 'Notifier NFS2-640', serialNo: 'DEMO-FA-001', locationDetail: 'Ground floor reception' },
  { site: 'Hotel Building', key: 'av1', category: 'AV', brand: 'Crestron', modelNo: 'CP4N', serialNo: 'DEMO-AV-001', locationDetail: 'Conference hall', installedOn: '2026-01-20', warrantyEnd: '2027-01-19' },
];

const { values } = parseArgs({ options: { remove: { type: 'boolean', default: false } } });
const { db, pool } = createDatabase(loadConfig().databaseUrl);

try {
  await db.transaction(async (tx) => {
    const demoIds = (await tx.select({ id: customers.id }).from(customers).where(like(customers.erpnextId, 'DEMO-%'))).map((c) => c.id);

    if (values.remove) {
      const removedEngineers = await tx.delete(engineers).where(like(engineers.erpnextEmployeeId, 'DEMO-EMP-%')).returning({ id: engineers.id });
      console.log(`Removed ${removedEngineers.length} demo engineers.`);
      if (demoIds.length) {
        const removedTickets = await tx.delete(tickets).where(inArray(tickets.customerId, demoIds)).returning({ id: tickets.id });
        if (removedTickets.length) console.log(`Removed ${removedTickets.length} tickets of demo customers.`);
        await tx.update(assets).set({ parentAssetId: null, amcId: null }).where(inArray(assets.customerId, demoIds));
        const demoAmc = (await tx.select({ id: amcContracts.id }).from(amcContracts).where(inArray(amcContracts.customerId, demoIds))).map((c) => c.id);
        if (demoAmc.length) {
          await tx.update(amcContracts).set({ renewedById: null, renewedFromId: null }).where(inArray(amcContracts.id, demoAmc));
          await tx.delete(amcContractSites).where(inArray(amcContractSites.contractId, demoAmc));
          await tx.delete(amcContracts).where(inArray(amcContracts.id, demoAmc));
        }
        await tx.delete(assets).where(inArray(assets.customerId, demoIds));
        await tx.update(contacts).set({ siteId: null }).where(inArray(contacts.customerId, demoIds));
        await tx.delete(sites).where(inArray(sites.customerId, demoIds));
        await tx.delete(contacts).where(inArray(contacts.customerId, demoIds));
        await tx.delete(customers).where(inArray(customers.id, demoIds));
      }
      // The demo SLA policy goes only if no real ticket or AMC uses it
      const [demoSla] = await tx.select({ id: slaPolicies.id }).from(slaPolicies).where(eq(slaPolicies.policyName, 'Demo Standard')).limit(1);
      if (demoSla) {
        const [used] = await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.slaPolicyId, demoSla.id)).limit(1);
        const [usedAmc] = await tx.select({ id: amcContracts.id }).from(amcContracts).where(eq(amcContracts.slaPolicyId, demoSla.id)).limit(1);
        if (used || usedAmc) console.log('Kept the Demo Standard SLA policy: real tickets or AMC contracts use it. Rename it on the SLA screen.');
        else {
          await tx.delete(slaPolicies).where(eq(slaPolicies.id, demoSla.id));
          console.log('Removed the Demo Standard SLA policy.');
          // There must always be a default: hand it to the oldest active policy
          const [hasDefault] = await tx.select({ id: slaPolicies.id }).from(slaPolicies).where(and(eq(slaPolicies.isDefault, true), isNull(slaPolicies.deletedAt))).limit(1);
          const [next] = await tx.select({ id: slaPolicies.id, name: slaPolicies.policyName }).from(slaPolicies).where(and(eq(slaPolicies.isActive, true), isNull(slaPolicies.deletedAt))).orderBy(slaPolicies.id).limit(1);
          if (!hasDefault && next) {
            await tx.update(slaPolicies).set({ isDefault: true }).where(eq(slaPolicies.id, next.id));
            console.log(`"${next.name}" is now the default SLA policy.`);
          }
        }
      }
      console.log(`Removed ${demoIds.length} demo customers with their sites, assets and AMC contracts.`);
      return;
    }

    for (const [erpnextId, name, group, gstin, address, status, people] of DEMO) {
      const values = { customerName: name, customerGroup: group, gstin, billingAddress: address, status, lastSyncedAt: new Date(), deletedAt: null };
      const [customer] = await tx
        .insert(customers)
        .values({ ...values, erpnextId })
        .onConflictDoUpdate({ target: customers.erpnextId, set: values })
        .returning();

      for (const [i, [contactName, designation, mobile, email, isPrimary, fromErp]] of people.entries()) {
        const [existing] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.customerId, customer!.id), eq(contacts.contactName, contactName)))
          .limit(1);
        await writeContact(
          tx,
          {
            contactName, designation, mobile, whatsapp: '', email, isPrimary,
            customerId: customer!.id,
            erpnextId: fromErp ? `DEMO-CONT-${customer!.id}-${i}` : null,
            deletedAt: null,
          },
          existing?.id,
        );
      }
    }
    for (const site of DEMO_SITES) {
      const [customer] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.erpnextId, site.customer)).limit(1);
      const [contact] = site.contact
        ? await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.customerId, customer!.id), eq(contacts.contactName, site.contact))).limit(1)
        : [];
      const [existing] = await tx
        .select({ id: sites.id })
        .from(sites)
        .where(and(eq(sites.customerId, customer!.id), eq(sites.siteName, site.siteName)))
        .limit(1);
      const [zone] = await tx.select({ id: zones.id }).from(zones).where(eq(zones.name, site.zone)).limit(1);
      if (!zone) throw new Error(`Zone ${site.zone} not found. Run: npm run db:migrate`);
      const row = {
        siteName: site.siteName, customerId: customer!.id, address: site.address, city: site.city, state: 'Uttarakhand',
        pincode: site.pincode, zoneId: zone.id, latitude: site.latitude, longitude: site.longitude,
        contactId: contact?.id ?? null, status: site.status ?? ('Active' as const), deletedAt: null,
      };
      if (existing) await tx.update(sites).set(row).where(eq(sites.id, existing.id));
      else await tx.insert(sites).values(row);
      if (contact) {
        const [s] = await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.customerId, customer!.id), eq(sites.siteName, site.siteName))).limit(1);
        await tx.update(contacts).set({ siteId: s!.id }).where(eq(contacts.id, contact.id));
      }
    }

    const assetIds = new Map<string, number>();
    for (const a of DEMO_ASSETS) {
      const [site] = await tx
        .select({ id: sites.id, customerId: sites.customerId })
        .from(sites)
        .where(and(eq(sites.siteName, a.site), inArray(sites.customerId, (await tx.select({ id: customers.id }).from(customers).where(like(customers.erpnextId, 'DEMO-%'))).map((c) => c.id))))
        .limit(1);
      const row = {
        customerId: site!.customerId, siteId: site!.id, category: a.category, brand: a.brand, modelNo: a.modelNo,
        serialNo: a.serialNo, locationDetail: a.locationDetail, ipAddress: a.ipAddress ?? '',
        installedOn: a.installedOn ?? null, warrantyEnd: a.warrantyEnd ?? null, status: a.status ?? ('Active' as const),
        parentAssetId: a.parent ? assetIds.get(a.parent) ?? null : null, deletedAt: null,
      };
      const [existing] = await tx.select({ id: assets.id }).from(assets).where(eq(assets.serialNo, a.serialNo)).limit(1);
      const [saved] = existing
        ? await tx.update(assets).set(row).where(eq(assets.id, existing.id)).returning({ id: assets.id })
        : await tx.insert(assets).values(row).returning({ id: assets.id });
      assetIds.set(a.key, saved!.id);
    }

    // AMC contracts, dated around today: one active, one expiring soon, one expired
    const today = todayIn();
    const day = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);
    // Exactly one year: start -> start + 1 year - 1 day, and back
    const yearAfter = (start: string) => { const d = new Date(`${start}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + 1); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
    const yearBefore = (end: string) => { const d = new Date(`${end}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() - 1); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
    const DEMO_AMC = [
      { no: 'AMC-DEMO-001', customer: 'DEMO-0001', type: 'Comprehensive' as const, start: day(-90), end: yearAfter(day(-90)), value: 185000, categories: ['CCTV', 'Network'], sites: ['Main Campus', 'Hostel Block'], pm: 4, parts: true },
      { no: 'AMC-DEMO-002', customer: 'DEMO-0002', type: 'Non-comprehensive' as const, start: yearBefore(day(20)), end: day(20), value: 48000, categories: ['Fire Alarm'], sites: ['Academic Block'], pm: 2, parts: false },
      { no: 'AMC-DEMO-003', customer: 'DEMO-0003', type: 'Labour only' as const, start: yearBefore(day(-36)), end: day(-36), value: 30000, categories: ['AV'], sites: ['Hotel Building'], pm: 2, parts: false },
    ];
    for (const a of DEMO_AMC) {
      const [customer] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.erpnextId, a.customer)).limit(1);
      const siteRows = await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.customerId, customer!.id), inArray(sites.siteName, a.sites)));
      const values = {
        customerId: customer!.id, contractType: a.type, startDate: a.start, endDate: a.end, contractValue: a.value,
        categories: a.categories, pmVisitsPerYear: a.pm, partsCovered: a.parts, isDraft: false, deletedAt: null,
      };
      const [existing] = await tx.select({ id: amcContracts.id }).from(amcContracts).where(eq(amcContracts.contractNo, a.no)).limit(1);
      const [c] = existing
        ? await tx.update(amcContracts).set(values).where(eq(amcContracts.id, existing.id)).returning({ id: amcContracts.id })
        : await tx.insert(amcContracts).values({ ...values, contractNo: a.no }).returning({ id: amcContracts.id });
      await tx.delete(amcContractSites).where(eq(amcContractSites.contractId, c!.id));
      await tx.insert(amcContractSites).values(siteRows.map((s) => ({ contractId: c!.id, siteId: s.id })));
      await tx
        .update(assets)
        .set({ amcId: c!.id })
        .where(and(eq(assets.customerId, customer!.id), inArray(assets.siteId, siteRows.map((s) => s.id)), inArray(assets.category, a.categories as ('CCTV' | 'Network' | 'Fire Alarm' | 'AV')[])));
    }

    // 1.6 Demo engineers (skills from the starting skill list)
    const DEMO_ENGINEERS = [
      { id: 'DEMO-EMP-001', name: 'Demo Rahul Negi', designation: 'Senior Service Engineer', mobile: '9000000101', zone: 'Dehradun', lead: true, max: 4, status: 'Active' as const,
        skills: [['CCTV installation', 3], ['NVR / VMS configuration', 3], ['Switch / router / firewall', 2]] as const },
      { id: 'DEMO-EMP-002', name: 'Demo Amit Rawat', designation: 'Service Engineer', mobile: '9000000102', zone: 'Rishikesh-Haridwar', lead: false, max: 5, status: 'Active' as const,
        skills: [['CCTV installation', 2], ['Structured cabling', 2], ['Fibre splicing', 1]] as const },
      { id: 'DEMO-EMP-003', name: 'Demo Sunil Bisht', designation: 'Fire & Safety Technician', mobile: '9000000103', zone: 'Dehradun', lead: true, max: 4, status: 'Active' as const,
        skills: [['Fire alarm panel', 3], ['Fire detector wiring', 3], ['PA system', 2]] as const },
      { id: 'DEMO-EMP-004', name: 'Demo Pooja Thapa', designation: 'AV Engineer', mobile: '9000000104', zone: 'Kumaon', lead: false, max: 3, status: 'On leave' as const,
        skills: [['AV / video conferencing', 3], ['Access control & biometrics', 1]] as const },
    ];
    let engineersAdded = 0;
    for (const e of DEMO_ENGINEERS) {
      const [exists] = await tx.select({ id: engineers.id }).from(engineers).where(and(eq(engineers.erpnextEmployeeId, e.id), isNull(engineers.deletedAt))).limit(1);
      if (exists) continue;
      const [zone] = await tx.select({ id: zones.id }).from(zones).where(eq(zones.name, e.zone)).limit(1);
      if (!zone) throw new Error(`Zone ${e.zone} not found. Run: npm run db:migrate`);
      const [eng] = await tx
        .insert(engineers)
        .values({ engineerName: e.name, erpnextEmployeeId: e.id, mobile: e.mobile, whatsapp: e.mobile, designation: e.designation, baseZoneId: zone.id, canLead: e.lead, maxJobsPerDay: e.max, status: e.status })
        .returning();
      for (const [skillName, level] of e.skills) {
        const [skill] = await tx.select({ id: skills.id }).from(skills).where(and(eq(skills.name, skillName), isNull(skills.deletedAt))).limit(1);
        if (skill) await tx.insert(engineerSkills).values({ engineerId: eng!.id, skillId: skill.id, level });
      }
      engineersAdded++;
    }
    console.log(`Added ${engineersAdded} demo engineers.`);

    // 1.8 A demo SLA policy (default only if there is none yet); escalations go to the first admin
    const [anyPolicy] = await tx.select({ id: slaPolicies.id }).from(slaPolicies).where(and(eq(slaPolicies.isDefault, true), isNull(slaPolicies.deletedAt))).limit(1);
    const [admin] = await tx.select({ id: users.id }).from(users).where(eq(users.isActive, true)).orderBy(sql`exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = ${users.id} and r.name = 'Admin') desc`, users.id).limit(1);
    const [demoSla] = await tx.select({ id: slaPolicies.id }).from(slaPolicies).where(eq(slaPolicies.policyName, 'Demo Standard')).limit(1);
    if (!demoSla && admin) {
      const [p] = await tx.insert(slaPolicies).values({ policyName: 'Demo Standard', isDefault: !anyPolicy, notes: 'Demo policy: change or replace it.' }).returning();
      const r = (priority: 'P1' | 'P2' | 'P3' | 'P4', responseHrs: number, resolutionHrs: number, businessHoursOnly: boolean, includeSaturday: boolean) =>
        ({ policyId: p!.id, priority, responseHrs, resolutionHrs, businessHoursOnly, includeSaturday, escalateL1UserId: admin.id, escalateL2UserId: admin.id });
      await tx.insert(slaPolicyRules).values([r('P1', 2, 8, false, false), r('P2', 4, 24, true, true), r('P3', 8, 48, true, false), r('P4', 24, 72, true, false)]);
      console.log('Added the Demo Standard SLA policy.');
    } else if (!admin) {
      console.log('No login user yet, so no demo SLA policy. Run npm run create-user first.');
    }

    console.log(`Loaded ${DEMO.length} demo customers, ${DEMO_SITES.length} sites, ${DEMO_ASSETS.length} assets and ${DEMO_AMC.length} AMC contracts. Remove with: npm run demo-data -- --remove`);
  });
} finally {
  await pool.end();
}
