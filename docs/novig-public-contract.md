# Novig public market data — verification gate (#174)

The original connectivity probe (#175) remains test-only. PR #216 enabled NBA full-game winner quotes in the shared web/MCP scanner after captured provider evidence. #174 stays open for other leagues, authenticated runtime acceptance and coverage.

## Evidence and uncertainty

Official catalog documentation: https://docs.novig.com/api/catalog (signed catalog example and quote semantics). Official hosts: https://docs.novig.com/api/environments. Public variant described in schema explorer: https://skmtc.dev/novig/apis/novig-api/docs/v3/public/catalog/markets/get (no key declared, cached response). The original authoring environment could not retrieve live JSON. Subsequent direct CI checks and Cloudflare preview #213 returned successful public NBA responses; this is not verification of other leagues.

The probe expects the documented page and identity fields, decimal last prices and best bids; it does not infer asks, calculate probabilities, or match events. Its fixtures are synthetic, not captured live responses. Missing quotes are not zero. A nonempty page with valid quotes is required for the live check. Empty pages, authentication errors, rate limits, schema drift, geo restrictions, or network failures are blocking outcomes, not a pass. No retries, credentials, proxy bypass, or paper fallback. The generic probe records counts, environment, endpoint, status and retrieval timestamp only. The targeted NFL probe additionally emits allowlisted public market/outcome/event fields for contract verification.

## Run

```sh
node --test apps/web/scripts/verify-novig-public.test.mjs
node apps/web/scripts/verify-novig-public.mjs production
# Optional separate diagnostic, never production evidence:
node apps/web/scripts/verify-novig-public.mjs paper
```

The dedicated GitHub Actions check runs fixture tests and the real production probe. Existing Build web CI remains unchanged. A green live probe only proves that one bounded read returned quoted markets at that time from that runner. It is not proof of Cloudflare access, complete coverage, freshness of every quote, or full integration.

## Remaining release gates

Before implementing or enabling the Novig provider: verify actual response shape and coverage from the intended Worker environment; retain a sanitized real fixture; verify event identity and market settlement semantics; implement shared adapter and bounded pagination/cache/error handling; test portal provider selection, Kalshi regression, API/MCP parity, authenticated runtime, and independent model separation. Green CI, R2 review and explicit owner approval remain required. No production deploy from this PR.


## NFL verification (next league)

Run `node apps/web/scripts/verify-novig-public.mjs production NFL` to capture a five-row NFL MONEY catalog page spanning the previous 24 hours and next seven days, then at most two canonical event reads. Only fixed production GETs, no credentials, no redirects or retries. The workflow records status, market/outcome IDs, names, sides, subject IDs, quote fields and event identity/status. `verifiedShape:false` means no eligible sample was verified (including an empty off-season response); it is not approval to enable the scanner. A successful shape proof still requires ESPN event/participant/start-time matching and a deployed smoke test on an eligible slate.

The [NFL winner contract filing](https://www.cftc.gov/filings/ptc/ptc07232611458.pdf) distinguishes full-game overtime from segment markets. A final tie settles each outcome at $0.50; a void uses fair value settlement. Do not relabel a tie as a void or reuse the NBA winner-settlement label. NFL stays HTTP 501 until the real observed shape, settlement and ESPN matching have been verified and corresponding adapter tests pass. This evidence script does not add a production route or enable NFL.
