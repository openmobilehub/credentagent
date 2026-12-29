// @openmobilehub/credentagent-gate — public types (the contract, in TypeScript).
//
// Two layers (see specs/001-credentagent-sdk/data-model.md):
//   • policy   — code: builders carry functions (.when / verify / appliesTo) and live in your server.
//   • manifest — data: `requirements()` resolves the policy server-side and emits a flat, JSON-safe
//                manifest. Functions NEVER cross the wire. `requirements()` is that code→data boundary.

import type { OrderStore, CreatedOrder, CompletedOrder } from "./orders.js";
import type { PrivateJwkP256 } from "./ap2/keys.js";
import type { WebhookOptions } from "./webhooks.js";
import type { CatalogEntry } from "./delegated.js";

// ── DCQL (what to ask the wallet) ──────────────────────────────────────────

export interface DcqlClaim {
  path: string[];
  intent_to_retain?: boolean;
}
export interface DcqlCredentialOption {
  id: string;
  format: "mso_mdoc";
  meta: Record<string, string>;
  claims: DcqlClaim[];
}
export interface DcqlCredentialSet {
  /** Each inner array is one way to satisfy the set (a list of credential ids);
   *  the outer array is the alternatives (OR). E.g. `[["mdl"], ["eupid"]]` = mDL OR EU-PID. */
  options: string[][];
  /** Whether this set must be satisfied (default true). */
  required?: boolean;
}
export interface DcqlQuery {
  credentials: DcqlCredentialOption[];
  /** Groups `credentials` into alternatives. WITHOUT this, DCQL requires EVERY entry in
   *  `credentials` (AND) — so listing `mdl` + `eupid` with no set demands the wallet hold
   *  BOTH, which no single-doctype wallet can satisfy. Use `[{ options: [["mdl"],["eupid"]] }]`
   *  to mean "present mDL OR EU-PID". */
  credential_sets?: DcqlCredentialSet[];
}

// ── Trust (honesty axis — Principle VII) ───────────────────────────────────

/**
 * How honestly the presented mdoc is trusted. v0.1 enforces *disclosure*
 * (explicit positive claim) and *binding* (nonce / ephemeral key), but NOT
 * *trust* (issuer / device signatures) — a self-crafted mdoc would pass. The
 * manifest and the envelope both carry this so the limitation is stated in the
 * type, not buried in prose: it's a flow demo, not a real safety control yet.
 *
 * `"device-signed"` sits BETWEEN the two: the HOLDER's signature IS verified. The
 * wallet returns an SD-JWT VC presentation whose Key Binding JWT carries the terms,
 * and the gate checks that key binding against the key the credential commits to in
 * `cnf`, checks the `sd_hash` that binds it to the disclosures presented, checks each
 * revealed claim against the issuer-signed `_sd` digests, and rebuilds the terms from
 * its own record to require the wallet signed those exact bytes. What is NOT checked
 * is the anchor: the credential is self-minted with no issuer trust (that is #14). So
 * it is stronger than presence-only (the signature is real) yet still short of
 * `"issuer-verified"` (the anchor is not) — a self-crafted credential would pass.
 * The gate reports it for in-gate verification and NEVER claims
 * `"issuer-verified"` itself; only an external verifier may report that (relayed
 * verbatim through the delegated seam).
 */
export type TrustLevel = "presence-only-demo" | "device-signed" | "issuer-verified";

// ── Effects (tagged data the resolver interprets — never a handler in v0.1) ──

export type Effect =
  | { kind: "gate" }
  | { kind: "discount"; percent?: number; amount?: number }
  | { kind: "authorize" };

// ── Order (input to requirements — re-derived server-side, never the token) ──

export interface OrderLine {
  /** Product id. */
  id: string;
  /** Quantity (matches the demo's `PricedCartLine.quantity`). */
  quantity: number;
  /** Major units (dollars: 4.9 is $4.90); authoritative (catalog). */
  unitPrice: number;
  /**
   * Per-product age threshold (21 for alcohol), re-derived server-side onto the
   * line from the catalog (invariant #2). `PricedCartLine` doesn't carry it
   * natively — the gate enriches the order before resolving the policy.
   */
  minimumAge?: number;
  /** Product category (e.g. "Beverages"); available to custom `.when()` predicates. */
  category?: string;
  /** Example custom flag a `prescription` `appliesTo` reads. */
  requiresRx?: boolean;
  /** Any catalog attribute a custom `defineCredential` `appliesTo` keys on (a host that
   *  forwards arbitrary product fields onto the line — e.g. the storefront's `priceCart` —
   *  makes them readable here). Typed `unknown`; the predicate narrows it. */
  [attribute: string]: unknown;
}

