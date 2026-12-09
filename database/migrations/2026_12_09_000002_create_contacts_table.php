<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Module 1.2 Contact, a child of Customer.
 *
 * A contact either comes from ERPNext (erpnext_id set, read-only here) or is
 * added in HelpDesk Pro (erpnext_id empty, editable here).
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('contacts', function (Blueprint $table) {
            $table->id();
            $table->string('contact_name');
            $table->foreignId('customer_id')->constrained('customers')->restrictOnDelete();

            // Link to Site (module 1.3). The foreign key is added by the Site
            // module's migration, once the sites table exists.
            $table->unsignedBigInteger('site_id')->nullable()->index();

            $table->string('designation')->nullable();
            $table->string('mobile', 20)->nullable();
            $table->string('whatsapp', 20)->nullable();
            $table->string('email')->nullable();
            $table->boolean('is_primary')->default(false);
            $table->string('erpnext_id')->nullable();
            $table->timestamp('last_synced_at')->nullable();

            // Audit columns (common to every table)
            $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->foreignId('updated_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamps();
            $table->softDeletes();

            // One ERPNext contact can be linked to several customers there,
            // so the same erpnext_id may appear once per customer here.
            $table->unique(['erpnext_id', 'customer_id']);
            $table->index('mobile');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('contacts');
    }
};
