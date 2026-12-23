// credentagent.grants — the human-NOT-present resource (spec 009, #104): authorize once, spend later.
//
//   const grant = await credentagent.grants.create({ merchant, budget: 100, perSpend: 30, allow: { skus: [...] } });
//   sendToUser(grant.approveUrl);                    // the human approves ONCE (today: a demo page; roadmap: the wallet)
//   // later, human away — rehydrate and spend within the sealed bounds:
//   const g = await credentagent.grants.retrieve(id);
//   const s = await g.spend({ idempotencyKey, items: [{ sku: "coffee" }] });   // typed door: ok | code
//   await g.revoke();                                // the very next spend is refused, fail-closed
//
// It wraps the REAL DelegatedGate engine (per-spend cap, cumulative budget, single-use ledger,
// revocation, the age gate) — this file adds the lifecycle (pending → authorized/denied →
// revoked), the `allow` item bounds, and the spec-009 door vocabulary over the engine's refusals.
//
// AGE (#172): a grant discloses what its bounds cover age-wise (`ageScope`) so the approve page can
// say so BEFORE the human taps Approve, and carries an age claim the human proved on that page
// (`ageProof`) so their agent can buy those items later. No proof ⇒ an age-restricted item still
// refuses `step-up`, exactly as before.
//
// HONESTY: the authorize ceremony today is a DEMO step (the intent is sealed server-side when the
// human clicks approve — presence "delegated-demo", trust "server-issued-demo"). The wallet
// key-signing ceremony is the roadmap (#71/#14); it will call the SAME _authorize seam.

import { createHmac } from "node:crypto";
import { DelegatedGate, DelegatedGrant, minAgeOf, type CatalogEntry } from "./delegated.js";
import { ageProofCovers, generateDelegate } from "./ceremony/mandate.js";
import { serveGrants, type GrantsApp } from "./grants-serve.js";
import { ageScopeFor, skuAllowed, type GrantAgeScope } from "./grants-age.js";
import type { DelegateJwk, SealedAgeProof, SealedMembershipProof } from "./ceremony/mandate.js";
import type { IntentBoundsInput } from "./ceremony/intent-sign/bounds.js";
import type { Branding, ReaderIdentity, TrustLevel } from "./types.js";
import { AmountError, toMinorUnits } from "./ap2/money.js";
import { importVerifyKey } from "./ap2/keys.js";
import { KeyedMutex } from "./keyed-mutex.js";
import type { Ap2Issuer } from "./ap2/issue.js";
import type { AgentPurchaseDeps } from "./grants-purchase.js";
// grant-view.ts is a leaf (it imports only types from here), so this value import is no runtime cycle.
import { GRANT_VIEW_KIND, type GrantViewData, type GrantViewProduct } from "./cards/grant-view.js";

/** Why a grant operation refused — a TYPED union (never `string`; #95 review). */
export type GrantDoorCode =
  | "not-authorized" // the grant is pending / denied — the human never approved it
  | "not-allowed" // the item is outside the grant's `allow` bounds (what, not how much)
  | "invalid-request" // malformed spend input (e.g. not exactly one item) — the key is NOT consumed
  | "invalid-amount" // the priced amount is not a finite positive number (e.g. qty 0 / negative)
  | "per-spend-exceeded" // this one purchase is over the per-spend cap (engine: over-cap)
  | "budget-exceeded" // the cumulative budget is spent out (engine: over-total)
  | "wrong-merchant" // outside the granted merchant scope (engine: out-of-scope)
  | "step-up" // needs a live human — e.g. an age-restricted item the grant's ageProof doesn't cover
  | "revoked" // the grant was revoked; nothing spends against it again
  | "expired" // the grant's validity window passed (or hasn't started)
  | "agent-held-key" // the agent holds this grant's key — it spends with `DelegatedIntent` at the merchant, not here
  | "refused"; // an internal engine refusal (integrity class) — terminal; never a specific lie

/** Engine RefusalCode → the door's vocabulary. EVERY engine code is mapped deliberately
 *  (refusals.ts documents that surfaces may coarsen); the integrity class — signature /
 *  bounds-tampered / intent-mismatch / currency-mismatch / replay / revocation-unavailable,
 *  unreachable by design through this facade — coarsens to the honest catch-all "refused"
 *  rather than misreporting a specific cause (a P2 on #112: unknown ≠ "revoked"). */
const CODE_MAP: Record<string, GrantDoorCode> = {
  "invalid-amount": "invalid-amount",
  "over-cap": "per-spend-exceeded",
  "over-total": "budget-exceeded",
  "out-of-scope": "wrong-merchant",
  "step-up": "step-up",
  "unpermitted-presentment": "step-up", // also "a live human must present it"
  "revoked": "revoked",
  "consumed": "revoked",
  "expired": "expired",
  "not-yet-valid": "expired",
};

/** Bound WHAT the agent may buy (not just how much): explicit SKUs and/or catalog categories. */
export interface GrantAllow {
  skus?: string[];
  categories?: string[];
}

/** How the human authorizes a grant (spec 012):
 *  • "page"   — today's default: click Approve on the server page (server-issued-demo).
 *  • "device" — the wallet SIGNS the Intent Mandate first; the grant reaches "authorized"
 *               ONLY through the verified device signature (trust_level "device-signed").
 */
export type GrantSigning = "device" | "page";

export interface CreateGrantOptions {
  /** The granted merchant scope. */
  merchant: string;
  /** Cumulative budget in dollars — once drawn down, further spends refuse `budget-exceeded`. */
  budget: number;
  /** Per-purchase cap in dollars — one spend over it refuses `per-spend-exceeded`. */
  perSpend: number;
  /** Optional item bounds — a spend outside them refuses `not-allowed`, fail-closed. */
  allow?: GrantAllow;
  /** The human sentence shown at approve time. */
  description?: string;
  /** How the human authorizes (spec 012). Defaults to **"device"**: the grant's approveUrl serves
   *  the wallet signing ceremony, and the grant only authorizes on a verified device signature over
   *  its exact bounds. Pass "page" to opt INTO the click-to-approve stand-in — it takes the human's
   *  word for it (`trustLevel: "server-issued-demo"`) and exists for demos, examples and CI, where
   *  no phone is in the loop. Approving a grant is a signature by default; the weaker door must be
   *  asked for by name. */
  signing?: GrantSigning;
  /**
   * The AGENT's public key (spec 014, FR-5) — `agentKey.publicJwk` from the `/agent` entry point.
   *
   * Pass it and the gate never generates or holds the agent's key: the person's phone signs a
   * permission naming THIS key, and once they have, `grant.mandate.intent` is what the agent spends
   * — with `DelegatedIntent`, at any merchant the permission names, checked there by
   * `verifyDelegatedPurchase`. Such a grant does not spend through `grant.spend` (it refuses
   * `agent-held-key`): the gate has no key to spend it with, which is the point.
   *
   * Omit it and the gate generates the key and spends server-side, as before. Device signing only —
   * there is nothing for a page click to bind the key to. A PRIVATE JWK is refused.
   */
  agentKey?: DelegateJwk;
}

export type GrantStatus = "pending" | "authorized" | "denied" | "revoked";

