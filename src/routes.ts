/**
 * Single source of truth for the paid endpoints: path, price, description.
 * Both the payment middleware and the public index page read from here.
 *
 * THE PRODUCT is /v1/token-risk — an agent-actionable safety verdict for an EVM
 * token, computed from free security data. We deliberately do NOT sell commodity
 * data (price/gas/balance) because agents get that free; there's no edge and no
 * reason to pay. The edge here is: a *decision* (allow/warn/block) an agent can
 * gate a swap on, payable per-call with a wallet — no GoPlus key, no account.
 *
 * Pricing rationale: the x402 market averages ~$0.30/call and rewards enriched
 * answers in the $0.01-$0.25 band (not $0.001 raw lookups). A swap agent will pay
 * a few cents to avoid losing its whole position to a honeypot, so risk endpoints
 * sit comfortably at the higher end.
 */
export const PAID_ROUTES = [
  {
    route: "GET /v1/token-risk",
    price: "$0.05",
    description:
      "Token safety verdict: risk score (0-100) + allow/warn/block decision + reasons. Query: ?address=0x..&chain=base",
    path: "/v1/token-risk",
  },
  {
    route: "GET /v1/token-risk/batch",
    price: "$0.20",
    description:
      "Score up to 10 tokens in one call (cheaper than 10 singles). Query: ?addresses=0x..,0x..&chain=base",
    path: "/v1/token-risk/batch",
  },
] as const;
