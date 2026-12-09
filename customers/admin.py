from django.contrib import admin

from .models import Contact, Customer


class ContactInline(admin.TabularInline):
    model = Contact
    fields = ["contact_name", "designation", "mobile", "whatsapp", "email", "is_primary"]
    readonly_fields = fields
    extra = 0
    can_delete = False


@admin.register(Customer)
class CustomerAdmin(admin.ModelAdmin):
    """Read-only: customers change only in ERPNext."""

    list_display = ["customer_name", "erpnext_id", "customer_group", "status", "last_synced_at"]
    list_filter = ["status", "customer_group"]
    search_fields = ["customer_name", "erpnext_id", "gstin"]
    inlines = [ContactInline]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(Contact)
class ContactAdmin(admin.ModelAdmin):
    list_display = ["contact_name", "customer", "mobile", "email", "is_primary", "erpnext_id"]
    list_filter = ["is_primary"]
    search_fields = ["contact_name", "mobile", "email", "customer__customer_name"]
    readonly_fields = ["erpnext_id", "last_synced_at"]
    autocomplete_fields = ["customer"]
