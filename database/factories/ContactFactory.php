<?php

namespace Database\Factories;

use App\Models\Contact;
use App\Models\Customer;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Contact>
 */
class ContactFactory extends Factory
{
    protected $model = Contact::class;

    public function definition(): array
    {
        return [
            'customer_id' => Customer::factory(),
            'contact_name' => fake()->name(),
            'designation' => 'IT Head',
            'mobile' => '9'.fake()->unique()->numerify('#########'),
            'email' => fake()->unique()->safeEmail(),
            'is_primary' => false,
        ];
    }

    public function primary(): static
    {
        return $this->state(['is_primary' => true]);
    }

    public function fromErpnext(?string $erpnextId = null): static
    {
        return $this->state(['erpnext_id' => $erpnextId ?? 'CONT-'.fake()->unique()->numerify('#####')]);
    }
}
