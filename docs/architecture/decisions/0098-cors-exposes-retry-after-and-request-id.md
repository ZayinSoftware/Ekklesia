# 0098: A trusted Dashboard origin may read a response's Retry-After and X-Request-Id

- Status: Accepted (approved by the maintainer in the independent review of PR #265, Stage 2 task
  19b; implemented by #265, merged as `5ea0025` on 2026-11-26)
- Date: 2026-11-26
- Amends: [0045](0045-split-dashboard-and-api-origins.md), "CORS stays narrow": its "no exposed
  response headers beyond the safelisted ones"
- Related: [0080](0080-security-audit.md) §2 (`X-Request-Id`),
  [0097](0097-settings-accounts-and-access.md) §3 (the lookup's limit and its `Retry-After`)

## Context

ADR 0045 keeps credentialed CORS narrow: an exact reflected origin, credentials, the existing method
list, `Content-Type` as the only extra request header, and **no exposed response headers** beyond the
CORS-safelisted ones.

Task 19b's pages (ADR 0097) read two response headers:

- **`Retry-After`** on a rate-limited Account lookup (`429 ACCOUNT_LOOKUP_RATE_LIMITED`, ADR 0097 §3),
  so Find an Account can say how long to wait and stay disabled until then;
- **`X-Request-Id`** (ADR 0080 §2), shown in a failure's Details so a host operator can find the
  request in the logs and the security audit.

A Dashboard on the API's own origin reads both. A Dashboard on its own origin (ADR 0045's split
topology) could read neither, so the same installation behaved differently by topology: no countdown
and no request id. A live test proved it on a real `429`.

## Decision

1. **The API's CORS answer to a trusted origin exposes exactly `Retry-After` and `X-Request-Id`**
   (`Access-Control-Expose-Headers: Retry-After,X-Request-Id`), through the existing CORS middleware's
   `exposeHeaders` (`apps/api/src/app.ts`, `BROWSER_READABLE_RESPONSE_HEADERS`).
2. **Only those two, never a wildcard.** Neither carries anything the response's body would not: a
   wait in whole seconds, and the server's own request id.
3. **Only where the trusted-origin check allowed the response.** A response to an untrusted origin, to
   a request with no `Origin` (the same-origin Dashboard, a server), and every preflight carries no
   `Access-Control-Expose-Headers` at all: they are exactly what they were.
4. **Everything else in ADR 0045's CORS clause is unchanged:** the trusted-origin allow list,
   credentials, the method list, `Content-Type` as the only extra request header, no reflected request
   headers, and the CSRF and Fetch Metadata protections in front of every state-changing route.
5. **The module UI contract is unchanged.** Portable module UI code still sends only safelisted request
   headers plus `Content-Type`, and reads only CORS-safelisted response headers. These two are exposed
   for the host shell; a module must not depend on them.

## Consequences

- A split-origin Dashboard counts down a limited lookup and shows request ids exactly as a same-origin
  one does. A missing or malformed header still falls back gracefully: no time is invented, and no id
  is shown.
- Tests: `apps/api/tests/app.test.ts` ("browser-readable response headers": trusted, untrusted, no
  `Origin`, preflights, no wildcard), `apps/api/tests/api-http.integration.ts` (a real rate-limited
  lookup over split-origin HTTP), and the split deploy smoke's real browser, which reads both headers
  from the Dashboard's origin and sees Find's countdown and request id.
- Widening exposure further remains a later, explicit decision, as ADR 0045 says.
