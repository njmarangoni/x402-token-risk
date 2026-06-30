/**
 * Token risk scoring — THE PRODUCT.
 *
 * Input: free contract-security flags (GoPlus) for an EVM token.
 * Output: a single agent-actionable verdict — risk_score (0-100), a decision
 * (allow / warn / block), and weighted, human-readable reasons.
 *
 * Why an agent pays for this (and can't trivially get it free):
 *   - The raw flags are free but scattered, string-typed, and partial.
 *   - An agent about to swap needs a *decision*, not 25 nullable booleans.
 *   - We encode the weighting/triage logic and return one number it can gate on.
 *
 * Design principle: ABSENT FIELD ≠ SAFE. Unknown signals lower confidence,
 * they never improve the score. We'd rather warn on a clean-but-unknown token
 * than greenlight a scam because GoPlus omitted a field.
 */
import type { GoPlusToken } from "./goplus.js";
import type { OnchainChecks } from "./onchainChecks.js";

export type Decision = "allow" | "warn" | "block";
export type Severity = "critical" | "high" | "medium" | "low" | "info";

export interface RiskFlag {
  code: string;
  severity: Severity;
  weight: number; // points added to the risk score (0-100 scale)
  message: string;
}

export interface RiskReport {
  address: string;
  chain: string;
  token: { name?: string; symbol?: string; holderCount?: number };
  riskScore: number; // 0 (safe) .. 100 (certain scam)
  decision: Decision;
  confidence: "high" | "medium" | "low"; // how much signal we actually had
  flags: RiskFlag[];
  positives: string[]; // reassuring signals, for transparency
  asOf: string;
}

/** GoPlus encodes booleans as "1"/"0" strings; missing means unknown. */
function isTrue(v: string | undefined): boolean | undefined {
  if (v === undefined || v === "") return undefined;
  return v === "1";
}
function numOr(v: string | undefined, fallback?: number): number | undefined {
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

interface Check {
  code: string;
  severity: Severity;
  weight: number;
  /** Returns a message if the check FIRES (risk present), else null. */
  evaluate: (t: GoPlusToken) => string | null;
  /** Whether the underlying signal was present at all (for confidence). */
  known: (t: GoPlusToken) => boolean;
}

const PCT = (v: string | undefined) => {
  const n = numOr(v);
  if (n === undefined) return undefined;
  // GoPlus expresses percents as 0..1 fractions in most fields. Scam contracts
  // sometimes return malformed/overflowed values, so clamp to a sane 0..100.
  const pct = n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, pct));
};

/**
 * The check catalog. Weights are tuned so that a single CRITICAL check pushes
 * the token into "block", and a couple of HIGH checks reach "warn".
 */
