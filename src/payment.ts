/**
 * ── THE ONLY FILE THAT TOUCHES THE x402 SDK ──────────────────────────────────
 *
 * The x402 npm packages are young and their API has churned. We deliberately
 * isolate every x402 import here so that if your installed package version differs
 * from what this was written against, you fix it in ONE place — not scattered
 * across the server.
 *
 * Written against the `@x402/*` scoped packages (the current documented API):
 *     @x402/express  -> paymentMiddleware, x402ResourceServer
 *     @x402/evm      -> ExactEvmScheme
 *     @x402/core     -> HTTPFacilitatorClient
 *
 * If `npm run dev` throws "Cannot find module '@x402/express'" or an export is
 * missing, see README → "If the x402 API has moved" for the 2-minute fix.
 */
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type { RoutesConfig } from "@x402/core/server";

/** Matches the SDK's internal `Network` type (CAIP-2 "namespace:reference"). */
type Network = `${string}:${string}`;
import type { RequestHandler } from "express";

/** CAIP-2 network ids. Base-first; add more chains by extending this map. */
const NETWORKS = {
  testnet: "eip155:84532", // Base Sepolia
  mainnet: "eip155:8453", // Base mainnet
} as const;

export interface PaidRoute {
  /** e.g. "GET /v1/price" — method + path as x402 expects it. */
  route: string;
  /** Price string like "$0.001". */
  price: string;
  /** Human description shown in the 402 challenge and on x402scan. */
  description: string;
}

export function buildPaymentMiddleware(routes: PaidRoute[]): RequestHandler {
  const payTo = process.env.PAY_TO_ADDRESS;
  if (!payTo || !/^0x[a-fA-F0-9]{40}$/.test(payTo)) {
    throw new Error(
      "PAY_TO_ADDRESS env var is missing or not a valid 0x address. Set it in .env (copy from .env.example).",
    );
  }

  const mode = (process.env.X402_MODE || "testnet").toLowerCase();
  const network = NETWORKS[mode as keyof typeof NETWORKS];
  if (!network) {
    throw new Error(`X402_MODE must be "testnet" or "mainnet", got "${mode}".`);
  }

  const facilitatorUrl = process.env.FACILITATOR_URL || "https://x402.org/facilitator";
  const facilitatorClient = new HTTPFacilitatorClient({ url: facilitatorUrl });

  // Map our friendly route list into the x402 RoutesConfig shape.
  // `network` is a CAIP-2 string; cast narrows it to the SDK's branded Network type.
  const config: RoutesConfig = {};
  for (const r of routes) {
    config[r.route] = {
      accepts: [
        {
          scheme: "exact",
          price: r.price,
          network: network as Network,
          payTo,
        },
      ],
      description: r.description,
      mimeType: "application/json",
    };
  }

  const resourceServer = new x402ResourceServer(facilitatorClient).register(
    network,
    new ExactEvmScheme(),
  );

  return paymentMiddleware(config, resourceServer) as unknown as RequestHandler;
}

/** Exposed for the index page / health output so operators can see config at a glance. */
export function paymentInfo() {
  const mode = (process.env.X402_MODE || "testnet").toLowerCase();
  return {
    mode,
    network: NETWORKS[mode as keyof typeof NETWORKS] ?? "unknown",
    facilitator: process.env.FACILITATOR_URL || "https://x402.org/facilitator",
    payTo: process.env.PAY_TO_ADDRESS ?? "(unset)",
  };
}