export interface GateOrder {
  /** Stable per checkout (created once). */
  id: string;
  /** Major units (dollars: 14.7 is $14.70); re-derived server-side. */
  total: number;
  /** ISO 4217. */
  currency: string;
  /** Carries the data conditional predicates read. */
  lines: OrderLine[];
}

// ── Credential (policy — code; NOT serialized) ─────────────────────────────

/**
 * A gate in the policy. Built-ins (`age.over(21)`, `membership.discount(10)`,
 * `payment.in("usd")`) and customs (`defineCredential`) are the same shape; the
 * resolver reads `effect` + `params` + `ui` and runs `when` / `appliesTo`.
 */
export interface Credential {
  /** `"age"` / `"membership"` / `"payment"` / custom. */
  id: string;
  /** What to ask the wallet. */
  request: DcqlQuery;
  /** Reads disclosed claims → proven? (Security: explicit positive claim.) */
  verify: (claims: Record<string, unknown>) => boolean;
  /** `gate()` | `discount({percent})` | `authorize()`. */
  effect: Effect;
  /**
   * Inclusion predicate — the gate is in the manifest only when this returns
   * true (absent ⇒ always applies). `defineCredential` sets the definition-time
   * conditional here (e.g. prescription only for Rx); `.when()` composes a
   * call-site conditional onto it (AND). One field, one check in the resolver.
   */
  appliesTo?: (order: GateOrder) => boolean;
  /** The card shown in Context 2 (the checkout page). */
  ui: { label: string; action: string };
  /** Builder-derived parameters (`age.over(21)` → `{ minAge: 21 }`). */
  params?: { minAge?: number; percent?: number; currency?: string };
  /**
   * Attach a call-site conditional (e.g. `age.over(21).when(hasAlcohol)`).
   * Returns a NEW Credential (chainable, non-mutating); the predicate is AND-ed
   * onto any existing `appliesTo`.
   */
  when(predicate: (order: GateOrder) => boolean): Credential;
}

// ── Step (policy entry) ────────────────────────────────────────────────────

export interface Step {
  /** The gate. */
  credential: Credential;
  /** `required(c)` → true; `optional(c)` → false. */
  required: boolean;
}

// ── Manifest (output — data, serialized to the agent + widget) ─────────────

/** The flat, JSON-safe element of `requires`. No functions. */
export interface VerificationManifestEntry {
  credential: string;
  required: boolean;
  effect: "gate" | "discount" | "authorize";
  /** Where it runs (Principle VII — honesty in the type). */
  enforcedAt: "tool" | "checkout";
  /** mdoc trust (Principle VII; matches the envelope's field — no regression). */
  trust_level: TrustLevel;
  /** From `ui.label`; human-readable for agent / widget. */
  label: string;
  /** age only. */
  minAge?: number;
  /** discount only. */
  discountPct?: number;
  /** Per-order link (gate / authorize effects). */
  approveUrl?: string;
}

// ── Store (per order id — never process-global; Security invariant 4) ──────

/**
 * One requirement as saved for an order (#444): what the order must prove, worked out once by
 * `requirements()` and kept in the order's verification record, so a step on any server reads it
 * instead of guessing. The manifest entry's own fields, without the page-facing ones.
 */
export interface SavedRequirement {
  credential: string;
  required: boolean;
  effect: "gate" | "discount" | "authorize";
  /** age only: the stricter of the policy's `age.over(n)` and the order's highest `minimumAge` tag. */
  minAge?: number;
  /** discount only. */
  discountPct?: number;
}

/** Where one part of an order's verification record is saved (#444): its requirements, its age
 *  proof, its membership proof, or one custom credential's proof (`gate:<credential id>`). */
export type VerificationSlot = "requirements" | "age" | "membership" | `gate:${string}`;

