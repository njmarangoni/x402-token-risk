/**
 * GoPlus Token Security — free, keyless source of contract-level security flags.
 *
 * Why we use it: the strongest honeypot signals (sell-simulation, tax detection,
 * mint/blacklist/proxy analysis) require decompiling + simulating the contract.
 * GoPlus does that and exposes it without an API key. We do NOT re-implement it;
 * we consume it and turn it into an agent-actionable verdict (see scoring.ts).
 *
 * Important: GoPlus returns a *reduced* field set for major/CEX-listed tokens and
 * a *fuller* set for small/risky tokens. Every field is therefore optional — the
 * scoring layer treats "field absent" as "unknown", never as "safe".
 */
import { cached } from "../lib/cache.js";
import { getJson, UpstreamError } from "../lib/http.js";

/** CAIP-style numeric chain ids GoPlus understands. Base-first. */
const GOPLUS_CHAINS: Record<string, string> = {
  base: "8453",
  ethereum: "1",
};

/**
 * Raw GoPlus token_security result. All fields optional and string-typed
 * ("1"/"0" booleans, numeric strings) exactly as GoPlus returns them.
 */
export interface GoPlusToken {
  token_name?: string;
  token_symbol?: string;
  total_supply?: string;
  holder_count?: string;

  is_open_source?: string;
  is_proxy?: string;
  is_mintable?: string;
  owner_address?: string;
  creator_address?: string;
  creator_percent?: string;
  owner_percent?: string;
  owner_change_balance?: string;
  hidden_owner?: string;
  can_take_back_ownership?: string;
  selfdestruct?: string;
  external_call?: string;

  is_honeypot?: string;
  honeypot_with_same_creator?: string;
  cannot_buy?: string;
  cannot_sell_all?: string;
  buy_tax?: string;
  sell_tax?: string;
  transfer_tax?: string;
  slippage_modifiable?: string;
  trading_cooldown?: string;
  is_blacklisted?: string;
  is_whitelisted?: string;
  transfer_pausable?: string;
  is_anti_whale?: string;
  anti_whale_modifiable?: string;
  trading_with_creator_balance?: string;

  is_in_cex?: { listed?: string } | string;
  trust_list?: string;

  lp_holders?: Array<{ is_locked?: number; percent?: string; address?: string }>;
  lp_total_supply?: string;

  holders?: Array<{ percent?: string; is_locked?: number; address?: string }>;
}

interface GoPlusResponse {
  code: number;
  message: string;
  result: Record<string, GoPlusToken>;
}

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

/**
 * Fetch GoPlus security flags for one token on a chain. Cached 60s — security
 * posture doesn't change second to second, and this protects the shared free API.
 * Returns `null` if GoPlus has no record of the token (treated as "unknown").
 */
export async function getGoPlusSecurity(
  chain: string,
  address: string,
): Promise<GoPlusToken | null> {
  if (!ADDRESS_RE.test(address)) {
    throw new UpstreamError("Invalid token address (expected 0x + 40 hex chars)", 400);
  }
  const chainId = GOPLUS_CHAINS[chain];
  if (!chainId) {
    throw new UpstreamError(`Unsupported chain "${chain}". Supported: base, ethereum`, 400);
  }
  const addr = address.toLowerCase();

  return cached(`goplus:${chainId}:${addr}`, 60_000, async () => {
    const url = `https://api.gopluslabs.io/api/v1/token_security/${chainId}?contract_addresses=${addr}`;
    const json = await getJson<GoPlusResponse>(url);
    if (json.code !== 1) {
      throw new UpstreamError(`GoPlus error: ${json.message}`, 502);
    }
    // GoPlus keys the result by lowercased address.
    const token = json.result?.[addr] ?? null;
    return token;
  });
}
