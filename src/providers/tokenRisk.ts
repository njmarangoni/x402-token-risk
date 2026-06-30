/**
 * Token risk provider — orchestrates the product: fetch free security data,
 * score it into an agent-actionable verdict. Single and batch.
 */
import { getGoPlusSecurity } from "./goplus.js";
import { getOnchainChecks } from "./onchainChecks.js";
import { scoreToken, type RiskReport } from "./scoring.js";
import { UpstreamError } from "../lib/http.js";

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

export async function assessToken(chainInput: string | undefined, address: string): Promise<RiskReport> {
  const chain = (chainInput || "base").trim().toLowerCase();
  if (!ADDRESS_RE.test(address)) {
    throw new UpstreamError("Invalid token address (expected 0x + 40 hex chars)", 400);
  }
  const addr = address as `0x${string}`;
  // Fetch both sources in parallel; each independently cached. On-chain checks are
  // resilient — a failure there is swallowed so GoPlus can still produce a verdict.
  const [security, onchain] = await Promise.all([
    getGoPlusSecurity(chain, addr),
    getOnchainChecks(chain, addr).catch(() => undefined),
  ]);
  return scoreToken(address, chain, security, onchain);
}

export async function assessTokens(
  chainInput: string | undefined,
  addresses: string[],
): Promise<RiskReport[]> {
  if (addresses.length === 0) throw new UpstreamError("No addresses provided", 400);
  if (addresses.length > 10) throw new UpstreamError("Too many addresses (max 10 per batch)", 400);
  // Scored concurrently; each is independently cached at the GoPlus layer.
  return Promise.all(addresses.map((a) => assessToken(chainInput, a.trim())));
}
