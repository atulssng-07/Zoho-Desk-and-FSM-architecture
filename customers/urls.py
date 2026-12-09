from django.urls import path

from . import views

app_name = "customers"

urlpatterns = [
    # 1.1 Customer (parent): read-only, synced from ERPNext
    path("", views.customer_list, name="list"),
    path("sync/", views.customer_sync, name="sync"),
    path("<int:pk>/", views.customer_detail, name="detail"),
    # 1.2 Contact (child): always inside its customer
    path("<int:customer_pk>/contacts/new/", views.contact_create, name="contact_create"),
    path("<int:customer_pk>/contacts/<int:pk>/edit/", views.contact_edit, name="contact_edit"),
    path("<int:customer_pk>/contacts/<int:pk>/delete/", views.contact_delete, name="contact_delete"),
    path("<int:customer_pk>/contacts/<int:pk>/primary/", views.contact_make_primary, name="contact_primary"),
]
