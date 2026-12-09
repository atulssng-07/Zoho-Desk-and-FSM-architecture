"""
ERPNext -> HelpDesk Pro sync for Customer (1.1) and Contact (1.2).
Each run writes one SyncLog row, success or failure.
"""

import html
import logging
import re
from datetime import datetime, timedelta

from django.conf import settings
from django.utils import timezone

from customers.models import Contact, Customer

from .client import ErpnextClient, ErpnextError
from .models import SyncLog

logger = logging.getLogger(__name__)

CUSTOMER_DOCTYPE = "Customer"
# gstin is the India Compliance field on Customer
CUSTOMER_FIELDS = ["name", "customer_name", "customer_group", "gstin", "primary_address", "disabled", "modified"]

CONTACT_DOCTYPE = "Contact"
CONTACT_FIELDS = [
    "name", "first_name", "last_name", "designation", "mobile_no", "phone",
    "email_id", "is_primary_contact", "modified",
    "`tabDynamic Link`.link_name",
]  # fmt: skip


class BaseSync:
    entity = ""

    def __init__(self, client: ErpnextClient | None = None):
        self.client = client or ErpnextClient.from_settings()

    def run(self, full: bool = False) -> SyncLog:
        self.created = self.updated = self.skipped = 0
        self.notes: list[str] = []

        since = None
        if not full:
            last_start = SyncLog.last_success_start(self.entity)
            # No successful run yet = read everything (logged as full)
            if last_start:
                since = last_start - timedelta(minutes=settings.ERPNEXT["OVERLAP_MINUTES"])

        log = SyncLog.objects.create(
            entity=self.entity, mode="incremental" if since else "full", started_at=timezone.now()
        )

        try:
            self.process(since)
            log.status = SyncLog.Status.SUCCESS
            log.message = "\n".join(self.notes)[:4000]
        except Exception as exc:  # noqa: BLE001 - every failure must be logged
            log.status = SyncLog.Status.FAILED
            log.message = str(exc)[:4000]
            logger.exception("ERPNext %s sync failed", self.entity)

        log.created_count, log.updated_count, log.skipped_count = self.created, self.updated, self.skipped
        log.finished_at = timezone.now()
        log.save()
        return log

    def process(self, since: datetime | None) -> None:
        raise NotImplementedError

    @staticmethod
    def modified_filter(doctype: str, since: datetime | None) -> list:
        """ERPNext stores 'modified' in its own local time (same zone as ours)."""
        if since is None:
            return []
        return [[doctype, "modified", ">=", timezone.localtime(since).strftime("%Y-%m-%d %H:%M:%S")]]

    def note(self, message: str) -> None:
        if len(self.notes) < 50:
            self.notes.append(message)


class CustomerSync(BaseSync):
    """
    ERPNext Customer -> customers.
      - matched on erpnext_id (the ERPNext document name)
      - Disabled in ERPNext -> Blocked here
      - a customer removed here earlier is restored if it comes back
    """

    entity = "customers"

    def process(self, since):
        rows = self.client.list(
            CUSTOMER_DOCTYPE, CUSTOMER_FIELDS, self.modified_filter(CUSTOMER_DOCTYPE, since), "modified asc"
        )
        for row in rows:
            erpnext_id = str(row.get("name") or "").strip()
            if not erpnext_id:
                self.skipped += 1
                self.note("Skipped a customer row with no name.")
                continue

            customer = Customer.all_objects.filter(erpnext_id=erpnext_id).first()
            is_new = customer is None
            customer = customer or Customer(erpnext_id=erpnext_id)

            customer.customer_name = str(row.get("customer_name") or "").strip() or erpnext_id
            customer.customer_group = row.get("customer_group") or ""
            customer.gstin = str(row.get("gstin") or "").strip().upper()[:15]
            customer.billing_address = clean_address(row.get("primary_address"))
            customer.status = Customer.Status.BLOCKED if row.get("disabled") else Customer.Status.ACTIVE
            customer.last_synced_at = timezone.now()
            customer.deleted_at = None
            customer.save()

            if is_new:
                self.created += 1
            else:
                self.updated += 1


class ContactSync(BaseSync):
    """
    ERPNext Contact (linked to a Customer) -> contacts.
      - one row per ERPNext contact per linked customer
      - contacts of a customer not in HelpDesk Pro yet are skipped
        (the command always syncs customers first)
      - ERPNext contacts are read-only in HelpDesk Pro
    """

    entity = "contacts"

    def process(self, since):
        filters = [["Dynamic Link", "link_doctype", "=", "Customer"]] + self.modified_filter(CONTACT_DOCTYPE, since)
        rows = self.client.list(CONTACT_DOCTYPE, CONTACT_FIELDS, filters, "`tabContact`.modified asc")

        customer_ids: dict[str, int | None] = {}

        for row in rows:
            erpnext_id = str(row.get("name") or "").strip()
            customer_erpnext_id = str(row.get("link_name") or "").strip()
            if not erpnext_id or not customer_erpnext_id:
                self.skipped += 1
                continue

            if customer_erpnext_id not in customer_ids:
                customer_ids[customer_erpnext_id] = (
                    Customer.objects.filter(erpnext_id=customer_erpnext_id).values_list("id", flat=True).first()
                )
            customer_id = customer_ids[customer_erpnext_id]
            if not customer_id:
                self.skipped += 1
                self.note(f"Contact {erpnext_id}: customer {customer_erpnext_id} not found in HelpDesk Pro.")
                continue

            contact = Contact.all_objects.filter(erpnext_id=erpnext_id, customer_id=customer_id).first()
            is_new = contact is None
            contact = contact or Contact(erpnext_id=erpnext_id, customer_id=customer_id)

            name = f"{str(row.get('first_name') or '').strip()} {str(row.get('last_name') or '').strip()}".strip()
            contact.contact_name = (name or erpnext_id)[:140]
            contact.designation = (row.get("designation") or "")[:140]
            contact.mobile = row.get("mobile_no") or row.get("phone") or ""
            contact.whatsapp = ""  # re-defaults to the (possibly changed) mobile on save
            contact.email = (row.get("email_id") or "")[:140]
            contact.is_primary = bool(row.get("is_primary_contact"))
            contact.last_synced_at = timezone.now()
            contact.deleted_at = None
            contact.save()

            if not contact.has_valid_mobile:
                self.note(f"Contact {erpnext_id} ({contact.contact_name}): no valid mobile number in ERPNext.")

            if is_new:
                self.created += 1
            else:
                self.updated += 1


def clean_address(value) -> str:
    """ERPNext sends the address as HTML with <br> tags; keep it as plain lines."""
    if not value:
        return ""
    text = re.sub(r"<br\s*/?>", "\n", str(value), flags=re.IGNORECASE)
    text = html.unescape(re.sub(r"<[^>]+>", "", text))
    return "\n".join(line.strip() for line in text.splitlines() if line.strip())


__all__ = ["CustomerSync", "ContactSync", "ErpnextError", "clean_address"]
