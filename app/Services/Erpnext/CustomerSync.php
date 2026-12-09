<?php

namespace App\Services\Erpnext;

use App\Models\Customer;
use Illuminate\Support\Carbon;

/**
 * ERPNext Customer → customers table.
 *  - matched on erpnext_id (the ERPNext document name)
 *  - Disabled in ERPNext → Blocked here
 *  - a customer deleted here earlier is restored if it comes back
 */
class CustomerSync extends BaseSync
{
    protected function entity(): string
    {
        return 'customers';
    }

    protected function process(?Carbon $modifiedSince): void
    {
        $config = config('erpnext.customer');

        $rows = $this->client->list(
            $config['doctype'],
            $config['fields'],
            $this->modifiedFilter($config['doctype'], $modifiedSince),
            $config['order_by'],
        );

        foreach ($rows as $row) {
            $erpnextId = trim((string) ($row['name'] ?? ''));

            if ($erpnextId === '') {
                $this->skipped++;
                $this->note('Skipped a customer row with no name.');

                continue;
            }

            $customer = Customer::withTrashed()->firstOrNew(['erpnext_id' => $erpnextId]);
            $isNew = ! $customer->exists;

            $customer->fill([
                'customer_name' => trim((string) ($row['customer_name'] ?? '')) ?: $erpnextId,
                'customer_group' => $row['customer_group'] ?? null,
                'gstin' => filled($row['gstin'] ?? null) ? strtoupper(trim($row['gstin'])) : null,
                'billing_address' => self::cleanAddress($row['primary_address'] ?? null),
                'status' => ! empty($row['disabled']) ? Customer::STATUS_BLOCKED : Customer::STATUS_ACTIVE,
                'last_synced_at' => now(),
            ]);
            $customer->deleted_at = null;
            $customer->save();

            $isNew ? $this->created++ : $this->updated++;
        }
    }

    /** ERPNext sends the address as HTML with <br> tags; keep it as plain lines. */
    public static function cleanAddress(?string $html): ?string
    {
        if (blank($html)) {
            return null;
        }

        $text = preg_replace('/<br\s*\/?>/i', "\n", $html);
        $text = html_entity_decode(strip_tags($text), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $lines = array_filter(array_map('trim', explode("\n", $text)), fn ($l) => $l !== '');

        return $lines ? implode("\n", $lines) : null;
    }
}
