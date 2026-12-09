<?php

namespace App\Services\Erpnext;

use App\Models\SyncLog;
use Illuminate\Support\Carbon;
use Illuminate\Support\Str;
use Throwable;

/**
 * Shared run / logging logic for every ERPNext → HelpDesk Pro sync.
 * Each run writes one SyncLog row, success or failure.
 */
abstract class BaseSync
{
    protected int $created = 0;

    protected int $updated = 0;

    protected int $skipped = 0;

    /** @var array<int, string> */
    protected array $notes = [];

    public function __construct(protected ErpnextClient $client) {}

    /** customers | contacts */
    abstract protected function entity(): string;

    /** Pull the records and save them. */
    abstract protected function process(?Carbon $modifiedSince): void;

    public function run(bool $full = false): SyncLog
    {
        $this->created = $this->updated = $this->skipped = 0;
        $this->notes = [];

        $log = SyncLog::create([
            'source' => 'erpnext',
            'entity' => $this->entity(),
            'mode' => $full ? 'full' : 'incremental',
            'status' => SyncLog::STATUS_RUNNING,
            'started_at' => now(),
        ]);

        $since = null;

        if (! $full) {
            $lastStart = SyncLog::lastSuccessStart('erpnext', $this->entity());
            $since = $lastStart
                ? Carbon::instance($lastStart)->subMinutes((int) config('erpnext.overlap_minutes', 5))
                : null; // first run ever = full sync
        }

        try {
            $this->process($since);

            $log->update([
                'status' => SyncLog::STATUS_SUCCESS,
                'created_count' => $this->created,
                'updated_count' => $this->updated,
                'skipped_count' => $this->skipped,
                'message' => $this->notes ? Str::limit(implode("\n", $this->notes), 4000) : null,
                'finished_at' => now(),
            ]);
        } catch (Throwable $e) {
            $log->update([
                'status' => SyncLog::STATUS_FAILED,
                'created_count' => $this->created,
                'updated_count' => $this->updated,
                'skipped_count' => $this->skipped,
                'message' => Str::limit($e->getMessage(), 4000),
                'finished_at' => now(),
            ]);

            report($e);
        }

        return $log->refresh();
    }

    /** Frappe filter on the modified date, or none for a full sync. */
    protected function modifiedFilter(string $doctype, ?Carbon $since): array
    {
        return $since ? [[$doctype, 'modified', '>=', $since->format('Y-m-d H:i:s')]] : [];
    }

    protected function note(string $message): void
    {
        if (count($this->notes) < 50) {
            $this->notes[] = $message;
        }
    }
}
