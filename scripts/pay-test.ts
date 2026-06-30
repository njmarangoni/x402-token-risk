/**
 * Paying test client — watch a real x402 payment move, end to end, on TESTNET.
 *
 * What it does:
 *   1. Loads (or generates) a THROWAWAY Base Sepolia wallet — testnet only, no real value.
 *   2. Calls your running server's paid /v1/token-risk endpoint.
 *   3. The @x402/fetch wrapper sees the 402, signs a USDC payment, and retries.
 *   4. Prints the risk verdict AND the buyer wallet's USDC balance before/after,
 *      so you can SEE the payment leave the buyer (and land in your PAY_TO_ADDRESS).
 *
 * Usage:
 *   # 1. In one terminal, run the server on testnet:
 *   #      X402_MODE=testnet PAY_TO_ADDRESS=0xYourAddr npm run dev
 *   # 2. Generate a throwaway wallet (first run prints one and exits):
 *   #      npm run pay:test
 *   # 3. Fund that wallet's address with test USDC + a little test ETH (for gas):
 *   #      USDC faucet:  https://faucet.circle.com/   (pick Base Sepolia)
 *   #      ETH  faucet:  https://www.alchemy.com/faucets/base-sepolia
 *   # 4. Run again to perform the paid call:
 *   #      npm run pay:test
 *
 * The wallet key is stored in scripts/.testwallet (gitignored). Testnet only —
 * never put a mainnet key here.
 */
import "dotenv/config";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createPublicClient, http, formatUnits, getAddress } from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { wrapFetchWithPayment } from "@x402/fetch";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

const __dirname = dirname(fileURLToPath(import.meta.url));
const KEY_FILE = join(__dirname, ".testwallet");

// Base Sepolia USDC (the asset the 402 challenge asks for; matches the server).
const USDC_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const ERC20_BALANCE_ABI = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const SERVER = process.env.SERVER_URL || "http://localhost:4021";
const TOKEN = process.env.TEST_TOKEN || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // USDC on Base
const CHAIN = process.env.TEST_CHAIN || "base";

function loadOrCreateWallet(): `0x${string}` {
  if (existsSync(KEY_FILE)) {
    const key = readFileSync(KEY_FILE, "utf8").trim();
    if (/^0x[0-9a-fA-F]{64}$/.test(key)) return key as `0x${string}`;
    console.error(`⚠  ${KEY_FILE} is malformed; delete it to regenerate.`);
    process.exit(1);
  }
  const key = generatePrivateKey();
  writeFileSync(KEY_FILE, key, { mode: 0o600 });
  const account = privateKeyToAccount(key);
  console.log("🔑 Generated a throwaway TESTNET wallet (saved to scripts/.testwallet):");
  console.log(`     address: ${account.address}`);
  console.log("");
  console.log("Next steps before running again:");
  console.log(`  1. Send test USDC to that address — https://faucet.circle.com/ (Base Sepolia)`);
  console.log(`  2. Send a little test ETH for gas — https://www.alchemy.com/faucets/base-sepolia`);
  console.log(`  3. Re-run:  npm run pay:test`);
  process.exit(0);
}

// Typed loosely on purpose: viem's chain-specific generics otherwise trip a
// well-known overload-inference error on readContract. The call is correct.
async function usdcBalance(client: { readContract: Function }, addr: `0x${string}`) {
  const raw = (await client.readContract({
    address: USDC_SEPOLIA,
    abi: ERC20_BALANCE_ABI,
    functionName: "balanceOf",
    args: [addr],
  })) as bigint;
  return Number(formatUnits(raw, 6)); // USDC has 6 decimals
}

async function main() {
  const key = loadOrCreateWallet();
  const account = privateKeyToAccount(key);

  const publicClient = createPublicClient({ chain: baseSepolia, transport: http() });

  // Build an x402 client bound to our throwaway signer, and wrap fetch with it.
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: account });
  const fetchWithPay = wrapFetchWithPayment(fetch, client);

  const url = `${SERVER}/v1/token-risk?address=${TOKEN}&chain=${CHAIN}`;
  console.log(`Buyer wallet: ${account.address}`);

  const before = await usdcBalance(publicClient, account.address);
  console.log(`USDC balance before: ${before}`);
  if (before === 0) {
    console.warn("⚠  Buyer has 0 test USDC — fund it first (see faucet links above), or the payment will fail.");
  }

  console.log(`\n→ GET ${url}`);
  const res = await fetchWithPay(url, { method: "GET" });
  console.log(`← HTTP ${res.status}`);

  const body = await res.json().catch(() => ({}));
  console.log("\n=== Risk verdict ===");
  console.log(JSON.stringify(body, null, 2));

  // Give the on-chain settlement a moment, then show the balance delta.
  await new Promise((r) => setTimeout(r, 4000));
  const after = await usdcBalance(publicClient, account.address);
  console.log(`\nUSDC balance after:  ${after}`);
  console.log(`Paid this call:      ${(before - after).toFixed(6)} USDC`);
  console.log(`(Check your receiving wallet ${getAddress(process.env.PAY_TO_ADDRESS || "0x0000000000000000000000000000000000000000")} on a Base Sepolia explorer to see it arrive.)`);
}

main().catch((e) => {
  console.error("Payment test failed:", e?.message || e);
  process.exit(1);
});
