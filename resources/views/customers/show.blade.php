@extends('layouts.app')

@section('title', $customer->customer_name)

@section('content')
    <p><a href="{{ route('customers.index') }}" class="link">← All customers</a></p>

    <div class="page-head">
        <div>
            <h1>{{ $customer->customer_name }}</h1>
            <p class="muted">Read-only. Synced from ERPNext{{ $customer->last_synced_at ? ' on '.$customer->last_synced_at->format('d M Y, h:i A') : '' }}.</p>
        </div>
        <span @class(['badge', 'badge-lg', 'badge-red' => $customer->isBlocked()])>{{ $customer->status }}</span>
    </div>

    @if ($customer->isBlocked())
        <div class="alert alert-warning" role="alert">
            This customer is disabled in ERPNext. Tickets can still be logged, but check with accounts first.
        </div>
    @endif

    <section class="card">
        <h2>Customer details</h2>
        <dl class="details">
            <dt>ERPNext Customer ID</dt><dd class="mono">{{ $customer->erpnext_id }}</dd>
            <dt>Customer Group</dt><dd>{{ $customer->customer_group ?? '—' }}</dd>
            <dt>GSTIN</dt><dd class="mono">{{ $customer->gstin ?? '—' }}</dd>
            <dt>Billing Address</dt><dd class="pre">{{ $customer->billing_address ?? '—' }}</dd>
        </dl>
    </section>

    <section class="card">
        <div class="card-head">
            <h2>Contacts ({{ $customer->contacts->count() }})</h2>
            <a href="{{ route('customers.contacts.create', $customer) }}" class="btn">Add contact</a>
        </div>

        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>Name</th>
                        <th>Designation</th>
                        <th>Mobile</th>
                        <th>WhatsApp</th>
                        <th>Email</th>
                        <th>Source</th>
                        <th><span class="sr-only">Actions</span></th>
                    </tr>
                </thead>
                <tbody>
                    @forelse ($customer->contacts as $contact)
                        <tr>
                            <td>
                                {{ $contact->contact_name }}
                                @if ($contact->is_primary)
                                    <span class="badge badge-teal">Primary</span>
                                @endif
                            </td>
                            <td>{{ $contact->designation ?? '—' }}</td>
                            <td class="mono">
                                {{ $contact->mobile ?? '—' }}
                                @unless ($contact->hasValidMobile())
                                    <span class="badge badge-red" title="Fix this number in {{ $contact->isFromErpnext() ? 'ERPNext' : 'HelpDesk Pro' }}">Invalid</span>
                                @endunless
                            </td>
                            <td class="mono">{{ $contact->whatsapp ?? '—' }}</td>
                            <td>{{ $contact->email ?? '—' }}</td>
                            <td>{{ $contact->isFromErpnext() ? 'ERPNext' : 'HelpDesk Pro' }}</td>
                            <td class="actions">
                                @unless ($contact->is_primary)
                                    <form method="POST" action="{{ route('customers.contacts.primary', [$customer, $contact]) }}">
                                        @csrf
                                        <button type="submit" class="link-btn">Make primary</button>
                                    </form>
                                @endunless
                                @unless ($contact->isFromErpnext())
                                    <a href="{{ route('customers.contacts.edit', [$customer, $contact]) }}" class="link">Edit</a>
                                    <form method="POST" action="{{ route('customers.contacts.destroy', [$customer, $contact]) }}"
                                          onsubmit="return confirm({{ \Illuminate\Support\Js::from('Remove '.$contact->contact_name.'?') }});">
                                        @csrf
                                        @method('DELETE')
                                        <button type="submit" class="link-btn text-error">Remove</button>
                                    </form>
                                @endunless
                            </td>
                        </tr>
                    @empty
                        <tr><td colspan="7" class="empty">No contacts yet. Add one, or add it in ERPNext and sync.</td></tr>
                    @endforelse
                </tbody>
            </table>
        </div>
    </section>
@endsection
