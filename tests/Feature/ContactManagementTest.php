<?php

namespace Tests\Feature;

use App\Models\Contact;
use App\Models\Customer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** Module 1.2 Contact: added, edited and removed inside its customer. */
class ContactManagementTest extends TestCase
{
    use RefreshDatabase;

    private function validData(array $overrides = []): array
    {
        return array_merge([
            'contact_name' => 'Rakesh Kumar',
            'designation' => 'Estate Officer',
            'mobile' => '+91 98765 43210',
            'whatsapp' => '',
            'email' => 'Rakesh@Example.COM',
            'is_primary' => '0',
        ], $overrides);
    }

    public function test_add_form_opens(): void
    {
        $customer = Customer::factory()->create();

        $this->get("/customers/{$customer->id}/contacts/create")->assertOk()->assertSee('Add contact');
    }

    public function test_contact_is_added_with_clean_numbers_and_email(): void
    {
        $customer = Customer::factory()->create();

        $this->post("/customers/{$customer->id}/contacts", $this->validData())
            ->assertRedirect("/customers/{$customer->id}")
            ->assertSessionHas('success');

        $contact = $customer->contacts()->sole();
        $this->assertSame('9876543210', $contact->mobile);
        $this->assertSame('9876543210', $contact->whatsapp, 'WhatsApp defaults to mobile');
        $this->assertSame('rakesh@example.com', $contact->email);
        $this->assertNull($contact->erpnext_id);
    }

    public function test_required_fields_and_invalid_mobile_are_rejected(): void
    {
        $customer = Customer::factory()->create();

        $this->post("/customers/{$customer->id}/contacts", $this->validData([
            'contact_name' => '',
            'mobile' => '12345',
            'whatsapp' => '555',
            'email' => 'not-an-email',
        ]))->assertSessionHasErrors(['contact_name', 'mobile', 'whatsapp', 'email']);

        $this->assertSame(0, Contact::count());
    }

    public function test_same_mobile_twice_for_one_customer_is_rejected_but_allowed_for_another(): void
    {
        $customer = Customer::factory()->create();
        $other = Customer::factory()->create();
        Contact::factory()->for($customer)->create(['mobile' => '9876543210']);

        $this->post("/customers/{$customer->id}/contacts", $this->validData(['mobile' => '09876543210']))
            ->assertSessionHasErrors('mobile');

        $this->post("/customers/{$other->id}/contacts", $this->validData(['mobile' => '9876543210']))
            ->assertSessionHasNoErrors();
    }

    public function test_only_one_primary_contact_per_customer(): void
    {
        $customer = Customer::factory()->create();
        $old = Contact::factory()->primary()->for($customer)->create();

        $this->post("/customers/{$customer->id}/contacts", $this->validData(['is_primary' => '1']));

        $this->assertFalse($old->fresh()->is_primary);
        $this->assertSame(1, $customer->contacts()->where('is_primary', true)->count());
    }

    public function test_make_primary_action(): void
    {
        $customer = Customer::factory()->create();
        $a = Contact::factory()->primary()->for($customer)->create();
        $b = Contact::factory()->for($customer)->create();

        $this->post("/customers/{$customer->id}/contacts/{$b->id}/primary")->assertSessionHas('success');

        $this->assertTrue($b->fresh()->is_primary);
        $this->assertFalse($a->fresh()->is_primary);
    }

    public function test_local_contact_can_be_edited(): void
    {
        $customer = Customer::factory()->create();
        $contact = Contact::factory()->for($customer)->create(['mobile' => '9876543210']);

        $this->get("/customers/{$customer->id}/contacts/{$contact->id}/edit")->assertOk();

        // Keeping its own mobile must not trip the duplicate check
        $this->put("/customers/{$customer->id}/contacts/{$contact->id}", $this->validData([
            'contact_name' => 'Rakesh K.',
            'mobile' => '9876543210',
        ]))->assertSessionHasNoErrors();

        $this->assertSame('Rakesh K.', $contact->fresh()->contact_name);
    }

    public function test_erpnext_contact_cannot_be_edited_or_removed_here(): void
    {
        $customer = Customer::factory()->create();
        $contact = Contact::factory()->fromErpnext()->for($customer)->create(['contact_name' => 'From ERP']);

        $this->get("/customers/{$customer->id}/contacts/{$contact->id}/edit")->assertSessionHas('error');
        $this->put("/customers/{$customer->id}/contacts/{$contact->id}", $this->validData())->assertSessionHas('error');
        $this->delete("/customers/{$customer->id}/contacts/{$contact->id}")->assertSessionHas('error');

        $this->assertSame('From ERP', $contact->fresh()->contact_name);
        $this->assertNotSoftDeleted($contact);
    }

    public function test_contact_of_another_customer_is_not_reachable(): void
    {
        $customer = Customer::factory()->create();
        $contact = Contact::factory()->create(); // belongs to a different customer

        $this->get("/customers/{$customer->id}/contacts/{$contact->id}/edit")->assertNotFound();
        $this->delete("/customers/{$customer->id}/contacts/{$contact->id}")->assertNotFound();
    }

    public function test_remove_is_a_soft_delete(): void
    {
        $customer = Customer::factory()->create();
        $contact = Contact::factory()->for($customer)->create();

        $this->delete("/customers/{$customer->id}/contacts/{$contact->id}")->assertSessionHas('success');

        $this->assertSoftDeleted($contact);
    }

    public function test_primary_contact_cannot_be_removed_while_others_exist(): void
    {
        $customer = Customer::factory()->create();
        $primary = Contact::factory()->primary()->for($customer)->create();
        Contact::factory()->for($customer)->create();

        $this->delete("/customers/{$customer->id}/contacts/{$primary->id}")->assertSessionHas('error');

        $this->assertNotSoftDeleted($primary);
    }

    public function test_removed_mobile_can_be_added_again(): void
    {
        $customer = Customer::factory()->create();
        $contact = Contact::factory()->for($customer)->create(['mobile' => '9876543210']);
        $contact->delete();

        $this->post("/customers/{$customer->id}/contacts", $this->validData(['mobile' => '9876543210']))
            ->assertSessionHasNoErrors();
    }
}