export interface VerificationRecord {
  /** The order's requirements, saved once by the first credential, dc-payment or delegated page
   *  opened from one of its sealed approve links (#444); a link built by hand saves nothing. A proof
   *  write never changes them. Nothing reads them yet (#445, #446). */
  requirements?: SavedRequirement[];
  ageVerified?: boolean;
  /** The age the age proof was made at (`age_over_<n>` disclosed true), saved beside `ageVerified`. */
  provenOver?: number;
  loyalty?: { applied: boolean; membershipNumber: string | null };
  /**
   * Custom gate() credentials proven for THIS order, keyed by credential id
   * (007 / invariant 4). This is the SINGLE source for custom-gate proof — the
   * generalized credential rail writes `true` here on an explicit-positive custom
   * verify, and `completeOrder` reads ONLY this map to enforce every applicable
   * custom gate. Built-in age/membership keep their dedicated fields above.
   *
   * (There is deliberately no `[credentialId: string]: unknown` index signature: a
   * per-id value written directly on the record would NOT be seen by the sweep, which
   * reads `verifiedGates` — a silent un-enforcement. One representation wins.)
   */
  verifiedGates?: Record<string, true>;
  /** What was proven for THIS order so far (the credential rail) — copied onto the completed
   *  record by `completeOrder`, so each proof outlives this record (the order proof receipt).
   *  Never the wallet's raw answer (#320): the payment step reads this back by order id. */
  proofs?: import("./ceremony/proofs.js").ProofEntry[];
}

export interface VerificationStore {
  read(orderId: string): VerificationRecord | undefined | Promise<VerificationRecord | undefined>;
  write(orderId: string, record: VerificationRecord): void | Promise<void>;
  clear(orderId: string): void | Promise<void>;
  /**
   * Optional: save ONE part of an order's record (its requirements, or one proof) without
   * reading and rewriting the rest, so two pages saving for one order at the same moment can't
   * drop each other's part (#444). `slot` names the part; a later write to the same slot replaces
   * it. Parts sit beside the record `write()` saves: `read()` returns that record with every part
   * merged in (`mergeVerificationRecord`), and `clear()` removes them all. The gate only sends a
   * slot that `verificationSlots(requirements)` lists for the order: the fixed slots, then one per
   * custom credential the order's saved requirements name. So a store that can't list its keys
   * finds every part there. A custom part the saved requirements don't name is merged into the
   * record through `write()` instead, so two of those saved at once can still overwrite each other.
   *
   * A store without it still works: the gate reads, merges and `write()`s the whole record, as
   * before, and `doctor()` warns about a shared one on a deployment, since two parts saved at
   * once can overwrite each other.
   */
  writePart?(orderId: string, slot: VerificationSlot, part: VerificationRecord): void | Promise<void>;
}

/**
 * A stable reader identity the gate presents in its OpenID4VP request, so a wallet
 * that trusts this reader (via an imported RICAL) shows the verifier as trusted —
 * no "unknown verifier" warning. All fields are PEM strings; the caller reads them
 * (e.g. `readFileSync`), so the library does no file I/O and every value's origin
 * is visible. Omit it entirely and the gate self-signs an ephemeral reader cert per
 * request (the zero-config `presence-only-demo` default) — origin binding still
 * holds, but no wallet has a reason to trust the verifier.
 *
 * The certificate's SubjectAltName MUST include the `walletOrigin` host, or the
 * wallet rejects the request (origin binding, invariant 6); the client warns at
 * construction on a mismatch.
 */
export interface ReaderIdentity {
  /** PEM private key (EC P-256) the gate ES256-signs the request with. */
  key: string;
  /** PEM leaf certificate — rides in the request's `x5c`; matched against the RICAL. */
  cert: string;
  /** Optional PEM issuer chain above the leaf (e.g. the reader root), leaf-exclusive. */
  chain?: string[];
}

/**
 * The brand a host puts on the browser ceremony pages the gate serves (the checkout hub +
 * the age / payment / credential gate pages, and the "not presentable yet" page). Set it
 * ONCE on `new CredentAgent({ branding })` and every ceremony page picks it up — no
 * per-page wiring. Omit it for the built-in look (byte-for-byte unchanged).
 *
 * Chrome only, by design: branding styles the wordmark, colour, and logo, but it NEVER
 * touches the honesty trust footer — the `presence-only-demo` disclosure the pages carry is
 * fixed no matter what you pass. Every field is sanitized before it reaches the page, so a
 * host-supplied string cannot inject HTML or CSS onto a consent screen.
 */
