<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Module 1.1 Customer.
 *
 * Master data owned by ERPNext. HelpDesk Pro only reads it, through the
 * erpnext:sync command. erpnext_id is the key every other module links to.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('customers', function (Blueprint $table) {
            $table->id();
            $table->string('customer_name');
            $table->string('erpnext_id')->unique();
            $table->string('customer_group')->nullable();
            $table->string('gstin', 15)->nullable();
            $table->text('billing_address')->nullable();
            $table->string('status', 20)->default('Active'); // Active | Blocked
            $table->timestamp('last_synced_at')->nullable();

            // Audit columns (common to every table)
            $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->foreignId('updated_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamps();
            $table->softDeletes();

            $table->index('customer_name');
            $table->index('status');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('customers');
    }
};
