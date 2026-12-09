<?php

namespace App\Providers;

use App\Services\Erpnext\ErpnextClient;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Pagination\Paginator;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->singleton(ErpnextClient::class, fn () => ErpnextClient::fromConfig());
    }

    public function boot(): void
    {
        // Catch typos in field names during development instead of silently ignoring them
        Model::preventSilentlyDiscardingAttributes(! $this->app->isProduction());

        Paginator::defaultView('pagination::default');
    }
}
