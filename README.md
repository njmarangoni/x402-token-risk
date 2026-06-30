# x402 Token Risk API

A **pay-per-call token safety oracle** for AI trading agents, monetized with the
[x402 payment protocol](https://docs.x402.org). An agent about to swap into a token
asks this endpoint *"is this safe?"* and gets back a single **risk score + decision
(allow / warn / block) + reasons** — settled in USDC, no API key, no account.

## Where the edge actually is (read this first)

The honest truth about most x402 services: they resell **commodity data** (price,
gas, balances) that any agent gets free from a public RPC. There's no reason to pay
for that, and it doesn't earn. We deliberately don't sell it.

This service has a real, defensible edge, and it is **not** "we have the data":

- The raw security signals are **free** (GoPlus, keyless) — but they're scattered
  across ~25 nullable, string-typed flags. An agent doesn't want flags; it wants a
  **decision it can gate a swap on**.
- We encode the weighting/triage logic and return **one number + one verdict**.
  That computation is the product. When an agent asks *"can I get this free?"*, the
  answer is: the inputs yes, the decision no.
- It's **x402-native**: pay per call with a wallet. No GoPlus account, no key
  management, no subscription. That access model is itself the StableEnrich-style
  edge — the top earner on x402 is literally "paid access without the signup."

The buyer is the **highest-intent agent on x402**: one with real money on the line,
deciding whether to swap. It will happily pay $0.05 to avoid losing its position to
a honeypot. That's why risk endpoints sit at the higher end of the price band.

## Endpoints

| Method & path             | Price  | What it does                                                    |
| ------------------------- | ------ | -------------------------------------------------------------- |
| `GET /`                   | free   | Service info + endpoint catalog (what crawlers index)          |
| `GET /health`             | free   | Liveness                                                       |
| `GET /v1/token-risk`      | $0.05  | Safety verdict for one token: `?address=0x..&chain=base`       |
| `GET /v1/token-risk/batch`| $0.20  | Score up to 10 tokens: `?addresses=0x..,0x..&chain=base`       |

Supported chains: `base` (default), `ethereum`.

### Example response (`/v1/token-risk`)

```json
{
  "address": "0x6f0083E2Fb1224545836C097B4F736Ec0Bd68C08",
  "chain": "base",
  "token": { "name": "HITMAN", "symbol": "HITMAN", "holderCount": 3 },
  "riskScore": 100,
  "decision": "block",
  "confidence": "high",
  "flags": [
    { "code": "honeypot", "severity": "critical", "message": "Contract is a confirmed honeypot — sells are blocked." },
    { "code": "honeypot_same_creator", "severity": "high", "message": "Creator has previously deployed honeypot tokens." },
    { "code": "mintable", "severity": "high", "message": "Supply is mintable — owner can dilute holders at will." }
  ],
  "positives": [],
  "asOf": "2026-06-30T22:00:00.000Z"
}
```

An agent integrates this as: `if (decision !== "allow") abort_swap();`

### How the score works

- Each check carries a **weight**; the score is the capped sum of fired checks (0–100).
- Any **critical** flag (honeypot, can't-sell, self-destruct) forces `block`.
- `confidence` reflects how many checks had real data behind them. **An absent
  signal never improves the score** — we'd rather `warn` on a clean-but-unknown
  token than greenlight a scam because a field was missing.
- Tunable in [`src/providers/scoring.ts`](src/providers/scoring.ts) — one catalog of
  checks with weights and messages.

## Quick start (testnet — no real money)

```bash
npm install
cp .env.example .env      # then set PAY_TO_ADDRESS to a wallet you control
npm run dev
```

Verify (free routes):

```bash
curl http://localhost:4021/
curl http://localhost:4021/health
```

Hit a paid route **without** paying — expect HTTP `402` with payment requirements
in the `PAYMENT-REQUIRED` header (this is the protocol working):

```bash
curl -i "http://localhost:4021/v1/token-risk?address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&chain=base"
```

To actually pay, point an x402-enabled agent/client at the URL with a funded Base
Sepolia wallet. Test USDC: [Circle faucet](https://faucet.circle.com/).

## Going to mainnet (real USDC)

Flip two env vars — **no code changes**:

```env
X402_MODE=mainnet
# For production settlement, point at Coinbase's hosted facilitator (see CDP docs):
# FACILITATOR_URL=https://api.cdp.coinbase.com/platform/v2/x402/...
```

`X402_MODE=mainnet` switches to Base mainnet (`eip155:8453`); keep `PAY_TO_ADDRESS`
as your real receiving wallet.

## Watch a real payment move (testnet)

A paying test client lets you *see* USDC actually move before you ever touch
mainnet. It generates a throwaway Base Sepolia wallet, pays your running server,
and prints the verdict plus the buyer's balance delta.

```bash
# 1. Run the server on testnet in one terminal:
X402_MODE=testnet npm run dev

# 2. Generate a throwaway buyer wallet (first run prints an address and exits):
npm run pay:test

# 3. Fund that address with test funds (links printed by the command):
#    - test USDC: https://faucet.circle.com/  (select Base Sepolia)
#    - test ETH (gas): https://www.alchemy.com/faucets/base-sepolia

# 4. Run again to perform a real paid call:
npm run pay:test
```

It prints the buyer's USDC balance before/after, so you can confirm the payment
left the buyer and (checking a Base Sepolia explorer) landed in your
`PAY_TO_ADDRESS`. The throwaway key lives in `scripts/.testwallet` (gitignored,
testnet-only — never put a mainnet key there).

## Deploy (get a public HTTPS URL)

x402scan crawlers and paying agents need a public HTTPS endpoint. Two paths:

**Docker (any host):**

```bash
docker build -t x402-token-risk .
docker run -p 4021:4021 \
  -e PAY_TO_ADDRESS=0xYourAddr -e X402_MODE=testnet \
  x402-token-risk
```

**Render (free HTTPS URL, recommended):** push to GitHub, then in the Render
dashboard: New → Blueprint → pick the repo. [`render.yaml`](render.yaml) is
pre-configured (Docker, health check on `/health`). Set `PAY_TO_ADDRESS` and
`X402_MODE` as env vars in the UI (kept out of git). You get
`https://<name>.onrender.com` — that's the URL you submit to x402scan.

## Getting discovered (listing on x402scan)

1. **Deploy** to a public HTTPS host (Render, Railway, Fly.io, a VPS). It's a stock
   Express app: `npm run build && npm start`.
2. `GET /` returns the endpoint catalog (your crawler-readable manifest).
3. Submit your base URL to [x402scan](https://x402scan.com) and the x402 Bazaar.
   Crawlers index each paid route from its `402` challenge.
4. Discovery is the hard part, not the code — the few services that earn are the
   ones that are listed *and* have a reason to pay that survives "can I get it free?"

## If the x402 API has moved

**Every** x402 import is isolated in [`src/payment.ts`](src/payment.ts). If
`npm run dev` fails with a missing module/export, see that file's header comment and
adjust only there — the rest of the app calls our `buildPaymentMiddleware(routes)`
wrapper and is untouched. Built against `@x402/*` v2.17.0.

## Project layout

```
src/
  index.ts              Express app: free routes, payment gate, paid handlers
  routes.ts             Single source of truth: paid routes, prices, descriptions
  payment.ts            ⟵ the ONLY file that imports the x402 SDK
  providers/
    goplus.ts           Free, keyless GoPlus token-security fetch (+ caching)
    onchainChecks.ts    Independent public-RPC checks (code present? ERC-20?)
    scoring.ts          ⟵ THE PRODUCT: flags → weighted score → allow/warn/block
    tokenRisk.ts        Orchestrates GoPlus + on-chain, in parallel (single & batch)
  lib/
    cache.ts            In-memory TTL cache + request de-duplication
    http.ts             fetch helpers with timeouts and typed errors
scripts/
  pay-test.ts           Throwaway-wallet client to watch a real testnet payment
Dockerfile              Multi-stage build → slim non-root runtime
render.yaml             One-click Render blueprint (free public HTTPS URL)
```

### Two data sources, one verdict

The scorer combines two **independent** sources so a single source being down or
silent never produces a false `allow`:

- **GoPlus** (free, keyless) — heavy contract analysis: honeypot simulation, tax,
  mint/blacklist/proxy, LP locks, holder concentration.
- **Public RPC** (our own checks) — does the address even have contract code? Does
  it implement ERC-20? This alone catches "not a real token" with no GoPlus needed,
  and keeps confidence up when GoPlus has no record.

## Cost & margin

| Item                 | Cost                                          |
| -------------------- | --------------------------------------------- |
| Data source (GoPlus) | $0 (free, keyless)                            |
| x402 protocol fee    | $0                                            |
| Hosting              | ~$0–7/mo (free tiers cover early volume)      |
| **Revenue per call** | full price is margin                          |

At $0.05/call, 1,000 calls/day ≈ $50/day with effectively zero variable cost. The
realistic path to the original analysis's $50–200/day is **agent adoption +
discovery**, not more code — which is why listing and a genuine reason-to-pay matter
more than anything in `src/`.

## Honest limitations

- We rely on GoPlus for the heavy contract analysis. If GoPlus is down or has no
  record of a token, we return `warn` / low-confidence — never a false `allow`.
- This scores **contract-level** risk (honeypot, mint, tax, LP, ownership). It does
  not predict price, detect off-chain scams, or guarantee safety — it's a risk
  *signal* for an agent's decision, not financial advice.
