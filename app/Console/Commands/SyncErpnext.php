<?php

namespace App\Console\Commands;

use App\Models\SyncLog;
use App\Services\Erpnext\ContactSync;
use App\Services\Erpnext\CustomerSync;
use App\Services\Erpnext\ErpnextClient;
use Illuminate\Console\Command;

/**
 * php artisan erpnext:sync            changes since the last successful run
 * php artisan erpnext:sync --full     everything
 * php artisan erpnext:sync --only=customers
 *
 * Runs every 15 minutes from the scheduler (routes/console.php).
 */
class SyncErpnext extends Command
{
    protected $signature = 'erpnext:sync
        {--full : Re-read every record, not only the ones changed since the last run}
        {--only= : Sync one entity only: customers or contacts}';

    protected $description = 'Pull customers and contacts from ERPNext into HelpDesk Pro';

    public function handle(ErpnextClient $client, CustomerSync $customers, ContactSync $contacts): int
    {
        if (! $client->isConfigured()) {
            $this->error('ERPNext is not configured. Set ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET in .env.');

            return self::FAILURE;
        }

        $only = $this->option('only');

        if ($only !== null && ! in_array($only, ['customers', 'contacts'], true)) {
            $this->error('--only must be customers or contacts.');

            return self::FAILURE;
        }

        $full = (bool) $this->option('full');
        $logs = [];

        // Order matters: contacts need their customer to exist first.
        if ($only === null || $only === 'customers') {
            $logs[] = $customers->run($full);
        }

        if (($only === null && config('erpnext.sync_contacts')) || $only === 'contacts') {
            $logs[] = $contacts->run($full);
        }

        $this->table(
            ['Entity', 'Mode', 'Status', 'Created', 'Updated', 'Skipped'],
            array_map(fn (SyncLog $l) => [
                $l->entity, $l->mode, $l->status, $l->created_count, $l->updated_count, $l->skipped_count,
            ], $logs),
        );

        $failed = array_filter($logs, fn (SyncLog $l) => $l->status === SyncLog::STATUS_FAILED);

        foreach ($failed as $log) {
            $this->error("{$log->entity}: {$log->message}");
        }

        return $failed ? self::FAILURE : self::SUCCESS;
    }
}
