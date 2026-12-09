<?php

namespace App\Http\Controllers;

use App\Http\Requests\ContactRequest;
use App\Models\Contact;
use App\Models\Customer;
use Illuminate\Http\RedirectResponse;
use Illuminate\View\View;

/**
 * Module 1.2 Contact, always handled inside its Customer
 * (URLs: /customers/{customer}/contacts/...).
 *
 * Contacts that came from ERPNext are read-only here: they change in
 * ERPNext and come across with the next sync.
 */
class ContactController extends Controller
{
    public function create(Customer $customer): View
    {
        return view('contacts.form', [
            'customer' => $customer,
            'contact' => new Contact(['is_primary' => ! $customer->contacts()->exists()]),
        ]);
    }

    public function store(ContactRequest $request, Customer $customer): RedirectResponse
    {
        $customer->contacts()->create($request->validated());

        return redirect()->route('customers.show', $customer)->with('success', 'Contact added.');
    }

    public function edit(Customer $customer, Contact $contact): View|RedirectResponse
    {
        if ($blocked = $this->blockIfFromErpnext($customer, $contact)) {
            return $blocked;
        }

        return view('contacts.form', ['customer' => $customer, 'contact' => $contact]);
    }

    public function update(ContactRequest $request, Customer $customer, Contact $contact): RedirectResponse
    {
        if ($blocked = $this->blockIfFromErpnext($customer, $contact)) {
            return $blocked;
        }

        $contact->update($request->validated());

        return redirect()->route('customers.show', $customer)->with('success', 'Contact updated.');
    }

    public function destroy(Customer $customer, Contact $contact): RedirectResponse
    {
        if ($blocked = $this->blockIfFromErpnext($customer, $contact)) {
            return $blocked;
        }

        if ($contact->is_primary && $customer->contacts()->whereKeyNot($contact->id)->exists()) {
            return redirect()->route('customers.show', $customer)
                ->with('error', 'Make another contact primary before removing the primary contact.');
        }

        $contact->delete(); // soft delete: the record and its history stay

        return redirect()->route('customers.show', $customer)->with('success', 'Contact removed.');
    }

    /** Make this contact the customer's primary contact (allowed for ERPNext contacts too). */
    public function makePrimary(Customer $customer, Contact $contact): RedirectResponse
    {
        $contact->update(['is_primary' => true]);

        return redirect()->route('customers.show', $customer)
            ->with('success', "{$contact->contact_name} is now the primary contact.");
    }

    private function blockIfFromErpnext(Customer $customer, Contact $contact): ?RedirectResponse
    {
        if (! $contact->isFromErpnext()) {
            return null;
        }

        return redirect()->route('customers.show', $customer)
            ->with('error', "{$contact->contact_name} comes from ERPNext. Change it in ERPNext; it updates here on the next sync.");
    }
}
