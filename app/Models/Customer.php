<?php

namespace App\Models;

use App\Models\Concerns\HasAuditColumns;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\SoftDeletes;

/**
 * Module 1.1 Customer (parent). Read-only in HelpDesk Pro: rows are created
 * and updated only by the ERPNext sync (App\Services\Erpnext\CustomerSync).
 */
class Customer extends Model
{
    use HasAuditColumns, HasFactory, SoftDeletes;

    public const STATUS_ACTIVE = 'Active';

    public const STATUS_BLOCKED = 'Blocked';

    public const STATUSES = [self::STATUS_ACTIVE, self::STATUS_BLOCKED];

    protected $fillable = [
        'customer_name',
        'erpnext_id',
        'customer_group',
        'gstin',
        'billing_address',
        'status',
        'last_synced_at',
    ];

    protected function casts(): array
    {
        return [
            'last_synced_at' => 'datetime',
        ];
    }

    public function contacts(): HasMany
    {
        return $this->hasMany(Contact::class);
    }

    public function primaryContact(): HasOne
    {
        return $this->hasOne(Contact::class)->where('is_primary', true);
    }

    public function isBlocked(): bool
    {
        return $this->status === self::STATUS_BLOCKED;
    }

    /** Search by customer name, ERPNext ID, GSTIN or any contact's mobile. */
    public function scopeSearch(Builder $query, ?string $term): Builder
    {
        $term = trim((string) $term);

        if ($term === '') {
            return $query;
        }

        return $query->where(function (Builder $q) use ($term) {
            $like = '%'.$term.'%';
            $q->where('customer_name', 'like', $like)
                ->orWhere('erpnext_id', 'like', $like)
                ->orWhere('gstin', 'like', $like)
                ->orWhereHas('contacts', fn (Builder $c) => $c->where('mobile', 'like', $like));
        });
    }
}
