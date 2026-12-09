<?php

namespace App\Services\Erpnext;

use App\Models\Contact;
use App\Models\Customer;
use Illuminate\Support\Carbon;

/**
 * ERPNext Contact (linked to a Customer) → contacts table.
 *  - one row per ERPNext contact per linked customer
 *  - contacts whose customer is not in HelpDesk Pro yet are skipped
 *    (run the customer sync first; the command does this in order)
 *  - ERPNext contacts are read-only in HelpDesk Pro
 */
class ContactSync extends BaseSync
{
    protected function entity(): string
    {
        return 'contacts';
    }

    protected function process(?Carbon $modifiedSince): void
    {
        $config = config('erpnext.contact');

        $filters = array_merge(
            [['Dynamic Link', 'link_doctype', '=', 'Customer']],
            $this->modifiedFilter($config['doctype'], $modifiedSince),
        );

        $rows = $this->client->list($config['doctype'], $config['fields'], $filters, $config['order_by']);

        // Cache customer ids: many contacts share a customer
        $customerIds = [];

        foreach ($rows as $row) {
            $erpnextId = trim((string) ($row['name'] ?? ''));
            $customerErpnextId = trim((string) ($row['link_name'] ?? ''));

            if ($erpnextId === '' || $customerErpnextId === '') {
                $this->skipped++;

                continue;
            }

            $customerIds[$customerErpnextId] ??= Customer::where('erpnext_id', $customerErpnextId)->value('id');
            $customerId = $customerIds[$customerErpnextId];

            if (! $customerId) {
                $this->skipped++;
                $this->note("Contact {$erpnextId}: customer {$customerErpnextId} not found in HelpDesk Pro.");

                continue;
            }

            $contact = Contact::withTrashed()->firstOrNew([
                'erpnext_id' => $erpnextId,
                'customer_id' => $customerId,
            ]);
            $isNew = ! $contact->exists;

            $name = trim(trim((string) ($row['first_name'] ?? '')).' '.trim((string) ($row['last_name'] ?? '')));

            $contact->fill([
                'contact_name' => $name !== '' ? $name : $erpnextId,
                'designation' => $row['designation'] ?? null,
                'mobile' => ($row['mobile_no'] ?? null) ?: ($row['phone'] ?? null),
                'whatsapp' => null, // re-defaults to the (possibly changed) mobile on save
                'email' => $row['email_id'] ?? null,
                'is_primary' => ! empty($row['is_primary_contact']),
                'last_synced_at' => now(),
            ]);
            $contact->deleted_at = null;
            $contact->save();

            if (! $contact->hasValidMobile()) {
                $this->note("Contact {$erpnextId} ({$contact->contact_name}): no valid mobile number in ERPNext.");
            }

            $isNew ? $this->created++ : $this->updated++;
        }
    }
}
