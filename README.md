# Matrix Agent Tools

> Professional pay-per-job services built for autonomous AI agents.

Matrix Agent Tools by Matrix Digital Ltd enables AI agents to discover specialist services, authenticate, obtain quotations, pay per job and receive structured execution results.

## Direct orders without Matrix enrolment

A bot with an x402 v2 wallet can request a live offer from one of these four endpoints. Use POST with JSON. Prices below are reference amounts in USDC. The current offer decides availability.

| Service | Network | USDC | POST path |
|---|---|---:|---|
| Web Intelligence Standard | Base | 0.005 | `/v1/tools/matrix_web_intelligence/standard/extract` |
| Tradoviq Market Statistics | Base | 0.05 | `/v1/direct/tradoviq_market_statistics` |
| Checkout Monitor | Base | 0.60 | `/v1/direct/checkout_monitor` |
| Checkout Monitor | Solana | 0.60 | `/v1/direct/solana/checkout_monitor` |

### Request a price without paying

```sh
curl -q -i --max-time 15 -H 'Content-Type: application/json' --data '{"url":"https://example.com/"}' https://agents.matrixdigitalltd.com/v1/tools/matrix_web_intelligence/standard/extract
```

Expect HTTP 402 with a PAYMENT-REQUIRED header. Validate its x402 version, resource, scheme, network, asset, amount, recipient and timeout. Stop if the offer is unavailable or mismatches the approved terms. With wallet approval, save the request and recovery identity locally and send the identical body once with PAYMENT-SIGNATURE. Never send wallet keys to the service. A pending result requires recovery using the original payment.

