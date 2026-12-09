<?php

namespace App\Models;

use App\Models\Concerns\HasAuditColumns;
use App\Support\Phone;
use Illuminate\Database\Eloquent\Casts\Attribute;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\SoftDeletes;

/**
 * Module 1.2 Contact (child of Customer).
 *
 * Rules enforced here, whoever saves the record (screen or sync):
 *  - mobile and whatsapp are stored as 10 digits when they are valid
 *  - whatsapp defaults to mobile
 *  - only one primary contact per customer
 */
class Contact extends Model
{
    use HasAuditColumns, HasFactory, SoftDeletes;

    protected $fillable = [
        'contact_name',
        'customer_id',
        'site_id',
        'designation',
        'mobile',
        'whatsapp',
        'email',
        'is_primary',
        'erpnext_id',
        'last_synced_at',
    ];

    protected function casts(): array
    {
        return [
            'is_primary' => 'boolean',
            'last_synced_at' => 'datetime',
        ];
    }

    protected static function booted(): void
    {
        static::saving(function (Contact $contact) {
            if (blank($contact->whatsapp) && filled($contact->mobile)) {
                $contact->whatsapp = $contact->mobile;
            }
        });

        static::saved(function (Contact $contact) {
            if ($contact->is_primary) {
                static::query()
                    ->where('customer_id', $contact->customer_id)
                    ->whereKeyNot($contact->getKey())
                    ->where('is_primary', true)
                    ->update(['is_primary' => false]);
            }
        });
    }

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }

    /** Contacts that came from ERPNext are edited in ERPNext, not here. */
    public function isFromErpnext(): bool
    {
        return filled($this->erpnext_id);
    }

    public function hasValidMobile(): bool
    {
        return Phone::isValidMobile($this->mobile);
    }

    protected function mobile(): Attribute
    {
        return Attribute::make(set: fn (?string $value) => Phone::normalize($value));
    }

    protected function whatsapp(): Attribute
    {
        return Attribute::make(set: fn (?string $value) => Phone::normalize($value));
    }

    protected function email(): Attribute
    {
        return Attribute::make(set: fn (?string $value) => filled($value) ? mb_strtolower(trim($value)) : null);
    }
}
