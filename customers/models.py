"""
Phase 1 modules 1.1 Customer (parent) and 1.2 Contact (child).
"""

from django.db import models, transaction
from django.db.models import Q

from core import phone
from core.models import AuditModel


class Customer(AuditModel):
    """
    1.1 Customer. Read-only in HelpDesk Pro: rows are created and updated
    only by the ERPNext sync. erpnext_id is the key every module links to.
    """

    class Status(models.TextChoices):
        ACTIVE = "Active", "Active"
        BLOCKED = "Blocked", "Blocked"

    customer_name = models.CharField("Customer Name", max_length=255, db_index=True)
    erpnext_id = models.CharField("ERPNext Customer ID", max_length=255, unique=True)
    customer_group = models.CharField("Customer Group", max_length=140, blank=True, default="")
    gstin = models.CharField("GSTIN", max_length=15, blank=True, default="")
    billing_address = models.TextField("Billing Address", blank=True, default="")
    status = models.CharField("Status", max_length=20, choices=Status.choices, default=Status.ACTIVE, db_index=True)
    last_synced_at = models.DateTimeField("Last Synced", null=True, blank=True)

    class Meta:
        db_table = "customers"
        ordering = ["customer_name"]

    def __str__(self) -> str:
        return self.customer_name

    @property
    def is_blocked(self) -> bool:
        return self.status == self.Status.BLOCKED

    @property
    def primary_contact(self):
        return self.contacts.filter(is_primary=True).first()


class Contact(AuditModel):
    """
    1.2 Contact, a child of Customer. Comes from ERPNext (erpnext_id set,
    read-only here) or is added in HelpDesk Pro (erpnext_id empty).

    Rules applied on every save, whoever saves (screen or sync):
      - mobile / whatsapp stored as 10 digits when valid
      - whatsapp defaults to mobile
      - only one primary contact per customer
    """

    contact_name = models.CharField("Contact Name", max_length=140)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="contacts")
    # Becomes a link to Site when module 1.3 is built
    site_id = models.BigIntegerField("Site", null=True, blank=True, db_index=True)
    designation = models.CharField("Designation", max_length=140, blank=True, default="")
    mobile = models.CharField("Mobile", max_length=20, blank=True, default="", db_index=True)
    whatsapp = models.CharField("WhatsApp Number", max_length=20, blank=True, default="")
    email = models.EmailField("Email", max_length=140, blank=True, default="")
    is_primary = models.BooleanField("Primary Contact", default=False)
    erpnext_id = models.CharField("ERPNext Contact ID", max_length=255, null=True, blank=True, editable=False)
    last_synced_at = models.DateTimeField(null=True, blank=True, editable=False)

    class Meta:
        db_table = "contacts"
        ordering = ["-is_primary", "contact_name"]
        constraints = [
            # An ERPNext contact can be linked to several customers there,
            # so the same erpnext_id may appear once per customer here.
            models.UniqueConstraint(
                fields=["erpnext_id", "customer"],
                condition=Q(erpnext_id__isnull=False),
                name="contact_erpnext_id_per_customer",
            ),
            # The database itself refuses a second primary contact.
            models.UniqueConstraint(
                fields=["customer"],
                condition=Q(is_primary=True, deleted_at__isnull=True),
                name="one_primary_contact_per_customer",
                violation_error_message="This customer already has a primary contact. "
                "Use 'Make primary' on the customer page instead.",
            ),
        ]

    def __str__(self) -> str:
        return self.contact_name

    @property
    def is_from_erpnext(self) -> bool:
        return bool(self.erpnext_id)

    @property
    def has_valid_mobile(self) -> bool:
        return phone.is_valid_mobile(self.mobile)

    def save(self, *args, **kwargs):
        self.mobile = phone.normalize(self.mobile)
        self.whatsapp = phone.normalize(self.whatsapp) or (self.mobile if phone.is_valid_mobile(self.mobile) else "")
        self.email = (self.email or "").strip().lower()

        with transaction.atomic():
            if self.is_primary and self.deleted_at is None:
                # Unset the old primary first, so the constraint never trips
                Contact.all_objects.filter(customer_id=self.customer_id, is_primary=True).exclude(pk=self.pk).update(
                    is_primary=False
                )
            super().save(*args, **kwargs)
