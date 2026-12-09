<?php

namespace App\Support;

/**
 * Indian mobile number handling, used by every module that stores a phone.
 */
class Phone
{
    /** A valid Indian mobile: 10 digits starting with 6, 7, 8 or 9. */
    public const MOBILE_REGEX = '/^[6-9]\d{9}$/';

    /**
     * Turn "+91 98765-43210", "098765 43210" or "919876543210" into
     * "9876543210". Anything that is not a valid mobile is returned trimmed
     * and unchanged, so no data is lost; isValidMobile() tells them apart.
     */
    public static function normalize(?string $value): ?string
    {
        if ($value === null || trim($value) === '') {
            return null;
        }

        $digits = preg_replace('/\D+/', '', $value);

        if (strlen($digits) === 12 && str_starts_with($digits, '91')) {
            $digits = substr($digits, 2);
        } elseif (strlen($digits) === 11 && str_starts_with($digits, '0')) {
            $digits = substr($digits, 1);
        }

        return preg_match(self::MOBILE_REGEX, $digits) ? $digits : mb_substr(trim($value), 0, 20);
    }

    public static function isValidMobile(?string $value): bool
    {
        return $value !== null && preg_match(self::MOBILE_REGEX, $value) === 1;
    }
}
