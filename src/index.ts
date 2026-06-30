/**
 * x402 Token Risk API — a pay-per-call token safety oracle for AI trading agents.
 *
 * Free security data in (GoPlus, keyless), an agent-actionable verdict out
 * (risk score + allow/warn/block + reasons), settled in USDC via x402 on Base.
 * Cost-per-call ≈ $0, so paid traffic is margin.
 *
 * The edge: not "we have the data" (it's free) — it's that we turn scattered,
 * partial security flags into ONE decision a swap agent can gate on, payable
 * per-call with a wallet (no GoPlus API key, no account). See src/routes.ts.
 *
 * Free routes:   GET /            (service info, also what crawlers index)
 *                GET /health      (liveness)
 * Paid routes:   see src/routes.ts — guarded by the x402 payment middleware.
 */
import "dotenv/config";
import express, { type Request, type Response, type NextFunction } from "express";

import { PAID_ROUTES } from "./routes.js";
import { buildPaymentMiddleware, paymentInfo } from "./payment.js";
import { UpstreamError } from "./lib/http.js";
import { assessToken, assessTokens } from "./providers/tokenRisk.js";

const app = express();
app.disable("x-powered-by");
// Behind Render/most PaaS proxies, TLS is terminated upstream and the app receives
// plain HTTP. Trusting the proxy makes Express honor X-Forwarded-Proto, so the x402
// challenge advertises the canonical https:// resource URL (what crawlers expect).
app.set("trust proxy", true);

// ── Free, unpaid routes (must be registered BEFORE the payment middleware) ──

app.get("/", (_req, res) => {
  res.json({
    service: "x402-token-risk-api",
    description:
      "Pay-per-call token safety oracle for AI trading agents. Risk score + allow/warn/block verdict for an EVM token, settled in USDC via x402. No API key, no account.",
    payment: paymentInfo(),
    endpoints: PAID_ROUTES.map((r) => ({
      method: r.route.split(" ")[0],
      path: r.path,
      price: r.price,
      description: r.description,
    })),
    docs: "Each paid endpoint returns HTTP 402 with payment requirements until paid.",
  });
});

app.get("/health", (_req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

// ── Payment gate: everything matched below requires an x402 payment ──
app.use(buildPaymentMiddleware(PAID_ROUTES.map((r) => ({
  route: r.route,
  price: r.price,
  description: r.description,
}))));

// ── Paid handlers ──
// `asyncHandler` funnels provider errors into the shared error middleware so a
// failed upstream never crashes the process or leaks a stack trace to a paying agent.
const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

// Batch route registered before the single route so "/v1/token-risk/batch"
// isn't shadowed. (Express matches in registration order.)
app.get(
  "/v1/token-risk/batch",
  asyncHandler(async (req, res) => {
    const raw = String(req.query.addresses ?? "");
    if (!raw) throw new UpstreamError("Missing required query param: addresses", 400);
    const addresses = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const reports = await assessTokens(req.query.chain as string | undefined, addresses);
    res.json({ count: reports.length, results: reports });
  }),
);

app.get(
  "/v1/token-risk",
  asyncHandler(async (req, res) => {
    const address = String(req.query.address ?? "");
    if (!address) throw new UpstreamError("Missing required query param: address", 400);
    res.json(await assessToken(req.query.chain as string | undefined, address));
  }),
);

// ── Error handler: maps UpstreamError status through, hides everything else ──
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof UpstreamError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});

const port = Number(process.env.PORT || 4021);
app.listen(port, () => {
  const info = paymentInfo();
  console.log(`x402 token-risk API listening on http://localhost:${port}`);
  console.log(`  mode=${info.mode}  network=${info.network}`);
  console.log(`  payTo=${info.payTo}`);
  if (info.payTo === "(unset)" || info.payTo.startsWith("0xYour")) {
    console.warn("  ⚠  PAY_TO_ADDRESS is not set — paid routes will reject. Edit .env.");
  }
});
