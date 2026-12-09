"""Modules 1.1 Customer (read-only screens) and 1.2 Contact (rules)."""

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.test import TestCase, override_settings
from django.urls import reverse

from core import phone

from .models import Contact, Customer

_counter = 0


def make_customer(**kwargs) -> Customer:
    global _counter
    _counter += 1
    defaults = {"customer_name": f"Customer {_counter}", "erpnext_id": f"CUST-{_counter:04d}"}
    defaults.update(kwargs)
    return Customer.objects.create(**defaults)


def make_contact(customer, **kwargs) -> Contact:
    global _counter
    _counter += 1
    defaults = {"contact_name": f"Person {_counter}", "mobile": f"9{_counter:09d}"}
    defaults.update(kwargs)
    return Contact.objects.create(customer=customer, **defaults)


class PhoneTests(TestCase):
    def test_normalize(self):
        cases = {
            "+91 98765 43210": "9876543210",
            "098765 43210": "9876543210",
            "919876543210": "9876543210",
            "+91-6000-000-001": "6000000001",
            "12345": "12345",
            "5876543210": "5876543210",
            "": "",
            None: "",
        }
        for raw, expected in cases.items():
            self.assertEqual(phone.normalize(raw), expected, raw)

    def test_is_valid_mobile(self):
        self.assertTrue(phone.is_valid_mobile("9876543210"))
        self.assertFalse(phone.is_valid_mobile("5876543210"))
        self.assertFalse(phone.is_valid_mobile("12345"))
        self.assertFalse(phone.is_valid_mobile(""))


