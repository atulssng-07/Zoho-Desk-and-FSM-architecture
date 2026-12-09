<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

class SyncLog extends Model
{
    public const STATUS_RUNNING = 'running';

    public const STATUS_SUCCESS = 'success';

    public const STATUS_FAILED = 'failed';

    protected $fillable = [
        'source',
        'entity',
        'mode',
        'status',
        'created_count',
        'updated_count',
        'skipped_count',
        'message',
        'started_at',
        'finished_at',
    ];

    protected function casts(): array
    {
        return [
            'started_at' => 'datetime',
            'finished_at' => 'datetime',
        ];
    }

    /** Start time of the last successful run, used for incremental syncs. */
    public static function lastSuccessStart(string $source, string $entity): ?\DateTimeInterface
    {
        return static::query()
            ->where('source', $source)
            ->where('entity', $entity)
            ->where('status', self::STATUS_SUCCESS)
            ->latest('started_at')
            ->first()
            ?->started_at;
    }

    public function scopeFor(Builder $query, string $source, string $entity): Builder
    {
        return $query->where('source', $source)->where('entity', $entity);
    }
}
