"""ERPNext -> HelpDesk Pro sync for modules 1.1 and 1.2, with ERPNext faked."""

import json
from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import responses
from django.core.management import CommandError, call_command
from django.test import TestCase, override_settings
from django.utils import timezone

from customers.models import Contact, Customer

from .models import SyncLog
from .sync import clean_address

ERP = "https://erp.test"
SETTINGS = {
    "URL": ERP, "API_KEY": "key", "API_SECRET": "secret", "TIMEOUT": 30,
    "PAGE_SIZE": 200, "OVERLAP_MINUTES": 5, "SYNC_CONTACTS": True,
}  # fmt: skip


def customer_row(**overrides):
    row = {
        "name": "CUST-0001",
        "customer_name": "IIT Roorkee",
        "customer_group": "Education",
        "gstin": "05aaacI1234a1z5",
        "primary_address": "Main Campus<br>Roorkee<br />\nUttarakhand<br>",
        "disabled": 0,
        "modified": "2026-12-01 10:00:00",
    }
    row.update(overrides)
    return row


def contact_row(**overrides):
    row = {
        "name": "Rakesh Kumar-IIT Roorkee",
        "first_name": "Rakesh",
        "last_name": "Kumar",
        "designation": "Estate Officer",
        "mobile_no": "+91 98765 43210",
        "phone": None,
        "email_id": "Rakesh@IITR.ac.in",
        "is_primary_contact": 1,
        "modified": "2026-12-01 10:00:00",
        "link_name": "CUST-0001",
    }
    row.update(overrides)
    return row


def query(call) -> dict:
    return {k: v[0] for k, v in parse_qs(urlparse(call.request.url).query).items()}


