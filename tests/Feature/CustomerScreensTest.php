<?php

namespace Tests\Feature;

use App\Models\Contact;
use App\Models\Customer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** Module 1.1 Customer: read-only list and detail screens. */
class CustomerScreensTest extends TestCase
{
    use RefreshDatabase;

    public function test_home_redirects_to_customers(): void
    {
        $this->get('/')->assertRedirect('/customers');
    }

    public function test_list_shows_customers_with_primary_contact(): void
    {
        $customer = Customer::factory()->create(['customer_name' => 'IIT Roorkee']);
        Contact::factory()->primary()->for($customer)->create(['contact_name' => 'Rakesh Kumar', 'mobile' => '9876543210']);

        $this->get('/customers')
            ->assertOk()
            ->assertSee('IIT Roorkee')
            ->assertSee('Rakesh Kumar')
            ->assertSee('9876543210');
    }

    public function test_search_finds_customer_by_name_and_by_contact_mobile(): void
    {
        $iit = Customer::factory()->create(['customer_name' => 'IIT Roorkee']);
        Customer::factory()->create(['customer_name' => 'Welham Boys School']);
        Contact::factory()->for($iit)->create(['mobile' => '9123456789']);

        $this->get('/customers?q=Roorkee')->assertSee('IIT Roorkee')->assertDontSee('Welham Boys School');
        $this->get('/customers?q=9123456789')->assertSee('IIT Roorkee')->assertDontSee('Welham Boys School');
    }

    public function test_status_filter(): void
    {
        Customer::factory()->create(['customer_name' => 'Active One']);
        Customer::factory()->blocked()->create(['customer_name' => 'Blocked One']);

        $this->get('/customers?status=Blocked')->assertSee('Blocked One')->assertDontSee('Active One');
    }

    public function test_invalid_status_filter_is_rejected(): void
    {
        $this->get('/customers?status=Whatever')->assertSessionHasErrors('status');
    }

    public function test_detail_page_shows_fields_and_contacts(): void
    {
        $customer = Customer::factory()->create([
            'customer_name' => 'ONGC Dehradun',
            'erpnext_id' => 'CUST-00042',
            'gstin' => '05AAACO1598A1ZB',
        ]);
        Contact::factory()->for($customer)->create(['contact_name' => 'Anita Rawat']);

        $this->get("/customers/{$customer->id}")
            ->assertOk()
            ->assertSee('ONGC Dehradun')
            ->assertSee('CUST-00042')
            ->assertSee('05AAACO1598A1ZB')
            ->assertSee('Anita Rawat');
    }

    public function test_blocked_customer_shows_warning(): void
    {
        $customer = Customer::factory()->blocked()->create();

        $this->get("/customers/{$customer->id}")->assertSee('disabled in ERPNext');
    }

    public function test_customers_cannot_be_created_or_edited_here(): void
    {
        $customer = Customer::factory()->create();

        $this->get('/customers/create')->assertNotFound();
        $this->post('/customers', ['customer_name' => 'New'])->assertStatus(405);
        $this->put("/customers/{$customer->id}", ['customer_name' => 'Changed'])->assertStatus(405);
        $this->delete("/customers/{$customer->id}")->assertStatus(405);
    }

    public function test_sync_button_without_erpnext_settings_shows_error(): void
    {
        config(['erpnext.api_key' => null, 'erpnext.api_secret' => null]);

        $this->post('/customers/sync')
            ->assertRedirect('/customers')
            ->assertSessionHas('error');
    }
}
