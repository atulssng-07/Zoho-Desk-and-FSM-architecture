"""
python manage.py erpnext_sync                   changes since the last successful run
python manage.py erpnext_sync --full            everything
python manage.py erpnext_sync --only customers  one entity

The scheduler container runs it every 15 minutes.
"""

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from erpnext.client import ErpnextClient
from erpnext.models import SyncLog
from erpnext.sync import ContactSync, CustomerSync


class Command(BaseCommand):
    help = "Pull customers and contacts from ERPNext into HelpDesk Pro"

    def add_arguments(self, parser):
        parser.add_argument("--full", action="store_true", help="Re-read every record, not only changed ones")
        parser.add_argument("--only", choices=["customers", "contacts"], help="Sync one entity only")

    def handle(self, *args, full=False, only=None, **options):
        client = ErpnextClient.from_settings()
        if not client.is_configured():
            raise CommandError(
                "ERPNext is not configured. Set ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET in .env."
            )

        logs: list[SyncLog] = []

        # Order matters: contacts need their customer to exist first.
        if only in (None, "customers"):
            logs.append(CustomerSync(client).run(full=full))
        if only == "contacts" or (only is None and settings.ERPNEXT["SYNC_CONTACTS"]):
            logs.append(ContactSync(client).run(full=full))

        for log in logs:
            line = (
                f"{log.entity:<10} {log.mode:<12} {log.status:<8} "
                f"new {log.created_count}, updated {log.updated_count}, skipped {log.skipped_count}"
            )
            self.stdout.write(self.style.SUCCESS(line) if log.status == SyncLog.Status.SUCCESS else self.style.ERROR(line))

        failed = [log for log in logs if log.status == SyncLog.Status.FAILED]
        if failed:
            raise CommandError("; ".join(f"{log.entity}: {log.message}" for log in failed))