class LoggedInTestCase(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("coordinator", password="test-pass-123")
        self.client.force_login(self.user)


class LoginTests(TestCase):
    def test_pages_need_login(self):
        response = self.client.get(reverse("customers:list"))
        self.assertRedirects(response, f"{reverse('login')}?next={reverse('customers:list')}")

    def test_login_page_opens(self):
        self.assertContains(self.client.get(reverse("login")), "Log in")


class CustomerScreenTests(LoggedInTestCase):
    def test_home_goes_to_customers(self):
        self.assertRedirects(self.client.get("/"), reverse("customers:list"))

    def test_list_shows_customer_and_primary_contact(self):
        customer = make_customer(customer_name="IIT Roorkee")
        make_contact(customer, contact_name="Rakesh Kumar", mobile="9876543210", is_primary=True)

        response = self.client.get(reverse("customers:list"))
        self.assertContains(response, "IIT Roorkee")
        self.assertContains(response, "Rakesh Kumar")
        self.assertContains(response, "9876543210")

    def test_list_is_sorted_by_name(self):
        for name in ["Zeta Hotel", "Alpha School", "Mid Plant"]:
            make_customer(customer_name=name)
        names = [c.customer_name for c in self.client.get(reverse("customers:list")).context["page"]]
        self.assertEqual(names, ["Alpha School", "Mid Plant", "Zeta Hotel"])

    def test_search_by_name_and_by_contact_mobile(self):
        iit = make_customer(customer_name="IIT Roorkee")
        make_customer(customer_name="Welham Boys School")
        make_contact(iit, mobile="9123456789")

        by_name = self.client.get(reverse("customers:list"), {"q": "Roorkee"})
        self.assertContains(by_name, "IIT Roorkee")
        self.assertNotContains(by_name, "Welham Boys School")

        by_mobile = self.client.get(reverse("customers:list"), {"q": "9123456789"})
        self.assertContains(by_mobile, "IIT Roorkee")
        self.assertNotContains(by_mobile, "Welham Boys School")

    def test_contact_count_ignores_removed_contacts(self):
        customer = make_customer()
        make_contact(customer)
        make_contact(customer).soft_delete()

        page = self.client.get(reverse("customers:list")).context["page"]
        self.assertEqual(page[0].contacts_count, 1)

    def test_status_filter(self):
        make_customer(customer_name="Active One")
        make_customer(customer_name="Blocked One", status=Customer.Status.BLOCKED)

        response = self.client.get(reverse("customers:list"), {"status": "Blocked"})
        self.assertContains(response, "Blocked One")
        self.assertNotContains(response, "Active One")

    def test_invalid_status_filter_is_ignored_with_message(self):
        make_customer(customer_name="Active One")
        response = self.client.get(reverse("customers:list"), {"status": "Whatever"})
        self.assertContains(response, "Invalid filter ignored")
        self.assertContains(response, "Active One")

    def test_detail_page_shows_fields_and_contacts(self):
        customer = make_customer(customer_name="ONGC Dehradun", erpnext_id="CUST-ONGC", gstin="05AAACO1598A1ZB")
        make_contact(customer, contact_name="Anita Rawat")

        response = self.client.get(reverse("customers:detail", args=[customer.pk]))
        for text in ["ONGC Dehradun", "CUST-ONGC", "05AAACO1598A1ZB", "Anita Rawat"]:
            self.assertContains(response, text)

    def test_blocked_customer_shows_warning(self):
        customer = make_customer(status=Customer.Status.BLOCKED)
        self.assertContains(self.client.get(reverse("customers:detail", args=[customer.pk])), "disabled in ERPNext")

    def test_no_screens_to_create_edit_or_delete_customers(self):
        customer = make_customer()
        self.assertEqual(self.client.get("/customers/new/").status_code, 404)
        self.assertEqual(self.client.get(f"/customers/{customer.pk}/edit/").status_code, 404)
        self.assertEqual(self.client.post(f"/customers/{customer.pk}/delete/").status_code, 404)

    @override_settings(ERPNEXT={"URL": "", "API_KEY": "", "API_SECRET": "", "TIMEOUT": 30, "PAGE_SIZE": 200,
                                "OVERLAP_MINUTES": 5, "SYNC_CONTACTS": True})
    def test_sync_button_without_erpnext_settings_shows_error(self):
        response = self.client.post(reverse("customers:sync"), follow=True)
        self.assertContains(response, "Sync with ERPNext failed")

    def test_sync_needs_post(self):
        self.assertEqual(self.client.get(reverse("customers:sync")).status_code, 405)


class ContactRuleTests(LoggedInTestCase):
    def valid_data(self, **overrides):
        data = {
            "contact_name": "Rakesh Kumar",
            "designation": "Estate Officer",
            "mobile": "+91 98765 43210",
            "whatsapp": "",
            "email": "Rakesh@Example.COM",
        }
        data.update(overrides)
        return data

    def add_url(self, customer):
        return reverse("customers:contact_create", args=[customer.pk])

    def test_add_form_opens_with_primary_ticked_for_first_contact(self):
        customer = make_customer()
        response = self.client.get(self.add_url(customer))
        self.assertContains(response, "Add contact")
        self.assertTrue(response.context["form"].initial.get("is_primary") or response.context["form"].instance.is_primary)

    def test_contact_added_with_clean_numbers_email_and_audit(self):
        customer = make_customer()
        response = self.client.post(self.add_url(customer), self.valid_data())
        self.assertRedirects(response, reverse("customers:detail", args=[customer.pk]))

        contact = customer.contacts.get()
        self.assertEqual(contact.mobile, "9876543210")
        self.assertEqual(contact.whatsapp, "9876543210", "WhatsApp defaults to mobile")
        self.assertEqual(contact.email, "rakesh@example.com")
        self.assertIsNone(contact.erpnext_id)
        self.assertEqual(contact.created_by, self.user)
        self.assertEqual(contact.updated_by, self.user)

    def test_required_fields_and_bad_values_are_rejected(self):
        customer = make_customer()
        response = self.client.post(
            self.add_url(customer),
            self.valid_data(contact_name="", mobile="12345", whatsapp="555", email="not-an-email"),
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(set(response.context["form"].errors), {"contact_name", "mobile", "whatsapp", "email"})
        self.assertFalse(Contact.objects.exists())

    def test_same_mobile_twice_for_one_customer_rejected_but_fine_for_another(self):
        customer, other = make_customer(), make_customer()
        make_contact(customer, mobile="9876543210")

        response = self.client.post(self.add_url(customer), self.valid_data(mobile="09876543210"))
        self.assertIn("mobile", response.context["form"].errors)

        response = self.client.post(self.add_url(other), self.valid_data(mobile="9876543210"))
        self.assertEqual(response.status_code, 302)

    def test_removed_contacts_mobile_can_be_added_again(self):
        customer = make_customer()
        make_contact(customer, mobile="9876543210").soft_delete()

        response = self.client.post(self.add_url(customer), self.valid_data(mobile="9876543210"))
        self.assertEqual(response.status_code, 302)

    def test_only_one_primary_contact_per_customer(self):
        customer = make_customer()
        old = make_contact(customer, is_primary=True)

        self.client.post(self.add_url(customer), self.valid_data(is_primary="on"))

        old.refresh_from_db()
        self.assertFalse(old.is_primary)
        self.assertEqual(customer.contacts.filter(is_primary=True).count(), 1)

    def test_database_refuses_two_primary_contacts(self):
        customer = make_customer()
        make_contact(customer, is_primary=True)
        other = make_contact(customer)
        with self.assertRaises(IntegrityError), transaction.atomic():
            # Bypasses save(), so only the database constraint can stop it
            Contact.objects.filter(pk=other.pk).update(is_primary=True)

    def test_make_primary(self):
        customer = make_customer()
        a = make_contact(customer, is_primary=True)
        b = make_contact(customer)

        self.client.post(reverse("customers:contact_primary", args=[customer.pk, b.pk]))

        a.refresh_from_db()
        b.refresh_from_db()
        self.assertTrue(b.is_primary)
        self.assertFalse(a.is_primary)

    def test_local_contact_can_be_edited_keeping_its_own_mobile(self):
        customer = make_customer()
        contact = make_contact(customer, mobile="9876543210")
        url = reverse("customers:contact_edit", args=[customer.pk, contact.pk])

        self.assertEqual(self.client.get(url).status_code, 200)
        response = self.client.post(url, self.valid_data(contact_name="Rakesh K.", mobile="9876543210"))

        self.assertEqual(response.status_code, 302)
        contact.refresh_from_db()
        self.assertEqual(contact.contact_name, "Rakesh K.")

    def test_erpnext_contact_cannot_be_edited_or_removed_here(self):
        customer = make_customer()
        contact = make_contact(customer, contact_name="From ERP", erpnext_id="CONT-0001")
        detail = reverse("customers:detail", args=[customer.pk])

        edit = reverse("customers:contact_edit", args=[customer.pk, contact.pk])
        self.assertRedirects(self.client.get(edit), detail)
        self.assertRedirects(self.client.post(edit, self.valid_data()), detail)
        self.assertRedirects(self.client.post(reverse("customers:contact_delete", args=[customer.pk, contact.pk])), detail)

        contact.refresh_from_db()
        self.assertEqual(contact.contact_name, "From ERP")
        self.assertIsNone(contact.deleted_at)

    def test_contact_of_another_customer_is_not_reachable(self):
        customer = make_customer()
        contact = make_contact(make_customer())

        self.assertEqual(self.client.get(reverse("customers:contact_edit", args=[customer.pk, contact.pk])).status_code, 404)
        self.assertEqual(self.client.post(reverse("customers:contact_delete", args=[customer.pk, contact.pk])).status_code, 404)

    def test_remove_is_a_soft_delete(self):
        customer = make_customer()
        contact = make_contact(customer)

        self.client.post(reverse("customers:contact_delete", args=[customer.pk, contact.pk]))

        self.assertFalse(Contact.objects.filter(pk=contact.pk).exists())
        removed = Contact.all_objects.get(pk=contact.pk)
        self.assertIsNotNone(removed.deleted_at)
        self.assertEqual(removed.updated_by, self.user)

    def test_primary_contact_cannot_be_removed_while_others_exist(self):
        customer = make_customer()
        primary = make_contact(customer, is_primary=True)
        make_contact(customer)

        self.client.post(reverse("customers:contact_delete", args=[customer.pk, primary.pk]))

        self.assertTrue(Contact.objects.filter(pk=primary.pk).exists())

    def test_delete_needs_post(self):
        customer = make_customer()
        contact = make_contact(customer)
        response = self.client.get(reverse("customers:contact_delete", args=[customer.pk, contact.pk]))
        self.assertEqual(response.status_code, 405)
