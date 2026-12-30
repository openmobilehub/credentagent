# @openmobilehub/credentagent-gate

**The consent layer for AI agents.** An AI agent must prove a verifiable credential
from the user's phone wallet before a consequential MCP tool completes. **Identity
leads; payments is one application** — `age.over(21)`, a loyalty membership, a
prescription, and `payment.in("usd")` are all just credentials in the same policy.

> **Design preview.** This package is real and tested, and its API can still change before 1.0.
> See the repo's [`ROADMAP.md`](https://github.com/openmobilehub/credentagent/blob/main/ROADMAP.md) for what's shipping vs. next. For a
> storefront running it end to end, see the [Utopia Marketplace MCP server](https://github.com/openwallet-foundation/multipaz-utopia/tree/main/organizations/marketplace/mcp).

## Install

```bash
npm install @openmobilehub/credentagent-gate
```

Apache-2.0, ESM, ships its own types. Pairs with
[`@openmobilehub/credentagent-storefront`](../credentagent-storefront), but stands alone on any
Express-shaped host.

## Quickstart

The whole flow in ≤ 10 lines — a credential-gated agentic storefront. `createStorefront()`
publishes the ceremony seams; `new CredentAgent().mount(store.app)` wires the real `/credentagent/*`
ceremony rails; `store.gate()` resolves your policy on every `checkout` call (copied from
[`examples/storefront.mjs`](https://github.com/openmobilehub/credentagent/blob/main/examples/storefront.mjs) /
[`storefront-gate.test.ts`](https://github.com/openmobilehub/credentagent/blob/main/storefront-gate.test.ts)):

```ts
import { createStorefront } from "@openmobilehub/credentagent-storefront/server";
import { CredentAgent, age, membership, payment, required, optional } from "@openmobilehub/credentagent-gate";

const store = createStorefront();                  // the storefront — one line
const credentagent = new CredentAgent();                     // zero-config (defaults to http://localhost:3000)
credentagent.mount(store.app);                          // wires the real /credentagent/* ceremony rails

store.gate((order) =>                              // resolved on every checkout (payment settles LAST)
  credentagent.requirements(order, [
    required(age.over(21).when((order) => order.lines.some((l) => l.minimumAge != null))),
    optional(membership.discount(10)),              // 10% off if a loyalty credential is presented
    required(payment.in("usd")),                    // amount derived from the order; settles last
  ]),
);

const { url } = await store.listen(3005);          // → add http://localhost:3005/mcp to Claude / ChatGPT / Goose
```

Add the whiskey (21+) to the cart and check out → the tool returns the checkout link **plus**
a `requires` manifest → the buyer proves age (and optionally membership) → authorizes payment →
the widget shows the confirmation. Add the headphones instead and the age gate drops — the
`.when()` predicate receives the **order** and is false.

> `.when((order) => …)` takes the **whole `GateOrder`** (id, total, currency, lines), so a
> predicate keys off the cart's lines — e.g. `order.lines.some((l) => l.minimumAge != null)`.
> For a deployment pass your public origin: `new CredentAgent({ walletOrigin: "https://shop.example" })`.
> Behind a proxy that serves your app under a path (`https://shop.example/store/*` → your `/*`),
> include the path — `walletOrigin: "https://shop.example/store"` — and every approve link, page
> fetch and redirect carries `/store`. The wallet still binds to the page's origin.
> The path is also part of the store's identity: a spending permission signed at
> `shop.example/store` names that store, so another store on the same host (`shop.example/other`,
> or the root) refuses it, and refuses the carts it quoted. For the same reason, give every deployment its own `walletOrigin`:
> two that share one (say, a preview copying production's) are one merchant
> ([#335](https://github.com/openmobilehub/credentagent/issues/335)).

### Branding the ceremony pages

The buyer proves their credential on pages the gate serves during **your** checkout, so those
pages can carry **your** brand. Set `branding` **once** on the constructor and every ceremony page
— the checkout hub and the age / payment / credential gate pages — picks it up. No per-page wiring:

```ts
const credentagent = new CredentAgent({
  walletOrigin: "https://shop.acme.example",
  branding: {
    wordmark: "ACME",          // replaces the "CREDENTAGENT" wordmark
    accent: "#7c3aed",         // primary colour (button, active step, ✓); hover derived
    logo: "data:image/svg+xml;base64,…", // optional; shown instead of the wordmark
    demoPill: false,           // hide the DEMO pill (e.g. in production)
  },
});
credentagent.mount(store.app); // every /credentagent/* page now carries ACME's brand
```

- **Zero-config default** — omit `branding` and the pages render exactly as before.
- **Chrome only, by design.** Branding never touches the honesty trust footer: the
  `presence-only-demo` disclosure (see [Honest status](#honest-status)) is the same on every page,
  branded or not. Nothing you pass can alter or remove it.
- **Safe by construction.** Every field is sanitized where it's used — the wordmark is HTML-escaped,
  the `accent` must be a hex or `rgb()`/`hsl()` colour (anything else — including a bare word like
  `teal` — is ignored, keeping the built-in teal), and `logo` accepts only a `data:image/…` URI, an
  `https:`/`http:` URL, or a root-relative `/path`. A host-supplied string can't inject markup or CSS
  onto a consent screen.

### Inspecting what the wallet sent (`inspectPresentations`)

Want to see the actual verifiable credential behind a proof — while you develop, or to show a
buyer? Turn on `inspectPresentations` and the consent page adds an **Inspect this presentation**
link after the wallet answers:

```ts
const credentagent = new CredentAgent({ walletOrigin, inspectPresentations: true });
```

The link opens the wallet's decrypted ISO 18013-5 `DeviceResponse` in
[Multipaz Tools](https://tools.multipaz.org/mdocDeviceResponse) (from the OpenWallet Foundation
Multipaz project), which decodes it in your browser: document type, every issuer-signed claim,
the Mobile Security Object's validity dates and digests, the device key. The same data rides on
the verify response for your own tooling:

```jsonc
// POST /credentagent/credential/verify  (and /credentagent/dc-payment/verify)
{ "verified": true, "trust_level": "presence-only-demo", "gates": [ … ],
  "presentation": {
    "format": "mso_mdoc",
    "deviceResponse": "o2d2ZXJzaW9u…",   // base64url CBOR, exactly what the wallet sent
    "inspectUrl": "https://tools.multipaz.org/mdocDeviceResponse#o2d2ZXJzaW9u…" } }
```

- **Off by default.** A DeviceResponse from a real ID can carry personal data (the disclosed claims,
  the issuer's certificate chain, a device public key). With the option on, it goes back **only**
  to the browser that just presented it, in that verify response. It is **never stored**: not on
  the order's verification record (your `VerificationStore`), not on the completed order. So
  nothing that needs only the order id returns it: not `orders.retrieve()`, the status routes,
  `get-order-status`, the paid checkout page, the `order.settled` webhook, or the payment step
  that completes the order (its receipt links only the credential that payment itself presented).
  It is never logged. The payload rides in the link's `#fragment`, which the browser never sends
  to the inspector's server. (One
  pre-existing exception: the dc-payment verify response has always carried the same bytes inside
  `mandate.userAuthorization.vpToken`; the option adds only the `presentation` block and the link.)
- **A refused proof is returned too** — the moment you most want to look at what came back.
- **It verifies nothing new.** `trust_level` is unchanged, and the page says so: the gate checks what
  was disclosed and that it answers this request, not the issuer signature (see
  [Honest status](#honest-status)).
- **Covers** the credential rail (age, membership, `defineCredential()`; Android OpenID4VP and iOS
  `org-iso-mdoc`) and the dc-payment rail. The grant rails don't expose it yet.

#### The order's proof receipt

Every successful proof is kept **with its order**, so what the buyer proved is still there after the
order completes — whether or not `inspectPresentations` is on. It rides on the completed order you
already read (`orders.retrieve()`, `GET /credentagent/orders/:id/status`, and the storefront's
`get-order-status` / `/checkout/order-status`):

```jsonc
// the completed order's `proofs`
"proofs": [
  { "gate": "Age 21+", "rail": "credential", "trust_level": "presence-only-demo",
    "checks": [{ "gate": "Age over 21", "pass": true, "detail": "age_over_21 disclosed true" }],
    "presentedAt": "2026-09-27T18:52:10.000Z" },
  { "gate": "Pay (USD)", "rail": "instant-demo", "trust_level": "presence-only-demo", "checks": [ … ], "presentedAt": "…" } ]
```

- The storefront widget lists each proof on the confirmed order.
- The completed order keeps the gate, the rail, the checks and the trust level — **never the
  wallet's raw answer, even with `inspectPresentations` on**, because anyone who knows the order id
  can read it. The **Inspect** link appears only right after a presentation, in the browser that
  made it: on the consent page after an age or membership proof, and on the payment page for that
  payment's own credential. The paid checkout page and the widget list each proof and its trust
  level, without Multipaz Tools links.
- A check's `detail` can still repeat a value the wallet disclosed (a membership number, a payment
  instrument id or expiry), and the storefront's order record also keeps the cardholder's name.
  Removing those is tracked in [#350](https://github.com/openmobilehub/credentagent/issues/350).
- The `order.settled` webhook carries the same proofs.
- `rail: "instant-demo"` marks a demo tap, never a wallet proof. Each proof states its own `trust_level`.

## Orders — a checkout without a storefront

Don't have (or want) the MCP storefront? Drive the checkout yourself with `credentagent.orders`.
Two things happen at **startup** (wire the checkout once, subscribe to completion once); the third,
`orders.create()`, happens **per purchase** — inside a request handler, each time an agent wants to buy.
The comments below mark which is which:

```ts
import express from "express";
import { CredentAgent, age, payment, required } from "@openmobilehub/credentagent-gate";

const app = express();
app.use(express.json());
const credentagent = new CredentAgent({ walletOrigin: "http://localhost:4000" });

// ── once, at startup ──────────────────────────────────────────────
credentagent.orders.serve(app);                              // wire the whole checkout onto your app
credentagent.on("order.settled", ({ id }) => fulfill(id));   // subscribe once — fires when ANY order is paid

// ── per purchase — inside a request handler (runs every time) ──────
app.post("/buy-wine", async (_req, res) => {
  const { id, approveUrl } = await credentagent.orders.create({   // → { id, approveUrl, manifest }
    order:  { id: "", total: 21, currency: "USD", lines: [{ id: "wine", name: "Bottle of wine", quantity: 1, unitPrice: 21, minimumAge: 21 }] },
    policy: [required(age.over(21)), required(payment.in("usd"))],
  });
  res.json({ id, approveUrl });                              // hand approveUrl to the human
});

// read status here (durable, works across instances). In a single-process server the
// in-process order.settled listener above is enough; this is the cross-instance signal.
app.get("/orders/:id", async (req, res) => res.json(await credentagent.orders.retrieve(req.params.id)));
```

> **`on("order.settled")` is an in-process event, not a webhook** — it fires synchronously in the
> one long-lived Node process that completed the order. On serverless (Vercel, Lambda) the instance
> can be frozen the moment the response is sent, so async work started in the listener may never
> finish — don't fulfill from it there. Instead, inject shared stores (`orderStore`,
> `completedOrderStore`) and read `orders.retrieve(id)` as the durable, cross-instance signal — or
> register a **webhook** (next section) so a different service gets the signed HTTP `POST`.

`orders.retrieve(id)` is the one result **door**: `{ ok: true, completion }` once paid, `{ ok: false,
pending: true, approveUrl }` while it's open, or `{ ok: false, code }` for an unknown id. The amount and
the age threshold are re-derived from the order you stored server-side — never trusted from the link
(invariant 2), and a gated order can only complete through the wallet ceremony, never a shortcut
(invariant 1). Runnable: [`examples/orders-checkout/`](https://github.com/openmobilehub/credentagent/tree/main/examples/orders-checkout).

### Preflight — did I configure this right? (`doctor()`)

Those deployment knobs — a stable `gateSecret`, a public `walletOrigin`, shared stores — are easy to
forget, and a missing one fails at the worst time (a buyer mid-checkout, on the one instance that never
saw the proof). Call `credentagent.doctor()` once at startup for a config check. It returns typed plain
data, and **never throws or touches the network** — it reads your config plus `process.env` for
deployment signals:

```ts
const report = credentagent.doctor();
if (!report.ok) {                                            // ok === no error-level findings
  for (const f of report.findings) console.error(`[${f.level}] ${f.message}\n  fix: ${f.fix}`);
  process.exit(1);                                           // fail the boot rather than serve a broken deploy
}

// …or one line that prints a human-readable summary AND returns the same report:
credentagent.doctor({ print: true });
```

Each finding is `{ level: "error" | "warn", code, message, fix }`. It checks the config you passed to
`new CredentAgent(...)`:

| `code` | fires when | `fix` |
| --- | --- | --- |
| `ephemeral-gate-secret` | no `gateSecret` on a deployment (serverless ⇒ error, else warn) | set `GATE_SECRET` — `openssl rand -hex 32` — and pass `{ gateSecret }` |
| `localhost-wallet-origin` | `walletOrigin` is localhost on a deployment | pass your public `https` origin |
| `in-memory-verification-store` | the default in-memory `store` on a deployment | inject a shared `{ store }` (Redis/Upstash) |
| `verification-store-merges-parts` | a shared `store` with no `writePart()` on a deployment (**warn**): two proofs saved for one order at the same moment can overwrite each other | implement `writePart(orderId, slot, part)`, or use `redisStorage()` |
| `in-memory-order-store` | the default in-memory order stores on a deployment | inject `{ orderStore, completedOrderStore }` |
| `ephemeral-mandate-key` | no `mandateSigningKey` on a deployment — the AP2 key was generated at boot (**error** on any deployment) | pass a stable private P-256 JWK as `{ mandateSigningKey }` |
| `ephemeral-checkout-key` | no `checkoutSigningKey` on a deployment — the key carts are quoted with was generated at boot (**warn**) | pass a second, different private P-256 JWK as `{ checkoutSigningKey }` — one per store |

In plain local dev — no deployment env signals (`VERCEL`, `AWS_LAMBDA_*`, `NODE_ENV=production`, …) — every
check stays quiet, so the zero-config quickstart is undisturbed. `ephemeral-mandate-key` is an error even on
a single production box (not just serverless), because the damage is not "might not work across instances"
but "every mandate already signed stops verifying at the next restart".

### AP2 mandates — signing them, and letting anyone check

A spending grant signed on a phone is recorded as an [AP2](https://github.com/google-agentic-commerce/AP2)
mandate: an SD-JWT (RFC 9901) signed ES256, typed by AP2's `vct` claim. You can mint mandates
yourself with `credentagent.ap2`, and anyone holding your public key checks them with `verifyMandate`
(a phone-signed permission is checked when the person signs it, and again at each purchase by
`verifyDelegatedPurchase` when the agent holds its key). A checkout still records the older payment mandate
(`ap2.PaymentMandate`), which is not key-signed: the passkey rail's carries a dev integrity hash, and
the dc-payment rail's carries none. Pass the key and `mount()`
publishes its public half, so a mandate this gate signed is verifiable by someone who does not have
your source:

```ts
const credentagent = new CredentAgent({
  walletOrigin: "https://shop.example",
  mandateSigningKey: JSON.parse(process.env.MANDATE_SIGNING_KEY),   // a PRIVATE P-256 JWK
  checkoutSigningKey: JSON.parse(process.env.CHECKOUT_SIGNING_KEY), // a DIFFERENT one — signs the carts you quote
});
credentagent.mount(app);        // serves GET /.well-known/did.json (/did.json instead for a store under a path) — both public halves
```

The gate's identity is a [did:web](https://w3c-ccg.github.io/did-method-web/) id built from
`walletOrigin`. A store at the site root is `did:web:shop.example`, found at
`https://shop.example/.well-known/did.json`. A store served under a path (`walletOrigin:
"https://shop.example/store"`) is its own identity, `did:web:shop.example:store`, found at
`https://shop.example/store/did.json` — the `/did.json` route `mount()` serves, behind your proxy's
`/store` prefix. A published key lets anyone check a signature; it is not issuer-verified trust.

`mandateSigningKey` is **not** `gateSecret`. `gateSecret` is a symmetric HMAC secret for challenge
tokens; this is an asymmetric key whose public half goes to the world. Omit it and the gate generates
one at boot — fine for a dev server, an error on anything else.

`checkoutSigningKey` signs the carts you quote (`credentagent.ap2.signCheckout`, which also fills in the
cart's `merchant` — this gate's, the one a permission names — so you never build that identity by hand). It is a separate key
because a quoted cart and an issued mandate are different statements: each key's `kid` —
`#merchant-checkout-key` or `#gate-signing-key` — says which one a signature makes, and a cart is only
ever checked against `credentagent.ap2.checkoutPublicJwk`. Passing the same JWK for both throws. Omit it
and the gate generates one at boot; `doctor()` warns on a deployment, because a cart quoted before a
restart, or on another instance, then no longer verifies.
Give each store its **own** checkout key. A store accepts a cart signed with its key whose key id
names its `walletOrigin`, path included — so stores at `/coffee` and `/wine` on one host refuse each
other's carts even if they share a key, but two deployments sharing one `walletOrigin` and one key
accept each other's, and so does any verifier handed the key without its `kid`
([#335](https://github.com/openmobilehub/credentagent/issues/335)).

Mint and check:

```ts
import { verifyMandate, VCT } from "@openmobilehub/credentagent-gate";

// `ucpCheckout` is the cart as a UCP Checkout (`UcpCheckout`): line items and totals in minor units.
const checkout = await credentagent.ap2.checkout({ checkout: ucpCheckout });   // "I authorize THIS cart"
const mandate = await credentagent.ap2.payment({                               // "…and THIS payment for it"
  transactionId: checkout.checkoutHash,
  payee: { id: "shop-1", name: "Shop" },
  amount: { amount: 12400, currency: "USD" },      // integer MINOR units — $124.00
  instrument: { id: "pi_1", type: "card", description: "Visa ••4242" },
});

const verdict = await verifyMandate(mandate.token, { publicJwk: credentagent.ap2.publicJwk, expect: VCT.payment });
if (!verdict.ok) console.error(verdict.code);       // "signature" | "expired" | "issuer" | "key-binding" | …
```

Anyone else checks it from the published document alone — a fetch and two calls:

```ts
import { publicJwkFromDidDocument, verifyMandate } from "@openmobilehub/credentagent-gate";

const doc = await (await fetch("https://shop.example/.well-known/did.json")).json(); // a path-mounted store: https://shop.example/store/did.json
const verdict = await verifyMandate(token, { publicJwk: publicJwkFromDidDocument(doc) });
```

A mandate that names its holder's key (`cnf`, as the open mandates do) must be presented **with** a key
binding, checked against `{ audience, nonce }`. Without one it would be a bearer token — anyone holding a
copy passes — so `verifyMandate` refuses it with `"key-binding"` unless you opt out by name with
`{ allowUnbound: true }`. It checks that the nonce **matches** the one you issued; it does not remember it.
Consuming a nonce on first use is yours to do (security invariant 6) — the same presentation with the same
nonce verifies twice.

A refusal is `{ ok: false, code, detail }` rather than the `{ ok: false, reason }` the ceremony checks
return: `code` is a closed union you can `switch` on, and `detail` is for logs, never for a decision.

Money is an **integer in ISO-4217 minor units**, never a float — `toMinorUnits(124, "USD") === 12400`.
Once both sides of an amount comparison are integers they either match or they do not, which is what
security invariant 3 needs.

**What a verified mandate means, exactly:** the bytes were signed by the key named, its `iss` / `kid` name
that same key, it carries an `exp` that has not passed (one minute of clock skew on `iat`, none on `exp`),
and — when key-bound — the holder proved possession of the key the mandate's own `cnf` commits to. It
does **not** mean the amount is right (re-price against your catalog; that is security invariant 2 and
`verifyMandate` will never do it for you), that a human agreed, or that the credential behind it came
from a real issuer — that last one is
[#14](https://github.com/openmobilehub/credentagent/issues/14) and still open.

### Delegated purchases — an agent spends a permission the person signed

A person signs one permission on their phone — "this assistant may buy coffee or tea, up to $50 a
purchase, $200 in total, until December". The assistant keeps it, and at each purchase adds a signed
note saying exactly what it bought. The merchant checks the note against the permission. The person is
not there, and the merchant never holds their keys.

On the wire this is an AP2 delegation chain (Delegate SD-JWT, `draft-gco-oauth-delegate-sd-jwt-00`): the
wallet's credential, the wallet's signature over the open mandates, and the agent's signature over the
closed ones.

The agent and the merchant run in **different processes, with different imports**. The agent's key —
the permission's spending power — is generated and kept by the agent, and the merchant only ever sees its
public half. Nothing the merchant imports from the package root can hold it.

```ts
// MERCHANT — the package root. Open a grant naming the agent's PUBLIC key; the person signs it.
const grant = await credentagent.grants.create({
  merchant: "utopia", budget: 200, perSpend: 50,
  allow: { skus: ["coffee", "tea"] },
  agentKey: agentPublicJwk,                    // agentKey.publicJwk, as the agent sent it
});
sendToUser(grant.approveUrl);                  // the person signs on their phone
// …then hand the agent (await credentagent.grants.retrieve(grant.id)).mandate.intent
```

```ts
// AGENT — the `/agent` entry point. Its key never leaves this process.
import { AgentKey, DelegatedIntent } from "@openmobilehub/credentagent-gate/agent";

const agentKey = AgentKey.fromJwk(JSON.parse(process.env.AGENT_KEY));   // or AgentKey.generate()
const intent = DelegatedIntent.fromWalletPresentation(signedIntent);    // plain JSON — keep it
const proof = await intent.spend({
  agentKey,
  checkoutJwt,                                 // the cart, as the merchant quoted it
  instrument,                                  // how it pays — the payee and amount are the cart's own
  audience: "https://shop.example",            // the merchant, and the nonce it issued
  nonce,
});
```

```ts
// MERCHANT — quote the cart, then one call per purchase.
import { verifyDelegatedPurchase } from "@openmobilehub/credentagent-gate";

sendToAgent({ checkoutJwt: credentagent.ap2.signCheckout(ucpCheckout), nonce });   // the quote

const verdict = await verifyDelegatedPurchase(proof, {
  trust: "presence-only-demo",   // REQUIRED: nothing yet proves a person set these limits (#14)
  audience: "https://shop.example",
  nonce,
  checkoutKey: credentagent.ap2.checkoutPublicJwk,   // the key that quoted the cart
  spent: (permissionId) => ledger.spent(permissionId),   // what THIS store already spent under it
  price: (cart) => catalogTotal(cart),         // YOUR catalog, in minor units — it decides
});
if (verdict.ok) ledger.record(verdict.permissionId, verdict.payment.payment_amount);
else console.error(verdict.code, verdict.violations);   // "constraint" | "price" | "payee" | "malformed" | …
```

**Rather not keep the ledger and the nonce yourself?** Opt in with `new CredentAgent({ …, agents: { trust: "presence-only-demo" } })`
and `credentagent.grants.serve(app)` also serves the store's side of the purchase above:
`GET /credentagent/grants/:id/delegation` (the permission the agent spends),
`POST /credentagent/grants/:id/purchases` (`{ sku }` → a quote: `checkoutJwt`, `nonce`, `audience`) and
`POST /credentagent/grants/:id/purchases/:nonce/proof` (`{ proof }` → a receipt). The gate prices from your
catalog, keeps the budget on the grant (`grant.usage()` reads it), consumes the nonce, and finishes the order the
way a person's checkout finishes: through `completeOrder`, so age and custom `gate()` checks hold and
`order.settled`, webhooks and `orders.retrieve(receipt.orderId)` work. A retry of the same proof after a dropped
connection gets the same receipt back (`replayed: true`), never a second purchase — from the same server
process, for about 12 minutes after the quote (the one-time codes live in memory); after a restart, on another
instance, or once the store has swept it, it answers `nonce-used`, and the store should check `orders.retrieve(orderId)` before letting the agent buy again (the order id is the cart id inside the quoted `checkoutJwt`). Quotes are capped per grant: at most 5 open at a time, and at most 50 held for about 12 minutes that did not buy anything (open, or used by a refused proof); past either, the quote route answers `too-many-quotes`. The
order `orders.retrieve` returns says `authorization: "delegated"` and carries the lines bought, the discount if any, and `grantRef` (match it to `grant.ref` to find which grant paid; it is a keyed hash of the grant id, so it opens nothing and cannot be turned back into the id). **Choose one:** a store that
keeps its own ledger as above must leave `agents` out — two ledgers on one grant would each accept the whole budget.
The routes are off unless you opt in. Opting in needs your `catalog` too (the store prices every quote from it);
`new CredentAgent` throws at construction if it is missing.

**The agent's side**, four calls. The agent holds its own `AgentKey`; `grantId` and `store` (the store's origin) come from the person's
approval; `instrument` is the payment instrument it pays with (`{ id, type }`). The store's app needs `express.json()` before `grants.serve(app)`, or every body reads as empty:

```ts
import { DelegatedIntent } from "@openmobilehub/credentagent-gate/agent";

const post = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const call = async (url: string, init?: object) => {
  const r = await (await fetch(`${store}/credentagent/grants/${grantId}/${url}`, init)).json();
  if (!r.ok) throw new Error(`${r.code}: ${r.detail}`); // see the table below
  return r;
};
const { intent } = await call("delegation");
const { quote } = await call("purchases", post({ sku: "coffee" }));
const proof = await DelegatedIntent.fromWalletPresentation(intent)
  .spend({ agentKey, checkoutJwt: quote.checkoutJwt, instrument, audience: quote.audience, nonce: quote.nonce });
const { receipt } = await call(`purchases/${quote.nonce}/proof`, post({ proof }));
```

**When a purchase is refused** (`{ ok: false, code, detail }`; every refusal on a proof spends its nonce, so the next try starts
with a new quote):

| `code` (HTTP) | Means | The agent should |
| :-- | :-- | :-- |
| `unknown-grant` (404) | no grant with this id | stop; the id is wrong |
| `not-authorized` (409) | the person has not signed it yet, or the grant names no agent key, or the proof rests on another permission | wait for approval, or stop |
| `revoked` (409) | the person revoked the grant | stop; ask the person for a new grant |
| `invalid-request` (400) | unknown sku or `qty` not 1 (fix the request); an unreadable proof also spends its nonce (ask for a new quote) | fix the request |
| `not-allowed` (403) | the item is outside what the grant allows | pick another item |
| `step-up` (403) | the item needs an age proof the grant does not hold, or a credential check no grant can answer | age: ask the person to approve a grant with an age proof; any other credential: the person must buy it themselves, at a live checkout |
| `too-many-quotes` (429) | the grant's open or refused quotes are at their cap | wait a few minutes |
| `nonce-expired` (409) | the quote ran out (about 2 minutes) | ask for a new quote |
| `nonce-used` (409) | unknown, already used, or another grant's nonce | check whether the order exists (`GET /credentagent/orders/:id/status` on a store that runs `orders.serve(app)`, with the order id in your `checkoutJwt`), then ask for a new quote |
| `constraint` (422) | the purchase leaves the permission's limits (`violations` says which: budget, per-purchase cap, …) | buy less, or stop |
| `price` (422) | the catalog prices the cart differently now | ask for a new quote |
| `not-recorded` (500) | the store could not record the order; nothing was drawn | ask for a new quote |
| anything else (422) | the signed chain is wrong (`signature`, `audience`, `nonce`, `expired`, …) | fix the agent's signing |

**If the agent loses its context or its key.**
- *Context lost, key kept:* an agent that had not yet sent a proof is not stuck. It fetches `/delegation` again (a revoked grant answers `revoked`, a pending one
  `not-authorized`) and asks for a new quote; quotes it left open run out by themselves. An agent that sent a proof and lost the answer needs what it sent:
  **write the quote and the proof to disk before posting**. Posting the same proof again returns the same receipt (`replayed: true`) for about
  12 minutes after the quote, from the same server process (less if that server is holding 10,000 quotes, which drops old ones to make room); a proof signed again is a different proof and gets `nonce-used`. Without the saved proof, read
  `GET /credentagent/orders/:id/status` (the order id is the cart id inside the quoted `checkoutJwt`) or ask the store, which can match `grantRef` to `grant.ref`.
- *Key lost:* nobody can spend that grant — the gate never holds the key, and `grant.spend()` refuses it with `agent-held-key`. Nothing is drawn;
  revoke the grant and have the person approve a new one with a new key. The old signed permission stays valid until it expires, but it is unusable without the key.
- *Key leaked:* revoke at once. A store with `agents` opted in then answers `revoked`; a store that only runs `verifyDelegatedPurchase` does not look at the
  grant and keeps accepting the permission until it expires, so `budget` and `perSpend` are what bound the loss there.

**`trust: "presence-only-demo"` is required, and it means what it says.** The credential at the root of
the chain is checked against the certificate it carries itself; nothing anchors that certificate to a
real issuer yet ([#14](https://github.com/openmobilehub/credentagent/issues/14)). So an agent can mint
its own "permission", with any limits it likes, and it verifies. Every limit is enforced — but nothing
yet proves a **person** set them. Use it for demos, never as a real safety control. Leaving the option
out is a type error, and a refusal (`code: "trust"`) at runtime.

A grant created with `agentKey` is spent this way, **at any merchant its permission names** (each
checking a cart its own checkout key signed — see `checkoutSigningKey`, above) — not
through `grant.spend()`, which refuses it with `agent-held-key`: the gate has no key to spend it with,
which is the point. Leave `agentKey` out and the gate generates the key and spends server-side, as below.
**Revoking such a grant does not recall it on the hand-built path.** The agent already holds the signed permission, and
`verifyDelegatedPurchase` does not consult the grant, so the permission stays spendable until the
expiry it was signed with — today a year from creation, because a grant does not yet take its own
expiry. Bound it with `budget` and `perSpend`, which every merchant enforces. (With `agents` opted in, the gate
does check the grant on each purchase: a revoked grant answers `revoked`.)

**Every cart line must be a real purchase:** a quantity that is a whole number of at least 1, an item
price that is a whole number of minor units above 0 (so a free item can't be quoted), and a line `total`
equal to price × quantity. `signCheckout` throws on any other cart, and `verifyDelegatedPurchase`
refuses it with `"malformed"` before any limit, amount or price check. A line of −1 tea would otherwise
lower the total while every limit still held
([#286](https://github.com/openmobilehub/credentagent/issues/286)). So if you build the quote from
quantities the agent sends, check the cart with `checkLineItems` first. Its `code` says whose mistake
it is: `"quantity"` is the agent's request (a 400); `"price"`, `"line-total"` and `"malformed"` are
your own catalog or quote code (a bug to fix):

```ts
import { checkLineItems } from "@openmobilehub/credentagent-gate";

app.post("/quote", (req, res) => {
  const cart = cartFrom(req.body.items);              // YOUR code: the agent's items, priced from your catalog
  const lines = checkLineItems(cart.line_items);      // the same rule signCheckout applies
  if (!lines.ok && lines.code === "quantity") return res.status(400).json({ error: lines.detail });
  if (!lines.ok) throw new Error(lines.detail);       // your catalog's bug, not the agent's
  res.json({ checkoutJwt: credentagent.ap2.signCheckout(cart), nonce: issueNonce() });
});
```

**What a verified purchase means:** every link of both chains verifies against the key the link before it
names, both chains rest on the same wallet signature, every cart line is a real purchase (above), the cart is the one you signed, the payment pays
exactly its total, every limit in the permission holds — **a limit this verifier does not recognise, or
one missing a field, fails** — and your catalog agrees with the price. It does **not** mean a person set
those limits (see `trust`, above), so `trust_level` is `"presence-only-demo"`.

Two things stay yours: **`spent`** and **consuming the nonce**, which `verifyDelegatedPurchase` checks but
does not remember.

- **`spent` is looked up by `permissionId`** — a stable id for the permission, the same at every merchant
  and on the agent's side (`intent.permissionId`). Pass a function and it is called with the id **after**
  the chains verify, so your ledger is keyed by something the signatures vouch for. Leaving `spent` out
  refuses any permission that has a budget or a use count.
- **A budget holds per merchant.** One permission works at every store it names (each checks carts
  against its own checkout key), and each store sees only its own `spent`: a "$200 in total"
  permission is $200 at each of them. Set `budget` with that in mind.

### Permissions — remember what you asked a person to approve, and wait for it

When an agent asks a person to approve a spending permission (on their phone, or with a click on the
shop's page), the agent's server has to remember the request and wait for the approval. `createPermissions()` does both, as plain data in and
out: no chat and no card page are needed, so a text-only agent or a timer uses it the same way.

```js
import { createPermissions } from "@openmobilehub/credentagent-gate/agent";

const storeUrls = { beanbarn: "https://beanbarn.example" }; // your shops, by ids you choose
const grantId = "g1";                                       // the id the shop gave the permission when it created it

const permissions = createPermissions({
  // `wait()` calls this with what you gave to `track()`: `store` is `{ id: "beanbarn" }` (the shop), `grantId` is `"g1"`.
  // Answer what the shop says: { status, trustLevel? }, `status` being "pending", "authorized", "denied" or "revoked".
  // `/agent/grants/<id>` is this example shop's own route for that: use yours.
  read: async ({ store, grantId }) => (await fetch(`${storeUrls[store.id]}/agent/grants/${grantId}`)).json(),
});

const trackingId = await permissions.track({ store: { id: "beanbarn" }, grantId }); // same id every time for this pair
const result = await permissions.wait(trackingId);                                 // holds up to 45 s
if (result.ok) {
  // approved: result.trustLevel is the shop's own claim about how it checked
} else if (!result.stop) {
  // still waiting: call wait() again
} else {
  // result.status says why to stop: "denied", "revoked", "unknown" or "read-failed", or "pending" after 15 minutes
}
```

- **`store` is the shop** that issued the permission (`{ id, name? }`), not a data store: the place permissions are remembered is called `memory`.
- **`track()`** remembers a permission under a random `trackingId` (`trk_…`) and returns the same id for the
  same `(store.id, grantId)`. Two shops that both call a permission `"g1"` get two ids. It throws,
  saying what to pass, when `store.id` or `grantId` is missing.
- **`wait()`** reads the shop every 1.5 s and holds up to `approvalHoldMs` (default 45 s, under
  claude.ai's 60 s tool-call limit). It returns `{ ok: true, status: "authorized", trustLevel? }`, or
  `{ ok: false, status, stop }` with `status` one of `"pending"`, `"denied"`, `"revoked"`,
  `"unknown"` (this server does not know the `trackingId`; it may have restarted) or `"read-failed"`.
  `stop` says whether waiting again can help.
- **A failed read is not "not approved".** A throw, no answer, or a `status` that is not
  `"pending" | "authorized" | "denied" | "revoked"` is a failed read: the wait keeps reading until its
  hold ends, then says `"read-failed"`. A read that has not answered after 10 s counts as failed too, so a hanging shop cannot hold a wait past its limit. Pass `onReadError` to hear why each read failed (a typo in the URL looks the same as an outage otherwise). After `readFailureMs` (default 2 minutes) of reads with no
  success, `stop` is `true`. Failures further apart than `modelGraceMs` plus about 12 s (a card left open,
  say) are not one outage: the count starts again.
- **A run of waits.** Consecutive waits (each starting within `modelGraceMs`, default 20 s, of the
  last one ending) are one run. A permission still pending after `approvalWindowMs` (default 15
  minutes) of one run gets `stop: true`; a wait that starts later begins a new run with the full window and a fresh count of failed reads.
- **`denied` and `revoked` are final:** every later reader sees them, from memory, without reading
  the shop again. An entry is forgotten 24 hours after it was tracked (never approved) or became
  final, and 30 days after its last use once approved.
- **Save what you need to ask again.** A `trackingId` lives in `memory`. After a restart, call `track()` again with the same shop id and `grantId`: it starts a fresh entry.
- **`wait()` rejects only when `memory` itself fails;** everything about the shop and the permission is in the result.
- **One running copy by default.** The default memory lives in this process: after a restart, or on
  another copy of the server, a `trackingId` is `unknown`. Pass `memory`, a `PermissionMemory` with
  `get`, `set` (compare-and-set, with `ifVersion`) and `delete`, to share it. The time limits then
  hold across copies. No shared implementation ships yet.
- **It never decides whether anything may be bought.** The shop enforces every limit on every
  purchase. `trustLevel` is the shop's claim, passed on as given.

### Webhooks — tell a *different* service when an order settles

`on("order.settled", …)` only fires in the process that settled the order. When fulfillment runs
elsewhere, register a **webhook**: the gate sends a **signed** HTTP `POST` and the other service
verifies it — the Stripe idiom (`constructEvent`). Real HMAC signature, replay-protected.

```ts
// SENDING — configure once; a settled order is POSTed to each endpoint (signed, retried, non-blocking):
new CredentAgent({ webhooks: { endpoints: [{ url: "https://fulfillment.example/hooks", secret: process.env.WHSEC }] } });

// RECEIVING — a different service; only the shared secret. Verify the RAW body:
import { constructEvent } from "@openmobilehub/credentagent-gate";
app.post("/hooks", express.raw({ type: "application/json" }), (req, res) => {
  let event;
  try { event = constructEvent(req.body, req.get("CredentAgent-Signature"), process.env.WHSEC); }
  catch (err) { return res.status(400).send(err.message); }        // forged / tampered / replayed → rejected
  if (event.type === "order.settled") fulfill(event.data.object.orderId); // dedupe on event.id
  res.json({ received: true });
});
```

Signature: `CredentAgent-Signature: t=…,v1=<hex HMAC-SHA256>` over `` `${t}.${rawBody}` ``, secret
`whsec_…`. Delivery is **at-least-once** with retry (dedupe on `event.id`) — it never blocks a settled
order. Endpoint URLs must be **https** (http only for localhost dev — enforced where endpoints enter);
redirects are never followed, and each attempt is bounded by a timeout (`timeoutMs`, default 10s).
`verifyEvent(...)` is the never-throws verdict door if you prefer a result to a try/catch. Runnable:
[`examples/order-webhooks/`](https://github.com/openmobilehub/credentagent/tree/main/examples/order-webhooks).

## Cards — show the moment in the chat (`/cards`)

### The problem cards solve

When an agent shops across several merchants, each merchant is its own MCP server. Everything the
agent knows about a spending grant ("up to $200", "approved", "no real money moves") comes from a
merchant, not from the agent. In plain chat text the model paraphrases it, and the person can't tell
whose words they're reading: the merchant's claim, or the model's summary of it.

A card fixes that. Your server returns plain data, and Claude or ChatGPT draws it as a panel the
model can't reword:

- **It names the source.** The trust line is a sentence fixed by the kit, worded "As the merchant
  reports it: …" (a level the card doesn't know says to treat it as unverified). Neither the merchant
  nor the model writes it.
- **It is honest about what isn't checked.** A demo grant says it was approved with a click and no
  real money moves; a grant not yet approved says it can't spend anything.
- **The person can revoke without asking the agent.** Revoke is a button on the card, not a request
  the agent may or may not honor. It doesn't take back a signed permission the agent already holds.
- **It only shows, it never decides.** Every limit stays enforced on your server.

### What you write

Put this where you build your MCP server (where you create your `McpServer`).
With the gate's own grants, that is about seven lines (ten with imports). `createCards` once per process, the rest once per server:

```js
import { grantView } from "@openmobilehub/credentagent-gate";
import { createCards } from "@openmobilehub/credentagent-gate/cards";

const cards = createCards();                                               // once per process
cards.register(server);                                                    // serves the card page
server.registerTool("get-grant", { inputSchema, _meta: cards.toolMeta() }, async ({ grantId }) => { // asks the host to keep it model-only
  const grant = await credentagent.grants.retrieve(grantId);               // your grant, from the gate
  if (!grant) return { isError: true, content: [{ type: "text", text: "No such grant." }] };
  return cards.grant(await grantView(grant));                              // `grantView` turns it into plain card data
});
```

`grantView(grant)` is exported from `@openmobilehub/credentagent-gate`: it reads the grant's money and lifecycle
and returns the data a card renders, so you write no projection of your own. A server whose grants don't come
from the gate builds a `GrantViewData` itself (see the full example below).

To draw the card's Revoke button, name your revoke tool in
`createCards({ tools: { revoke: "revoke-grant" } })` and register it with
`cards.toolMeta({ callableFromCard: true })`, as in the full example below.

### Full example

`@openmobilehub/credentagent-gate/cards` is one card page that **any** MCP server serves — a
storefront or an agent — with no widget code of its own:

```js
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CredentAgent, grantView } from "@openmobilehub/credentagent-gate";
import { createCards } from "@openmobilehub/credentagent-gate/cards";

const credentagent = new CredentAgent({ walletOrigin: "https://my-server.example", catalog: { /* your priced catalog */ } });

// Once per process — fails at startup if the package was built without its page. `tools.revoke` names
// the tool a grant card's Revoke button calls; leave it out and the card draws no Revoke.
const cards = createCards({ tools: { revoke: "revoke-grant" } });
const inputSchema = z.object({ grantId: z.string() });

function buildServer() {
  const server = new McpServer({ name: "my-server", version: "1.0.0" });
  cards.register(server); // the page for Claude (MCP Apps) and ChatGPT (skybridge), with its CSP

  // The default: the host is asked to let only the model call this tool. Its result shows as the grant card.
  server.registerTool("get-grant", { inputSchema, _meta: cards.toolMeta() }, async ({ grantId }) =>
    cards.grant(await viewOf(grantId)),
  );
  // The card's Revoke button calls this one, so it opts in. Never opt in a tool that spends.
  // It must return the grant as a card: the button redraws the card from this result.
  server.registerTool("revoke-grant", { inputSchema, _meta: cards.toolMeta({ callableFromCard: true }) }, async ({ grantId }) => {
    await (await credentagent.grants.retrieve(grantId))?.revoke(); // yours to do; here, the gate's own grant
    return cards.grant(await viewOf(grantId));
  });
  return server;
}

// With the gate's grants, `viewOf` is the gate's `grantView` over the grant you retrieve.
const viewOf = async (grantId) => {
  const grant = await credentagent.grants.retrieve(grantId);
  if (!grant) throw new Error("No such grant."); // `retrieve` returns null for an unknown id
  return grantView(grant);
};
// If your grants don't come from the gate, build the GrantViewData yourself: the grant's plain data
// (kind: GRANT_VIEW_KIND) with the money already computed on your server.

// Your Express app: the card preview, and the approve page a pending card's Approve button opens.
app.get("/cards", (_req, res) => res.type("html").send(cards.html)); // preview: /cards?view=grant-product
credentagent.grants.serve(app); // without it Approve opens a 404
```

A runnable version, with a spend tool and the MCP wiring, is [`examples/cards-grant.mjs`](https://github.com/openmobilehub/credentagent/blob/main/examples/cards-grant.mjs). If the card's Revoke button fails, check three things: the tool's name matches `tools.revoke`, it is registered with `cards.toolMeta({ callableFromCard: true })`, and it returns `cards.grant(view)`.

`createStorefront()` calls `grantView` for its own grant tools, adding the product it looks up in its catalog (`grantView(grant, { product })`). Pass `product` only for a grant bound to exactly that one SKU and no categories: the approval card shows the product in place of the grant's allowed items, so a `product` on any other grant hides what it allows. The `GrantViewData` type and `GRANT_VIEW_KIND` are exported from `@openmobilehub/credentagent-gate/cards`.

**Which tools a card can call.** `cards.toolMeta()` asks the host to let only the model call a tool (`ui.visibility: ["model"]` for Claude, `openai/widgetAccessible: false` for ChatGPT); the host decides whether it obeys. A tool that sets no visibility of its own is different: MCP Apps hosts such as Claude let a card call it. So give every tool that spends `_meta: { ui: { visibility: ["model"] } }`, and leave `openai/widgetAccessible` unset or `false` for ChatGPT, or use `cards.toolMeta()` if its result is a card. `toolMeta({ callableFromCard: true })` opts a tool in for a card's own button, such as Revoke. The grant card's **Revoke** button calls the tool you name in `tools.revoke`, with `{ grantId }`: `cards.grant()` names it in the result's `_meta` under `REVOKE_TOOL_META` (`"credentagent/revokeTool"`). Without `tools.revoke` the card draws no Revoke button, because the page never guesses a tool name. If the call fails, the card says "This card couldn't complete that action".

**What a grant card says about trust.** Its honesty line is one of the kit's fixed sentences, picked by `trustLevel` (`server-issued-demo`, `device-signed` or `presence-only-demo`) and worded as the merchant's claim, since the card can't check it. Two states don't show the level's sentence, because it may not be true of how the grant was approved: a grant waiting for approval, or declined, says it isn't approved and can't spend, and a revoked grant with nothing spent says only that it is revoked. What a card says revoking stops comes from the grant data's `agentHeld`, because revoking doesn't recall a permission the agent holds itself (a grant created with `agentKey`): with `false` a revoked card says "No further purchases will be made.", with `true` it says "If it was approved before being revoked, the agent keeps its signed copy: revoking doesn't recall it. A store that checks this grant still refuses it.", and left out it says neither for sure. The approval card follows the same rule. `grantView()` sets it from how the grant was created, signed or not yet (`grant.agentKey !== undefined`); a view you build by hand must set it the same way. Any other level, `issuer-verified` included, shows "Trust level not recognised by this card; treat it as unverified." The merchant's own `presence` text never appears. A pending grant's Approve and Decline buttons show only for an `https:` link (or `http:` on localhost, 127.0.0.1 or [::1]); for any other link the card says it isn't a safe web address, and `cards.grant()` tells the model not to pass it on.

`/cards` runs on Node: `createCards()` reads the built page with `node:fs`, so don't bundle it for a browser.

### Ask the person to approve a permission (server half)

Pass your [`createPermissions()`](#permissions--remember-what-you-asked-a-person-to-approve-and-wait-for-it) result, and name your purchase tool:

```js
import { z } from "zod";
import { createPermissions } from "@openmobilehub/credentagent-gate/agent";
import { createCards } from "@openmobilehub/credentagent-gate/cards";

// `server` is your McpServer; `read` asks a store about a grant (see Permissions, linked above).
// The stores this agent buys from: the model picks one by id, and no other address is ever called.
const STORES = new Map([["beanbarn", "https://beanbarn.example"]]);
const inputSchema = z.object({ store: z.enum([...STORES.keys()]), perSpend: z.number().positive(), budget: z.number().positive(), why: z.string().optional() });

const permissions = createPermissions({ read });                       // how to ask a store about a grant
const cards = createCards({ permissions, tools: { buy: "buy" } });     // once per process
cards.register(server);                                                // also adds the two tools below

server.registerTool("request-permission", { inputSchema, _meta: cards.toolMeta() }, async (args) => {
  const grant = await askTheStoreForAGrant(STORES.get(args.store), args); // your call to the store
  return cards.permission({
    store: { id: args.store, name: grant.store },
    grantId: grant.grantId,
    approveUrl: grant.approveUrl,                                      // a QR only if it is a safe web address
    products: grant.products,
    limits: { perSpend: args.perSpend, budget: args.budget, currency: "USD" },
    why: args.why,
    trustLevel: grant.trustLevel,                                      // the store's claim
  });
});
```

A store answer with no grant id or no product list gives a notice instead, and missing `limits` throw.
The result carries a `trackingId`, the approval link and its QR code (in `_meta`, so it costs the model
no context). `cards.register(server)` adds `wait-for-approval`, which the model calls until the person
approves (rename it with `tools.wait`, or pass `registerWait: false` and write your own around
`permissions.wait()`), and `credentagent-permission-status`, which only the card calls. Both take a
`trackingId` and nothing else, and neither can spend. `permissions.buy()` is not built yet, so for
now your buy tool keeps its own map from `trackingId` (in the result's `structuredContent`) to the
store and `grantId`. The card that draws the permission is the next
step: today the page shows nothing for it, and the person approves from the link in the model's reply.

A card only shows; it never decides — every limit must be enforced on your server. Today the page renders
grants; `/cards` with no `view` lists them all (`?view=grant-pending`, `grant-product`, `grant-category`,
`grant-open`, `grant-low`, `grant-spent`, `grant-revoked`, `grant-declined`). The
permission card, the offers card and the receipt card are next
([#256](https://github.com/openmobilehub/credentagent/issues/256)).

## Bring your own host — mount on YOUR MCP server

`createStorefront()` is one host; the product promise is "mount the gate on **any** app." If you
have your own Express + MCP server, your own catalog/pricing, and your own order store, wire the
gate over them with **`defineHost(...)`** — you should never call the low-level `completeOrder` by
hand or reach into `app.locals` yourself.

Give `defineHost` three things — how you **price** an order, how you **read** a created order, and
where **completed** orders go — and it builds the shared completion for you, owns the per-order
verification store, and publishes every seam. Then `mount(app)` serves the proof pages over them:

```ts
import { CredentAgent, defineHost, age, payment, required } from "@openmobilehub/credentagent-gate";

const host = defineHost({
  catalog: { createOrder: (items, orderId) => priceFromMyCatalog(items, orderId) }, // amount source of truth
  orderStore: { read: (orderId) => myOrders.get(orderId) ?? null },                 // your created order
  records: { read: (id) => myCompleted.get(id), write: (rec) => myCompleted.set(rec.orderId, rec) },
  signingKey: process.env.GATE_SECRET, // stable across instances; or { allowEphemeralKey: true } for dev
  returnUrl: (id) => `/checkout/${id}`, // your checkout route — where a rail returns the buyer after a proof
});

host.publish(app);                                     // publish the seams onto your app
new CredentAgent({ walletOrigin }).mount(app);         // serve the /credentagent/* proof pages over them

// Your OWN place-order / MCP tool calls host.complete(...), so the gates run server-side on YOUR
// completion path too (not just in a rendered page — Security invariant 1). Typed plain data back:
app.post("/checkout/:id", async (req, res) => {
  const order = priceFromMyCatalog([{ productId: "wine", quantity: 1 }], req.params.id);
  const result = await host.complete({ order, mandateId: `demo-${order.id}`, amount: order.total, currency: "USD", method: "demo", gates: [{ gate: "demo", pass: true, detail: "" }] });
  res.status(result.completed ? 200 : 402).json(result); // { completed:false, reason:"age" } until proven
});
```

- **`host.complete(input)`** is the same shared completion the rails use — one choke point, no second
  weaker path. It re-prices from your catalog (never the token), runs the age + any custom `gate()`
  credentials, settles, and records idempotently, returning `{ completed, reason? }`.
- **`returnUrl`** is where a rail sends the buyer back after they prove. Set it to your own checkout
  route — otherwise the rails default to `/checkout?order=<id>`, which a non-storefront host does not
  serve, and the buyer lands on a dead link.
- **`host.verificationStore`** is the per-order proof store (default in-memory; inject a shared store
  — e.g. Redis — for a multi-instance deploy). The rails write it when the buyer proves; your
  completion reads it. It also holds the order's requirements: `requirements()` seals them into
  each approve link, and the first credential, dc-payment or delegated page opened from one saves
  them (`record.requirements`). A link you build by hand carries no seal, so it saves nothing yet.
  For a store of your own, add the optional `writePart(orderId, slot, part)` so two proofs saved at
  the same moment don't overwrite each other (except a custom proof the order's saved requirements
  don't name, which the gate still merges into the record); `read()` then returns the record with
  each part merged in by `mergeVerificationRecord`, from the slots `verificationSlots(requirements)` lists.
- **Fail-closed like `mount()`:** `defineHost` throws at construction on an incomplete or contradictory
  seam set (missing `catalog`/`orderStore`, both `records` and a `completion`, or neither a `signingKey`
  nor `allowEphemeralKey`).
- **Advanced:** pass your own `completion` seam instead of `records` if you'd rather bind `completeOrder`
  yourself. Runnable end-to-end:
  [`examples/bring-your-own-host.mjs`](https://github.com/openmobilehub/credentagent/blob/main/examples/bring-your-own-host.mjs).

> Still storefront-only (not yet in `defineHost`): the catalog-injected MCP shopping tools, the widget
> bundle, and the `?cart=` stateless-order transport wiring — `createStorefront()` remains the batteries-
> included host. `defineHost` covers the seam contract (pricing, orders, completion, verification), which
> is what a custom host actually needs.

## The three execution contexts

The split is load-bearing — conflating them is the documented root cause of confusion
([spec §0](https://github.com/openmobilehub/credentagent/blob/main/specs/001-credentagent-sdk/spec.md)). v0.1 is consolidated **Mode A**:

1. **Tool — mints the link + reports requirements.** Your `checkout` handler runs once when
   checkout is requested. There is no phone in the loop, so it does **not** run a ceremony — it
   calls `credentagent.requirements(order, policy)` and surfaces the resulting `requires` manifest.
2. **Page — runs the gates.** The buyer opens the link once and completes every verification and
   payment in a single browser session, on the `/credentagent/*` routes `mount()` serves.
3. **Poll — reports completion.** The agent polls (MCP has no server→client push) and reports the
   result. It never performs the ceremony.

`requirements()` is the **code→data boundary** (Principle VI): it runs your `.when()` / `appliesTo`
predicates server-side, sorts `payment` last, and emits a flat, JSON-safe manifest — **no functions
cross the wire**. The manifest's `requires[]` is exactly what the agent and the widget receive.

## The credential model

Built-ins, custom credentials, and effects are one shape (`Credential` + `Effect`):

| Builder | Effect | Verifies |
| :-- | :-- | :-- |
| `age.over(n)` | `gate()` | the explicit positive `age_over_${n} === true` (an 18+ proof never satisfies a 21+ gate) |
| `membership.discount(n)` | `discount({ percent: n })` | a non-empty `membership_number`; applies the discount once |
| `payment.in(cur)` | `authorize()` | `authorized === true`; settles last, amount derived from the order |

Wrap each in `required(c)` or `optional(c)` to build the ordered policy array. Attach a call-site
conditional with `.when((order) => boolean)` — it returns a fresh `Credential` (non-mutating) whose
predicate is AND-ed onto any existing `appliesTo`.

**Gate any credential** with `defineCredential` — no registration step, usable by object:

```ts
import { defineCredential, dcql, gate } from "@openmobilehub/credentagent-gate";

const prescription = defineCredential({
  id: "prescription",
  request: dcql({ docType: "org.hl7.prescription.1", claims: ["rx_valid"] }),
  verify: (c) => c.rx_valid === true,
  effect: gate(),                                   // custom credentials support gate() only
  appliesTo: (order) => order.lines.some((l) => l.requiresRx),  // definition-time conditional
  ui: { label: "Prescription", action: "Verify prescription" },
});
// …then drop required(prescription) into the same policy array.
```

`dcql({ docType, claims })` is concise sugar for a single-mdoc DCQL query (selective disclosure,
never-retain by default). The credential id defaults to a stable, unique derivation from the full
doctype (`org.openwallet.payment.1` → `org_openwallet_payment_1`); pass `dcql({ docType, claims, id })`
to name it yourself. The three effect builders — `gate()`, `discount({ percent })`, `authorize()` —
are the only effects the resolver interprets. A **custom** credential takes `gate()` only:
`defineCredential` throws on `discount()` or `authorize()`, because neither would be enforced for it
yet (a custom `authorize` would complete unproven). The built-ins that use them (`membership`,
`payment`) keep their own paths.

A custom credential is **served by the mounted ceremony and enforced end-to-end** — no new code
path: `requirements()` registers it by id, the credential-gate rail builds the wallet request from
its own `request`/`verify`, and `completeOrder` enforces every applicable `gate()` on the shared
completion path (a hard block, independent of `required`/`optional`). Worked pack:
[`examples/professional-license.mjs`](../../examples/professional-license.mjs).

> **Multi-instance / serverless:** register-on-resolve is enough for one long-lived process, but
> where checkout and completion can land on different instances (serverless, multiple workers) an
> instance that never ran `requirements()` has a cold registry — its completion sweep would no-op
> and an applicable `gate()` could complete unproven. Declare your custom credentials up front so
> every instance enforces them from boot: `new CredentAgent({ credentials: [prescription] })`.

## Honest status

Honesty is carried in the **types**, not prose (Principle VII):

- **`enforcedAt: "checkout"`** — v0.1 is consolidated Mode A: every gate runs on the checkout page
  (Context 2) and is enforced server-side on the completion path. (`"tool"` is the Mode-B blocking
  shape — roadmap.)
- **`trust_level: "presence-only-demo"`** — the gate enforces *disclosure* (an explicit positive
  claim, not token-presence) and *binding* (nonce / ephemeral key), but **not trust** (mdoc
  issuer / device signatures). A self-crafted mdoc would pass. **This is a flow demo, not a real
  safety control** — never present it as one. Issuer-trust verification (Multipaz / `@auth0/mdl`,
  `trust_level: "issuer-verified"`) is roadmap.
- **`trust_level: "device-signed"`** — used by device-signed spending grants (`grants.create({
  signing: "device" })`, below). Here the gate **does** verify the wallet's signature over the
  grant's exact bounds — an SD-JWT VC Key Binding JWT carrying the AP2 Mandate Content, checked
  against the key the credential names in `cnf`, with every revealed claim checked against the
  issuer-signed `_sd` digests — a real holder-of-key binding, one step past presence-only. What is still demo is only the trust **anchor**: the gate does not
  check who issued the payment credential (no issuer/VICAL check; that is the roadmap `issuer-verified`
  line, issue #14), so a self-crafted device key would still pass. The signature is real; the
  anchor is not — the page and the type both say exactly that, and the gate never claims
  `issuer-verified` for the in-gate check.

The three rails `mount()` serves differ in how much crypto is real today:

| Rail (`/credentagent/*`) | What it proves | Trust today |
| :-- | :-- | :-- |
| `passkey` (same-device + cross-device caBLE) | WebAuthn assertion verified against this server's origin / RP-ID, user-verification required, nonce/replay-bound — **real cryptography** (`@simplewebauthn`) | real WebAuthn crypto |
| `credential` (age / membership) | OpenID4VP presentation; the explicit positive claim is checked, but the mdoc's issuer/device signatures are **not** verified | `presence-only-demo` |
| `dc-payment` (Digital Credentials API) | amount-bound mdoc presentation; the JWE vp_token + device signature are taken at face value, **not** cryptographically verified | `presence-only-demo` |
| `delegated` (opt-in — `mount({ verifier })`) | the same policy, verified + settled by an **external** verifier/processor; the gate re-derives the binding and re-runs your policy, and **relays** the verdict's trust | the verifier's — `issuer-verified` with a real anchor |

The built-in OpenID4VP plumbing is scaffolded; cryptographic mdoc trust is the integration step, not
new cryptography. The payment mandate a checkout ceremony records (`ap2.PaymentMandate`) is AP2-shaped
and not key-signed: the passkey rail's carries a dev integrity hash, and the dc-payment rail's carries none.
`trust_level: "issuer-verified"` is reachable **today** through the `verifier` seam (below) — the gate
relays a level a real anchor produced; it does not verify issuer signatures itself.

### Presenting a stable reader identity (optional)

By default the OpenID4VP rails **self-sign an ephemeral reader certificate per request**, so a
wallet has no reason to trust the verifier and shows an "unknown verifier" warning. Pass a stable
reader identity and the rails present it instead — a wallet that trusts it (via an imported RICAL)
shows the verifier as trusted:

```ts
new CredentAgent({
  walletOrigin: "https://shop.example",
  readerIdentity: {
    key: readFileSync("reader.key", "utf8"),   // PEM, EC P-256
    cert: readFileSync("reader.pem", "utf8"),  // PEM leaf → rides in the request's `x5c`
  },
});
```

The cert's SubjectAltName must cover the `walletOrigin` host or the wallet rejects the request
(origin binding); the client warns at construction on a mismatch.

> **This is verifier trust, not issuer trust — they point in opposite directions.** It changes
> whether the *wallet* trusts *us* to ask. It does **not** verify the mdoc the wallet presents
> *back*, so `trust_level` stays **`presence-only-demo`** either way.

### Real trust: delegate to an external verifier (`verifier`)

The built-in rails lack an issuer/device **trust anchor** — that is what keeps them
`presence-only-demo`. Pass a `verifier` seam and the gate serves a **delegated ceremony**: your same
`gate()` policy runs a real, issuer-trust-verified, amount-bound payment through an external
verifier/processor (e.g. a Multipaz verifier + a UPay-style processor), **inside** the mounted
ceremony instead of around it. Your policy and storefront are unchanged — only the backend moves in.

**1. The adapter you write.** A plain object with three methods, each a thin wrapper over a
verifier/processor you already have — in plain words:

```ts
interface DelegatedVerifier {
  // "Tell the checker: verify these credentials, bound to exactly $124 payable to me."
  buildRequest(input: { order, dcql, binding, origin }): DelegatedHandoff;
  // "Fetch the checker's verdict, server-to-server, by reference — no money moves here."
  consume(input: { reference, order }): DelegatedVerdict;
  // "Charge. The gate calls this ONLY after its own re-checks pass."
  settle?(input: { reference, order, amount, currency }): SettlementRecordLike;
}
```

Type your adapter with `import type { DelegatedVerifier } from "@openmobilehub/credentagent-gate"` and
let the compiler guide you through each method's exact input/output shape.

`settle` is **optional**: an identity-only gate (age, a licence, membership) completes without it —
there is nothing to charge.

**2. Plugging it in.** One option, your policy untouched — either path works:

```ts
// with the storefront
const store = createStorefront({ verifier });
new CredentAgent().mount(store.app);            // zero-arg — picks the verifier off app.locals

// or storefront-less
credentagent.mount(app, { ...seams, verifier });
```

**3. What happens at runtime.** Checkout → one **delegated** approve link → the wallet ceremony runs
with the checker → the browser returns **only a sealed, order-bound reference** (never the result, so
it cannot forge an approval) → the gate re-prices from the catalog, re-runs *your* policy over the
disclosed claims, **then** authorizes `settle` → the order is recorded with the checker's `trust_level`.

The one rule that makes delegation safe: **trust is delegable, binding is not.**

- The **verifier** brings what the gate lacks: issuer/device signature verification against a real
  anchor. Its verdict reports `trust_level: "issuer-verified"`, which the gate **relays** — it never
  synthesizes a level it did not receive.
- The **gate** keeps what it must never outsource: it re-derives the amount/payee from the catalog and
  re-checks the verdict against it, re-runs *your* policy over the disclosed claims (an 18+ verifier
  check never satisfies `age.over(21)`), and only **then** authorizes `settle`. A verifier that
  approves the wrong amount — or a laxer age than the merchant requires — is refused before any money moves.

The concrete verifier is a **host-side adapter** — no processor-specific symbol lives in this package.

> **No adapter ships in this package.** This package defines the *interface*; the first real adapter
> lives host-side in the [Utopia Marketplace MCP server](https://github.com/openwallet-foundation/multipaz-utopia/tree/main/organizations/marketplace/mcp) —
> [`src/verifier.ts`](https://github.com/openwallet-foundation/multipaz-utopia/blob/main/organizations/marketplace/mcp/src/verifier.ts), which hands verification and settlement to Multipaz and UPay.
> Without a host like that, the way to run the delegated rail is a **stand-in** like the scripted verifier in
> [`examples/delegated-verifier/`](../../examples/delegated-verifier) — a test double, never shipped, and
> deliberately kept out of the runnable `run-storefront` example. Stating this plainly is the honesty
> fence working, not a gap.

> **A refused tool call is a protocol, not a wall.** For a page-less tool, `gated()` returns a typed
> **`verification_required`** envelope the agent *drives* (which credential, a per-order approve link,
> the tool to poll) instead of completing — the retained blocking **Mode B** primitive.

## Grants — approve once, the agent spends while you're away

You approve **one spending limit** — *"up to $100 at this store, max $30 per purchase, Beverages
only"* — and your agent buys against it unattended, every rule re-checked **server-side** on every
spend. This is the human-NOT-present resource, `credentagent.grants` (spec 009):

```ts
import express from "express";
import { CredentAgent } from "@openmobilehub/credentagent-gate";

const app = express();
app.use(express.json());
const credentagent = new CredentAgent({
  walletOrigin: "https://shop.example",
  catalog: { coffee: { price: 18, category: "Beverages" }, wine: { price: 21, minAge: 21, category: "Beverages" } },
});

// ── once, at startup ─────────────────────────────────────────────
credentagent.grants.serve(app);                       // serves each grant's approveUrl (approve/deny page)

// ── the human approves ONCE ──────────────────────────────────────
const grant = await credentagent.grants.create({
  merchant: "utopia", budget: 100, perSpend: 30,
  allow: { categories: ["Beverages"] },               // bound WHAT may be bought, not just how much
});
sendToUser(grant.approveUrl);                         // grant.status: "pending" → "authorized" | "denied"

// ── later, human AWAY — rehydrate and spend within the sealed bounds ──
const g = await credentagent.grants.retrieve(grant.id);
if (g.status === "authorized") {
  const s = await g.spend({ idempotencyKey: "order-1", items: [{ sku: "coffee" }] });
  //  → { ok: true, amount: 18, remaining: 82, authorization: "delegated" }
  //  or { ok: false, code: "per-spend-exceeded" | "budget-exceeded" | "not-allowed" | "step-up" | "revoked" | … }
  await g.revoke();                                   // kill-switch — the very next spend refuses
}
```

The refusal `code` is a **typed union** (`GrantDoorCode`) — a typo fails to compile. A retried
`idempotencyKey` replays the ORIGINAL outcome, refusal included, so a key can never be repurposed.
The sealed bounds are **immutable** after create. Try all of it clickable in
[`examples/demo-hub/`](https://github.com/openmobilehub/credentagent/tree/main/examples/demo-hub)
(Section 3) or the two-pane [`examples/grants-proto/`](https://github.com/openmobilehub/credentagent/tree/main/examples/grants-proto).

### Asking for what's missing first — MRTR (multi round-trip)

A grant for *"sneakers"* is not yet a grant for a **particular pair**. `MultiRoundTrip` implements
MCP's [multi round-trip request](https://modelcontextprotocol.io/specification/draft/basic/patterns/mrtr)
pattern so a tool can answer *"which size?"* instead of a link, and finish the job on the next call —
with **no server-side session** between the two:

```ts
import { MultiRoundTrip } from "@openmobilehub/credentagent-gate";

const rounds = new MultiRoundTrip({ secret: process.env.GATE_SECRET });  // configure once

// inside your tool handler — the same code runs on every round:
const round = rounds.open({
  request: "create-spending-grant",     // what this state may be presented on
  params: { budget, perSpend, item },   // the money bounds it was minted for
  principal: sessionId,                 // whose session it belongs to
  state: requestState,                  // the opaque blob the client echoed back
  responses: inputResponses,            // the human's answers to the last round
});
if (!round.ok) return refuse(round.code);          // "tampered" | "expired" | "wrong-request" | "wrong-principal"

if (!round.answers.size) {
  return round.ask({                               // → { resultType: "input_required", inputRequests, requestState }
    size: { message: "Which size?", fields: { size: { type: "string", enum: ["US 9", "US 10"] } } },
  });
}
mintTheGrant(round.answers);                       // enough information — do the thing
```

Everything gathered so far rides in `requestState`, which travels **through the client** — so the
spec (and repo invariants 2 + 4) treat it as attacker-controlled. `open()` refuses a blob that fails
its **HMAC**, that has **expired**, or that was minted for a **different call, different money
bounds, or different session**; and it merges **only** answers to questions this flow actually asked.
Anything else is dropped.

A flow can also seal facts of its **own** into the blob: `round.ask(questions, { carry: { grantId } })`
comes back as `round.carried` on the next call. Carried facts are **server-attested** — the client
transports them but can neither set nor edit them (the seal covers them), and they ride forward
untouched when a later `ask()` omits `carry`. That is what lets a flow park a record id across a
*wait* round — "the grant is minted; call again once the human has tapped Approve" — and treat the
client's reply as a **doorbell only**, re-reading the record server-side instead of believing the
answer.

> **Honesty.** The seal proves *this server* minted the blob and nobody edited it in transit. It does
> not prove a human gave the answers inside: on a host still speaking the 2025 protocol, the
> **agent** answers on the human's behalf (`answers`, the flat fallback channel), and even an MCP
> 2026-07-28 client may answer by itself. That is why the resolved purchase is still spelled out on
> the approve page — the human's tap is what counts.
> The gate stays free of the MCP SDK: it builds the `input_required` wire shape itself, and an MCP
> server hands it to the SDK (`inputRequired(...)` in `@modelcontextprotocol/server` v2) — see
> `@openmobilehub/credentagent-storefront`'s `create-spending-grant`.
### Device-signed grants — the wallet signs the grant first (spec 012)

**Approving a grant is a signature.** A grant's `approveUrl` serves a signing ceremony, and the
grant only reaches `"authorized"` once a wallet on the phone **signs its exact bounds** — the wallet
returns an SD-JWT VC presentation whose Key Binding JWT carries the AP2 Mandate Content for the
budget, the per-purchase cap and the allowed items (spec 014). Nothing can be spent against a grant
no device signed, and a device-signed grant can only ever buy the products its mandate names — the
`allow` bounds follow the live catalog, the signature does not.

Pass **`signing: "page"`** to opt into the older **click-to-approve** stand-in, where the server
takes the human's word for it (`trustLevel: "server-issued-demo"`). It exists for demos, examples
and CI — anywhere no phone is in the loop. The weaker door is still there; it just has to be asked
for by name.

> **What the signature does and does not prove.** It proves **holder-of-key** and **binding**: the
> device key signed over *these* bounds, so a spend always traces to what the human authorized. It
> does **not** yet prove **trust** — there is no issuer anchor, so a self-minted credential passes
> ([#14](https://github.com/openmobilehub/credentagent/issues/14)). `trustLevel` says
> `"device-signed"`, never `"issuer-verified"`.

```ts
const grant = await credentagent.grants.create({
  merchant: "utopia", budget: 200, perSpend: 130,
  allow: { categories: ["Beverages"] },
  // signing defaults to "device" — pass signing: "page" for the click-to-approve stand-in
});
sendToUser(grant.approveUrl);                         // → the signing ceremony (not click-to-approve)
// …the human signs on their phone…
const g = await credentagent.grants.retrieve(grant.id);
g.status;      // "authorized" — ONLY after the gate verified the device signature over these bounds
g.trustLevel;  // "device-signed"
g.mandate;     // { boundsHash, signedAt, credentialType, verifiedBy, mandates } — the evidence, plain data
const s = await g.spend({ idempotencyKey: "order-1", items: [{ sku: "coffee" }] });
// s.mandate → { id, boundsHash } — every spend traces to the signed Intent Mandate (FR-5)
```

**The invariant:** signed by the device **first**, spent by the agent **second**. A device-mode grant
that was never device-signed can never spend; a spend always traces to the exact signed bounds.

> **Breaking, since the AP2 delegated-intent rail (spec 014):** `grant.mandate.credentialDoctype`
> is now **`credentialType`**. It holds an SD-JWT VC type (`vct`) rather than an ISO-mdoc doctype,
> and a field named "doctype" would be untrue. `mandate.mandates` is new and optional — the AP2
> Mandate Content the wallet signed, so a grant can answer "what did I authorize?" without
> rebuilding it.

**Honesty (`trust_level: "device-signed"`, not `"issuer-verified"`):** the device signature is
**real** — the gate verifies the holder's Key Binding JWT against the key the credential names in
`cnf`, checks the `sd_hash` that binds it to the disclosures presented, and rebuilds the Mandate
Content from its own grant record to require the wallet signed those exact terms. What is **still
demo** is the trust **anchor**: the gate does **not** check who issued the payment credential (that
hardening is issue #14), so a self-crafted credential would pass. The
verify runs through a **seam**, the `IntentVerifyBackend` type, which only direct callers of
`verifyIntentPresentation` can plug into (the signing route always uses the in-gate backend). The
in-gate backend attests `device-signed` / `verifiedBy: "gate"`; wiring an external verifier (the
`DelegatedVerifier` seam) that reports a stronger, issuer-backed level is the fast-follow, and the
gate **relays** that level verbatim with the attestor recorded in `verifiedBy`.

Test the whole flow **with no phone** using the exported simulated wallet — see
[`examples/device-signed-grants.mjs`](https://github.com/openmobilehub/credentagent/blob/main/examples/device-signed-grants.mjs)
(`devSimulateWalletSignature` produces a real device signature the way Stripe's test cards stand in
for a real card). **That is the way to test in CI.**

**Sign a grant on your phone, in three steps:**

1. Install a Multipaz Wallet **development build** that supports AP2's `delegate` request. It comes
   from pull requests that are still open ([multipaz-wallet#48](https://github.com/openwallet-foundation/multipaz-wallet/pull/48),
   [multipaz#2178](https://github.com/openwallet-foundation/multipaz/pull/2178) and
   [multipaz#2196](https://github.com/openwallet-foundation/multipaz/pull/2196)), so there is no
   release yet. Download the [debug APK](https://drive.google.com/file/d/13NRT4uTDY4DZT6NMYmq-x2ABMY9eOR5j/view?usp=share_link)
   that signed the grant in [issue #466](https://github.com/openmobilehub/credentagent/issues/466)
   (a debug build that reports the version `2026.W46.0-pr-48-176-git-55db8c2-dirty`, SHA-256
   `fc36639981b13b74ececdc156253811f516f365c45dd7467270c7c3e1d9bcc8d`: check it before you install, with `shasum -a 256 <file>` on macOS, `sha256sum <file>` on Linux or
   `certutil -hashfile <file> SHA256` on Windows). It is an earlier version of multipaz-wallet#48 plus one fix, built from the branch
   [`build/466-recorded-wallet`](https://github.com/TheBlackBit/multipaz-wallet/tree/build/466-recorded-wallet).
   **No released wallet signs a grant yet**; a released one rejects the request. When a release
   includes those changes, this link is replaced by it (tracked in issue #472).
2. In the wallet, add the **Payment card** from the official issuer at
   [`issuer.multipaz.org`](https://issuer.multipaz.org/issuer/?config_id=payment_sca_sd_jwt)
   (credential configuration `payment_sca_sd_jwt`). The issuer lists **two** cards both named
   "Payment card"; the grant needs the **SD-JWT** one, because AP2's `delegate` request exists only
   for SD-JWT. The mdoc one (`payment_sca_mdoc`) won't match, and the phone says "Your info wasn't found" (seen
   on a phone, [issue #466](https://github.com/openmobilehub/credentagent/issues/466)). Nor will the
   repo's mdoc `payment.mpzpass`: the request is SD-JWT only.
3. Open the approve link and press "Sign with your wallet". On a computer, scan the QR code with the
   phone. Then approve in the wallet.

The grant asks for an SD-JWT payment credential (`vct` `urn:emvco:dpc:card:1` or `com.emvco.dpc`)
that discloses `credential_id` (the official card) or `payment_instrument_id` (the repo's test
card, below). This was run on an Android phone against the hosted dev store and ended with the
grant `authorized` ([issue #466](https://github.com/openmobilehub/credentagent/issues/466)). The
wallet shows the requester as unknown: unless the host passes a `readerIdentity`, the server signs
its request with a self-signed certificate that no reader trust list (RICAL) in the wallet lists (see
[Presenting a stable reader identity](#presenting-a-stable-reader-identity-optional)). The gate does **not** check who issued the card, so a grant it verifies stays
`device-signed`, not `issuer-verified`.

The repo's own test card, `node tools/demo-pki/mint/mint-dpc-sdjwt.mjs --mpzpass`, is a **test
fixture** for this repo's tests, not the way to try the product. It has not been tried on a phone
with the current request.

### Credentials on a grant — presented before you authorize, or not at all

The storefront pins the exact product before the link exists (above), so a grant can be *for* a
bottle of whiskey. That used to be a grant that could spend **$0.00**: every purchase refused
`step-up`, and nothing told the human before they authorized it. Two things fix that, on the page
they were already opening.

**It tells you.** `grant.ageScope` reads the products the grant NAMES against your catalog — the
agent is never asked — and the page names them back:

```ts
grant.ageScope  // → { minimumAge: 21, items: [{ sku: "oak-whiskey", name: "Oak Reserve Whiskey", price: 124, minAge: 21 }] }
```

It does **not** guess. A grant bounded by category alone names no product, so it gets no age step:
a page that warned "this category MIGHT contain something 21+" would be warning about an item
nobody chose, and would be wrong the moment the catalog changed.

**It lets you unlock them.** The page grows a *"Verify 21+ with your wallet"* step — the same
OpenID4VP ceremony as the checkout age gate, run at the one moment the human is holding their
phone. What they prove is sealed into the grant, and their agent can then buy those items while
they're away. Decline, and *"Approve without them"* gives you exactly today's grant.

**The same moment can carry your loyalty card.** Set `loyaltyDiscountPct` and the page grows a
second, optional step — present your membership, and every purchase the agent makes under that
grant is discounted:

```ts
const credentagent = new CredentAgent({ catalog, loyaltyDiscountPct: 10 });
const s = await g.spend({ idempotencyKey: "o-1", items: [{ sku: "coffee" }] });
//  → { ok: true, amount: 16.2, remaining: 83.8, … }     // $18 − 10%
```

The rate is **sealed into the grant** when it authorizes, not read from config at spend time — so
changing your programme never re-prices a grant somebody already agreed to. And it is the *same*
sealed number on both sides of the money: the delegate key signs the discounted amount, and
`completeOrder` re-derives it independently and refuses the draw unless they match to the cent. The
per-purchase cap is measured on what the human is actually **charged**, not the shelf price.

Nothing about identity is delegated to the agent: the credential is the **human's**, presented by
**their** wallet while they are **present**. Without an age proof, an age-restricted item still
refuses `step-up` — and a proof only ever opens items at or below what it proved, so an 18+ proof
never opens a 21+ item.

On a **device-signed** grant these steps sit above the signature, and the claims are inside
`canonicalIntentBounds` — so the wallet's signature covers the exact terms the page showed,
credentials included. A claim recorded after the request was sealed changes the hash and the
signature stops verifying, rather than riding a signature given for different terms.

> **Honesty:** the wire crypto is real (signed OpenID4VP request, sealed nonce, JWE/HPKE decrypt,
> ISO-mdoc parse) but there is **no issuer trust anchor** yet — `trust_level` is
> `"presence-only-demo"` and a self-crafted credential would pass. This is disclosure and binding,
> **not** a real age-safety control, until issuer-verified trust lands.

See it in every state: [`examples/grants-approve/`](https://github.com/openmobilehub/credentagent/tree/main/examples/grants-approve).


### Under the hood — the delegated-draw seams (005)

`grants` wraps **`DelegatedGate`** (`preApprove`/`spend`/`revoke`), which remains exported for
direct use:

```ts
const gate  = new DelegatedGate({ catalog: { coffee: 18 } });
const grant = await gate.preApprove({ merchant: "blue-bottle", perOrder: 30, total: 100 });
const result = await grant.spend({ idempotencyKey: "order-1", item: "coffee" });
await grant.revoke();
```

Under that facade are **signer-agnostic seams** for redeeming a user-sealed
**Intent Mandate** (a bounded, revocable delegation) with no live human — `sealIntent` / `checkDraw`
(pure, total, typed refusals), a `RevocationStore` (per-intent + subject kill-switch, atomic
single-use consume), and an additive, fail-closed **draw branch** in `completeOrder` that re-runs
every bounds + revocation check server-side, writes a `delegationId`, and **suppresses settlement**.
An age-restricted cart completes on that branch **only** against an age claim the human sealed into
the intent at approval time, tested at the order's re-derived threshold — absent, too low, or past
its stated validity, it steps up to a live ceremony (`ageProofCovers` is the one predicate).

Honesty (Principle VII, constitution v1.1.0): draws carry a **`presence`** axis (`"delegated"` /
`"delegated-demo"`) — *when* consent happened — separate from `trust_level` — *how strongly it's
bound*. The wire crypto is **real** (ES256 over the canonical draw; content-addressed `intentId`), but
v0.1 has **no issuer/DeviceKey trust anchor and no per-draw proof-of-possession** — the grant is
effectively a bearer instrument, fenced as a demo. A *real* HNP control requires `presence:
"delegated"` **and** `trust_level: "issuer-verified"`; the HTTP intent rail + the wallet server that
provide those are later increments.

## API surface

```ts
// Client (configure once, then declarative calls)
class CredentAgent {
  constructor(opts?: CredentAgentOptions);   // walletOrigin, store, credentials, branding, inspectPresentations,
                                             // readerIdentity, orderStore, completedOrderStore, gateSecret, webhooks,
                                             // catalog, loyaltyDiscountPct, mandateSigningKey, checkoutSigningKey
                                             // (the two keys: stable private P-256 JWKs from your secret manager)
  requirements(order: GateOrder, policy: Step[]): VerificationManifestEntry[];   // Context 1
  mount(app: ExpressApp, ceremony?: MountCeremony): void;                        // Context 2 (+ /.well-known/did.json, or /did.json for a store under a path)
  doctor(opts?: { print?: boolean }): DoctorReport;                              // config preflight (#25)
  readonly orders: Orders;     // orders.create / retrieve / serve
  readonly grants: Grants;     // spending grants
  readonly webhooks: Webhooks;
  readonly ap2: Ap2Issuer;     // AP2 mandates signed with mandateSigningKey
  on(event: "order.settled", handler): void;
}

// Policy builders + extensibility
age.over(n)  ·  membership.discount(n)  ·  payment.in(currency)
required(c)  ·  optional(c)  ·  .when((order) => boolean)
defineCredential({ id, request, verify, effect, appliesTo?, ui })
dcql({ docType, claims })  ·  gate()  ·  discount({ percent?, amount? })  ·  authorize()

// Stores + host-side composition seam
MemoryVerificationStore  ·  mergeVerificationRecord(record, part)  ·  verificationSlots(requirements?)  ·  completeOrder(input, ctx)

// Bring your own host — the typed seam contract (builds completion + publishes the seams)
defineHost({ catalog, orderStore, records | completion, signingKey | allowEphemeralKey })
  → { verificationStore, publish(app), complete(input) → { completed, reason? } }

// Delegated draws (HNP, 005 preview) — the Stripe-grade facade + the underlying seams
DelegatedGate  ·  gate.preApprove(bounds) → DelegatedGrant  ·  grant.spend(purchase) → SpendResult  ·  grant.revoke()
sealIntent  ·  checkDraw  ·  signDraw  ·  MemoryRevocationStore  ·  Draw / IntentBounds / CommittedDraw / Refusal

// Cart Mandate (ap2.CartMandate) — signed, tamper-evident cart integrity; the
// signingKey-gated check in completeOrder + the opt-in `statelessOrders` transport
issueCartMandate(args, secret)  ·  verifyCartMandate(mandate, orderId, secret)  ·  DEFAULT_CART_MANDATE_TTL_MS

// AP2 mandates (SD-JWT, ES256) — the store's own, and checking any
credentagent.ap2.checkout(args) · .payment(args) · .openCheckout(args) · .openPayment(args) · .signCheckout(checkout)
verifyMandate(token, { publicJwk, … })  ·  didWebFor(origin)  ·  didDocument(...)  ·  resolveSigningKey(...)

// Agent purchases — the store's side (the agent's side is the /agent entry point below)
verifyDelegatedPurchase(proof, { trust: "presence-only-demo", audience, nonce, checkoutKey, price, spent?, nowMs? })
  → PurchaseVerdict | PurchaseRefusal   // { ok: false, code, detail, violations? }
checkLineItems(cart.line_items) → { ok: true } | { ok: false, code: "quantity" | "price" | "line-total" | "malformed", detail }

// Money — an Amount is integer minor units; converting to minor units refuses rather than rounds
amountFrom · amountOfMinor · amountsEqual · formatAmount · sumAmounts · toMajorUnits · toMinorUnits · exponentFor

// Retained Mode-B / roadmap blocking primitive
gated()  ·  buildVerificationRequired()  ·  isVerificationRequired()  ·  envelopeInstruction()
ageDcql()  ·  ENVELOPE_VERSION  ·  ENVELOPE_SENTINEL

// Types: CredentAgentOptions, GateOrder, OrderLine, Credential, Step, Effect,
//        VerificationManifestEntry, VerificationStore, VerificationRecord, SavedRequirement, VerificationSlot,
//        TrustLevel, DcqlQuery, DcqlClaim, DcqlCredentialOption, ExpressApp,
//        CompletionSeam / SettlementSeam / CeremonyOrder (host composition)
//        DelegatedVerifier / DelegatedVerdict / DelegatedHandoff / SettlementRecordLike (delegated seam)

// Entry points besides the root
"@openmobilehub/credentagent-gate/agent"   // the AGENT's side; holds its private key, so never imported by a store
  AgentKey.generate() · AgentKey.fromJwk(jwk) · DelegatedIntent.fromWalletPresentation({ presentation, disclosures }) · intent.spend(args) → DelegatedPurchaseProof
  createPermissions({ read, memory?, approvalHoldMs?, approvalWindowMs?, readFailureMs?, modelGraceMs?, onReadError? }) → { track({ store, grantId }) → trackingId, wait(trackingId) → PermissionResult, forget(trackingId) }
"@openmobilehub/credentagent-gate/cards"   // the card kit: one card page any MCP server serves (see Cards)
  grantView(grant, { product? }) → Promise<GrantViewData>   // a live grant as plain card data (exported from the root)
  createCards({ permissions?, registerWait?, tools?: { buy?, wait?, revoke? } }) → { html, register(server), toolMeta({ invoking?, invoked?, callableFromCard? }), grant(view, { note? }) → CardResult, permission(input, { note? }) → Promise<CardResult> }   // `permissions` needs `tools.buy`
  PERMISSION_KIND · NOTICE_KIND · PERMISSION_STATUS_TOOL · QR_META_KEY · PermissionInput · PermissionCardData · PermissionProduct · TrackingIdSchema
  GRANT_VIEW_KIND · REVOKE_TOOL_META · GrantViewData · GrantViewProduct · CardsOptions · CardResult · CardsServer · CardToolMeta · CardToolMetaOptions
```

More on the API: [`docs/reference/api.md`](https://github.com/openmobilehub/credentagent/blob/main/docs/reference/api.md).
The first design specs ([`specs/001`–`003`](https://github.com/openmobilehub/credentagent/tree/main/specs)) predate the project's
rename: they still use its old name (Attesto) and old routes, so don't build against them.

Apache-2.0 · part of [Open Mobile Hub](https://openmobilehub.org) (Linux Foundation).