@override_settings(ERPNEXT=SETTINGS)
class SyncTests(TestCase):
    def setUp(self):
        self.mock = responses.RequestsMock(assert_all_requests_are_fired=False)
        self.mock.start()
        self.addCleanup(self.mock.stop)
        self.addCleanup(self.mock.reset)
        self.customers, self.contacts, self.status = [], [], 200
        # Answers are read at call time, so tests can change them between runs
        self.mock.add_callback(responses.GET, f"{ERP}/api/resource/Customer", callback=lambda r: self.answer(self.customers))
        self.mock.add_callback(responses.GET, f"{ERP}/api/resource/Contact", callback=lambda r: self.answer(self.contacts))

    def answer(self, rows):
        if self.status != 200:
            return self.status, {}, json.dumps({"exc": "Server error"})
        return 200, {}, json.dumps({"data": rows})

    def calls_to(self, doctype):
        return [c for c in self.mock.calls if f"/api/resource/{doctype}" in c.request.url]

    def sync(self, *args):
        call_command("erpnext_sync", *args, stdout=open("/dev/null", "w"))

    # --- Customer -------------------------------------------------------

    def test_customers_created_with_mapped_fields(self):
        self.customers = [
            customer_row(),
            customer_row(name="CUST-0002", customer_name="Old Client", disabled=1, gstin=None, primary_address=None),
        ]
        self.sync("--only", "customers")

        iit = Customer.objects.get(erpnext_id="CUST-0001")
        self.assertEqual(iit.customer_name, "IIT Roorkee")
        self.assertEqual(iit.customer_group, "Education")
        self.assertEqual(iit.gstin, "05AAACI1234A1Z5")
        self.assertEqual(iit.billing_address, "Main Campus\nRoorkee\nUttarakhand")
        self.assertEqual(iit.status, Customer.Status.ACTIVE)
        self.assertIsNotNone(iit.last_synced_at)
        self.assertEqual(Customer.objects.get(erpnext_id="CUST-0002").status, Customer.Status.BLOCKED)

        log = SyncLog.objects.get(entity="customers")
        self.assertEqual(log.status, SyncLog.Status.SUCCESS)
        self.assertEqual(log.mode, "full", "First run ever reads everything")
        self.assertEqual(log.created_count, 2)

    def test_api_key_sent_in_frappe_token_format(self):
        self.customers = [customer_row()]
        self.sync("--only", "customers")
        self.assertEqual(self.mock.calls[0].request.headers["Authorization"], "token key:secret")

    def test_second_run_updates_and_asks_only_for_changed_records(self):
        self.customers = [customer_row()]
        self.sync("--only", "customers")
        self.customers = [customer_row(customer_name="IIT Roorkee (Main)")]
        self.sync("--only", "customers")

        self.assertEqual(Customer.objects.count(), 1, "Matched on erpnext_id, no duplicate")
        self.assertEqual(Customer.objects.get().customer_name, "IIT Roorkee (Main)")

        last = SyncLog.objects.filter(entity="customers").order_by("-id").first()
        self.assertEqual(last.mode, "incremental")
        self.assertEqual(last.updated_count, 1)

        first_filters = json.loads(query(self.calls_to("Customer")[0])["filters"])
        second_filters = json.loads(query(self.calls_to("Customer")[1])["filters"])
        self.assertEqual(first_filters, [])
        self.assertEqual(second_filters[0][:3], ["Customer", "modified", ">="])

    def test_incremental_start_is_last_success_minus_overlap_in_local_time(self):
        self.customers = [customer_row()]
        self.sync("--only", "customers")
        first_start = SyncLog.objects.get().started_at

        self.sync("--only", "customers")

        sent = json.loads(query(self.calls_to("Customer")[1])["filters"])[0][3]
        expected = timezone.localtime(first_start - timedelta(minutes=5)).strftime("%Y-%m-%d %H:%M:%S")
        self.assertEqual(sent, expected)

    def test_full_option_reads_everything(self):
        self.customers = [customer_row()]
        self.sync("--only", "customers")
        self.sync("--only", "customers", "--full")

        self.assertEqual(query(self.calls_to("Customer")[1])["filters"], "[]")
        self.assertEqual(SyncLog.objects.order_by("-id").first().mode, "full")

    @override_settings(ERPNEXT={**SETTINGS, "PAGE_SIZE": 2})
    def test_reads_every_page(self):
        # Two pages, answered in order
        self.mock.remove(responses.GET, f"{ERP}/api/resource/Customer")
        self.mock.add(responses.GET, f"{ERP}/api/resource/Customer",
                      json={"data": [customer_row(name="C1"), customer_row(name="C2")]})
        self.mock.add(responses.GET, f"{ERP}/api/resource/Customer", json={"data": [customer_row(name="C3")]})

        self.sync("--only", "customers")

        self.assertEqual(Customer.objects.count(), 3)
        starts = [query(c)["limit_start"] for c in self.calls_to("Customer")]
        self.assertEqual(starts, ["0", "2"])

    def test_customer_removed_here_comes_back_on_sync(self):
        customer = Customer.objects.create(customer_name="X", erpnext_id="CUST-0001")
        customer.soft_delete()

        self.customers = [customer_row()]
        self.sync("--only", "customers")

        customer = Customer.all_objects.get(pk=customer.pk)
        self.assertIsNone(customer.deleted_at)

    # --- Contact --------------------------------------------------------

    def test_contacts_linked_to_their_customer(self):
        self.customers = [customer_row()]
        self.contacts = [contact_row(), contact_row(name="Stranger", link_name="CUST-9999")]
        self.sync()

        contact = Contact.objects.get(erpnext_id="Rakesh Kumar-IIT Roorkee")
        self.assertEqual(contact.contact_name, "Rakesh Kumar")
        self.assertEqual(contact.mobile, "9876543210")
        self.assertEqual(contact.whatsapp, "9876543210")
        self.assertEqual(contact.email, "rakesh@iitr.ac.in")
        self.assertTrue(contact.is_primary)
        self.assertEqual(contact.customer.erpnext_id, "CUST-0001")
        self.assertTrue(contact.is_from_erpnext)

        log = SyncLog.objects.get(entity="contacts")
        self.assertEqual((log.created_count, log.skipped_count), (1, 1))
        self.assertIn("CUST-9999", log.message)

        filters = json.loads(query(self.calls_to("Contact")[0])["filters"])
        self.assertEqual(filters[0], ["Dynamic Link", "link_doctype", "=", "Customer"])

    def test_mobile_change_in_erpnext_updates_whatsapp_too(self):
        self.customers, self.contacts = [customer_row()], [contact_row()]
        self.sync()
        self.contacts = [contact_row(mobile_no="9000000001")]
        self.sync()

        contact = Contact.objects.get()
        self.assertEqual((contact.mobile, contact.whatsapp), ("9000000001", "9000000001"))

    def test_two_primary_contacts_in_erpnext_keep_only_the_last(self):
        self.customers = [customer_row()]
        self.contacts = [contact_row(name="A", mobile_no="9000000001"), contact_row(name="B", mobile_no="9000000002")]
        self.sync()

        self.assertEqual(list(Contact.objects.filter(is_primary=True).values_list("erpnext_id", flat=True)), ["B"])

    def test_invalid_mobile_from_erpnext_is_kept_and_noted(self):
        self.customers, self.contacts = [customer_row()], [contact_row(mobile_no="12345")]
        self.sync()

        self.assertEqual(Contact.objects.get().mobile, "12345")
        self.assertIn("no valid mobile", SyncLog.objects.get(entity="contacts").message)

    @override_settings(ERPNEXT={**SETTINGS, "SYNC_CONTACTS": False})
    def test_contacts_skipped_when_contact_sync_is_off(self):
        self.customers, self.contacts = [customer_row()], [contact_row()]
        self.sync()

        self.assertFalse(Contact.objects.exists())
        self.assertEqual(self.calls_to("Contact"), [])

    # --- Failures -------------------------------------------------------

    def test_erpnext_error_is_logged_and_command_fails(self):
        self.status = 500
        with self.assertRaises(CommandError):
            self.sync("--only", "customers")

        log = SyncLog.objects.get()
        self.assertEqual(log.status, SyncLog.Status.FAILED)
        self.assertIn("HTTP 500", log.message)
        self.assertFalse(Customer.objects.exists())

    def test_wrong_api_key_fails_with_clear_message(self):
        self.status = 401
        with self.assertRaises(CommandError):
            self.sync("--only", "customers")
        self.assertIn("HTTP 401", SyncLog.objects.get().message)

    def test_failed_run_does_not_move_the_incremental_start_point(self):
        self.customers = [customer_row()]
        self.sync("--only", "customers")
        good_start = SyncLog.objects.get().started_at

        self.status = 500
        with self.assertRaises(CommandError):
            self.sync("--only", "customers")

        self.assertEqual(SyncLog.last_success_start("customers"), good_start)

    @override_settings(ERPNEXT={**SETTINGS, "API_KEY": ""})
    def test_missing_settings_stop_the_command(self):
        with self.assertRaises(CommandError):
            self.sync()
        self.assertEqual(len(self.mock.calls), 0)
        self.assertFalse(SyncLog.objects.exists())

    def test_only_option_is_validated(self):
        with self.assertRaises(CommandError):
            self.sync("--only", "items")


class CleanAddressTests(TestCase):
    def test_clean_address(self):
        self.assertEqual(clean_address("Main Campus<br>Roorkee<br />\nUttarakhand<br>"), "Main Campus\nRoorkee\nUttarakhand")
        self.assertEqual(clean_address("A &amp; B<br>"), "A & B")
        self.assertEqual(clean_address(None), "")
