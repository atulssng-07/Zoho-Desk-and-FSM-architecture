@extends('layouts.app')

@section('title', 'Customers')

@section('content')
    <div class="page-head">
        <div>
            <h1>Customers</h1>
            <p class="muted">Synced from ERPNext. Add or change customers in ERPNext.</p>
        </div>
        <form method="POST" action="{{ route('customers.sync') }}">
            @csrf
            <button type="submit" class="btn">Sync now</button>
        </form>
    </div>

    @if ($lastSync)
        <p @class(['sync-line', 'text-error' => $lastSync->status === 'failed'])>
            Last sync: {{ $lastSync->started_at->format('d M Y, h:i A') }} ·
            {{ ucfirst($lastSync->status) }} ·
            {{ $lastSync->created_count }} new, {{ $lastSync->updated_count }} updated
            @if ($lastSync->status === 'failed')
                · {{ \Illuminate\Support\Str::limit($lastSync->message, 200) }}
            @endif
        </p>
    @else
        <p class="sync-line">Not synced yet. Press <strong>Sync now</strong> after adding the ERPNext API key in .env.</p>
    @endif

    <form method="GET" action="{{ route('customers.index') }}" class="filters">
        <input type="search" name="q" value="{{ $q }}" placeholder="Name, ERPNext ID, GSTIN or mobile" aria-label="Search customers">
        <select name="status" aria-label="Status">
            <option value="">All statuses</option>
            @foreach (\App\Models\Customer::STATUSES as $option)
                <option value="{{ $option }}" @selected($status === $option)>{{ $option }}</option>
            @endforeach
        </select>
        <button type="submit" class="btn btn-secondary">Search</button>
        @if ($q !== '' || $status !== '')
            <a href="{{ route('customers.index') }}" class="link">Clear</a>
        @endif
    </form>

    <div class="table-wrap">
        <table>
            <thead>
                <tr>
                    <th>Customer</th>
                    <th>ERPNext ID</th>
                    <th>Group</th>
                    <th>Primary contact</th>
                    <th class="num">Contacts</th>
                    <th>Status</th>
                </tr>
            </thead>
            <tbody>
                @forelse ($customers as $customer)
                    <tr>
                        <td><a href="{{ route('customers.show', $customer) }}">{{ $customer->customer_name }}</a></td>
                        <td class="mono">{{ $customer->erpnext_id }}</td>
                        <td>{{ $customer->customer_group ?? '—' }}</td>
                        <td>
                            @if ($customer->primaryContact)
                                {{ $customer->primaryContact->contact_name }}
                                <span class="muted">{{ $customer->primaryContact->mobile }}</span>
                            @else
                                <span class="muted">—</span>
                            @endif
                        </td>
                        <td class="num">{{ $customer->contacts_count }}</td>
                        <td><span @class(['badge', 'badge-red' => $customer->isBlocked()])>{{ $customer->status }}</span></td>
                    </tr>
                @empty
                    <tr><td colspan="6" class="empty">No customers found.</td></tr>
                @endforelse
            </tbody>
        </table>
    </div>

    {{ $customers->links() }}
@endsection
