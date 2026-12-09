from django import forms

from core import phone

from .models import Contact, Customer


class CustomerFilterForm(forms.Form):
    q = forms.CharField(required=False, max_length=100)
    status = forms.ChoiceField(required=False, choices=[("", "All statuses")] + list(Customer.Status.choices))


class ContactForm(forms.ModelForm):
    """Validation for a contact added or edited in HelpDesk Pro (module 1.2)."""

    class Meta:
        model = Contact
        fields = ["contact_name", "designation", "mobile", "whatsapp", "email", "is_primary"]
        widgets = {
            "contact_name": forms.TextInput(attrs={"maxlength": 140}),
            "designation": forms.TextInput(attrs={"maxlength": 140, "placeholder": "e.g. IT Head, Estate Officer"}),
            "mobile": forms.TextInput(attrs={"type": "tel", "inputmode": "numeric", "placeholder": "10 digits"}),
            "whatsapp": forms.TextInput(
                attrs={"type": "tel", "inputmode": "numeric", "placeholder": "Same as mobile if empty"}
            ),
        }

    def __init__(self, *args, customer: Customer, **kwargs):
        super().__init__(*args, **kwargs)
        self.customer = customer
        self.fields["mobile"].required = True
        self.fields["is_primary"].label = "Primary contact for this customer"

    def clean_contact_name(self):
        return self.cleaned_data["contact_name"].strip()

    def clean_mobile(self):
        mobile = phone.normalize(self.cleaned_data.get("mobile"))
        if not phone.is_valid_mobile(mobile):
            raise forms.ValidationError("Enter a valid 10-digit Indian mobile number.")

        duplicate = self.customer.contacts.filter(mobile=mobile)
        if self.instance.pk:
            duplicate = duplicate.exclude(pk=self.instance.pk)
        if duplicate.exists():
            raise forms.ValidationError("This customer already has a contact with this mobile number.")
        return mobile

    def clean_whatsapp(self):
        whatsapp = phone.normalize(self.cleaned_data.get("whatsapp"))
        if whatsapp and not phone.is_valid_mobile(whatsapp):
            raise forms.ValidationError("Enter a valid 10-digit WhatsApp number, or leave it empty to use the mobile.")
        return whatsapp

    def clean_email(self):
        return (self.cleaned_data.get("email") or "").strip().lower()
