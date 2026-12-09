<?php

namespace Tests;

use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Support\Facades\Http;

abstract class TestCase extends BaseTestCase
{
    /**
     * Safety net: tests wipe the database they run on (RefreshDatabase),
     * so refuse to start unless it is the in-memory SQLite test database.
     */
    public function createApplication()
    {
        $app = parent::createApplication();

        $default = $app['config']->get('database.default');
        $database = $app['config']->get("database.connections.{$default}.database");

        if ($default !== 'sqlite' || $database !== ':memory:') {
            throw new \RuntimeException("Tests must run on in-memory SQLite, not [{$default}: {$database}]. Check phpunit.xml.");
        }

        return $app;
    }

    protected function setUp(): void
    {
        parent::setUp();

        // Any HTTP call a test forgot to fake fails loudly instead of
        // reaching the real ERPNext.
        Http::preventStrayRequests();
    }
}