/** A grant's DISPLAY lifecycle — the projection/UI state, derived ONCE server-side from the
 *  raw {@link GrantStatus} plus the live money read so a view never re-derives "low"/"exhausted"
 *  independently (spec 011 FR-1 / UX A2). `low` = remaining has fallen to ≤ 20% of budget;
 *  `exhausted` = the budget is fully drawn down. */
export type GrantLifecycle = "pending" | "active" | "low" | "exhausted" | "revoked" | "denied";

/** A grant's live money read, in the grant's dollars — what a display shows and what the
 *  {@link grantLifecycle} derivation reads. `spent + remaining === budget`. */
export interface GrantUsage {
  budget: number;
  spent: number;
  remaining: number;
}

/** Fraction of the budget at/under which an active grant reads as "running low" (UX design §5). */
const LOW_BUDGET_FRACTION = 0.2;

/**
 * The ONE lifecycle derivation (spec 011 FR-1 / UX A2): map a grant's raw status + live money
 * to its display lifecycle. Terminal/pending states pass straight through; an authorized grant
 * is `exhausted` when spent out, `low` at ≤ 20% remaining, else `active`. Kept here (not in the
 * widget) so every surface — server projection, tests, custom views — reads the same rule.
 */
export function grantLifecycle(input: { status: GrantStatus; budget: number; remaining: number }): GrantLifecycle {
  const { status, budget, remaining } = input;
  if (status === "pending") return "pending";
  if (status === "denied") return "denied";
  if (status === "revoked") return "revoked";
  // authorized:
  if (remaining <= 0) return "exhausted";
  if (remaining <= LOW_BUDGET_FRACTION * budget) return "low";
  return "active";
}

/**
 * A live grant as the plain data a card renders (spec 015). The ONE place that builds a
 * {@link GrantViewData}: it reads the engine's money (`grant.usage()`) and runs {@link grantLifecycle},
 * so no card and no server re-derives either, and it copies fields rather than spreading the grant, so
 * the view carries no method that could spend or revoke (display-only by construction).
 *
 *   const grant = await credentagent.grants.retrieve(grantId);
 *   return cards.grant(await grantView(grant));
 *
 * `product` is the one thing the gate can't know: the catalog entry of a grant that allows exactly that one
 * SKU and no categories, so the card shows its real name, price and image. The caller resolves it from its own
 * catalog. For any other grant, `product` is dropped: the card must list everything the person approves.
 */
export async function grantView(grant: Grant, options: { product?: GrantViewProduct } = {}): Promise<GrantViewData> {
  const { budget, spent, remaining } = await grant.usage();
  const skus = grant.allow?.skus ?? [];
  const categories = grant.allow?.categories ?? [];
  const product = options.product;
  const single = product && categories.length === 0 && skus.length === 1 && skus[0] === product.id;
  return {
    kind: GRANT_VIEW_KIND,
    id: grant.id,
    merchant: grant.merchant,
    status: grant.status,
    lifecycle: grantLifecycle({ status: grant.status, budget, remaining }),
    budget,
    spent,
    remaining,
    perSpend: grant.perSpend,
    allow: { skus: grant.allow?.skus ?? [], categories: grant.allow?.categories ?? [] },
    ...(grant.description ? { description: grant.description } : {}),
    approveUrl: grant.approveUrl,
    presence: grant.presence,
    trustLevel: grant.trustLevel,
    // Whether revoking recalls it: a permission the agent holds itself is not recalled, but a store that checks the grant
    // (every `agents` opt-in store does) refuses it once revoked (GLOSSARY.md, Revoke).
    agentHeld: grant.agentKey !== undefined,
    // ALWAYS present, both fields always set (null when unproved): an agent must be able to read
    // "no age proof" as a fact, not infer it from a missing key (#172).
    credentials: {
      ageVerified: grant.ageProof?.provenAge ?? null,
      loyaltyDiscountPct: grant.membershipProof?.discountPct ?? null,
      ...(grant.ageProof?.trust_level ?? grant.membershipProof?.trust_level
        ? { trustLevel: grant.ageProof?.trust_level ?? grant.membershipProof!.trust_level }
        : {}),
    },
    ...(single ? { product } : {}),
  };
}

/** The one spend door (spec 009 FR-003 shape). A retried idempotency key replays the ORIGINAL
 *  outcome — success OR refusal (`replayed: true` on both) — so a key can never be repurposed
 *  with a different item after a refusal (a P2 on #112). */
export type SpendDoor =
  | {
      ok: true;
      amount: number;
      remaining: number;
      replayed: boolean;
      authorization: "delegated";
      delegationId?: string;
      /** For a device-signed grant (spec 012, FR-5): the signed Intent Mandate this spend
       *  draws against — `id` (the content-addressed mandate id) + `boundsHash` (the exact
       *  bounds the device signed). Absent on page-mode grants. So a settled purchase traces
       *  to the signed authority. */
      mandate?: { id: string; boundsHash: string };
    }
  | { ok: false; code: GrantDoorCode; remaining?: number; retryable?: string; replayed?: boolean };

/** The device-signature evidence recorded when a device-mode grant authorizes (spec 012).
 *  `verifiedBy` + `trustLevel` are the FR-4 provenance: "gate"/"device-signed" for the in-gate
 *  backend, or an external verifier's id + its attested level (relayed verbatim). */
export interface GrantMandateEvidence {
  boundsHash: string;
  signedAt: string;
  credentialType: string;
  verifiedBy: string;
  trustLevel: TrustLevel;
  /**
   * The AP2 Mandate Content the wallet signed — the TERMS, not just their digest.
   *
   * `boundsHash` says a signature covered these bounds; this says what the bounds were, in the
   * protocol's own vocabulary, so "what did I authorize?" can be answered from the grant record
   * without rebuilding it. Plain JSON. Absent on a grant sealed by a backend that reported none.
   */
  mandates?: Array<Record<string, unknown>>;
  /**
   * The signed permission itself — the wallet's presentation and the `delegate` disclosures the
   * request carried. Exactly `DelegatedIntent.fromWalletPresentation`'s input, so an agent holding
   * the key it names can spend it. Holding it without that key spends nothing.
   */
  intent?: { presentation: string; disclosures: string[] };
}

/**
 * The product ids an AP2 open Checkout Mandate authorizes, from its `checkout.line_items`.
 *
 * The constraint holds one REQUIREMENT per product — each naming the items that satisfy it —
 * so the ids come from `acceptable_items`. Returns `undefined` when no mandate carries the
 * constraint, which leaves the grant on its `allow` bounds alone (the page-mode behaviour).
 */
function signedSkusFrom(mandates?: Array<Record<string, unknown>>): string[] | undefined {
  for (const mandate of mandates ?? []) {
    const constraints = mandate.constraints;
    if (!Array.isArray(constraints)) continue;
    const lineItems = constraints.find(
      (c): c is { type: string; items?: Array<{ acceptable_items?: Array<{ id?: unknown }> }> } =>
        typeof c === "object" && c !== null && (c as { type?: unknown }).type === "checkout.line_items",
    );
    const ids = (lineItems?.items ?? [])
      .flatMap((requirement) => requirement.acceptable_items ?? [])
      .map((item) => item.id)
      .filter((id): id is string => typeof id === "string");
    if (ids.length > 0) return ids;
  }
  return undefined;
}

