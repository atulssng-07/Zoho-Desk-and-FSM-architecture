<?php

/*
|--------------------------------------------------------------------------
| ERPNext connection
|--------------------------------------------------------------------------
| ERPNext is the master for customers and contacts. HelpDesk Pro reads them
| through the REST API with an API key + secret belonging to ONE integration
| user in ERPNext, who only needs read access to Customer and Contact.
*/

return [

    'url' => env('ERPNEXT_URL', 'https://dreamzcraft.m.frappe.cloud'),

    'api_key' => env('ERPNEXT_API_KEY'),

    'api_secret' => env('ERPNEXT_API_SECRET'),

    // Seconds to wait for one API call
    'timeout' => (int) env('ERPNEXT_TIMEOUT', 30),

    // Records fetched per API call
    'page_size' => (int) env('ERPNEXT_PAGE_SIZE', 200),

    // An incremental sync re-reads this many minutes before the last
    // successful run, so a record saved during a run is never missed.
    'overlap_minutes' => (int) env('ERPNEXT_SYNC_OVERLAP_MINUTES', 5),

    // Set to false if contacts are kept only in HelpDesk Pro (Phase 1, Q7)
    'sync_contacts' => (bool) env('ERPNEXT_SYNC_CONTACTS', true),

    'customer' => [
        'doctype' => 'Customer',
        // gstin is the India Compliance field on Customer
        'fields' => ['name', 'customer_name', 'customer_group', 'gstin', 'primary_address', 'disabled', 'modified'],
        'order_by' => 'modified asc',
    ],

    'contact' => [
        'doctype' => 'Contact',
        'fields' => [
            'name', 'first_name', 'last_name', 'designation', 'mobile_no', 'phone',
            'email_id', 'is_primary_contact', 'modified',
            '`tabDynamic Link`.link_name',
        ],
        'order_by' => '`tabContact`.modified asc',
    ],

];
