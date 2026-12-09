<?php

namespace Database\Seeders;

use App\Models\Contact;
use App\Models\Customer;
use Illuminate\Database\Seeder;

/**
 * Sample customers and contacts, so the screens can be seen before the
 * ERPNext keys are set. All ERPNext IDs start with DEMO-.
 *
 *   php artisan db:seed --class=DemoSeeder
 *
 * Remove later with: php artisan tinker --execute="App\Models\Contact::whereHas('customer', fn(\$q) => \$q->where('erpnext_id','like','DEMO-%'))->forceDelete(); App\Models\Customer::where('erpnext_id','like','DEMO-%')->forceDelete();"
 */
class DemoSeeder extends Seeder
{
    public function run(): void
    {
        $customers = [
            ['DEMO-0001', 'Demo Engineering College', 'Education', '05AAAAA1111A1Z1', "Main Campus\nRoorkee\nUttarakhand 247667", 'Active', [
                ['Rakesh Kumar', 'Estate Officer', '9876543210', 'estate@demo-college.in', true, true],
                ['Anita Rawat', 'IT Head', '9876543211', 'it@demo-college.in', false, true],
                ['Security Desk', 'Security Supervisor', '9876543212', null, false, false],
            ]],
            ['DEMO-0002', 'Demo Boarding School', 'Education', null, "Tons Bridge Road\nDehradun\nUttarakhand 248001", 'Active', [
                ['Vikas Sharma', 'Bursar', '9812345670', 'bursar@demo-school.in', true, true],
            ]],
            ['DEMO-0003', 'Demo Hotel and Resort', 'Hospitality', '05BBBBB2222B1Z2', "Rajpur Road\nDehradun\nUttarakhand 248009", 'Active', [
                ['Priya Negi', 'Front Office Manager', '9823456781', 'fom@demo-hotel.in', true, false],
                ['Maintenance Team', 'Chief Engineer', '98234 56782', null, false, false],
            ]],
            ['DEMO-0004', 'Demo Pharma Plant', 'Manufacturing', '05CCCCC3333C1Z3', "Selaqui Industrial Area\nDehradun\nUttarakhand 248011", 'Active', []],
            ['DEMO-0005', 'Old Demo Client', 'Commercial', null, null, 'Blocked', [
                ['Sanjay Gupta', 'Owner', '12345', null, true, true],
            ]],
        ];

        foreach ($customers as [$id, $name, $group, $gstin, $address, $status, $contacts]) {
            $customer = Customer::updateOrCreate(['erpnext_id' => $id], [
                'customer_name' => $name,
                'customer_group' => $group,
                'gstin' => $gstin,
                'billing_address' => $address,
                'status' => $status,
                'last_synced_at' => now(),
            ]);

            foreach ($contacts as $i => [$contactName, $designation, $mobile, $email, $primary, $fromErp]) {
                Contact::updateOrCreate(
                    ['customer_id' => $customer->id, 'contact_name' => $contactName],
                    [
                        'designation' => $designation,
                        'mobile' => $mobile,
                        'email' => $email,
                        'is_primary' => $primary,
                        'erpnext_id' => $fromErp ? "DEMO-CONT-{$customer->id}-{$i}" : null,
                    ],
                );
            }
        }
    }
}
