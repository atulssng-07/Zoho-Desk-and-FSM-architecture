<?php

namespace Tests\Feature;

use App\Models\Contact;
use App\Models\Customer;
use App\Models\SyncLog;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Sleep;
use Tests\TestCase;

/** ERPNext → HelpDesk Pro sync for modules 1.1 and 1.2, with ERPNext faked. */
class ErpnextSyncTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        config([
            'erpnext.url' => 'https://erp.test',
            'erpnext.api_key' => 'key',
            'erpnext.api_secret' => 'secret',
            'erpnext.page_size' => 200,
            'erpnext.sync_contacts' => true,
        ]);

        Sleep::fake(); // no real waiting between retries
    }

    private function customerRow(array $overrides = []): array
    {
        return array_merge([
            'name' => 'CUST-0001',
            'customer_name' => 'IIT Roorkee',
            'customer_group' => 'Education',
            'gstin' => '05aaacI1234a1z5',
            'primary_address' => "Main Campus<br>Roorkee<br />\nUttarakhand<br>",
            'disabled' => 0,
            'modified' => '2026-12-01 10:00:00',
        ], $overrides);
    }

    private function contactRow(array $overrides = []): array
    {
        return array_merge([
            'name' => 'Rakesh Kumar-IIT Roorkee',
            'first_name' => 'Rakesh',
            'last_name' => 'Kumar',
            'designation' => 'Estate Officer',
            'mobile_no' => '+91 98765 43210',
            'phone' => null,
            'email_id' => 'rakesh@iitr.ac.in',
            'is_primary_contact' => 1,
            'modified' => '2026-12-01 10:00:00',
            'link_name' => 'CUST-0001',
        ], $overrides);
    }

    /** What the fake ERPNext answers; tests change these between runs. */
    private array $erpCustomers = [];

    private array $erpContacts = [];

    private int $erpStatus = 200;

    private bool $faked = false;

    /**
     * Fake ERPNext once per test. Http::fake() stubs cannot be replaced
     * (the first match always wins), so later calls only change the data.
     */
    private function fakeErpnext(array $customers, array $contacts = [], int $status = 200): void
    {
        $this->erpCustomers = $customers;
        $this->erpContacts = $contacts;
        $this->erpStatus = $status;

        if ($this->faked) {
            return;
        }

        $this->faked = true;

        Http::fake(function (Request $request) {
            if ($this->erpStatus !== 200) {
                return Http::response(['exc' => 'Server error'], $this->erpStatus);
            }

            if (str_contains($request->url(), '/api/resource/Customer')) {
                return Http::response(['data' => $this->erpCustomers]);
            }

            if (str_contains($request->url(), '/api/resource/Contact')) {
                return Http::response(['data' => $this->erpContacts]);
            }

            return Http::response([], 404);
        });
    }

    private static function query(Request $request): array
    {
        parse_str((string) parse_url($request->url(), PHP_URL_QUERY), $query);

        return $query;
    }

    public function test_customers_are_created_with_mapped_fields(): void
    {
        $this->fakeErpnext([
            $this->customerRow(),
            $this->customerRow(['name' => 'CUST-0002', 'customer_name' => 'Old Client', 'disabled' => 1, 'gstin' => null, 'primary_address' => null]),
        ]);

        $this->artisan('erpnext:sync --only=customers')->assertSuccessful();

        $iit = Customer::where('erpnext_id', 'CUST-0001')->sole();
        $this->assertSame('IIT Roorkee', $iit->customer_name);
        $this->assertSame('Education', $iit->customer_group);
        $this->assertSame('05AAACI1234A1Z5', $iit->gstin);
        $this->assertSame("Main Campus\nRoorkee\nUttarakhand", $iit->billing_address);
        $this->assertSame(Customer::STATUS_ACTIVE, $iit->status);
        $this->assertNotNull($iit->last_synced_at);

        $this->assertSame(Customer::STATUS_BLOCKED, Customer::where('erpnext_id', 'CUST-0002')->value('status'));

        $log = SyncLog::where('entity', 'customers')->sole();
        $this->assertSame(SyncLog::STATUS_SUCCESS, $log->status);
        $this->assertSame('full', $log->mode, 'First ever run reads everything');
        $this->assertSame(2, $log->created_count);
    }

    public function test_api_key_is_sent_in_frappe_token_format(): void
    {
        $this->fakeErpnext([$this->customerRow()]);

        $this->artisan('erpnext:sync --only=customers')->assertSuccessful();

        Http::assertSent(fn (Request $r) => $r->hasHeader('Authorization', 'token key:secret'));
    }

    public function test_second_run_updates_and_only_asks_for_changed_records(): void
    {
        $this->fakeErpnext([$this->customerRow()]);
        $this->artisan('erpnext:sync --only=customers')->assertSuccessful();

        $this->fakeErpnext([$this->customerRow(['customer_name' => 'IIT Roorkee (Main)'])]);
        $this->artisan('erpnext:sync --only=customers')->assertSuccessful();

        $this->assertSame(1, Customer::count(), 'Matched on erpnext_id, no duplicate');
        $this->assertSame('IIT Roorkee (Main)', Customer::sole()->customer_name);

        $last = SyncLog::where('entity', 'customers')->latest('id')->first();
        $this->assertSame('incremental', $last->mode);
        $this->assertSame(1, $last->updated_count);

        Http::assertSent(function (Request $r) {
            $filters = json_decode(self::query($r)['filters'] ?? '[]', true);

            return str_contains($r->url(), '/api/resource/Customer')
                && ($filters[0][1] ?? null) === 'modified'
                && ($filters[0][2] ?? null) === '>=';
        });
    }

    public function test_full_option_reads_everything(): void
    {
        $this->fakeErpnext([$this->customerRow()]);
        $this->artisan('erpnext:sync --only=customers')->assertSuccessful();

        $this->fakeErpnext([$this->customerRow()]);
        $this->artisan('erpnext:sync --only=customers --full')->assertSuccessful();

        // Both the first-ever run and the --full run send no date filter
        $unfiltered = Http::recorded(fn (Request $r) => (self::query($r)['filters'] ?? null) === '[]');
        $this->assertCount(2, $unfiltered);
        $this->assertSame('full', SyncLog::latest('id')->first()->mode);
    }

    public function test_reads_every_page(): void
    {
        config(['erpnext.page_size' => 2]);

        Http::fake([
            'erp.test/api/resource/Customer*' => Http::sequence()
                ->push(['data' => [$this->customerRow(['name' => 'C1']), $this->customerRow(['name' => 'C2'])]])
                ->push(['data' => [$this->customerRow(['name' => 'C3'])]]),
        ]);

        $this->artisan('erpnext:sync --only=customers')->assertSuccessful();

        $this->assertSame(3, Customer::count());
        Http::assertSentCount(2);
    }

    public function test_customer_deleted_here_comes_back_on_sync(): void
    {
        $customer = Customer::factory()->create(['erpnext_id' => 'CUST-0001']);
        $customer->delete();

        $this->fakeErpnext([$this->customerRow()]);
        $this->artisan('erpnext:sync --only=customers')->assertSuccessful();

        $this->assertNotSoftDeleted($customer->fresh());
    }

    public function test_contacts_are_linked_to_their_customer(): void
    {
        $this->fakeErpnext(
            [$this->customerRow()],
            [
                $this->contactRow(),
                $this->contactRow(['name' => 'Stranger', 'link_name' => 'CUST-9999']),
            ],
        );

        $this->artisan('erpnext:sync')->assertSuccessful();

        $contact = Contact::where('erpnext_id', 'Rakesh Kumar-IIT Roorkee')->sole();
        $this->assertSame('Rakesh Kumar', $contact->contact_name);
        $this->assertSame('9876543210', $contact->mobile);
        $this->assertSame('9876543210', $contact->whatsapp);
        $this->assertTrue($contact->is_primary);
        $this->assertSame('CUST-0001', $contact->customer->erpnext_id);
        $this->assertTrue($contact->isFromErpnext());

        $log = SyncLog::where('entity', 'contacts')->sole();
        $this->assertSame(1, $log->created_count);
        $this->assertSame(1, $log->skipped_count, 'Contact of an unknown customer is skipped');
        $this->assertStringContainsString('CUST-9999', $log->message);

        Http::assertSent(function (Request $r) {
            return str_contains($r->url(), '/api/resource/Contact')
                && str_contains(self::query($r)['filters'] ?? '', 'link_doctype');
        });
    }

    public function test_contact_mobile_change_in_erpnext_updates_whatsapp_too(): void
    {
        $this->fakeErpnext([$this->customerRow()], [$this->contactRow()]);
        $this->artisan('erpnext:sync')->assertSuccessful();

        $this->fakeErpnext([$this->customerRow()], [$this->contactRow(['mobile_no' => '9000000001'])]);
        $this->artisan('erpnext:sync')->assertSuccessful();

        $contact = Contact::sole();
        $this->assertSame('9000000001', $contact->mobile);
        $this->assertSame('9000000001', $contact->whatsapp);
    }

    public function test_contacts_are_skipped_when_contact_sync_is_off(): void
    {
        config(['erpnext.sync_contacts' => false]);
        $this->fakeErpnext([$this->customerRow()], [$this->contactRow()]);

        $this->artisan('erpnext:sync')->assertSuccessful();

        $this->assertSame(0, Contact::count());
        Http::assertNotSent(fn (Request $r) => str_contains($r->url(), '/api/resource/Contact'));
    }

    public function test_erpnext_error_is_logged_and_command_fails(): void
    {
        $this->fakeErpnext([], [], 500);

        $this->artisan('erpnext:sync --only=customers')->assertFailed();

        $log = SyncLog::sole();
        $this->assertSame(SyncLog::STATUS_FAILED, $log->status);
        $this->assertNotEmpty($log->message);
        $this->assertSame(0, Customer::count());
    }

    public function test_failed_run_does_not_move_the_incremental_start_point(): void
    {
        $this->fakeErpnext([$this->customerRow()]);
        $this->artisan('erpnext:sync --only=customers')->assertSuccessful();
        $goodStart = SyncLog::sole()->started_at;

        $this->travel(1)->hours();
        $this->fakeErpnext([], [], 500);
        $this->artisan('erpnext:sync --only=customers')->assertFailed();

        $this->assertEquals($goodStart, SyncLog::lastSuccessStart('erpnext', 'customers'));
    }

    public function test_missing_settings_stop_the_command(): void
    {
        config(['erpnext.api_key' => null]);
        Http::fake();

        $this->artisan('erpnext:sync')->assertFailed();

        Http::assertNothingSent();
        $this->assertSame(0, SyncLog::count());
    }

    public function test_only_option_is_validated(): void
    {
        Http::fake();

        $this->artisan('erpnext:sync --only=items')->assertFailed();
    }
}
