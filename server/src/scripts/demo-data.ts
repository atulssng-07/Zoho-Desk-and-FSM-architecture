/**
 * npm run demo-data              add sample customers + contacts
 * npm run demo-data -- --remove  remove them again
 *
 * Lets the screens be seen before the ERPNext keys are set.
 * Every demo ERPNext ID starts with DEMO-.
 */
import { and, eq, inArray, like } from 'drizzle-orm';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { writeContact } from '../customers/contacts.service.js';
import { createDatabase } from '../db/client.js';
import { contacts, customers, sites, zones } from '../db/schema.js';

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

const { values } = parseArgs({ options: { remove: { type: 'boolean', default: false } } });
const { db, pool } = createDatabase(loadConfig().databaseUrl);

try {
  await db.transaction(async (tx) => {
    const demoIds = (await tx.select({ id: customers.id }).from(customers).where(like(customers.erpnextId, 'DEMO-%'))).map((c) => c.id);

    if (values.remove) {
      if (demoIds.length) {
        await tx.update(contacts).set({ siteId: null }).where(inArray(contacts.customerId, demoIds));
        await tx.delete(sites).where(inArray(sites.customerId, demoIds));
        await tx.delete(contacts).where(inArray(contacts.customerId, demoIds));
        await tx.delete(customers).where(inArray(customers.id, demoIds));
      }
      console.log(`Removed ${demoIds.length} demo customers and their sites.`);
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

    console.log(`Loaded ${DEMO.length} demo customers and ${DEMO_SITES.length} sites. Remove with: npm run demo-data -- --remove`);
  });
} finally {
  await pool.end();
}