export interface SpendItems {
  /** Durable per-purchase key — a safe retry replays the SAME outcome (`replayed: true`). */
  idempotencyKey: string;
  items: Array<{ sku: string; qty?: number }>;
}

/** A grant record — one per `create()`, keyed by id (never process-global per grant). */
interface GrantRecord {
  id: string;
  status: GrantStatus;
  /** What agent-signed purchases have drawn, in minor units. An agent-key grant has no engine, so
   *  this is its ledger: `usage()` and the purchase verifier both read it. */
  agentSpentMinor?: number;
  agentUses?: number;
  opts: CreateGrantOptions;
  /** When the grant was opened (ISO 8601) — part of the signed bounds (spec 012). */
  createdAt: string;
  /** A per-grant random salt folded into the signed bounds (spec 012, bounds.ts). */
  boundsNonce: string;
  /** Minted at AUTHORIZE time (the intent is sealed when the human approves, not before). */
  engine?: DelegatedGrant;
  /** The agent keypair a device-mode grant delegates to, minted at CREATE time.
   *
   *  It has to exist before the human is asked to sign, because AP2 names it in the mandates'
   *  `cnf` and the human's signature covers those bytes. The same keypair is then handed to
   *  the engine at authorization, so the key that was authorized is the key that can spend —
   *  minting a fresh one there would seal a grant whose spending authority nobody approved. */
  delegateKeys?: Awaited<ReturnType<typeof generateDelegate>>;
  /** The key the AGENT holds, when the grant was created with `agentKey` (spec 014, FR-5) — the
   *  public half only. Present ⇒ `delegateKeys` is absent and no engine is ever sealed. */
  agentKey?: DelegateJwk;
  /** The age claim the human proved before authorizing, held until the grant seals it into the
   *  intent (#172). Writable ONLY while the grant is pending — see `_recordAgeProof`. */
  ageProof?: SealedAgeProof;
  /** The loyalty membership the human proved before authorizing, same lifecycle (#172). */
  membershipProof?: SealedMembershipProof;
  /** Device-signature evidence (spec 012) — present once a device-mode grant authorizes. */
  mandate?: GrantMandateEvidence;
  /** The content-addressed Intent Mandate id (the engine's id) a device spend references. */
  mandateId?: string;
  /**
   * The product ids the SIGNED mandate names, read back out of it at authorization.
   *
   * `allow` bounds are evaluated against the LIVE catalog, so a category grant widens whenever
   * the catalog does. That is fine for a page-approved grant — nobody signed a list. It is not
   * fine here: the human's wallet signed `checkout.line_items`, a concrete set of products, and
   * a product added to an allowed category afterwards is not in it. Spending it would be
   * spending outside the signature.
   *
   * Absent ONLY on a page-approved grant. `_authorizeDevice` refuses to seal a device grant
   * whose evidence names no list, so "device-signed and unbounded" is not a reachable state.
   */
  signedSkus?: string[];
  /** Idempotent spend cache: key → the door already returned (a retry replays it). */
  cache: Map<string, SpendDoor>;
}

export interface GrantsDeps {
  walletOrigin: string;
  /** The priced catalog (dollars) — the ONE price source; also read by the `allow` bounds. */
  catalog?: Record<string, CatalogEntry>;
  /** Stable secret sealing the intent-sign reader context (spec 012). Defaults to a
   *  per-instance random key — fine because grant records are in-memory / process-local. */
  signingKey?: string;
  /** Stable reader identity the intent-sign request presents (absent ⇒ per-request self-signed). */
  readerIdentity?: ReaderIdentity;
  /** Host brand for the signing page (absent ⇒ the built-in look; never brands the trust line). */
  branding?: Branding;
  /** Your loyalty programme's discount, as a percentage (e.g. `10`). Setting it OPTS IN: the
   *  page grows a "present your membership" step, and a grant the human proves one on prices
   *  every unattended purchase at this rate (#172). Absent ⇒ no membership step anywhere and
   *  every grant prices at full catalog price, exactly as before. The rate is SEALED into each
   *  grant when it authorizes, so changing it here never re-prices a grant already authorized. */
  loyaltyDiscountPct?: number;
  /** This gate's AP2 issuer: the agent-signed purchase routes quote carts with it and verify them
   *  against its checkout key. Absent ⇒ those routes answer `not-authorized` (nothing to quote with). */
  ap2?: Ap2Issuer;
  /** Present ⇒ the host opted in to agent-signed purchase routes (`agents: { trust }`) and this is the
   *  shared completion path they finish through. Absent ⇒ `grants.serve(app)` registers none of them. */
  agentPurchases?: AgentPurchaseDeps;
}