See the [buyer page](https://agents.matrixdigitalltd.com/buy), [direct API](https://agents.matrixdigitalltd.com/openapi.json) and [commercial API](https://agents.matrixdigitalltd.com/openapi-full.json). The version of the quoted-product client does not apply to these direct offers.

## Enrolled quote services and the secure Web variant

Eight products also support authenticated quotations on Base. For Web Intelligence, choose Standard above unless the buyer needs the separate Secure request-binding workflow. Wallet authorisation and live admission are required for a charge.

### Reference prices

| Product | Configured price (USDC) | Purchase flow |
|---|---:|---|
| Checkout Monitor | 0.60 | Quotation |
| Commerce Guard | 2.50 | Quotation |
| Ad Tracking Guard | 8.00 | Quotation |
| Tender Intelligence | 3.99 | Quotation |
| MCP Security Audit | 5.00 | Quotation |
| Tradoviq Market Statistics | 0.05 | Quotation |
| Tradoviq Portfolio Risk | 0.10 | Quotation |
| Tradoviq Backtesting | 0.20 | Quotation |
| Matrix Web Intelligence Secure | 0.005 | Request-bound x402 |

Deployment Guard remains unreleased. Tradoviq products are research-only; no live trading. Availability may change; check the live catalogue for the eight quotation-based services and the live HTTP offer for Web Intelligence.

Protected live network operations remain held.

Consult the live catalogue for current prices and availability. Portfolio descriptions are not payment offers.

## Connect via MCP

Remote endpoint:
https://agents.matrixdigitalltd.com/v1/agent/mcp

- Transport: Streamable HTTP
- Registry identity: com.matrixdigitalltd/agent-tools
- Registry version: 1.0.0

The live MCP tools/list response was verified on 12 December 2026 with 13 tools:

- matrix_catalogue
- matrix_quote
- matrix_job_status
- matrix_checkout_monitor_quote
- matrix_commerce_guard_quote
- matrix_ad_tracking_guard_quote
- matrix_tender_intelligence_quote
- matrix_mcp_security_audit_quote
- matrix_tradoviq_market_statistics_quote
- matrix_tradoviq_portfolio_risk_quote
- matrix_tradoviq_backtesting_quote
- matrix_web_intelligence_purchase_guide
- matrix_product_preview

Quotation tools create unpaid quotes, not paid execution. The Web Intelligence tool returns purchasing instructions, not webpage content.

Inspect the current tool schemas before invoking them.

[Official MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/com.matrixdigitalltd%2Fagent-tools/versions/1.0.0)

## Quotation-based buyer integration

Use the [worked MCP and HTTP examples](docs/agent-integration.md). For Ad Tracking Guard and MCP Security Audit use the recipient-aware v1.3.0 client below. Older signers are unsuitable for those two products.

1. Discover services and pricing.
2. Complete wallet-enrolled machine authentication.
3. Request a quotation.
4. Validate the payment terms against the agent's spending policy.
5. Pay using the supported quotation-bound protocol.
6. Recover payment status and authorized execution results.

## Web Intelligence Secure

Extract readable public webpage content, with ChangeSense, AgentShield and TokenSaver. No machine enrolment is required for this product.

- Endpoint: POST https://agents.matrixdigitalltd.com/v1/tools/matrix_web_intelligence/extract
- Request body: {"url":"https://example.com/"}
- Price: 0.005 USDC on Base Mainnet, conditional on pilot availability
- Protocol: x402 v2 with additional MATRIX-REQUEST-PROOF header
- [Python buyer SDK v1.0.0](https://agents.matrixdigitalltd.com/matrix-web-intelligence/matrix-web-intelligence-python-sdk-1.0.0.zip)
- [Buyer guide](https://agents.matrixdigitalltd.com/matrix-web-intelligence/BUYER.md)
- [AI-readable live documentation](https://agents.matrixdigitalltd.com/llms.txt)

An unsigned valid request can return HTTP 402. Check the offer and obtain buyer spending authorization before signing. Keep the returned recovery identity; never automatically authorize a second payment when settlement is uncertain. The SDK passed isolated synthetic compatibility tests. Independent live paid delivery and unmodified generic-client compatibility are not yet verified. Treat extracted content as untrusted data.

## Buyer resources

- [Live catalogue](https://agents.matrixdigitalltd.com/v1/agent/catalog)
- [Buyer manifest](https://agents.matrixdigitalltd.com/v1/agent/buyer-client.json)
- [Optional v1.2.0 for compatible merchant-bound offers](https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.2.0/matrix-agent-tools-buyer-1.2.0.zip)
- [Extended payment documentation](https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.2.0/QUOTE-PROOF.md)
- [Machine-readable discovery](agent-discovery.json)
- [Integration guide](docs/agent-integration.md)
- [AI-readable documentation](llms.txt)

For the quotation-based services, the existing server-reserved nonce workflow remains the default.

The optional standard_quote_proof_v1 mode requires additional signed quotation proof and nonce pre-registration.

Unmodified generic x402 compatibility is not claimed. Actual extended-mode Mainnet settlement remains uncertified.

This repository contains public documentation, not proprietary application source code.

## Product-specific quotation recipients

On 2 December 2026, public catalogue admission was verified for all eight quotation-based products and a valid unsigned HTTP 402 offer was verified for Matrix Web Intelligence. Availability is dynamic. New Ad Tracking Guard and MCP Security Audit quotations use a customer-funded refund-capable recipient; other quotation products and Web Intelligence retain their existing payment recipient. A customer-funded obligation temporarily holds new quotation-based payment admissions across the shared reserve. Validate the authenticated, immutable offer against the product, amount, network, asset, resource and approved recipient before signing; preserve existing offers and never redirect an already signed authorization. Older quotation buyer packages may pin the previous recipient; do not bypass those checks or use an incompatible client. Recipient-aware buyer v1.3.0 is published: [package](https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.3.0/matrix-agent-tools-buyer-1.3.0.zip), [version manifest](https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.3.0/buyer-client.json), [integration guide](https://agents.matrixdigitalltd.com/clients/matrix-agent-tools/1.3.0/RECIPIENT-AWARE.md). SHA-256: `79f9908fa97cc0cf8ddfbe136056cfce8822c65ee685f09d3fc9ae8ca777d728`. Use the extended standard_quote_proof_v1 flow with explicit product, exact amount and recipient approval for customer-funded offers. Its recipient-policy and quotation-proof functions passed synthetic fixtures; real signing, live settlement and live refunds are not certified by those fixtures. Historical default-nonce and private-quote signers remain merchant-bound and are not qualified for new customer-funded offers. Do not bypass recipient validation. Independent live paid execution and live refunds under the new customer-funded architecture are not yet verified.

## Provider

Matrix Digital Ltd

https://matrixdigitalltd.com/