const CHECKS: Check[] = [
  {
    code: "honeypot",
    severity: "critical",
    weight: 100,
    known: (t) => isTrue(t.is_honeypot) !== undefined,
    evaluate: (t) => (isTrue(t.is_honeypot) ? "Contract is a confirmed honeypot — sells are blocked." : null),
  },
  {
    code: "cannot_sell",
    severity: "critical",
    weight: 90,
    known: (t) => isTrue(t.cannot_sell_all) !== undefined,
    evaluate: (t) => (isTrue(t.cannot_sell_all) ? "Holders cannot sell their full balance." : null),
  },
  {
    code: "cannot_buy",
    severity: "high",
    weight: 60,
    known: (t) => isTrue(t.cannot_buy) !== undefined,
    evaluate: (t) => (isTrue(t.cannot_buy) ? "Token cannot currently be bought (possible trap/disabled)." : null),
  },
  {
    code: "honeypot_same_creator",
    severity: "high",
    weight: 55,
    known: (t) => isTrue(t.honeypot_with_same_creator) !== undefined,
    evaluate: (t) =>
      isTrue(t.honeypot_with_same_creator)
        ? "Creator has previously deployed honeypot tokens." : null,
  },
  {
    code: "high_sell_tax",
    severity: "high",
    weight: 50,
    known: (t) => numOr(t.sell_tax) !== undefined,
    evaluate: (t) => {
      const tax = PCT(t.sell_tax);
      if (tax === undefined) return null;
      if (tax >= 50) return `Extreme sell tax (${tax.toFixed(0)}%) — effectively unsellable.`;
      if (tax >= 15) return `High sell tax (${tax.toFixed(0)}%).`;
      return null;
    },
  },
  {
    code: "high_buy_tax",
    severity: "medium",
    weight: 25,
    known: (t) => numOr(t.buy_tax) !== undefined,
    evaluate: (t) => {
      const tax = PCT(t.buy_tax);
      if (tax === undefined) return null;
      if (tax >= 15) return `High buy tax (${tax.toFixed(0)}%).`;
      return null;
    },
  },
  {
    code: "mintable",
    severity: "high",
    weight: 45,
    known: (t) => isTrue(t.is_mintable) !== undefined,
    evaluate: (t) => (isTrue(t.is_mintable) ? "Supply is mintable — owner can dilute holders at will." : null),
  },
  {
    code: "hidden_owner",
    severity: "high",
    weight: 50,
    known: (t) => isTrue(t.hidden_owner) !== undefined,
    evaluate: (t) => (isTrue(t.hidden_owner) ? "Contract has a hidden owner." : null),
  },
  {
    code: "takeback_ownership",
    severity: "high",
    weight: 45,
    known: (t) => isTrue(t.can_take_back_ownership) !== undefined,
    evaluate: (t) =>
      isTrue(t.can_take_back_ownership) ? "Ownership can be reclaimed after being renounced." : null,
  },
  {
    code: "selfdestruct",
    severity: "critical",
    weight: 80,
    known: (t) => isTrue(t.selfdestruct) !== undefined,
    evaluate: (t) => (isTrue(t.selfdestruct) ? "Contract can self-destruct." : null),
  },
  {
    code: "pausable",
    severity: "medium",
    weight: 35,
    known: (t) => isTrue(t.transfer_pausable) !== undefined,
    evaluate: (t) => (isTrue(t.transfer_pausable) ? "Transfers can be paused by the owner." : null),
  },
  {
    code: "blacklist",
    severity: "medium",
    weight: 35,
    known: (t) => isTrue(t.is_blacklisted) !== undefined,
    evaluate: (t) => (isTrue(t.is_blacklisted) ? "Owner can blacklist addresses from trading." : null),
  },
  {
    code: "slippage_modifiable",
    severity: "medium",
    weight: 30,
    known: (t) => isTrue(t.slippage_modifiable) !== undefined,
    evaluate: (t) => (isTrue(t.slippage_modifiable) ? "Trading tax can be changed by the owner." : null),
  },
  {
    code: "not_open_source",
    severity: "medium",
    weight: 30,
    known: (t) => isTrue(t.is_open_source) !== undefined,
    evaluate: (t) => (isTrue(t.is_open_source) === false ? "Contract source is not verified/open." : null),
  },
  {
    code: "owner_holds_supply",
    severity: "medium",
    weight: 30,
    known: (t) => PCT(t.owner_percent) !== undefined || PCT(t.creator_percent) !== undefined,
    evaluate: (t) => {
      const pct = Math.max(PCT(t.owner_percent) ?? 0, PCT(t.creator_percent) ?? 0);
      if (pct >= 50) return `Owner/creator holds ${pct.toFixed(0)}% of supply — extreme concentration.`;
      if (pct >= 20) return `Owner/creator holds ${pct.toFixed(0)}% of supply.`;
      return null;
    },
  },
  {
    code: "lp_unlocked",
    severity: "high",
    weight: 50,
    known: (t) => Array.isArray(t.lp_holders) && t.lp_holders.length > 0,
    evaluate: (t) => {
      const lps = t.lp_holders ?? [];
      if (lps.length === 0) return null;
      const lockedPct = lps
        .filter((h) => h.is_locked === 1)
        .reduce((s, h) => s + (PCT(h.percent) ?? 0), 0);
      if (lockedPct < 50) {
        return `Only ${lockedPct.toFixed(0)}% of liquidity is locked — pull-liquidity rug risk.`;
      }
      return null;
    },
  },
  {
    code: "concentrated_holders",
    severity: "medium",
    weight: 25,
    known: (t) => Array.isArray(t.holders) && t.holders.length > 0,
    evaluate: (t) => {
      const holders = t.holders ?? [];
      if (holders.length === 0) return null;
      const top = holders
        .filter((h) => h.is_locked !== 1)
        .reduce((s, h) => s + (PCT(h.percent) ?? 0), 0);
      if (top >= 70) return `Top holders (unlocked) control ${top.toFixed(0)}% of supply.`;
      return null;
    },
  },
];