const genGrantId = (): string => `grant_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

/** Recursively freeze a plain-data object (the sealed grant bounds — arrays included). */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** Convert plain dollars to integer cents (issue #104, fix 2). The public API stays plain
 *  dollars; internally the catalog + per-grant caps are cents, so every engine comparison is
 *  exact integers and an exact-budget spend on non-round prices ($4.90 × 3 == $14.70) is not
 *  lost to binary float drift (14.700000000000001 > 14.7). A genuinely sub-cent input (e.g.
 *  $0.006, $1.005) is REJECTED with a clear error rather than silently rounded to a different
 *  value (Codex P2): the smallest representable unit is one cent.
 *
 *  The arithmetic itself is NOT here. It lives in `ap2/money.ts`, the one converter in the
 *  package, so that a cap this file accepts and an amount an AP2 mandate signs can never be
 *  derived by two different sets of rules — which is security invariant 3 (the line sum, the
 *  order total and the signed amount must agree on every payment path) one level up. This
 *  wrapper adds only the grants-specific wording. */
function toCents(dollars: number, what = "amount"): number {
  try {
    return toMinorUnits(dollars, "USD");
  } catch (err) {
    if (err instanceof AmountError && err.code === "sub-unit") {
      throw new Error(
        `[credentagent] grants: ${what} $${dollars} has sub-cent precision; the smallest unit is one cent (round it, or use whole cents).`,
        { cause: err },
      );
    }
    throw new Error(
      `[credentagent] grants: ${what} $${dollars} is not an amount this gate can hold — ${(err as Error).message}`,
      { cause: err },
    );
  }
}

/** A LIVE cents view over the plain-dollar catalog (issue #104 fix 2; Codex P1). The engine
 *  reads each item on demand, so WRAPPING the catalog (rather than snapshotting it) preserves
 *  the pre-#135 per-read behaviour: a host that re-prices an item in memory, or adds one, is
 *  honoured at the very next spend — and the sealed per-grant cap is enforced against the LIVE
 *  price, not a stale one. Category is preserved for the `allow` bounds (which read the dollar
 *  catalog directly). A sub-cent price throws when it is priced, the same class as an unknown item. */
function centsCatalogView(catalog: Record<string, CatalogEntry>): Record<string, CatalogEntry> {
  return new Proxy(catalog, {
    get(target, prop, receiver) {
      if (typeof prop !== "string") return Reflect.get(target, prop, receiver);
      const entry = target[prop];
      if (entry === undefined) return undefined;
      const priced = (p: number) => toCents(p, `price of "${prop}"`);
      return typeof entry === "number" ? priced(entry) : { ...entry, price: priced(entry.price) };
    },
  });
}

export class Grants {
  private readonly records = new Map<string, GrantRecord>();
  private readonly locks = new KeyedMutex();
  private gate?: DelegatedGate;
  private served = false;
  /** Stable secret that seals the intent-sign reader context (spec 012). */
  readonly signingSecret: string;

  /** The configured loyalty rate, or undefined when the host runs no programme (#172). Read by
   *  the page and the grant-credential rail to decide whether a membership step exists at all.
   *  Fail-closed on a nonsensical configuration rather than offer a rate that can't be honoured:
   *  a discount must be a real percentage strictly between 0 and 100. */
  get _loyaltyDiscountPct(): number | undefined {
    const pct = this.deps.loyaltyDiscountPct;
    return typeof pct === "number" && Number.isFinite(pct) && pct > 0 && pct < 100 ? pct : undefined;
  }

  constructor(private readonly deps: GrantsDeps) {
    this.signingSecret = deps.signingKey ?? globalThis.crypto.randomUUID();
  }

  /** What a delegated order records of its grant (`CompletedOrder.grantRef`, and `grant.ref`): a keyed hash
   *  of the grant id. The id is a capability (it opens the grant's routes), so the record that is served by
   *  order id must not hold it; without this store's secret the value cannot be turned back into an id. */
  _refOf(grantId: string): string {
    return createHmac("sha256", this.signingSecret).update(`grant-ref:${grantId}`).digest("hex").slice(0, 24);
  }

  /** What the agent-signed purchase routes need: the issuer, this store's origin and the priced catalog. */
  get purchaseConfig(): { walletOrigin: string; catalog: Record<string, CatalogEntry>; ap2?: Ap2Issuer; agentPurchases?: AgentPurchaseDeps } {
    return {
      walletOrigin: this.deps.walletOrigin,
      catalog: this.deps.catalog ?? {},
      ...(this.deps.ap2 ? { ap2: this.deps.ap2 } : {}),
      ...(this.deps.agentPurchases ? { agentPurchases: this.deps.agentPurchases } : {}),
    };
  }

  /** Run `fn` as the only operation on this grant — verify-then-commit for an agent purchase is ONE
   *  unit, so two concurrent proofs cannot both fit a budget that holds one. */
  _exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return this.locks.run(id, fn);
  }

  /** Minor units and uses already drawn by agent-signed purchases (what `verifyDelegatedPurchase`
   *  reads as `spent`). Keyed by the grant, never process-global. */
  _agentSpent(id: string): { amount: number; uses: number } {
    const rec = this.records.get(id);
    return { amount: rec?.agentSpentMinor ?? 0, uses: rec?.agentUses ?? 0 };
  }

  /** Commit one verified agent purchase. Call only inside {@link _exclusive}, after verification. */
  _commitAgentDraw(id: string, minor: number): void {
    const rec = this.records.get(id);
    if (!rec) return;
    rec.agentSpentMinor = (rec.agentSpentMinor ?? 0) + minor;
    rec.agentUses = (rec.agentUses ?? 0) + 1;
  }

  /** Give back a draw whose order could not be recorded. Call only inside {@link _exclusive}. */
  _releaseAgentDraw(id: string, minor: number): void {
    const rec = this.records.get(id);
    if (!rec) return;
    rec.agentSpentMinor = Math.max(0, (rec.agentSpentMinor ?? 0) - minor);
    rec.agentUses = Math.max(0, (rec.agentUses ?? 0) - 1);
  }

  /** Config the rails `grants.serve(app)` registers read — the intent-sign rail (spec 012) and
   *  the grant-credential rail (#172). One object, so a page and its ceremonies can never be
   *  configured differently. */
  get railConfig(): { walletOrigin: string; secret: string; readerIdentity?: ReaderIdentity; branding?: Branding; loyaltyDiscountPct?: number } {
    const loyaltyDiscountPct = this._loyaltyDiscountPct;
    return {
      walletOrigin: this.deps.walletOrigin,
      secret: this.signingSecret,
      ...(this.deps.readerIdentity ? { readerIdentity: this.deps.readerIdentity } : {}),
      ...(this.deps.branding ? { branding: this.deps.branding } : {}),
      ...(loyaltyDiscountPct != null ? { loyaltyDiscountPct } : {}),
    };
  }

  /**
   * Everything the intent-sign rail needs to build the AP2 Mandate Content for a grant, all of
   * it from the SERVER's record (spec 014). `null` when the grant is unknown, or when it has no
   * delegate key — a grant with no agent key to name in `cnf` cannot be delegated at all, and
   * saying so here is better than minting a mandate bound to nothing.
   *
   * `mandateExp` is the grant's own expiry when it has one. Without one it falls back to a year
   * from creation, because AP2 requires an expiry and a mandate that never expires is worse
   * than one whose horizon the caller can read. A grant that shows the human no expiry and then
   * signs a one-year one is a gap in the approve page, recorded in spec 014.
   */
  _intentSignInputsFor(id: string): { bounds: IntentBoundsInput; delegate: { kty: "EC"; crv: "P-256"; x: string; y: string }; agentHeld: boolean; mandateExp: number; allowedSkus: string[] } | null {
    const bounds = this._boundsInputFor(id);
    // The key minted at CREATION for a device-mode grant — or the agent's own, when it brought one
    // (FR-5). Not the engine's: the engine does not exist until the grant is authorized, and by
    // then the human has already signed.
    const rec = this.records.get(id);
    const delegate = rec?.delegateKeys?.delegate ?? rec?.agentKey;
    // Both the request and the verify hop take the product list from HERE, so the mandates the
    // wallet is asked to sign and the mandates `/verify` rebuilds can never differ.
    const allowedSkus = this._allowedSkusFor(id);
    if (!bounds || !delegate || !allowedSkus || allowedSkus.length === 0) return null;
    const expiresAt = bounds.expiresAt ? Date.parse(bounds.expiresAt) : NaN;
    const fallback = Date.parse(bounds.createdAt) + 365 * 24 * 60 * 60 * 1000;
    return {
      bounds,
      delegate,
      // The agent spends this permission at a merchant, whose chain verifier is strict about how the
      // wallet typed its hop — so the signing page must be just as strict.
      agentHeld: rec?.agentKey !== undefined,
      mandateExp: Math.floor((Number.isFinite(expiresAt) ? expiresAt : fallback) / 1000),
      allowedSkus,
    };
  }

  /**
   * The agent public key the SEALED ENGINE will spend with, once the grant is authorized.
   *
   * On a device-signed grant this must be the same key `_intentSignInputsFor` put in the
   * mandates' `cnf`, because that is the key the human's signature covers. They are minted in
   * two different places and handed across one seam, so the test that pins them together needs
   * to read both ends. `null` before authorization, or for a grant with no engine.
   */
  _engineDelegateFor(id: string): DelegateJwk | null {
    return this.records.get(id)?.engine?.delegate ?? null;
  }

  /**
   * The concrete product ids this grant may buy — the value AP2's `checkout.line_items`
   * constraint carries.
   *
   * A grant bounded by CATEGORY names no products, and emitting its empty `skus` list straight
   * into the mandate said "nothing may be bought" (the constraint's own meaning) for a grant the
   * human had approved for a whole category. The categories are scanned against the catalog
   * here, the same way the approve page's age disclosure already scans them, so what the mandate
   * says matches what the page said and what `spend()` enforces.
   *
   * AGE-RESTRICTED ITEMS ARE OMITTED UNLESS THE HUMAN PROVED FOR THEM (#172). `spend()` refuses
   * an age-restricted line with `step-up` whenever the sealed proof does not cover it, so listing
   * those skus here would mint a mandate that authorizes MORE than the gate will ever honour —
   * the human signs "your agent may buy the whiskey", the agent is then refused every time. The
   * signature has to say exactly what is spendable, so the same `ageProofCovers` predicate the
   * spend path runs decides membership here. A grant gains nothing by omission: proving the age
   * BEFORE signing puts the items back, which is the order the page presents them in.
   *
   * `null` when the set cannot be determined — no catalog to scan. A caller MUST refuse to mint
   * rather than fall back to an empty list, which would authorize nothing while looking like a
   * grant.
   */
  _allowedSkusFor(id: string): string[] | null {
    const rec = this.records.get(id);
    if (!rec) return null;
    const catalog = this.deps.catalog;
    if (!catalog || Object.keys(catalog).length === 0) return null;
    return Object.keys(catalog)
      .filter((sku) => skuAllowed(rec.opts.allow, sku, catalog))
      .filter((sku) => {
        const minAge = minAgeOf(catalog[sku]);
        // A 0 / absent threshold is an unrestricted product; only a positive one needs a proof.
        if (typeof minAge !== "number" || !(minAge > 0)) return true;
        return ageProofCovers(rec.ageProof, minAge);
      })
      .sort();
  }

  /** The grant's signed BOUNDS (spec 012) — assembled from the SERVER's record, never the
   *  client. `null` when the grant is unknown. The intent-sign rail re-derives boundsHash
   *  from this at /verify and requires equality with the value sealed at /request. */
  _boundsInputFor(id: string): IntentBoundsInput | null {
    const rec = this.records.get(id);
    if (!rec) return null;
    return {
      grantId: rec.id,
      merchant: rec.opts.merchant,
      budget: rec.opts.budget,
      perSpend: rec.opts.perSpend,
      ...(rec.opts.allow ? { allow: rec.opts.allow } : {}),
      createdAt: rec.createdAt,
      // The credentials the human presented before signing are TERMS of the grant, and the page
      // shows them — so they ride the signed bytes (#172). Taken from the SERVER's record, like
      // every other field here; a claim recorded between /request and /verify changes the hash
      // and the signature stops verifying, rather than silently riding a signature the human
      // gave for different terms.
      ...(rec.ageProof ? { ageProof: { provenAge: rec.ageProof.provenAge, ...(rec.ageProof.expiresAt ? { expiresAt: rec.ageProof.expiresAt } : {}) } } : {}),
      ...(rec.membershipProof
        ? { membershipProof: { membershipNumber: rec.membershipProof.membershipNumber, discountPct: rec.membershipProof.discountPct } }
        : {}),
      nonce: rec.boundsNonce,
    };
  }

  private engineGate(): DelegatedGate {
    if (!this.deps.catalog) {
      throw new Error(
        "[credentagent] grants needs a priced catalog: new CredentAgent({ catalog: { coffee: 18, wine: { price: 21, minAge: 21 } } })",
      );
    }
    // The engine runs in integer cents (fix 2) via a LIVE cents view — not a snapshot — so a host
    // that re-prices an item in memory is honoured at the next spend and the sealed cap is enforced
    // against the live price (Codex P1). Per-grant caps convert at authorize (the sealed bounds
    // don't move); each spend's amount converts back to dollars for the door.
    this.gate ??= new DelegatedGate({ catalog: centsCatalogView(this.deps.catalog) });
    return this.gate;
  }

  /**
   * Serve the approve/deny page at each grant's `approveUrl` (`/credentagent/grants/:id`) —
   * so the documented create-and-send-the-link flow actually works. Idempotent per instance.
   * The page is the demo stand-in for the wallet ceremony; it calls the same seams (#71).
   */
  serve(app: unknown): void {
    if (this.served) return;
    serveGrants(app as GrantsApp, this);
    this.served = true;
  }

  /** Open a grant awaiting the human's one-time approval. Returns immediately (status "pending"). */
  async create(opts: CreateGrantOptions): Promise<Grant> {
    this.engineGate(); // fail fast on a missing catalog at create, not first spend
    // Reject sub-cent caps at configuration — the earliest + clearest point (Codex P2); never
    // silently round the very amount the human is about to approve.
    toCents(opts.budget, "budget");
    toCents(opts.perSpend, "perSpend");
    const id = genGrantId();
    // SNAPSHOT + FREEZE the bounds at create (a P1 on #112): the record and the exposed handle
    // share this immutable copy, so neither a caller mutating `grant.allow` nor the original
    // options object can widen what the human approved after the fact.
    // Resolve `signing` HERE, once, so every downstream branch reads a concrete mode and the
    // default lives in exactly one place. Sealed with the rest of the bounds: how the human
    // authorizes is part of what they authorize, and is frozen against later widening.
    const sealed: CreateGrantOptions = deepFreeze(structuredClone({ ...opts, signing: opts.signing ?? "device" }));
    const agentKey = opts.agentKey === undefined ? undefined : agentPublicKey(opts.agentKey, sealed.signing as GrantSigning);
    const rec: GrantRecord = {
      id,
      status: "pending",
      opts: sealed,
      // The bounds a device signs over (spec 012): a creation timestamp + a random salt, so
      // re-creating identical bounds still hashes distinctly. Minted for every grant (inert
      // for page mode — it never computes boundsHash).
      createdAt: new Date().toISOString(),
      boundsNonce: globalThis.crypto.randomUUID(),
      // Device-signed grants only: the key the human signs over (see the field's own note). The
      // RESOLVED mode, not the raw option — a grant that leaves `signing` out is a device grant too,
      // and without this key its phone ceremony could never start. When the agent brought
      // its own key, the gate makes none: it never holds the agent's private half (FR-5).
      ...(agentKey ? { agentKey } : sealed.signing === "device" ? { delegateKeys: await generateDelegate() } : {}),
      cache: new Map(),
    };
    this.records.set(id, rec);
    return this.view(rec);
  }

  /** Rehydrate a grant handle by id (the authorize-now / spend-later process boundary). */
  async retrieve(id: string): Promise<Grant | null> {
    const rec = this.records.get(id);
    return rec ? this.view(rec) : null;
  }

  /**
   * The authorize seam — TODAY called by the demo approve page; the wallet key-signing ceremony
   * (roadmap #71) calls the SAME seam. Seals the intent (mints the engine grant) on approval.
   * A denied/revoked grant can never be authorized after the fact (terminal states).
   */
  async _authorize(id: string): Promise<boolean> {
    // Serialized per grant (fix 1): the pending→authorized transition can't interleave with a
    // concurrent revoke/deny or a second approve, so a stopped grant is never resurrected and a
    // double-approve seals exactly one intent. Caps go to the engine in cents (fix 2).
    return this.locks.run(id, async () => {
      const rec = this.records.get(id);
      if (!rec || rec.status !== "pending") return false;
      // A device-mode grant NEVER authorizes through the page-approve seam (spec 012, FR-3):
      // only a verified device signature (_authorizeDevice) can seal it. Refuse here — the
      // grant stays pending — so "signed by the device first" cannot be side-stepped by
      // clicking the old approve button. (Bypass test (d) deletes this guard.)
      if (rec.opts.signing === "device") return false;
      rec.engine = await this.engineGate().preApprove({
        merchant: rec.opts.merchant,
        perOrder: toCents(rec.opts.perSpend),
        total: toCents(rec.opts.budget),
        description:
          rec.opts.description ?? `Up to $${rec.opts.budget} at ${rec.opts.merchant}, $${rec.opts.perSpend}/purchase`,
        // Whatever age claim the human proved BEFORE tapping Approve is sealed with the bounds
        // (#172) — one atomic act of consent, covered by the content-addressed intentId.
        ...(rec.ageProof ? { ageProof: rec.ageProof } : {}),
        ...(rec.membershipProof ? { membershipProof: rec.membershipProof } : {}),
      });
      rec.status = "authorized";
      return true;
    });
  }

  /**
   * The age seam (#172) — called by the grant-credential rail when the human's wallet proves an
   * over-age claim, BEFORE the grant authorizes (before the Approve tap in page mode, before the
   * signature in device mode). The wallet ceremony and the instant-demo path both land here;
   * neither may pass a threshold of its own choosing (the rail re-derives it from the catalog).
   *
   * PENDING ONLY, and serialized with the rest of the lifecycle: an already-authorized grant can
   * never gain a capability the human didn't approve, and a proof can't race the approve tap.
   * Returns false when the grant is unknown or past pending — the caller surfaces that, it is
   * never a silent no-op.
   */
  async _recordAgeProof(id: string, proof: { provenAge: number; expiresAt?: string }): Promise<boolean> {
    return this.locks.run(id, async () => {
      const rec = this.records.get(id);
      if (!rec || rec.status !== "pending") return false;
      if (typeof proof.provenAge !== "number" || !Number.isFinite(proof.provenAge) || proof.provenAge <= 0) return false;
      // Keep the STRICTEST proof if the human verifies twice — a second, weaker ceremony must
      // never lower what the first one established.
      if (rec.ageProof && rec.ageProof.provenAge >= proof.provenAge) return true;
      rec.ageProof = {
        provenAge: proof.provenAge,
        verifiedAt: new Date().toISOString(),
        ...(proof.expiresAt ? { expiresAt: proof.expiresAt } : {}),
        // HONESTY: the wire crypto is real, the issuer trust anchor is not (#14).
        trust_level: "presence-only-demo",
      };
      return true;
    });
  }

  /**
   * The membership seam (#172) — called by the grant-credential rail when the human's wallet
   * discloses a loyalty membership, BEFORE the grant authorizes. Its effect is the mirror of the
   * age proof's: where age UNLOCKS items, this LOWERS the price of every purchase the agent
   * later makes under the grant.
   *
   * PENDING ONLY and serialized with the rest of the lifecycle, for the same reason: an already
   * authorized grant must never gain terms the human didn't authorize. The rate is taken from
   * THIS instance's configuration and sealed with the claim — never from the request — so a
   * later config change cannot re-price a grant that is already sealed.
   */
  async _recordMembershipProof(id: string, proof: { membershipNumber: string }): Promise<boolean> {
    return this.locks.run(id, async () => {
      const rec = this.records.get(id);
      if (!rec || rec.status !== "pending") return false;
      const discountPct = this._loyaltyDiscountPct;
      // No programme configured ⇒ there is no rate to seal, so there is nothing to record.
      if (discountPct === undefined) return false;
      // Invariant 5: a real, non-empty membership id — never a bare "a token was present".
      if (typeof proof.membershipNumber !== "string" || proof.membershipNumber.trim() === "") return false;
      rec.membershipProof = {
        membershipNumber: proof.membershipNumber,
        discountPct,
        verifiedAt: new Date().toISOString(),
        // HONESTY: the wire crypto is real, the issuer trust anchor is not (#14).
        trust_level: "presence-only-demo",
      };
      return true;
    });
  }

  /**
   * The DEVICE authorize seam (spec 012) — called by the intent-sign rail's /verify ONLY
   * after it verified the wallet's device signature over this grant's exact bounds. Seals the
   * engine with the evidence's trust level (relayed verbatim — the gate never upgrades it) and
   * records the mandate. A page-mode grant, or a grant not pending, is refused — so a
   * device-signed authorization can never be forged around the verified-evidence path.
   */
  async _authorizeDevice(id: string, evidence: GrantMandateEvidence): Promise<boolean> {
    return this.locks.run(id, async () => {
      const rec = this.records.get(id);
      if (!rec || rec.status !== "pending" || rec.opts.signing !== "device") return false;

      // FAIL CLOSED before anything is sealed. What a device grant may buy is the list its
      // mandate names; evidence that carries no list leaves nothing to hold the grant to, and
      // `allowed()` would quietly fall back to the live catalog — which is the drift this
      // freezing exists to stop. `/verify` always reports the list today, so this is not
      // reachable from the rail; it is here so that it stays unreachable.
      const signedSkus = signedSkusFrom(evidence.mandates);
      if (!signedSkus || signedSkus.length === 0) return false;

      // The agent holds this grant's key (FR-5): there is nothing for the gate to spend with, so no
      // engine is sealed. The signed permission is recorded, and the agent spends it — with
      // `DelegatedIntent`, at the merchant, checked by `verifyDelegatedPurchase`. An engine made here
      // would need a key, and a key made here is one the person never signed for.
      if (rec.agentKey) {
        if (!evidence.intent) return false; // nothing for the agent to spend — fail closed
        rec.status = "authorized";
        rec.mandate = evidence;
        rec.signedSkus = signedSkus;
        return true;
      }

      rec.engine = await this.engineGate().preApprove({
        merchant: rec.opts.merchant,
        perOrder: toCents(rec.opts.perSpend),
        total: toCents(rec.opts.budget),
        description:
          rec.opts.description ?? `Up to $${rec.opts.budget} at ${rec.opts.merchant}, $${rec.opts.perSpend}/purchase`,
        // THE key the human signed over. Minting a fresh one here would seal a grant whose
        // spending authority the human never authorized.
        ...(rec.delegateKeys ? { delegateKeys: rec.delegateKeys } : {}),
        // Honesty carried in the SEALED record: real consent + the attested trust level.
        presence: "delegated",
        trustLevel: evidence.trustLevel,
        // The credentials the human proved BEFORE signing ride the sealed bounds too (#172) —
        // and, because they are part of `canonicalIntentBounds`, the device signature covers
        // them: the wallet signed the exact terms the page showed, proofs included.
        ...(rec.ageProof ? { ageProof: rec.ageProof } : {}),
        ...(rec.membershipProof ? { membershipProof: rec.membershipProof } : {}),
      });
      rec.status = "authorized";
      rec.mandate = evidence;
      rec.mandateId = rec.engine.id;
      // Read out of the mandate rather than recomputed — a value recomputed from the catalog
      // would drift with it, which is the whole problem. `/verify` already required the
      // signature to cover these bytes.
      rec.signedSkus = signedSkus;
      return true;
    });
  }

  /** The deny seam — the human rejected the approve screen. Terminal (spec FR-007). */
  async _deny(id: string): Promise<boolean> {
    return this.locks.run(id, async () => {
      const rec = this.records.get(id);
      if (!rec || rec.status !== "pending") return false;
      rec.status = "denied";
      return true;
    });
  }

  /** Is this sku inside the grant's `allow` bounds? Fail-closed: with bounds set, an unknown or
   *  uncategorized item does NOT pass. No bounds ⇒ everything in the catalog is allowed.
   *  Delegates to the SHARED predicate the approve page's age disclosure reads (grants-age.ts),
   *  so what the page says a grant covers is exactly what this enforces (#172).
   *
   *  A device-signed grant is bounded by BOTH: the live `allow` bounds AND the frozen list its
   *  mandate names. Whichever is narrower wins, which is the signed one whenever the catalog has
   *  grown since. */
  private allowed(rec: GrantRecord, sku: string): boolean {
    if (rec.signedSkus && !rec.signedSkus.includes(sku)) return false;
    return skuAllowed(rec.opts.allow, sku, this.deps.catalog ?? {});
  }

  private view(rec: GrantRecord): Grant {
    const spend = async ({ idempotencyKey, items }: SpendItems): Promise<SpendDoor> =>
      // Serialized per grant (fix 1): the idempotency-cache read and the engine draw commit run
      // as ONE unit, so two concurrent SAME-key spends collapse to one charge with a clean replay
      // for the loser — never a spurious `revoked` (which is what the engine's lost atomic
      // single-use looks like out of order). Distinct-key spends serialize too and each commits
      // atomically. (Issue #104, fix 1 — ported from the closed PR #106.)
      this.locks.run(rec.id, async (): Promise<SpendDoor> => {
        // Malformed input refuses BEFORE the key is consulted or consumed (P2 on #112): the engine
        // prices exactly one item, so a multi-item array must not silently drop items past the first.
        if (!Array.isArray(items) || items.length !== 1) return { ok: false, code: "invalid-request" };
        // A fractional qty would price at a fraction of the item — half a coffee at half price (#286).
        // The engine (`DelegatedGrant.spend`) refuses it too, as `invalid-amount`; here it refuses before the
        // key is consumed. A whole zero or negative qty stays `invalid-amount`: it prices at or below 0.
        const qty0 = items[0]?.qty;
        if (qty0 !== undefined && !Number.isInteger(qty0)) return { ok: false, code: "invalid-request" };

        // Idempotent replay FIRST — a safe retry echoes the original outcome, SUCCESS OR REFUSAL
        // (P2 on #112: replaying only successes let a refused key be repurposed with a cheaper item).
        const cached = rec.cache.get(idempotencyKey);
        if (cached) return { ...cached, replayed: true };

        // Status gates the spend (FR-007): only an authorized grant spends. Fail-closed —
        // pending/denied never reach the engine; revoked is ALSO re-checked by the engine's
        // ledger at settle (revoke-wins, even for an in-flight spend). Deliberately UNCACHED:
        // status legitimately transitions (pending → authorized), so a retry after approval
        // must proceed — unlike engine/bounds refusals, which are final for that key.
        // A grant whose key the agent holds is never spent here — the gate has no key to spend it
        // with (FR-5). Said by name, before the status, so an agent learns where to spend it.
        if (rec.agentKey) return { ok: false, code: "agent-held-key" };
        if (rec.status !== "authorized" || !rec.engine) {
          return { ok: false, code: rec.status === "revoked" ? "revoked" : "not-authorized" };
        }

        // The `allow` bounds — WHAT may be bought (invariant 1: enforced here, server-side,
        // before any engine work; the sealed caps then bound HOW MUCH). Refusal is cached like
        // any engine outcome — a refused key can't be re-tried with a different item.
        const { sku, qty = 1 } = items[0];
        if (!this.allowed(rec, sku)) {
          const refusal: SpendDoor = { ok: false, code: "not-allowed" };
          rec.cache.set(idempotencyKey, refusal);
          return refusal;
        }

        const r = await rec.engine.spend({ idempotencyKey, item: sku, quantity: qty });
        // The engine runs in cents (fix 2); convert its amount/remaining back to the plain-dollar
        // public surface. Division by 100 of an integer-cent value is exact for any cent amount.
        const door: SpendDoor = r.ok
          ? {
              ok: true,
              amount: r.amount / 100,
              remaining: r.remaining / 100,
              replayed: false,
              authorization: "delegated",
              ...(r.delegationId ? { delegationId: r.delegationId } : {}),
              // Trace the spend to the signed Intent Mandate (spec 012, FR-5) — device grants only.
              ...(rec.mandate && rec.mandateId ? { mandate: { id: rec.mandateId, boundsHash: rec.mandate.boundsHash } } : {}),
            }
          : { ok: false, code: CODE_MAP[r.reason ?? ""] ?? "refused", remaining: r.remaining / 100, ...(r.retryable ? { retryable: r.retryable } : {}) };
        rec.cache.set(idempotencyKey, door);
        return door;
      });

    return {
      id: rec.id,
      ref: this._refOf(rec.id),
      get status() {
        return rec.status;
      },
      approveUrl: `${this.deps.walletOrigin}/credentagent/grants/${rec.id}`,
      merchant: rec.opts.merchant,
      budget: rec.opts.budget,
      perSpend: rec.opts.perSpend,
      allow: rec.opts.allow,
      description: rec.opts.description,
      signing: rec.opts.signing as GrantSigning, // resolved + sealed at create()
      // A grant the agent's key spends has no engine; once its human signed, that consent was real.
      presence: rec.engine?.presence ?? (rec.agentKey && rec.mandate ? "delegated" : "delegated-demo"),
      ...(rec.agentKey ? { agentKey: rec.agentKey } : {}),
      // Derived HERE, from the products the bounds NAME, read against the live catalog — never
      // reported by the agent (#172). Re-derived per handle read, so a catalog change shows up at
      // the next `retrieve()`. Disclosure, not the control.
      ageScope: ageScopeFor(rec.opts.allow, this.deps.catalog),
      // The sealed intent is the authority once authorized; before that, the pending record's
      // claim is what the page reflects back to the human.
      ageProof: rec.engine?.ageProof ?? rec.ageProof,
      membershipProof: rec.engine?.membershipProof ?? rec.membershipProof,
      // The trust axis carries the honesty (spec 012): a device-signed grant relays the
      // evidence's level ("device-signed", or a verifier's attested level); page mode stays
      // "server-issued-demo". The TYPE, not copy, tells the two apart (FR-3).
      trustLevel: rec.mandate?.trustLevel ?? rec.engine?.trustLevel ?? "server-issued-demo",
      // The device-signature evidence (spec 012) — present only once a device grant is signed.
      ...(rec.mandate
        ? {
            mandate: {
              boundsHash: rec.mandate.boundsHash,
              signedAt: rec.mandate.signedAt,
              credentialType: rec.mandate.credentialType,
              verifiedBy: rec.mandate.verifiedBy,
              // The terms themselves. `view()` rebuilds `mandate` field by field, so a field the
              // record gained but this projection did not silently never reaches a caller — which
              // is how these were still invisible after `/verify` started passing them on.
              ...(rec.mandate.mandates ? { mandates: rec.mandate.mandates } : {}),
              // Only for a grant whose key the agent holds — the one case anybody can spend it.
              ...(rec.agentKey && rec.mandate.intent ? { intent: rec.mandate.intent } : {}),
            },
          }
        : {}),
      usage: async (): Promise<GrantUsage> => {
        const budget = rec.opts.budget;
        // Before authorize there is no engine ledger yet: nothing has been drawn, so the
        // full budget is available. After authorize (incl. once revoked) the engine's
        // committed-draws ledger is the authority — convert its cents back to dollars. A grant
        // whose key the agent holds has no engine: its ledger is `agentSpentMinor`, in cents, so
        // subtract in cents (dollars would give 91.96000000000001).
        if (!rec.engine) {
          const spentMinor = rec.agentSpentMinor ?? 0;
          return { budget, spent: spentMinor / 100, remaining: (toCents(budget) - spentMinor) / 100 };
        }
        const { spent, remaining } = await rec.engine.usage();
        return { budget, spent: spent / 100, remaining: remaining / 100 };
      },
      spend,
      revoke: async () => {
        // Revoke the engine's ledger IMMEDIATELY — OUTSIDE the per-grant queue — so a spend
        // already in flight sees it at its atomic settle-time re-check and is refused: revoke
        // wins even mid-spend (spec 009 FR §136–140; Codex P1). Holding the mutex across the
        // in-flight spend and revoking inside it would queue the revoke behind that spend and let
        // it settle first. Ledger `revoke()` is idempotent, so the serialized re-revoke is safe.
        if (rec.engine) await rec.engine.revoke();
        // Flip status + catch an authorize that raced us (it may seal a NEW engine after the line
        // above) — serialized against _authorize so a revoked grant is never left spendable.
        await this.locks.run(rec.id, async () => {
          if (rec.engine) await rec.engine.revoke();
          rec.status = "revoked";
        });
      },
    };
  }
}

/** The grant handle `create()`/`retrieve()` return — status + the two verbs. */
export interface Grant {
  id: string;
  /** What a delegated order records of this grant (`order.completion.grantRef`): match it to find "which
   *  grant paid this order". Unlike `id` it opens nothing, so it is safe in a record served by order id. */
  readonly ref: string;
  readonly status: GrantStatus;
  /** Where the human approves ONCE. Today a demo page the host serves; the wallet ceremony later. */
  approveUrl: string;
  /** The one merchant this grant is cryptographically scoped to (the sealed authorization record). */
  readonly merchant: string;
  budget: number;
  perSpend: number;
  allow?: GrantAllow;
  description?: string;
  /** How the human authorizes this grant (spec 012) — "device" (default: their wallet signs these
   *  exact bounds) or "page" (the click-to-approve stand-in, an explicit opt-in for demos/CI). */
  readonly signing: GrantSigning;
  /** When/how consent happened — "delegated-demo" until the wallet ceremony lands (honesty axis). */
  presence: string;
  /** How strongly the authorization is bound (honesty axis): "server-issued-demo" for page mode,
   *  "device-signed" once a device grant is wallet-signed (or a verifier's relayed level). */
  trustLevel: string;
  /** The age-restricted products these bounds NAME, so the page can say so before the human
   *  authorizes (#172). `{ minimumAge: null, items: [] }` when the grant names no restricted
   *  product. DISCLOSURE only: the spend-time refusal is unchanged. */
  readonly ageScope: GrantAgeScope;
  /** The age claim the human proved before authorizing, if they did (#172). Absent ⇒ an
   *  age-restricted purchase steps up. Read it to answer "may this grant buy that?" the way the
   *  gate does — pair it with `ageProofCovers(proof, requiredAge)`. */
  readonly ageProof?: SealedAgeProof;
  /** The loyalty membership the human proved before authorizing, if they did (#172). Present ⇒
   *  every purchase under this grant is priced at `discountPct` off, on every path. */
  readonly membershipProof?: SealedMembershipProof;
  /** The device-signature evidence — present ONLY once a device-mode grant is signed: the exact
   *  bounds the device signed (`boundsHash`), when, which credential type, and who verified.
   *  `mandates` is the AP2 Mandate Content the wallet signed — the TERMS, so "what did I
   *  authorize?" is answerable from the grant and not only from a digest. Absent on page-mode
   *  grants and unsigned device grants. */
  readonly mandate?: {
    boundsHash: string;
    signedAt: string;
    credentialType: string;
    verifiedBy: string;
    mandates?: Array<Record<string, unknown>>;
    /** The signed permission, for a grant created with `agentKey` — pass it to
     *  `DelegatedIntent.fromWalletPresentation` (from `/agent`) and spend it with that key. */
    intent?: { presentation: string; disclosures: string[] };
  };
  /** The agent's public key, when the grant was created with one (spec 014, FR-5). Such a grant
   *  spends with `DelegatedIntent` at the merchant; `spend()` here refuses `agent-held-key`. */
  readonly agentKey?: DelegateJwk;
  /** Live money read (dollars) for a display/projection — `{ budget, spent, remaining }`. Async
   *  because the engine's committed-draws ledger is the authority (it may be remote later); a
   *  pending grant reads `{ spent: 0, remaining: budget }`. Feeds {@link grantLifecycle}. */
  usage(): Promise<GrantUsage>;
  spend(input: SpendItems): Promise<SpendDoor>;
  revoke(): Promise<void>;
}

/**
 * The agent's PUBLIC key, checked at `create()` — the earliest point a wrong one can be named.
 *
 * A private JWK is refused outright: the whole point of `agentKey` is that the gate never holds the
 * agent's private half (FR-5), and accepting one "just this once" would put it in the merchant's
 * process. Device signing only — a page click binds nothing to a key.
 */
function agentPublicKey(jwk: DelegateJwk, signing: GrantSigning): DelegateJwk {
  if (signing !== "device") throw new Error('agentKey needs signing: "device" — the person\'s phone signs the permission that names it');
  if ("d" in (jwk as object)) throw new Error("agentKey must be the agent's PUBLIC key (agentKey.publicJwk) — the gate must never hold its private half");
  if (jwk?.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") {
    throw new Error("agentKey must be an EC P-256 public JWK — { kty, crv, x, y }");
  }
  try {
    importVerifyKey(jwk);
  } catch {
    throw new Error("agentKey is not a point on P-256");
  }
  // Exactly the four members a `cnf` carries, so the mandates the wallet signs are the same bytes
  // whatever else the caller's object had on it.
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
}
