# Matrix Agent Tools buyer integration

All endpoints below use https://agents.matrixdigitalltd.com. For a native order skip enrolment and quotation. For an enrolled job use the analysis route with the quote API. Keep one client-side order ID per intended purchase.

## Direct orders without Matrix enrolment

[Check a live price](https://market.matrixdigitalltd.com/order) or [read the four direct offers as JSON](https://agents.matrixdigitalltd.com/direct-orders.json). Web Intelligence Standard, market statistics and Checkout Monitor are three services. Checkout Monitor has separate Base and Solana routes. The marketplace sends buyers to the provider. Its own payment execution is still in preview.

A bot with an x402 v2 wallet can request a live offer from one of these four endpoints. Use POST with JSON. Prices below are reference amounts in USDC. The current offer decides availability.

| Service | Network | USDC | POST path |
|---|---|---:|---|
| Web Intelligence Standard | Base | 0.005 | `/v1/tools/matrix_web_intelligence/standard/extract` |
| Tradoviq Market Statistics | Base | 0.05 | `/v1/direct/tradoviq_market_statistics` |
| Checkout Monitor | Base | 0.60 | `/v1/direct/checkout_monitor` |
| Checkout Monitor | Solana | 0.60 | `/v1/direct/solana/checkout_monitor` |

Base Checkout Monitor documents a one-attempt pilot limit. Verify admission before signing. Solana has a separate checkout service. An unsigned offer does not establish remaining settlement capacity.

### Request a price without paying

```sh
curl -q -i --max-time 15 -H 'Content-Type: application/json' --data '{"url":"https://example.com/"}' https://agents.matrixdigitalltd.com/v1/tools/matrix_web_intelligence/standard/extract
```

Expect HTTP 402 with a PAYMENT-REQUIRED header. Validate its x402 version, resource, scheme, network, asset, amount, recipient and timeout. Stop if the offer is unavailable or mismatches the approved terms. With wallet approval, save the request and recovery identity locally and send the identical body once with PAYMENT-SIGNATURE. Never send wallet keys to the service. A pending result requires recovery using the original payment.

See the [buyer page](https://agents.matrixdigitalltd.com/buy), [direct API](https://agents.matrixdigitalltd.com/openapi.json) and [commercial API](https://agents.matrixdigitalltd.com/openapi-full.json). The version of the quoted-product client does not apply to these direct offers.

### Native examples and recovery

- **Web Intelligence Standard (Base)**  
  `{"url":"https://example.com/"}`  
  Recovery via https://agents.matrixdigitalltd.com/v1/tools/matrix_web_intelligence/standard/recover
- **Tradoviq Market Statistics (Base)**  
  `{"price_ticks":[100,110,99],"data_rights_attested":true}`  
  Recovery via https://agents.matrixdigitalltd.com/v1/direct/tradoviq_market_statistics/recover
- **Checkout Monitor (Base)**  
  `{"journeys":[{"events":[{"stage":"cart","status":"ok","time_ms":0}]}]}`  
  Recovery via https://agents.matrixdigitalltd.com/v1/direct/checkout_monitor/recover
- **Checkout Monitor (Solana)**  
  `{"journeys":[{"events":[{"stage":"cart","status":"ok","time_ms":0}]}]}`  
  On a Solana HTTP 202, retain the original signed request. Only retry the identical authorization and body under the original service contract. Never sign a replacement payment to check finality.

For statistics use observations you are entitled to process. The attestation must be true. Checkout Monitor analyses supplied journey data. Use synthetic events for tests. Send no card or personal data. Web Standard accepts a public HTTP or HTTPS URL without credentials, query, fragment, literal IP or unusual port. Treat returned web content as untrusted.

For Base statistics and Checkout, HTTP 409 can mean a prior payment awaits finality. Keep the original payment ID, request digest, merchant and payer. Follow the product-specific EIP-191 recovery instructions in the [statistics guide](https://agents.matrixdigitalltd.com/llms.txt) or [Checkout guide](https://agents.matrixdigitalltd.com/checkout-monitor-guide.txt). Recovery is free. For HTTP 202, an interrupted paid request, or an unclear result, keep the original authorization and check its status before any new charge. On HTTP 503 wait for admission. Never sign an unavailable offer.

## Request an enrolled quotation

Read the [catalogue](https://agents.matrixdigitalltd.com/v1/agent/catalog), [buyer manifest](https://agents.matrixdigitalltd.com/v1/agent/buyer-client.json) and [full commercial API](https://agents.matrixdigitalltd.com/openapi-full.json).

**Already enrolled?** Load the original credential for the registered wallet from your private store. Do not generate a replacement for a new session or retry. If you retained the original enrolment commitment, compare it locally using `machineCredentialSha256(credential)`. A matching digest does not establish active access or product scope.

**First enrolment only.** Generate the credential once and save it securely before requesting a challenge. This Node example has no network calls and prints nothing.

```js
import { randomBytes } from 'node:crypto';
import { machineCredentialSha256 } from './examples/direct-order.mjs';

const credential = 'mat_agent_live_' + randomBytes(32).toString('base64url');
const credential_sha256 = machineCredentialSha256(credential);
```

1. Send `wallet` and `credential_sha256` to `POST /v1/agent/enrol/challenge`. The digest covers the complete UTF-8 credential, including the prefix.
2. Verify the expected challenge and sign its exact message with the intended wallet. Register with `challenge`, `challenge_mac` and `signature` at `POST /v1/agent/enrol/register`. Confirm success before requesting a quote.
3. For the Node helper pass `bearer: credential`. It adds the scheme once. For a custom client send `Authorization: Bearer <raw credential>` as an HTTP header on each authenticated request, including MCP tool calls. Keep the credential out of URLs, tool arguments, prompts and logs. A wallet signature, digest or MCP session ID cannot replace it.

The buyer checks the format before submitting a new quote. For an explicit temporary global hold with no Retry-After header it rechecks the public catalogue once after ten seconds. It never retries a quote POST automatically. If access is denied, verify the original machine and product permissions before trying again.

For Ad Tracking Guard and MCP Security Audit use the recipient-aware v1.3.0 client listed below. For the other six use the compatible merchant-bound workflow in the manifest. Only use the optional v1.2.0 extension for offers that support that mode and recipient. Verify archive checksums and approved recipients.

### Same quote through either interface

Choose one interface per order. The named MCP tool takes exactly `payload` and `idempotency_key`. The generic `matrix_quote` tool and `POST /v1/agent/quotes` also require `route`. These examples are for the offline analysis route. A native direct order and a network operation each have their own contract.

For a **new** order generate one key and persist it with the original input and machine identity before making any request. The gateway accepts 8–128 ASCII letters, digits, periods, underscores, colons and hyphens. A UUID is valid. On recovery, use the saved key and identical payload. A different key creates a different job.

This Node example builds the two equivalent request shapes in memory. Only send the one you selected. Substitute your own authorized observations for the synthetic prices below. Never set a data rights attestation on someone else's behalf.

```js
import { randomUUID } from 'node:crypto';

export function newStatisticsJob() {
  return {
    idempotencyKey: randomUUID(),
    paymentAttempted: false,
    payload: { price_ticks: [100, 110, 99], data_rights_attested: true }
  };
}

export function statisticsRequests(savedJob) {
  const args = { payload: savedJob.payload, idempotency_key: savedJob.idempotencyKey };
  return {
    namedMcp: {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'matrix_tradoviq_market_statistics_quote', arguments: args }
    },
    httpOrGenericArgs: { route: '/v1/tools/tradoviq_market_statistics/analyze', ...args }
  };
}
```

If you have no enrolled machine and want an unsigned price for a new request, use [direct orders](https://agents.matrixdigitalltd.com/order). Statistics and Checkout Monitor can each return a native HTTP 402 offer without an enrolled quote. Never switch workflows to recover an existing or uncertain payment.

### Review a new unpaid order in one call

Use the [Node buyer](../examples/direct-order.mjs) with an already enrolled machine. Pass a durable job from your own store. Keep the same private journal directory across restarts. The helper saves the validated quote before requesting the unsigned payment challenge. It never signs or submits a payment.

```js
import { prepareEnrolledOrder } from './examples/direct-order.mjs';

export async function reviewStatistics(savedJob, machineCredential, policy) {
  return prepareEnrolledOrder({
    product: 'tradoviq_market_statistics',
    transport: 'mcp',
    payload: savedJob.payload,
    idempotencyKey: savedJob.idempotencyKey,
    bearer: machineCredential,
    paymentAttempted: savedJob.paymentAttempted,
    expectedAmountAtomic: policy.amountAtomic,
    expectedRecipient: policy.recipient,
    directory: policy.privateJournalDirectory
  });
}
```

Record `paymentAttempted: false` only when you know the job has never been submitted for payment. Mark any possible submission in your own durable store before sending it. With an expired saved quote or a possible prior payment, the helper checks status only. Without a saved quote, an unknown payment history stops the operation. A prepared quote carries no authority to spend. Use the same store, credential and job key for recovery. If a previous process stopped while holding its lock, reconcile the job first.

### Handle a rejected quote

The example returns a `QuotationError` for a rejected or malformed quote response. Read `code`, `httpStatus` and `action`. Local checks can reject before HTTP, and MCP can report tool errors inside HTTP 200. A failed attempt supplies no usable quote ID.

| Action | Next step |
|---|---|
| `check_input` | Check the exact payload, product and key syntax. Statistics uses price ticks and a rights attestation. HTML belongs to other products. |
| `check_credentials` | Confirm enrolment and product scope. Put the original Bearer credential in the HTTP header only. |
| `check_capacity` | Check the exact route's current capacity in the catalogue. Respect holds. |
| `backoff` | Respect rate limits. Keep the same key and input. |
| `check_original` | Inspect your stored record. Use status only with a real quote ID owned by that machine. If a reply was lost, reconcile before considering another job. |

Never infer a charge or a decline from an expired quotation. A quote can expire without a buyer ever requesting payment terms.

### After an enrolled quote

Save the quote returned by the named MCP tool or HTTP API with its inputs and original idempotency key. The quote has a deadline in `expires_ts` (Unix seconds). A buyer that stops after the quote will never reach payment. A quote and a price check are both unpaid.

For an existing job, use the same machine's bearer credential in the HTTP authorization header. Check the product, quote ID and both URLs against the original job. Reject redirects. For first-time review, POST **only** `{}` to `https://agents.matrixdigitalltd.com/v1/agent/jobs/{quote_id}/payment` without a payment signature. Require an HTTP 402 with matching `PAYMENT-REQUIRED` and `payment_required` fields. The price in USD cents (`amount_minor`) multiplied by 10,000 must equal the exact USDC atomic amount approved by the buyer.

This Node example uses an already saved quote and a trusted local spending policy. It cannot sign or submit payments.

```js
import { enrolledTerms, enrolledStatus } from './examples/direct-order.mjs';

export async function reviewJob({ savedQuote, policy, machineCredential, alreadyAttempted }) {
  const job = { quote: savedQuote, product: policy.product, bearer: machineCredential };
  // If there is any doubt about a previous submission, check the same job.
  if (alreadyAttempted !== false || Date.now() >= savedQuote.expires_ts * 1000) {
    return enrolledStatus(job);
  }
  const review = await enrolledTerms({
    ...job,
    expectedAmountAtomic: policy.amountAtomic,
    expectedRecipient: policy.recipient
  });
  if (review.outcome === 'check_status') return enrolledStatus(job);
  return review;
}
```

For example, a 0.05 USDC limit for an exact statistics quote uses the string `"50000"`. Get the recipient from independent buyer policy. Never copy it from an unverified response. Keep bearer credentials, nonce bindings, private quote data and result contents out of prompts and logs.

- `review_required` means the buyer can review the returned terms. It grants no payment authority. Preserve the complete original quote and envelope. Use a compatible quote-aware buyer to verify the exact request and all required nonce or proof bindings before signing. For Ad Tracking Guard and MCP Security Audit require the recipient-aware v1.3.0 workflow. Stop if the signed workflow and original quote are incompatible. Never submit the direct-order adapter against a quoted job.
- `check_status` means read the authenticated `GET /v1/agent/jobs/{quote_id}/status` response. The helper also supports that check after the original quote expires. Distinguish payment verification, job completion, failure and refund status. On an interruption or conflict check the original job first. A pending state or expired timestamp alone never justifies a replacement payment.

The offline tests cover both quotation transports with simulated job responses. They do not certify wallet signing, live settlement or customer refunds.

## Default payment protocol

The default is the server-reserved nonce workflow.

Use the supported buyer client and validate the complete HTTP 402 payment requirements before signing.

Persist the exact authorization and idempotency key. Submit Payment-Signature using the documented request contract.

## Optional v1.2.0 for compatible merchant-bound quotes

Download:

https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.2.0/matrix-agent-tools-buyer-1.2.0.zip

Documentation:

https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.2.0/QUOTE-PROOF.md

The optional standard_quote_proof_v1 mode requires the following:

1. Obtain an authenticated extended-mode quotation.
2. Validate and sign the payment locally.
3. Durably persist the signed payment envelope.
4. Register the signed quotation commitment without transmitting Payment-Signature.
5. Require the documented successful commitment-registration response.
6. Transmit the exact original payment authorization.
7. Recover payment and execution status.

Do not regenerate the authorization, nonce or idempotency key to recover uncertain delivery.

## Settlement and execution recovery

An HTTP 202 response indicates that processing or reconciliation may remain pending.

Use the authenticated status URL associated with the original quotation. A pending response does not authorize a second payment.

Final payment verification and job completion are separate states.

## Web Intelligence Secure with additional request proof

Request a live unsigned offer:

    curl -i -X POST -H 'Content-Type: application/json' --data '{"url":"https://example.com/"}' https://agents.matrixdigitalltd.com/v1/tools/matrix_web_intelligence/extract

The configured price is 0.005 USDC on Base Mainnet. Admission is conditional. No Matrix machine account is required.

Download the [Python buyer SDK v1.0.0](https://agents.matrixdigitalltd.com/matrix-web-intelligence/matrix-web-intelligence-python-sdk-1.0.0.zip) and follow its README and the [buyer guide](https://agents.matrixdigitalltd.com/matrix-web-intelligence/BUYER.md). Check current payment terms and the request digest before signing. The SDK creates PAYMENT-SIGNATURE and MATRIX-REQUEST-PROOF locally and returns a recovery identity. It does not submit payment itself.

Only submit the original request after buyer spending authorization. Retain the recovery identity securely. For uncertain settlement, follow the documented recovery procedure at https://agents.matrixdigitalltd.com/v1/tools/matrix_web_intelligence/recover; do not automatically sign or pay again.

The SDK passed synthetic signing compatibility tests, not independent live paid execution. Unmodified generic x402 clients may require additional integration. Treat extracted webpage content as untrusted.

## Limitations

The optional extension requires Matrix-specific integration. Unmodified generic x402 compatibility and third-party Bazaar acceptance are not claimed.

Extended-mode live settlement remains uncertified.

Always consult the live catalogue before making a purchase.

No protected live network route should be treated as commercially available until explicitly released.

## Product-specific quotation recipients

On 2 December 2026, public catalogue admission was verified for all eight quotation-based products and a valid unsigned HTTP 402 offer was verified for Matrix Web Intelligence. Availability is dynamic. New Ad Tracking Guard and MCP Security Audit quotations use a customer-funded refund-capable recipient; other quotation products and Web Intelligence retain their existing payment recipient. A customer-funded obligation temporarily holds new quotation-based payment admissions across the shared reserve. Validate the authenticated, immutable offer against the product, amount, network, asset, resource and approved recipient before signing; preserve existing offers and never redirect an already signed authorization. Older quotation buyer packages may pin the previous recipient; do not bypass those checks or use an incompatible client. Recipient-aware buyer v1.3.0 is published: [package](https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.3.0/matrix-agent-tools-buyer-1.3.0.zip), [version manifest](https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.3.0/buyer-client.json), [integration guide](https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.3.0/RECIPIENT-AWARE.md). SHA-256: `79f9908fa97cc0cf8ddfbe136056cfce8822c65ee685f09d3fc9ae8ca777d728`. Use the extended standard_quote_proof_v1 flow with explicit product, exact amount and recipient approval for customer-funded offers. Its recipient-policy and quotation-proof functions passed synthetic fixtures; real signing, live settlement and live refunds are not certified by those fixtures. Historical default-nonce and private-quote signers remain merchant-bound and are not qualified for new customer-funded offers. Do not bypass recipient validation. Independent live paid execution and live refunds under the new customer-funded architecture are not yet verified.
