"""
python manage.py load_demo_data           add sample customers + contacts
python manage.py load_demo_data --remove  remove them again

Lets the screens be seen before the ERPNext keys are set.
Every demo ERPNext ID starts with DEMO-.
"""

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from customers.models import Contact, Customer

DEMO = [
    ("DEMO-0001", "Demo Engineering College", "Education", "05AAAAA1111A1Z1", "Main Campus\nRoorkee\nUttarakhand 247667", "Active", [
        ("Rakesh Kumar", "Estate Officer", "9876543210", "estate@demo-college.in", True, True),
        ("Anita Rawat", "IT Head", "9876543211", "it@demo-college.in", False, True),
        ("Security Desk", "Security Supervisor", "9876543212", "", False, False),
    ]),
    ("DEMO-0002", "Demo Boarding School", "Education", "", "Tons Bridge Road\nDehradun\nUttarakhand 248001", "Active", [
        ("Vikas Sharma", "Bursar", "9812345670", "bursar@demo-school.in", True, True),
    ]),
    ("DEMO-0003", "Demo Hotel and Resort", "Hospitality", "05BBBBB2222B1Z2", "Rajpur Road\nDehradun\nUttarakhand 248009", "Active", [
        ("Priya Negi", "Front Office Manager", "9823456781", "fom@demo-hotel.in", True, False),
        ("Maintenance Team", "Chief Engineer", "98234 56782", "", False, False),
    ]),
    ("DEMO-0004", "Demo Pharma Plant", "Manufacturing", "05CCCCC3333C1Z3", "Selaqui Industrial Area\nDehradun\nUttarakhand 248011", "Active", []),
    ("DEMO-0005", "Old Demo Client", "Commercial", "", "", "Blocked", [
        ("Sanjay Gupta", "Owner", "12345", "", True, True),
    ]),
]  # fmt: skip


class Command(BaseCommand):
    help = "Add (or remove) sample customers and contacts for a quick look"

    def add_arguments(self, parser):
        parser.add_argument("--remove", action="store_true", help="Remove the demo data")

    @transaction.atomic
    def handle(self, *args, remove=False, **options):
        demo_customers = Customer.all_objects.filter(erpnext_id__startswith="DEMO-")

        if remove:
            Contact.all_objects.filter(customer__in=demo_customers).hard_delete()
            count = demo_customers.count()
            demo_customers.hard_delete()
            self.stdout.write(self.style.SUCCESS(f"Removed {count} demo customers."))
            return

        for erp_id, name, group, gstin, address, status, contacts in DEMO:
            customer, _ = Customer.all_objects.update_or_create(
                erpnext_id=erp_id,
                defaults={
                    "customer_name": name, "customer_group": group, "gstin": gstin,
                    "billing_address": address, "status": status,
                    "last_synced_at": timezone.now(), "deleted_at": None,
                },
            )  # fmt: skip
            for i, (c_name, designation, mobile, email, primary, from_erp) in enumerate(contacts):
                contact = Contact.all_objects.filter(customer=customer, contact_name=c_name).first() or Contact(
                    customer=customer, contact_name=c_name
                )
                contact.designation = designation
                contact.mobile = mobile
                contact.email = email
                contact.is_primary = primary
                contact.erpnext_id = f"DEMO-CONT-{customer.pk}-{i}" if from_erp else None
                contact.deleted_at = None
                contact.save()

        self.stdout.write(self.style.SUCCESS(f"Loaded {len(DEMO)} demo customers. Remove with --remove."))