export interface Branding {
  /** Replaces the `CREDENTAGENT` wordmark. Rendered as text (HTML-escaped). */
  wordmark?: string;
  /**
   * Primary accent colour — the CTA button, the active progress step, the verified ✓. A hex
   * (`#7c3aed`) or an `rgb()`/`rgba()`/`hsl()`/`hsla()` value; the hover shade is derived from
   * it. A value that isn't one of those forms — including a bare word like `teal` or a
   * misspelling — is ignored (the built-in teal stays), so a malformed accent can never emit
   * an invalid colour or break the stylesheet.
   */
  accent?: string;
  /**
   * Optional logo shown instead of the wordmark — a `data:image/…` URI, an `https:`/`http:`
   * URL, or a root-relative `/path`. Any other value (e.g. a `javascript:` URL) is ignored
   * and the wordmark stays.
   */
  logo?: string;
  /** Show the `DEMO` pill. Default `true`; set `false` to hide it (e.g. in production). */
  demoPill?: boolean;
}

export interface CredentAgentOptions {
  /**
   * Absolute origin the wallet ceremony binds to (e.g. `https://shop.example`).
   * Optional — defaults to `http://localhost:<PORT|3000>` so zero-config local
   * dev works. Warns (never throws) if it's not absolute, or if it resolves to
   * localhost in production. Set it to your public origin for any deployment.
   *
   * Behind a proxy that serves your app under a path (e.g. `https://shop.example/store/*`
   * forwarded to your server's `/*`), include the path: `https://shop.example/store`. Every
   * approve link, page fetch and redirect then carries `/store`. The wallet still binds to
   * the origin alone (`https://shop.example`).
   */
  walletOrigin?: string;
  /**
   * Optional brand for the browser ceremony pages — wordmark, accent colour, logo, and the
   * DEMO-pill toggle. Set once here and every `/credentagent/*` page carries it (see
   * {@link Branding}). Omit for the built-in look. Never overrides the honesty trust footer.
   */
  branding?: Branding;
  /**
   * Let the buyer (or you, while developing) inspect the credential their wallet actually
   * presented. When `true`, a credential / dc-payment verify response also carries
   * `presentation: { format: "mso_mdoc", deviceResponse, inspectUrl }` — the decrypted
   * ISO 18013-5 DeviceResponse (base64url) and a link that opens it in Multipaz Tools'
   * viewer (tools.multipaz.org, which decodes it in the browser; the payload rides in the
   * URL #fragment, which is never sent to a server) — and the consent page shows an
   * "Inspect this presentation" link. A refused proof is returned too.
   *
   * Default `false`: a DeviceResponse from a real ID can hold personal data (the disclosed
   * claims, the issuer chain, a device public key). It goes back ONLY to the browser that
   * presented it, in that verify response, and is never stored — not on the order's
   * verification record, not on the completed order — so nothing read by order id (the
   * status routes, `get-order-status`, the webhook, the payment that completes the order)
   * returns it. This verifies nothing new: `trust_level` is unchanged, and the page says the
   * gate does not check the issuer signature.
   */
  inspectPresentations?: boolean;
  /** Per-order verification state; default in-memory, pluggable (Redis). */
  store?: VerificationStore;
  /**
   * Optional stable reader identity to present (clears the wallet's "unknown
   * verifier" warning when the wallet trusts it via a RICAL). Omit ⇒ the gate
   * self-signs an ephemeral reader cert per request (`presence-only-demo`).
   */
  readerIdentity?: ReaderIdentity;
  /**
   * Custom credentials to register at construction, so EVERY instance can enforce them
   * from boot — independent of whether `requirements()` ran on this instance (007 / item 5).
   *
   * `requirements()` also registers each policy credential lazily (register-on-resolve), which
   * is enough for a single long-lived process. But in a serverless / multi-worker deploy the
   * instance that COMPLETES an order is often not the one that ran checkout, so its registry is
   * empty and the completion sweep would no-op — an applicable `gate()` checking out UNPROVEN
   * (fail-open). Declare your custom credentials here and every instance enforces them.
   */
  credentials?: Credential[];
  /** Persist created orders (`orders.create`); default in-memory, inject a shared store for multi-instance. */
  orderStore?: OrderStore<CreatedOrder>;
  /** Persist completed orders (its `write()` fires `order.settled`); default in-memory, injectable. */
  completedOrderStore?: OrderStore<CompletedOrder>;
  /**
   * Stable HMAC secret the checkout `orders.serve(app)` signs its challenges with, so a
   * challenge issued on one instance verifies on another (a serverless / multi-worker split).
   * Omit for a single-process dev server — `orders.serve` then uses an ephemeral per-process
   * key (fine for one process; a challenge can't cross an instance boundary). Set it (e.g.
   * `process.env.GATE_SECRET`) for any multi-instance deploy.
   */
  gateSecret?: string;
  /**
   * The gate's AP2 mandate-signing key — a PRIVATE P-256 JWK, read from a secret manager.
   *
   * DISTINCT from {@link CredentAgentOptions.gateSecret}, which is a SYMMETRIC HMAC secret for
   * challenge tokens. This one is ASYMMETRIC and its public half is published to the world at
   * `<walletOrigin>/.well-known/did.json` — or, for a store served under a path, at
   * `<walletOrigin>/did.json` under the path-scoped DID `did:web:<host>:<path>` — so anyone can
   * verify a mandate this gate signed. Two different keys
   * under one name is how a configuration mistake becomes silent, which is why they are named
   * apart rather than sharing a `signingKey`.
   *
   * Omit for local dev and the gate generates one at boot. On a deployment `doctor()` reports that
   * as an ERROR, because every mandate the process signed stops verifying the moment it restarts.
   */
  mandateSigningKey?: PrivateJwkP256;
  /**
   * The merchant's CHECKOUT key — a PRIVATE P-256 JWK the carts this gate quotes are signed with
   * (`credentagent.ap2.signCheckout`). Kept apart from {@link CredentAgentOptions.mandateSigningKey}
   * (spec 014, FR-6): a quoted cart and an issued mandate are different statements, and each key's
   * `kid` (`#merchant-checkout-key` / `#gate-signing-key`) says which one a signature makes. Both
   * public halves are published in the same DID document (`/.well-known/did.json`, or
   * `<walletOrigin>/did.json` for a store served under a path).
   *
   * Omit for local dev and the gate generates one at boot; `doctor()` warns on a deployment,
   * because a cart quoted before a restart, or on another instance, then no longer verifies.
   *
   * Use one per store. The key id carries the store's `walletOrigin`, path included, so stores
   * at different paths refuse each other's carts even when they share a key — but two
   * deployments that share one `walletOrigin` and a key accept each other's, as does any
   * verifier handed this key without its `kid` (#335).
   */
  checkoutSigningKey?: PrivateJwkP256;
  /**
   * Outbound HTTP webhooks (spec 010). Register endpoint URL(s) + their `whsec_` secret and every
   * settled order is POSTed to them as a signed event — the durable, cross-service signal the
   * in-process `on("order.settled")` listener can't provide. Omit ⇒ no delivery (additive, zero-cost).
   */
  webhooks?: WebhookOptions;
  /**
   * The priced catalog (dollars) the `grants` resource prices + bounds delegated spends from —
   * the ONE price source (invariant 2: a caller never passes an amount). Entries may carry
   * `minAge` (age-restricted — the human unlocks these by proving their age when they approve a
   * grant), `category` (feeds a grant's `allow` bounds) and `name` (what the approve page calls
   * the product). Omit if you don't use `grants`.
   */
  catalog?: Record<string, CatalogEntry>;
  /**
   * Your loyalty programme's discount, as a percentage (e.g. `10`). Setting it OPTS IN: a grant's
   * approve page grows a "present your membership" step, and a grant the human proves one on
   * prices every unattended purchase at this rate (#172). Omit ⇒ no membership step and full
   * catalog price, exactly as before. The rate is SEALED into each grant when the human approves
   * it, so changing this never re-prices a grant that is already approved.
   */
  loyaltyDiscountPct?: number;
  /**
   * Opt in to agent-signed purchases: `grants.serve(app)` then also serves the routes an AI agent that
   * holds its own key uses to read its permission, get a quote and post its proof
   * (`/credentagent/grants/:id/delegation`, `/purchases`, `/purchases/:nonce/proof`). A verified purchase
   * finishes through the same path as a person's checkout — `order.settled`, webhooks and
   * `orders.retrieve()` — and draws on the grant's budget, which this gate then keeps. Omit ⇒ none of
   * those routes exist, and a store that keeps its own ledger is unchanged. Needs `catalog` too: the
   * constructor throws without it, because every quote is priced from it.
   *
   * `trust` names what you are getting: `"presence-only-demo"` — the signatures are real, but nothing
   * proves who issued the credential (#14), so never use it as a real safety control.
   */
  agents?: { trust: "presence-only-demo" };
}
