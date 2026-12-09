"""
Shared base for every HelpDesk Pro table: audit columns and soft delete.
"""

from django.conf import settings
from django.db import models
from django.utils import timezone


class SoftDeleteQuerySet(models.QuerySet):
    def delete(self):
        """Bulk delete is a soft delete too: nothing is ever removed."""
        return self.update(deleted_at=timezone.now())

    def hard_delete(self):
        return super().delete()


class SoftDeleteManager(models.Manager.from_queryset(SoftDeleteQuerySet)):
    """Default manager: hides soft-deleted rows everywhere (lists, relations)."""

    def get_queryset(self):
        return super().get_queryset().filter(deleted_at__isnull=True)


class AuditModel(models.Model):
    """created_by / updated_by / created_at / updated_at / deleted_at."""

    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+", editable=False
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+", editable=False
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True, editable=False)

    objects = SoftDeleteManager()
    all_objects = SoftDeleteQuerySet.as_manager()  # includes soft-deleted rows

    class Meta:
        abstract = True

    @property
    def is_deleted(self) -> bool:
        return self.deleted_at is not None

    def stamp(self, user) -> None:
        """Record who made this change (call before save)."""
        if user is not None and getattr(user, "is_authenticated", False):
            if self.pk is None:
                self.created_by = user
            self.updated_by = user

    def soft_delete(self, user=None) -> None:
        self.deleted_at = timezone.now()
        self.stamp(user)
        self.save()

    def delete(self, using=None, keep_parents=False):
        """model.delete() is a soft delete. Use hard_delete() to really remove."""
        self.soft_delete()

    def hard_delete(self):
        return super().delete()
