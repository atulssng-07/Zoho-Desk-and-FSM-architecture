from django.db import models


class SyncLog(models.Model):
    """
    One row per sync run with ERPNext, so every run can be checked:
    when it ran, what it changed and why it failed.
    """

    class Status(models.TextChoices):
        RUNNING = "running", "Running"
        SUCCESS = "success", "Success"
        FAILED = "failed", "Failed"

    source = models.CharField(max_length=30, default="erpnext")
    entity = models.CharField(max_length=30)  # customers | contacts
    mode = models.CharField(max_length=15)  # incremental | full
    status = models.CharField(max_length=15, choices=Status.choices, default=Status.RUNNING)
    created_count = models.PositiveIntegerField(default=0)
    updated_count = models.PositiveIntegerField(default=0)
    skipped_count = models.PositiveIntegerField(default=0)
    message = models.TextField(blank=True, default="")
    started_at = models.DateTimeField()
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "sync_logs"
        ordering = ["-started_at", "-id"]
        indexes = [models.Index(fields=["source", "entity", "status"])]

    def __str__(self) -> str:
        return f"{self.entity} {self.mode} {self.status} {self.started_at:%d %b %Y %H:%M}"

    @classmethod
    def last_success_start(cls, entity: str, source: str = "erpnext"):
        """Start time of the last successful run, used for incremental syncs."""
        return (
            cls.objects.filter(source=source, entity=entity, status=cls.Status.SUCCESS)
            .order_by("-started_at", "-id")
            .values_list("started_at", flat=True)
            .first()
        )

    @classmethod
    def latest_for(cls, entity: str, source: str = "erpnext"):
        return cls.objects.filter(source=source, entity=entity).order_by("-started_at", "-id").first()
