<?php

namespace App\Http\Controllers;

use App\Models\Customer;
use App\Models\SyncLog;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Validation\Rule;
use Illuminate\View\View;

/**
 * Module 1.1 Customer. Read-only: list, view and "Sync now".
 * There is deliberately no create / edit / delete: ERPNext owns customers.
 */
class CustomerController extends Controller
{
    public function index(Request $request): View
    {
        $validated = $request->validate([
            'q' => ['nullable', 'string', 'max:100'],
            'status' => ['nullable', Rule::in(Customer::STATUSES)],
        ]);

        $customers = Customer::query()
            ->search($validated['q'] ?? null)
            ->when($validated['status'] ?? null, fn ($q, $status) => $q->where('status', $status))
            ->withCount('contacts')
            ->with('primaryContact')
            ->orderBy('customer_name')
            ->paginate(25)
            ->withQueryString();

        $lastSync = SyncLog::query()->for('erpnext', 'customers')->latest('started_at')->first();

        return view('customers.index', [
            'customers' => $customers,
            'lastSync' => $lastSync,
            'q' => $validated['q'] ?? '',
            'status' => $validated['status'] ?? '',
        ]);
    }

    public function show(Customer $customer): View
    {
        $customer->load(['contacts' => fn ($q) => $q->orderByDesc('is_primary')->orderBy('contact_name')]);

        return view('customers.show', ['customer' => $customer]);
    }

    public function sync(): RedirectResponse
    {
        $exitCode = Artisan::call('erpnext:sync');

        return redirect()
            ->route('customers.index')
            ->with($exitCode === 0 ? 'success' : 'error', $exitCode === 0
                ? 'Sync with ERPNext finished.'
                : 'Sync with ERPNext failed. See the sync log below for the reason.');
    }
}
