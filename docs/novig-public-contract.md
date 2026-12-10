# Novig public market data — verification gate (#174)

This is a test-only first PR, not a finished provider adapter. No production endpoints, credentials, trading actions, or existing scanner behavior change. Do not close #174 after merging this phase.

## Evidence and uncertainty

Official catalog documentation: https://docs.novig.com/api/catalog (signed catalog example and quote semantics). Official hosts: https://docs.novig.com/api/environments. Public variant described in schema explorer: https://skmtc.dev/novig/apis/novig-api/docs/v3/public/catalog/markets/get (no key declared, cached response). Direct live JSON could not be retrieved by the authoring environment. Therefore unauthenticated production access and actual prices remain unverified.

The probe expects the documented page and identity fields, decimal last prices and best bids; it does not infer asks, calculate probabilities, or match events. Its fixtures are synthetic, not captured live responses. Missing quotes are not zero. A nonempty page with valid quotes is required for the live check. Empty pages, authentication errors, rate limits, schema drift, geo restrictions, or network failures are blocking outcomes, not a pass. No retries, credentials, proxy bypass, or paper fallback. The output records counts, environment, endpoint, status and retrieval timestamp only, not raw market data.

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