/** Reassuring signals we surface for transparency (not part of the score). */
function collectPositives(t: GoPlusToken): string[] {
  const out: string[] = [];
  if (isTrue(t.is_open_source)) out.push("Source code is verified.");
  if (isTrue(t.is_honeypot) === false) out.push("Not flagged as a honeypot.");
  if (isTrue(t.is_mintable) === false) out.push("Supply is not mintable.");
  const isCex =
    typeof t.is_in_cex === "object" ? isTrue(t.is_in_cex?.listed) : isTrue(t.is_in_cex);
  if (isCex) out.push("Listed on at least one centralized exchange.");
  if (isTrue(t.trust_list as string)) out.push("On GoPlus trust list.");
  return out;
}

/**
 * Independent on-chain flags computed from public RPC (no GoPlus needed). These
 * let us produce a confident verdict even when GoPlus has no record of a token.
 */
function onchainFlags(onchain: OnchainChecks | undefined): {
  flags: RiskFlag[];
  positives: string[];
  hadSignal: boolean;
} {
  const flags: RiskFlag[] = [];
  const positives: string[] = [];
  if (!onchain) return { flags, positives, hadSignal: false };

  if (!onchain.hasCode) {
    flags.push({
      code: "no_contract_code",
      severity: "critical",
      weight: 90,
      message: "Address has no contract code — it is not a deployed token.",
    });
  } else if (!onchain.isErc20) {
    flags.push({
      code: "not_erc20",
      severity: "high",
      weight: 55,
      message: "Contract does not implement a standard ERC-20 totalSupply().",
    });
  } else {
    positives.push("Contract code present and ERC-20 totalSupply() responds.");
  }
  return { flags, positives, hadSignal: true };
}

/**
 * Score a token from its GoPlus security record PLUS independent on-chain checks.
 * Either source may be missing; we combine whatever signal we have. An absent
 * signal never improves the score — at worst it lowers confidence.
 */
export function scoreToken(
  address: string,
  chain: string,
  token: GoPlusToken | null,
  onchain?: OnchainChecks,
): RiskReport {
  const asOf = new Date().toISOString();
  const oc = onchainFlags(onchain);

  // GoPlus checks (only if we have a GoPlus record).
  const flags: RiskFlag[] = [...oc.flags];
  let knownGoPlus = 0;
  if (token) {
    for (const check of CHECKS) {
      if (check.known(token)) knownGoPlus++;
      const msg = check.evaluate(token);
      if (msg) {
        flags.push({ code: check.code, severity: check.severity, weight: check.weight, message: msg });
      }
    }
  }

  // No signal from EITHER source: we genuinely know nothing — warn, low confidence.
  if (!token && !oc.hadSignal) {
    return {
      address,
      chain,
      token: {},
      riskScore: 50,
      decision: "warn",
      confidence: "low",
      flags: [
        {
          code: "no_data",
          severity: "info",
          weight: 0,
          message: "No security data available for this token — treat as unverified.",
        },
      ],
      positives: [],
      asOf,
    };
  }

  // Score = capped sum of fired weights. One critical (>=80) alone => block-tier.
  const rawScore = flags.reduce((s, f) => s + f.weight, 0);
  const riskScore = Math.min(100, rawScore);

  // Confidence blends GoPlus coverage with whether on-chain checks ran. On-chain
  // alone gives at least "medium" — we independently verified the contract exists.
  const goPlusCoverage = token ? knownGoPlus / CHECKS.length : 0;
  let confidence: RiskReport["confidence"];
  if (goPlusCoverage >= 0.6) confidence = "high";
  else if (goPlusCoverage >= 0.3 || oc.hadSignal) confidence = "medium";
  else confidence = "low";

  // Decision: critical flag OR high score => block; meaningful risk => warn.
  const hasCritical = flags.some((f) => f.severity === "critical");
  let decision: Decision;
  if (hasCritical || riskScore >= 70) decision = "block";
  else if (riskScore >= 25 || confidence === "low") decision = "warn";
  else decision = "allow";

  // Sort flags most-severe first for an at-a-glance read.
  const order: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  flags.sort((a, b) => order[a.severity] - order[b.severity] || b.weight - a.weight);

  return {
    address,
    chain,
    token: {
      name: token?.token_name ?? onchain?.symbol,
      symbol: token?.token_symbol ?? onchain?.symbol,
      holderCount: numOr(token?.holder_count),
    },
    riskScore,
    decision,
    confidence,
    flags,
    positives: [...(token ? collectPositives(token) : []), ...oc.positives],
    asOf,
  };
}
