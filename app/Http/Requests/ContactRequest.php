<?php

namespace App\Http\Requests;

use App\Support\Phone;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

/**
 * Validation for a contact added or edited in HelpDesk Pro (module 1.2).
 */
class ContactRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /** Normalise numbers before validating, so "+91 98765 43210" passes. */
    protected function prepareForValidation(): void
    {
        $this->merge([
            'mobile' => Phone::normalize($this->input('mobile')),
            'whatsapp' => Phone::normalize($this->input('whatsapp')),
            'email' => filled($this->input('email')) ? mb_strtolower(trim($this->input('email'))) : null,
            'is_primary' => $this->boolean('is_primary'),
        ]);
    }

    public function rules(): array
    {
        $customer = $this->route('customer');
        $contact = $this->route('contact');

        return [
            'contact_name' => ['required', 'string', 'max:140'],
            'designation' => ['nullable', 'string', 'max:140'],
            'mobile' => [
                'required',
                'regex:'.Phone::MOBILE_REGEX,
                // The same mobile cannot be added twice for one customer
                Rule::unique('contacts', 'mobile')
                    ->where('customer_id', $customer->id)
                    ->whereNull('deleted_at')
                    ->ignore($contact?->id),
            ],
            'whatsapp' => ['nullable', 'regex:'.Phone::MOBILE_REGEX],
            'email' => ['nullable', 'email', 'max:140'],
            'is_primary' => ['boolean'],
        ];
    }

    public function messages(): array
    {
        return [
            'mobile.regex' => 'Enter a valid 10-digit Indian mobile number.',
            'mobile.unique' => 'This customer already has a contact with this mobile number.',
            'whatsapp.regex' => 'Enter a valid 10-digit WhatsApp number, or leave it empty to use the mobile.',
        ];
    }
}
