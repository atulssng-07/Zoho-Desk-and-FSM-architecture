<?php

namespace App\Services\Erpnext;

use Generator;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\RequestException;
use Illuminate\Support\Facades\Http;
use RuntimeException;

/**
 * Thin wrapper around the ERPNext (Frappe) REST API.
 */
class ErpnextClient
{
    public function __construct(
        private readonly ?string $url,
        private readonly ?string $apiKey,
        private readonly ?string $apiSecret,
        private readonly int $timeout = 30,
        private readonly int $pageSize = 200,
    ) {}

    public static function fromConfig(): self
    {
        return new self(
            config('erpnext.url'),
            config('erpnext.api_key'),
            config('erpnext.api_secret'),
            max(5, (int) config('erpnext.timeout', 30)),
            max(1, (int) config('erpnext.page_size', 200)),
        );
    }

    public function isConfigured(): bool
    {
        return filled($this->url) && filled($this->apiKey) && filled($this->apiSecret);
    }

    /**
     * Every record of a DocType that matches the filters, page by page.
     *
     * @param  array<int, string>  $fields
     * @param  array<int, array<int, mixed>>  $filters  Frappe filter list, e.g. [['modified', '>=', '2026-12-01 10:00:00']]
     * @return Generator<int, array<string, mixed>>
     */
    public function list(string $doctype, array $fields, array $filters = [], string $orderBy = 'modified asc'): Generator
    {
        if (! $this->isConfigured()) {
            throw new RuntimeException('ERPNext is not configured. Set ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET in .env.');
        }

        $start = 0;

        while (true) {
            $response = $this->request()->get('/api/resource/'.rawurlencode($doctype), [
                'fields' => json_encode($fields),
                'filters' => json_encode($filters),
                'order_by' => $orderBy,
                'limit_start' => $start,
                'limit_page_length' => $this->pageSize,
            ])->throw();

            $rows = $response->json('data');

            if (! is_array($rows)) {
                throw new RuntimeException("Unexpected ERPNext response for {$doctype}: no data list.");
            }

            foreach ($rows as $row) {
                yield $row;
            }

            if (count($rows) < $this->pageSize) {
                return;
            }

            $start += $this->pageSize;
        }
    }

    private function request(): PendingRequest
    {
        return Http::baseUrl(rtrim((string) $this->url, '/'))
            ->withHeaders(['Authorization' => "token {$this->apiKey}:{$this->apiSecret}"])
            ->acceptJson()
            ->timeout($this->timeout)
            // Retry network failures and ERPNext 5xx errors, never 4xx
            // (a 401/403 means the API key or its permissions are wrong).
            ->retry(3, 2000, fn ($e) => $e instanceof ConnectionException
                || ($e instanceof RequestException && $e->response->serverError()));
    }
}
