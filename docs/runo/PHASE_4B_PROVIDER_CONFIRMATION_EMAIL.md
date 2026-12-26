# Runo Provider Confirmation Request (Draft Only — Not Sent)

**Subject:** API Contract & Quota Confirmation for Read-Only Runo Integration (`v1.10.0`)

Hello Runo Support / API Team,

We are preparing a read-only integration with the Runo API (`https://api.runo.in/v1`, modeled against your public OpenAPI v1.10.0 specification at `https://docs.runo.in/openapi.yaml`) for two endpoints:

- `GET /call/logs` (with `date`, `pageNo`, `processName`, `isLatestOnly=false`)
- `GET /user`

Before enabling any live connectivity or making production requests, please confirm the following nine items in writing:

1. **API access & credentials:** Please confirm the recommended process for provisioning a dedicated read-only API credential for our integration (and whether it can be scoped exclusively to `GET /call/logs` and `GET /user`).
2. **Authentication & authorization contract:** Please confirm the exact HTTP authentication header name and format required on both endpoints, plus your key rotation/revocation process.
3. **API quotas & rate limits:** Please confirm our company account's daily request limit, quota reset timezone/window, per-second or 10-second burst limits, and whether HTTP `429` responses include a `Retry-After` header.
4. **Stable call identity & deduplication:** Can you confirm that `callId` is permanently unique and immutable across retries, status updates, and historical re-fetches? If `callId` can be omitted or reused in any case, please describe the authoritative unique key.
5. **Pagination & incremental sync:** Please confirm the maximum page size for `GET /call/logs` (we currently enforce `<= 100`), whether record ordering is deterministic when new calls arrive during pagination, and the exact effect of `isLatestOnly=false`.
6. **Timestamp & timezone semantics:** We enforce Unix **seconds** (not milliseconds) for `startTime` and `createdAt`. Please confirm this contract, and confirm which timezone defines the `date=YYYY-MM-DD` query boundary.
7. **Historical data availability:** What is the earliest retrievable historical `date` and retention window under our current plan, and what response is returned when querying outside that window (e.g., HTTP `402` vs. an empty page)?
8. **Error & retry behavior:** Please confirm expected HTTP codes for auth failure (`401`/`403`), plan/window limits (`402`), and throttling (`429`), as well as recommended retry backoff on `5xx` and whether failed/retried calls count against our daily quota.
9. **Payload fields & controlled verification:** Please confirm which fields may be null or omitted (`callId`, `customerId`, `status`, `tag`), any max string lengths or unexpected additional fields, and whether a controlled low-volume read-only verification (fetching `GET /user` and a single historical page of `GET /call/logs`) is approved on our account.

Thank you for your help. Once confirmed, we will review the contract internally before enabling any live requests.

Best regards,
[Your Name / Role]
[Company Name]
