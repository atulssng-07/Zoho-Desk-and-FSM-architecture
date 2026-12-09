<?php

namespace Database\Factories;

use App\Models\Customer;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Customer>
 */
class CustomerFactory extends Factory
{
    protected $model = Customer::class;

    public function definition(): array
    {
        $name = fake()->unique()->company();

        return [
            'customer_name' => $name,
            'erpnext_id' => $name,
            'customer_group' => fake()->randomElement(['Government', 'Education', 'Hospitality', 'Healthcare']),
            'gstin' => null,
            'billing_address' => fake()->address(),
            'status' => Customer::STATUS_ACTIVE,
            'last_synced_at' => now(),
        ];
    }

    public function blocked(): static
    {
        return $this->state(['status' => Customer::STATUS_BLOCKED]);
    }
}
