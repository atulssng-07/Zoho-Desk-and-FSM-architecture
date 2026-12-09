"""
1.1 Customer: read-only list, detail and "Sync now".
1.2 Contact: added, edited and removed inside its customer.
"""

from django.contrib import messages
from django.core.management import CommandError, call_command
from django.core.paginator import Paginator
from django.db.models import Count, Prefetch, Q
from django.shortcuts import get_object_or_404, redirect, render
from django.views.decorators.http import require_POST

from erpnext.models import SyncLog

from .forms import ContactForm, CustomerFilterForm
from .models import Contact, Customer


def customer_list(request):
    form = CustomerFilterForm(request.GET or None)
    customers = Customer.objects.all()
    q = status = ""

    if form.is_bound:
        if form.is_valid():
            q = form.cleaned_data["q"].strip()
            status = form.cleaned_data["status"]
        else:
            messages.error(request, "Invalid filter ignored.")

    if q:
        # Search by name, ERPNext ID, GSTIN or any contact's mobile
        contact_customer_ids = Contact.objects.filter(mobile__icontains=q).values("customer_id")
        customers = customers.filter(
            Q(customer_name__icontains=q) | Q(erpnext_id__icontains=q) | Q(gstin__icontains=q)
            | Q(pk__in=contact_customer_ids)
        )
    if status:
        customers = customers.filter(status=status)

    customers = customers.annotate(
        contacts_count=Count("contacts", filter=Q(contacts__deleted_at__isnull=True))
    ).prefetch_related(
        Prefetch("contacts", queryset=Contact.objects.filter(is_primary=True), to_attr="primary_contacts")
    ).order_by("customer_name", "pk")  # Meta ordering is dropped once Count() is added

    page = Paginator(customers, 25).get_page(request.GET.get("page"))

    return render(request, "customers/customer_list.html", {
        "page": page,
        "q": q,
        "status": status,
        "statuses": Customer.Status.choices,
        "last_sync": SyncLog.latest_for("customers"),
    })


def customer_detail(request, pk):
    customer = get_object_or_404(Customer, pk=pk)
    return render(request, "customers/customer_detail.html", {
        "customer": customer,
        "contacts": customer.contacts.all(),
    })


@require_POST
def customer_sync(request):
    try:
        call_command("erpnext_sync")
        messages.success(request, "Sync with ERPNext finished.")
    except CommandError as exc:
        messages.error(request, f"Sync with ERPNext failed: {exc}")
    return redirect("customers:list")


def _blocked_if_from_erpnext(request, customer, contact):
    if contact.is_from_erpnext:
        messages.error(
            request, f"{contact.contact_name} comes from ERPNext. Change it in ERPNext; it updates here on the next sync."
        )
        return redirect("customers:detail", pk=customer.pk)
    return None


def contact_create(request, customer_pk):
    customer = get_object_or_404(Customer, pk=customer_pk)
    contact = Contact(customer=customer, is_primary=not customer.contacts.exists())
    form = ContactForm(request.POST or None, instance=contact, customer=customer)

    if request.method == "POST" and form.is_valid():
        contact = form.save(commit=False)
        contact.stamp(request.user)
        contact.save()
        messages.success(request, "Contact added.")
        return redirect("customers:detail", pk=customer.pk)

    return render(request, "customers/contact_form.html", {"customer": customer, "form": form, "editing": False})


def contact_edit(request, customer_pk, pk):
    customer = get_object_or_404(Customer, pk=customer_pk)
    # Scoped: a contact of another customer gives 404
    contact = get_object_or_404(Contact, pk=pk, customer=customer)
    if blocked := _blocked_if_from_erpnext(request, customer, contact):
        return blocked

    form = ContactForm(request.POST or None, instance=contact, customer=customer)
    if request.method == "POST" and form.is_valid():
        contact = form.save(commit=False)
        contact.stamp(request.user)
        contact.save()
        messages.success(request, "Contact updated.")
        return redirect("customers:detail", pk=customer.pk)

    return render(request, "customers/contact_form.html", {"customer": customer, "form": form, "editing": True})


@require_POST
def contact_delete(request, customer_pk, pk):
    customer = get_object_or_404(Customer, pk=customer_pk)
    contact = get_object_or_404(Contact, pk=pk, customer=customer)
    if blocked := _blocked_if_from_erpnext(request, customer, contact):
        return blocked

    if contact.is_primary and customer.contacts.exclude(pk=contact.pk).exists():
        messages.error(request, "Make another contact primary before removing the primary contact.")
        return redirect("customers:detail", pk=customer.pk)

    contact.soft_delete(request.user)  # the record and its history stay
    messages.success(request, "Contact removed.")
    return redirect("customers:detail", pk=customer.pk)


@require_POST
def contact_make_primary(request, customer_pk, pk):
    """Allowed for ERPNext contacts too (only changes the primary flag)."""
    customer = get_object_or_404(Customer, pk=customer_pk)
    contact = get_object_or_404(Contact, pk=pk, customer=customer)
    contact.is_primary = True
    contact.stamp(request.user)
    contact.save()
    messages.success(request, f"{contact.contact_name} is now the primary contact.")
    return redirect("customers:detail", pk=customer.pk)
