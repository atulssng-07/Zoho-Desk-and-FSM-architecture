@extends('layouts.app')

@php($editing = $contact->exists)

@section('title', $editing ? 'Edit contact' : 'Add contact')

@section('content')
    <p><a href="{{ route('customers.show', $customer) }}" class="link">← {{ $customer->customer_name }}</a></p>

    <h1>{{ $editing ? 'Edit contact' : 'Add contact' }}</h1>
    <p class="muted">Customer: <strong>{{ $customer->customer_name }}</strong> ({{ $customer->erpnext_id }})</p>

    @if ($errors->any())
        <div class="alert alert-error" role="alert">Please fix the fields marked below.</div>
    @endif

    <form method="POST"
          action="{{ $editing ? route('customers.contacts.update', [$customer, $contact]) : route('customers.contacts.store', $customer) }}"
          class="card form" novalidate>
        @csrf
        @if ($editing)
            @method('PUT')
        @endif

        <div class="field">
            <label for="contact_name">Contact Name <span class="req">*</span></label>
            <input id="contact_name" name="contact_name" type="text" maxlength="140" required
                   value="{{ old('contact_name', $contact->contact_name) }}" @class(['invalid' => $errors->has('contact_name')])>
            @error('contact_name')<p class="error">{{ $message }}</p>@enderror
        </div>

        <div class="field">
            <label for="designation">Designation</label>
            <input id="designation" name="designation" type="text" maxlength="140" placeholder="e.g. IT Head, Estate Officer"
                   value="{{ old('designation', $contact->designation) }}" @class(['invalid' => $errors->has('designation')])>
            @error('designation')<p class="error">{{ $message }}</p>@enderror
        </div>

        <div class="field-row">
            <div class="field">
                <label for="mobile">Mobile <span class="req">*</span></label>
                <input id="mobile" name="mobile" type="tel" inputmode="numeric" maxlength="16" required placeholder="10 digits"
                       value="{{ old('mobile', $contact->mobile) }}" @class(['invalid' => $errors->has('mobile')])>
                @error('mobile')<p class="error">{{ $message }}</p>@enderror
            </div>

            <div class="field">
                <label for="whatsapp">WhatsApp Number</label>
                <input id="whatsapp" name="whatsapp" type="tel" inputmode="numeric" maxlength="16" placeholder="Same as mobile if empty"
                       value="{{ old('whatsapp', $contact->whatsapp) }}" @class(['invalid' => $errors->has('whatsapp')])>
                @error('whatsapp')<p class="error">{{ $message }}</p>@enderror
            </div>
        </div>

        <div class="field">
            <label for="email">Email</label>
            <input id="email" name="email" type="email" maxlength="140"
                   value="{{ old('email', $contact->email) }}" @class(['invalid' => $errors->has('email')])>
            @error('email')<p class="error">{{ $message }}</p>@enderror
        </div>

        <div class="field check">
            <input type="hidden" name="is_primary" value="0">
            <input id="is_primary" name="is_primary" type="checkbox" value="1" @checked(old('is_primary', $contact->is_primary))>
            <label for="is_primary">Primary contact for this customer</label>
        </div>

        <div class="form-actions">
            <button type="submit" class="btn">{{ $editing ? 'Save changes' : 'Add contact' }}</button>
            <a href="{{ route('customers.show', $customer) }}" class="link">Cancel</a>
        </div>
    </form>
@endsection
