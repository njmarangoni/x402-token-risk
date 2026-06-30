/**
 * Own-computed on-chain checks via public RPC (keyless). These are INDEPENDENT of
 * GoPlus, so even when GoPlus has no record of a token, we can still say something
 * confident — e.g. "this address has no contract code, it isn't a token at all."
 *
 * Kept intentionally lightweight: a handful of read-only eth_call/eth_getCode
 * probes, cached, with hard timeouts. Cost to us: $0.
 */
import { createPublicClient, http, type PublicClient } from "viem";
import { base, mainnet } from "viem/chains";
import { cached } from "../lib/cache.js";
import { UpstreamError } from "../lib/http.js";

const RPCS: Record<string, { chain: typeof base | typeof mainnet; url: () => string }> = {
  base: { chain: base, url: () => process.env.BASE_RPC_URL || "https://mainnet.base.org" },
  ethereum: { chain: mainnet, url: () => process.env.ETH_RPC_URL || "https://eth.llamarpc.com" },
};

const clients = new Map<string, PublicClient>();
function clientFor(chain: string): PublicClient {
  const cfg = RPCS[chain];
  if (!cfg) throw new UpstreamError(`Unsupported chain "${chain}". Supported: base, ethereum`, 400);
  let c = clients.get(chain);
  if (!c) {
    c = createPublicClient({ chain: cfg.chain, transport: http(cfg.url()) }) as PublicClient;
    clients.set(chain, c);
  }
  return c;
}

const ERC20_MIN_ABI = [
  { name: "totalSupply", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "decimals", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { name: "symbol", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
] as const;

export interface OnchainChecks {
  /** True if the address holds contract bytecode (vs an EOA / empty address). */
  hasCode: boolean;
  /** True if a standard ERC-20 totalSupply() call succeeded. */
  isErc20: boolean;
  totalSupply?: string;
  decimals?: number;
  symbol?: string;
}

/**
 * Probe an address over public RPC. Never throws on a "token looks broken" result —
 * it returns that as data (hasCode/isErc20 false). Only throws on bad input.
 */
export async function getOnchainChecks(chain: string, address: `0x${string}`): Promise<OnchainChecks> {
  return cached(`onchain:${chain}:${address.toLowerCase()}`, 60_000, async () => {
    const client = clientFor(chain);

    let hasCode = false;
    try {
      const code = await client.getCode({ address });
      hasCode = !!code && code !== "0x";
    } catch {
      // RPC hiccup — treat as unknown (hasCode stays false, lowers confidence).
    }

    const result: OnchainChecks = { hasCode, isErc20: false };
    if (!hasCode) return result;

    // Probe ERC-20 conformance. Each call is independent; a revert just means
    // "this function isn't implemented", which is itself signal.
    const [supply, decimals, symbol] = await Promise.allSettled([
      client.readContract({ address, abi: ERC20_MIN_ABI, functionName: "totalSupply" }),
      client.readContract({ address, abi: ERC20_MIN_ABI, functionName: "decimals" }),
      client.readContract({ address, abi: ERC20_MIN_ABI, functionName: "symbol" }),
    ]);

    if (supply.status === "fulfilled") {
      result.isErc20 = true;
      result.totalSupply = (supply.value as bigint).toString();
    }
    if (decimals.status === "fulfilled") result.decimals = Number(decimals.value);
    if (symbol.status === "fulfilled") result.symbol = String(symbol.value);

    return result;
  });
}
