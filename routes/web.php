<?php

use App\Http\Controllers\ContactController;
use App\Http\Controllers\CustomerController;
use Illuminate\Support\Facades\Route;

// NOTE: login and roles arrive with module 1.13 (User and Role).
// Until then, run the app only on the office network.

Route::redirect('/', '/customers');

// 1.1 Customer (parent): read-only, synced from ERPNext
Route::get('/customers', [CustomerController::class, 'index'])->name('customers.index');
Route::post('/customers/sync', [CustomerController::class, 'sync'])->name('customers.sync');
Route::get('/customers/{customer}', [CustomerController::class, 'show'])->name('customers.show');

// 1.2 Contact (child): always inside its customer. scopeBindings() makes
// /customers/5/contacts/9 return 404 if contact 9 is not customer 5's.
Route::prefix('/customers/{customer}/contacts')
    ->name('customers.contacts.')
    ->scopeBindings()
    ->controller(ContactController::class)
    ->group(function () {
        Route::get('/create', 'create')->name('create');
        Route::post('/', 'store')->name('store');
        Route::get('/{contact}/edit', 'edit')->name('edit');
        Route::put('/{contact}', 'update')->name('update');
        Route::delete('/{contact}', 'destroy')->name('destroy');
        Route::post('/{contact}/primary', 'makePrimary')->name('primary');
    });
