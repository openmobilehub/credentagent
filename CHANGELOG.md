# Changelog

What changed in each release of the two npm packages built from this repo:

- **`@openmobilehub/credentagent-gate`** — the Gate (`new CredentAgent()`, `credentagent.mount(app)`).
- **`@openmobilehub/credentagent-storefront`** — the reference storefront (`createStorefront()`).

Both packages version in lockstep, so one entry covers both. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the version is `0.x`, a **minor**
bump (0.4 → 0.5) is the signal for a breaking change; a patch bump never breaks.

Entries marked **BREAKING** need a change in your code when you upgrade. They are called out
especially for the policy DSL (`age` / `membership` / `payment` / `defineCredential`), the
`requires` manifest, and `trust_level`.

**Honesty note, for every release below.** `trust_level: "presence-only-demo"` means the
OpenID4VP rails check that the wallet *disclosed* the right claim and that the answer is *bound*
to this order (nonce, ephemeral key) — but they do **not** check who issued the credential. A
self-crafted mdoc would pass. Issuer-verified trust built into the gate has **not shipped** in any
version here. From 0.4.0 on, the gate can relay the verdict of an external verifier you plug in
(the delegated verifier); before 0.4.0 nothing in the packages could produce `issuer-verified`.

**npm can lag `main`.** `[Unreleased]` lists what is merged but not yet in a release. Check what
npm actually serves with `npm view @openmobilehub/credentagent-gate version`.

## [Unreleased]

### Added

- **Permission cards, server half** (`@openmobilehub/credentagent-gate/cards`):
  `createCards({ permissions, tools: { buy: "buy" } })` — `tools.buy`, your purchase tool's name, is
  required with `permissions` — then `cards.permission()`, and the `wait-for-approval` and
  `credentagent-permission-status` tools that `cards.register()` adds. `register()` needs the server's
  `registerTool` only when `permissions` is given, and says so at startup; without `permissions`
  nothing changes. The card that draws the permission is not built yet (#437, part of #256).

### Fixed

- A card's safe-link check accepts only text. A list whose first item was an `https:` link passed it,
  with whatever else the list held. This also covers `cards.grant()`'s `approveUrl`.
- `permissions.wait()` counts store failures as one outage only when they are close together (within
  `modelGraceMs` plus about 12 s), so two short outages far apart no longer say to stop.

## [0.7.0] - 2026-12-29

### Added

- `createPermissions()` in `@openmobilehub/credentagent-gate/agent`: an agent remembers the spending
  permissions it asked a person to approve, and waits for the approval. `track({ store, grantId })`
  returns a `trackingId` (the same id for the same `store.id` and `grantId`); `wait(trackingId)`
  reads the shop every 1.5 s, holds up to 45 s, and answers `{ ok, status, stop }`; `forget()` drops
  one. A failed read is never "not approved", a denied or revoked permission stays that way for
  every reader, and a run of waits stops after 15 minutes pending or 2 minutes of failed reads.
  A read that has not answered after 10 s counts as a failed read, and `onReadError` says why a read
  failed. `trackingId`s start with `trk_`. Permissions are remembered in this process unless a
  `PermissionMemory` is passed; no shared one ships yet. Nothing in the packages calls it yet (#436, part of #256).
- Agent-signed purchases, opt-in: `new CredentAgent({ agents: { trust: "presence-only-demo" } })` makes
  `grants.serve(app)` also serve the store's side of a purchase by an agent that holds its own key — the
  permission, a quote, and a proof route (`/credentagent/grants/:id/delegation`, `/purchases`,
  `/purchases/:nonce/proof`). The gate prices from your catalog, keeps the budget on the grant, consumes the
  one-time code, and finishes the order through the shared completion path (`order.settled`, webhooks,
  `orders.retrieve`). A retry of the same proof gets the same receipt back (`replayed: true`), from the same process and for
  about 12 minutes. The saved order says `authorization: "delegated"`, lists the lines and any discount, and carries
  `grantRef` (match it to `grant.ref`; a keyed hash, so it never exposes the grant id). Each grant may hold 5 open
  quotes and 50 that bought nothing for about 12 minutes; past either, the quote route answers `too-many-quotes`
  (HTTP 429). Without `agents`, nothing changes. `agents` needs `catalog` too: the constructor throws without it. A grant card says a store that checks the grant still refuses it once revoked. The signatures are real; nothing proves who issued the credential (#14) (#263).
- The grant signing page now accepts the SD-JWT Payment card from Multipaz's issuer
  (`payment_sca_sd_jwt` at `issuer.multipaz.org`), as well as the test card `tools/demo-pki/mint/`
  mints. The request asks the wallet for either `credential_id` (the official card) or
  `payment_instrument_id` (the test card), as DCQL `claim_sets`, and `/verify` requires one of them
  to be disclosed, non-empty and signed by the key in the card's own certificate. The gate does not
  check who issued the card: a card anyone mints with these claim names passes too, so a grant it
  verifies itself stays `device-signed`, not `issuer-verified`. Before, the request asked only for
  `payment_instrument_id`, which the official card does not carry, so the phone showed "Your info
  wasn't found". Checked once on a phone, for the official card only, with a development wallet
  build against a local server; the test card is covered by tests but has not been tried on a phone
  with the new request. Signing a grant still needs a wallet that supports AP2's `delegate`
  request; no released wallet does yet. The issuer lists two cards both named "Payment card": a
  grant needs the SD-JWT one, not the mdoc one. `SimulateOptions` gains `cardShape: "multipaz-dpc"` for
  tests; the simulator signs that card itself (#465, part of #464).
- Each order's requirements are now saved with its proofs, in the order's verification record
  (`record.requirements`), so a server that never ran `requirements()` can read what the order
  needs. `requirements()` seals them into every mounted approve link (a new `requirements=` query
  parameter, signed with the rails' signing key and bound to the order id, which makes each link
  about 150–250 characters longer). The first credential, dc-payment or delegated page opened from
  such a link saves them, once. Links a host builds by hand, such as the Pay buttons on the
  `orders.serve()` checkout page and the storefront's, carry no seal yet, so those orders save
  nothing (#446). An age requirement holds one number: the stricter of the policy's
  `age.over(n)` and the order's highest `minimumAge` tag. An age proof now also saves the age it
  was made at (`provenOver`). Nothing reads either yet, so no order completes or is refused
  differently (#444, the first step of #442).
- `VerificationStore` has an optional `writePart(orderId, slot, part)`, which saves one proof
  without rewriting the rest of the record, so two proofs saved for one order at the same moment
  no longer overwrite each other. The exception is a custom requirement's proof that the order's
  saved requirements don't name (an order opened from a link without a seal has none saved): the
  gate still merges that one into the record, as before, so two of those saved at once can still
  collide, and the buyer proves again. The in-memory store and `redisStorage()` implement it;
  Redis keeps each part under a key of its own. A store without `writePart` works as before, and `doctor()` warns about it on a
  deployment (`verification-store-merges-parts`). `mergeVerificationRecord` and
  `verificationSlots` are exported for stores that add it.
- `REVOKE_TOOL_META` (`"credentagent/revokeTool"`) from `@openmobilehub/credentagent-gate/cards`: the
  `_meta` key under which a grant tool result names the server's Revoke tool. The card kit's page
  draws a Revoke button only when the result names one, so a server that builds the result by hand
  imports this rather than typing the string (#434).
- `createCards()` from `@openmobilehub/credentagent-gate/cards`: any MCP server can now show the card
  kit's grant cards in Claude and ChatGPT. `cards.register(server)` serves the card page,
  `cards.toolMeta()` links a tool to it, and `cards.grant(view)` returns a grant as a card. A tool
  linked with `cards.toolMeta()` asks the host to let only the model call it; `toolMeta({ callableFromCard: true })`
  lets a card's button call one, such as the Revoke tool you name in
  `createCards({ tools: { revoke } })`. A tool with no visibility of its own can be called by a card
  in Claude, so give every tool that spends `_meta: { ui: { visibility: ["model"] } }` and leave
  `openai/widgetAccessible` unset or `false`. The storefront's own tools don't follow this yet,
  `spend-from-grant` included: they move onto `cards.toolMeta()` in a later step (#293).
- `grantView(grant, { product? })` from `@openmobilehub/credentagent-gate`: a live grant as the plain
  data a card renders. A server on the gate's grants writes
  `cards.grant(await grantView(await credentagent.grants.retrieve(id)))`, with no projection of its
  own. It moved out of the storefront, which now calls it and adds only its catalog lookup (#435).
  `product` is kept only for a grant that allows exactly that one SKU and no categories; for any other
  grant the card lists everything the person approves.
- A pending grant's card now says whose page Approve opens: "Opens the merchant's approval page at
  {host} ↗", where it said "Opens the CredentAgent approval page ↗". With `cards.grant()` any server
  supplies that link, so the card shows its host instead of naming the gate (#435).
- `GrantViewData.agentHeld` from `@openmobilehub/credentagent-gate/cards`: `true` for a grant created
  with `agentKey`, signed or not yet, so a card never says revoking stops what it can't. Set it with
  `agentHeld: grant.agentKey !== undefined`; `createStorefront()` does (#435).

### Changed

- **BREAKING:** `@openmobilehub/credentagent-gate/cards` now runs on Node only: it reads the built
  card page with `node:fs`. 0.6.0 exported only types and one constant from it. **Migration:** if
  you imported it into a browser bundle, stop; type-only imports (`import type`) still work (#435).
- The spending-grant card's trust line no longer says "not wallet-signed" for every grant: it follows the
  grant's state and then its `trustLevel`, in the fixed sentences listed below. A list of grants shows one
  line per distinct sentence. The grant's own page, after the wallet signs or the grant is declined, no
  longer says approving there "stands in for the wallet ceremony". The agent note on a pending spending
  grant now asks for a short reply only when the human already sees the card (#429).
- **BREAKING (TypeScript):** a `Grant` now has a required `ref`, and an order's `authorization` can be
  `"delegated"` as well as `"direct"`. **Migration:** add `ref` to any `Grant` you build by hand (a test
  double, for example), and handle `"delegated"` wherever you switch on `authorization` (#263).
- **BREAKING (plain-`http:` hosts):** the storefront widget's pending spending-grant card shows Approve and Decline only when the
  approval link is an `https:` address, or `http:` on `localhost`, `127.0.0.1` or `[::1]`. Otherwise
  it says "The merchant's link isn't a safe web address, so this card doesn't show it." The link is
  built from the gate's `walletOrigin`, so a wallet origin on plain `http:` anywhere else (a LAN
  address, a `.local` name, a `*.localhost` subdomain) no longer gets the buttons: serve it over
  `https:` or use `localhost`. **Migration:** serve your `walletOrigin` over `https:` (#434).
- A spending-grant card's honesty line, in the storefront widget too, is now one of the card kit's
  fixed sentences, chosen by the grant's `trustLevel` and worded as the merchant's claim. A
  click-approved grant now reads "As the merchant reports it: a demo, approved with a click on a page —
  nothing was signed on a phone. No real money moves." with no `delegated-demo · limits enforced
  server-side · ` in front of it (0.6.0 said "delegated-demo · limits enforced server-side · consent is
  dev-sealed, not wallet-signed", which was false for a grant signed on a phone; the sentence had
  already changed on `main` in #458). A grant waiting for approval, or declined, reads "As the merchant reports it: not approved, so
  this grant can't spend anything.", and a revoked one with nothing spent "As the merchant reports it:
  revoked." A level the card doesn't know shows "Trust level not recognised by this card; treat it as
  unverified." (#435).
- A spending-grant card says what revoking stops only as far as the new `agentHeld` field tells it,
  since revoking doesn't recall a permission the agent holds itself. With `false`, the closed card
  keeps "No further purchases will be made." and the approval card keeps "or you revoke it". With
  `true`, the closed card says "If it was approved before being revoked, the agent keeps its signed
  copy: revoking doesn't recall it." and the approval card "Once you sign, revoking won't recall it
  from the agent." Without it, neither card says what revoking stops for sure. The storefront fills it
  in (#435).
- `verifyDelegatedPurchase` accepts the agent's last hop typed `kb-sd-jwt` as well as `kb+sd-jwt`
  (before, only `kb+sd-jwt`), as AP2's own verifier does; `cnf` still decides whether a hop ends the
  chain. This reaches only agents built without this package: the gate's own agent signs
  `kb+sd-jwt`. The signing page does not accept `kb-sd-jwt`, because it sees only the wallet's hop
  (#473).

### Fixed

- Signing a spending grant with the updated Multipaz Wallet (a development build, not released yet)
  no longer ends in "presentation carries no key-binding JWT" (#473). That wallet sends its
  signature in the middle of the answer, followed by the mandate disclosures (the Delegated SD-JWT
  layout of the Delegate SD-JWT draft, §5.1.1), where the signing page looked for it at the end.
  The page reads both layouts. It now accepts the new layout and the new type spelling below, and
  refuses one more kind of malformed signature. Checked against a real answer captured on a phone
  from a development build of that wallet, which is replayed as a test.
  - The page already refused a key binding with the wrong number of parts. It now also refuses,
    in either layout, one whose signature has a character outside base64url, such as `=`, `+` or
    `/`. 0.6.0 authorized such a grant. If the agent held its key, the agent could not spend it.
    If the gate held the key, the gate spent it as usual; that grant is now refused at signing.
  - The wallet types its signature `kb-sd-jwt+kb`, a spelling the draft uses in §6 (§5.1.4 writes
    `kb+sd-jwt+kb`). The signing page and the merchant's chain verifier (`verifyDelegatedPurchase`)
    now accept either. The gate does not choose the wallet's type; the wallet does.
  - **Update the gate and merchants together.** A merchant still on 0.6.0 accepts only
    `kb+sd-jwt+kb`, so it refuses a spending grant this wallet signed, with `code: "typ"`, when the
    agent spends it, after the user has left.
  - If you call `verifyIntentPresentation` with your own `IntentVerifyBackend`, wrap
    `inGateBackend`; it reads both layouts and both type spellings.
  - `verifyIntentPresentation` now returns `intent.presentation` re-serialized for the new layout,
    in the earlier shape (`<credential>~<disclosures>~<key binding>`), so the code that spends it
    is unchanged.
  - New test-only options on the simulated wallet, `devSimulateWalletSignature`:
    `delegatedLayout`, `overrideKbDisclosure` and `breakKbEncoding`.

- Creating a spending grant from claude.ai no longer hangs with a product grid where the grant card
  should be. Three causes, fixed together:
  - On a client that can ask the person questions itself (MCP 2026-07-28 with `elicitation`, which
    claude.ai's connectors now are), `create-spending-grant` asked for the approval in a form. The
    call stayed open behind it, so the host got no result to draw the card from, the approve link
    was text inside the form, and the client retried the form up to 10 times, each one holding
    `approvalHoldMs` (45 s). The pending grant is now the tool's result on every client; only the
    product questions (size, colour) still use `input_required`.
  - The storefront widget fell back to the product picker whenever a grant tool's answer carried no
    grant (questions, a refusal) or had not arrived within two seconds. A widget a grant tool opened
    now shows a one-line notice instead, with "Show products" as the way to the picker.
  - A client re-sends the last request-level `requestState` by itself. One left over from an
    unfinished flow, past its 15 minutes, got the next call refused as `expired` although the agent
    had sent none. It is now dropped and the call starts over, believing nothing from it. Still
    refused: a forged or edited state, a fresh one minted for another call or session, and a lapsed
    one passed as the tool's own argument.
- The storefront widget no longer flashes the product grid before a spending-grant card. It now
  shows nothing until the tool result that opened it arrives, then the card for that result; a host
  that never sends one still gets the product picker after two seconds, or the notice above when a
  grant tool opened the widget (#428).
- Paying with a current Multipaz wallet no longer fails with "this wallet signed no
  transaction_data_hash … (update the wallet app)". Multipaz renamed the signed amount fields to
  `transactionDataHash` / `transactionDataHashAlg` in August 2026, and the gate only read the old
  names. It now reads both, and still refuses a missing or mismatched hash.
- Multipaz Wallet no longer refuses to sign a spending permission tied to the agent's key ("Pass
  cannot be sent"). The signing request now names that format `dSD-JWT+KB`, and keeps `dSD-JWT` for a
  mandate with no key. A mandate whose `cnf` holds no complete P-256 key now throws. Checked locally;
  signing end to end on a physical phone with this change has not been verified (#481).

### Known issues

These are the security, money and demo-blocking bugs open in 0.7.0, not every open bug. The rest are in
the [open bug list](https://github.com/openmobilehub/credentagent/issues?q=is%3Aissue+is%3Aopen+label%3Abug).

**Checks and policies**
- The built-in pages accept a typed-in claim such as "over 21" with no wallet, with no switch to turn
  this off (#352).
- An age check in the policy is only enforced when the item has a `minimumAge` (#354).
- A spending grant skips a store's custom credential checks, such as a prescription (#139).
- The delegated page decides whether there is a payment from every policy the server has seen (#353), and
  the identity-only approve page shows no amount though a `settle` step still charges (#409).

**Agent purchases and spending permissions**
- The AI can switch a spending grant to click-to-approve and approve it itself (#280).
- With `agents` on, anyone who knows a grant id can read its signed permission, including what the wallet
  disclosed with it; spending still needs the agent's key (#453).
- With `agents` on, the budget is given back when the order store saves an order and then fails (#482).
- Two purchases at the same moment can spend past the signed budget (#261, and #287 in the demo stores).
- A store accepts an agent's purchase that names no way to pay (#262).
- A phone-signed permission lasts a year, and revoking the grant doesn't end it (#239).
- A signed $50 budget reads as $5,000 to AP2's reference code (#282).
- A store's price quote never expires (#249), and two stores sharing one `walletOrigin` and signing key
  accept each other's quotes (#335).
- `verifyDelegatedPurchase` accepts a missing nonce or audience from a JavaScript caller (#324).

**Orders, privacy and wallet pages**
- The Multipaz Wallet on Android has been seen crashing on "Agree and continue" at checkout (#480).
- A total such as 3 × $4.90 is refused at payment (#360).
- Double-clicking "Complete purchase (demo)" can fulfil an order twice with a shared order store (#358).
- The order's proof receipt repeats some values the wallet disclosed (#350).
- The phone-wallet payment page shows check results without escaping them (#196).
- The gate decides its own web address from a header the client can set (#229).

## [0.6.0] - 2026-10-19

### Added

- AP2 delegation end to end: an agent spends a phone-signed spending permission with its own
  key, and a merchant can verify it (#195, #235). The phone now signs the Agent Payments
  Protocol's own Mandate Content rather than a format this project invented, and the optional
  `grant.mandate.mandates` holds what it signed (#189).
- `@openmobilehub/credentagent-gate/cards` — the grant card's data contract (`GRANT_VIEW_KIND`,
  `GrantViewData`, `GrantViewProduct`), the first slice of the card kit. The card components
  themselves are not exported yet (#258).
- `inspectPresentations` — links each wallet answer to Multipaz Tools so you can inspect it (#223),
  and an order proof receipt that keeps each proof with its order (#224, #225).
- The store's checkout and consent pages can be served under a path prefix (#228).
- `/version` and the real MCP server version, so you can see which version a store runs (#210).
- An identity-only delegated gate: the external verifier checks age and nobody pays (#160).
- A `CHANGELOG.md` (this file), checked before every publish (#376).

### Changed

- **BREAKING:** a grant's `mandate.credentialDoctype` is now **`mandate.credentialType`**. It holds
  an SD-JWT VC type (`vct`), not an ISO-mdoc doctype. Rename the field wherever you read it (#189).
- **BREAKING:** `buildIntentSignRequest` and `verifyIntentPresentation` (the phone-signing
  functions) now **require** `merchantUrl`: the store's public address with its path
  (`https://shop.example/coffee`), as an absolute http(s) URL. A missing or invalid one makes the
  request throw and the verify refuse. With it, a spending permission for one store no longer works
  at another store on the same host (#334).
  **Migration:** a store served under a path now reports a merchant id (`ap2.merchant.id`) that
  includes the path, so grants whose key the agent holds (`grants.create({ agentKey })`) signed
  before this change are refused there. Create a new grant and have the person sign it (an
  authorized grant can't be re-signed). A store at the root of the same host keeps accepting the old
  ones until they expire. Each deployment needs its own `walletOrigin`.
- **BREAKING:** `buildIntentSignRequest` and `verifyIntentPresentation` also require `delegate`,
  `mandateExp` and `allowedSkus` (#189, #195).
- **BREAKING:** a custom `IntentVerifyBackend` receives `{ sdjwt, audience, nonce }` instead of
  `{ deviceResponseB64url, sessionTranscript }`, and must return `delegatePayload` (the key-binding
  JWT's `delegate_payload`, verbatim). The type marks it optional, but without it every verify fails
  with "mandate mismatch". In its result, `IntentVerifyResult.credentialDoctype` and
  `IntentTrustVerdict.docType` are now `credentialType`, and `SimulateOptions.overrideDocType` is
  now `overrideVct` (#189, #195).
- **BREAKING:** phone signing (`signing: "device"`, the default for grants) now asks the wallet for
  an **SD-JWT** payment credential (`vct` `urn:emvco:dpc:card:1` or `com.emvco.dpc`) instead of the
  mdoc `org.multipaz.payment.sca.1`. A wallet set up for 0.5.0 can't sign a grant until it holds one
  (`tools/demo-pki/mint/mint-dpc-sdjwt.mjs --mpzpass` mints a demo one). No released wallet supports
  AP2's `delegate` request yet; test with `devSimulateWalletSignature` (#189, #195).
- **BREAKING (boot check):** on a deployment, `doctor()` reports a missing `mandateSigningKey` as an
  **error** (`ephemeral-mandate-key`), so a host that exits when `doctor()` isn't ok won't start until
  it passes one, even if it never mints a mandate. Whether this should be a warning is open (#361).
  A missing `checkoutSigningKey` is a warning (#195, #235).
- The package READMEs were brought in line with what the next release ships (#329, #310).

### Removed

- **BREAKING (storefront):** the `@openmobilehub/credentagent-storefront/firestore` entry point.
  It was declared in every published version (0.2.0–0.5.0) but never built, so importing it always
  failed with "Cannot find module". The `CatalogSource` option stays; the README shows how to write
  one over your own database (#314).

### Fixed

- A store served under a path publishes its signing key where clients look for it (#347).
- The product-picker widget's MCP Apps policy (`_meta.ui.csp`) no longer lists the bare `data:`
  scheme, and the ChatGPT copy now declares that policy too, so MCP Apps hosts get the same one.
  ChatGPT's own `openai/widgetCSP` still lists `data:`, so product images keep rendering there (#385).
- The storefront empties the cart when the order completes on another instance (#227), keeps the
  picker on one cart (#211), and refuses MCP listen streams that only burn serverless time (#215).

### Security

- An agent can no longer lower an order total by adding a line with a negative quantity (#346).
  The same fix refuses a fractional quantity (half a coffee at half price) in `grant.spend`, which
  0.3.0 to 0.5.0 accept if your code passes the agent's quantity through unchecked.
- Consent pages no longer run script taken from a crafted checkout link (#332). **This affects
  every published version from 0.2.0 to 0.5.0 (storefront 0.2.1 too): upgrade.** It came in with
  stateless carts (#32). Below 1.0 a caret range (`^0.5.0`) never moves you to the next minor
  version on its own.
- A completed order's status no longer returns the shopper's raw wallet answer (#327). The
  option that kept it (`inspectPresentations`) is new since 0.5.0, so no published version has this.

### Known issues

- Two deployments that share one `walletOrigin` and one checkout signing key accept each other's
  price quotes. Give each store its own `checkoutSigningKey` (#335).
- A store's price quote never expires, so an agent can keep an old quote and spend it later; a
  changed price is still refused (#249).
- The gate's built-in pages accept a typed-in claim such as "over 21" with no wallet, and there's no
  switch to turn this off, even on a server that uses an outside verifier (#352). Also in 0.5.0.
- The full list of open bugs that ship in 0.6.0 is in the
  [v0.6.0 release notes](https://github.com/openmobilehub/credentagent/releases/tag/v0.6.0).

## [0.5.0] - 2026-09-26

### Added

- Device-signed spending grants: the wallet signs the grant's exact bounds before anything can be
  spent, and such grants carry the new `trust_level: "device-signed"` (#148). The signature is
  verified; the trust **anchor** is still a self-minted demo credential, so this is not
  `issuer-verified`.
- Grant widgets: a visual card for a grant, and grants that survive a restart (#151). The human
  can name the exact product before a spending-grant link is created (#175), and is told what a
  grant can't buy before authorizing it (#173).
- `list-products` and batch product lookups in the storefront (#190).
- `redisStorage.fromEnv()` — storefront storage from standard deployment environment variables
  (#128).

### Changed

- **BREAKING:** `grants.create()` now defaults to `signing: "device"`. A caller that relied on the
  old click-to-approve default must pass `signing: "page"` (#148).
- The storefront works on the July 2026 MCP protocol version that claude.ai now uses (#201).

### Fixed

- A refused order tells the buyer why it was refused (#193); a failed amount-binding hash check
  says why it failed (#181).
- The dc-payment rail honors the hash algorithm the wallet uses for `transaction_data` (#147).
- The hosted gate pages are presentable, and their docs match what they do (#179).

### Security

- A place-order for an order the server never found is refused instead of falling through (#185).

## [0.4.0] - 2026-07-29

### Added

- `credentagent.doctor()` — a one-call configuration preflight (#134).
- `defineHost()` — the typed contract for bringing your own host (#136).
- `CredentAgent({ branding })` — brand the ceremony pages with one option (#132).
- Real delegated payments: an external checker verifies and settles, while the gate re-derives the
  amount and payee and re-runs your policy first (#103).
- On the iOS / ISO-mdoc path, the stable reader identity is presented too (#133).

### Changed

- **BREAKING:** the `DelegatedVerifier` contract published in 0.3.x. `consume()` no longer settles;
  settlement moves to a new `settle()` that the gate calls only after its own checks pass.
  `DelegatedVerdict.settlement` is removed, and `binding.payee` is now required (#103; issue #161).

### Fixed

- Custom credential effects no longer fail open, deadlock, or do nothing (#131).
- Every `dcql()` credential gets a unique id (#127).
- Concurrent spends against the same grant are serialized, and grants price in integer cents (#135).
- The checkout receipt says truthfully how payment settled (#130).
- The storefront fails fast when the widget bundle is missing (#129), and the widget's Checkout
  button is reachable on a phone (#109).

## [0.3.1] - 2026-07-26

### Added

- Storefront: `createStorefront({ grants, merchant })` puts the spending-grant tools on the MCP
  server, so an agent can use a grant from any MCP client (#118).

### Fixed

- `browse-products` includes product ids in its text, so an agent with no widget can add items to
  the cart instead of getting stuck (#121).

## [0.3.0] - 2026-07-25

### Added

- `credentagent.orders.*` and `orders.serve(app)` — the human-present checkout, wired in one call
  (#98).
- `credentagent.webhooks` — a signed HTTP `order.settled` event, plus `constructEvent` to verify it
  (#102).
- `credentagent.grants.*` and `grants.serve(app)` — approve once, and the agent spends within the
  bounds while you are away (#112). These grants are labelled `delegated-demo` /
  `server-issued-demo`: the server takes the human's word for the approval.
- The `DelegatedVerifier` seam and the delegated-payment request rail (#91).
- A stable reader identity in the OpenID4VP request, so a wallet that trusts it doesn't warn about
  an unknown verifier (#84). This is the wallet trusting the verifier; it does not verify the
  credential, so `trust_level` stays `presence-only-demo`.
- A demo PKI toolkit for trust roots and test credentials (#100).
- The checkout page reflects intermediate ceremony steps from another device (#76) and polls the
  order status, so an open tab shows completion (#66).
- Storefront `statelessMcp` option for multi-instance serverless hosts (first shipped as
  storefront 0.2.1, published to npm on 2026-07-13 with no tag) (#56).

### Changed

- **BREAKING:** a policy the checkout can't enforce now throws when you build it.
  `optional(gate())` and `optional(payment)` throw, because an optional gate would be shown but
  never enforced. `required(discount())` throws, because a discount can't block completion. Every
  other combination (required gates, optional discounts) is unchanged (#42).
- `OrderDoor.code` is typed as a union of known codes, not a plain string (#111).

### Fixed

- The age request accepts an mDL **or** an EU PID, not both (#77).
- The checkout stepper shows only the ceremony steps the order actually needs (#62, #74).

## [0.2.0] - 2026-07-08

The first release under the name `@openmobilehub/credentagent-*`, and the first on npm under it
(tag `v0.2.0-credentagent`). The storefront also published 0.2.1 on 2026-07-13 (untagged) with the
`statelessMcp` option listed under 0.3.0.

### Changed

- **BREAKING:** the packages were renamed from `@openmobilehub/attestomcp-*` to
  `@openmobilehub/credentagent-*`, the class `AttestoMCP` to `CredentAgent`, and the ceremony
  routes from `/attestomcp/*` to `/credentagent/*` (#38).

### Added

- Storefront: Redis persistence (`createStorefront({ storage })`, #33), a dynamic catalog
  (`createStorefront({ catalog })`, #36), per-session carts (#35), and stateless orders carried in
  a signed Cart Mandate (#32).

## Before the rename: `@openmobilehub/attestomcp-*`

These versions were published under the earlier package names, which are no longer updated.

### attestomcp 0.2.0 — 2026-07-01 (tag `v0.2.0`)

- **BREAKING:** the exported class `AttestoMcp` is now `AttestoMCP`, and `AttestoMcpOptions` is
  now `AttestoMCPOptions`. Package names, routes and instance variables are unchanged (#30).

### attestomcp 0.1.0 — 2026-06-28 (tags `v0.1.0`, `v0.1.0-attestomcp`)

First release, under the name `@openmobilehub/attesto-*` (renamed to `attestomcp-*` the next day,
#8). It included:

- The Gate: the client, `requirements()` — which runs `.when()` server-side and emits the
  JSON-safe `requires` manifest — and the `age` / `membership` / `payment` / `defineCredential`
  policy builders.
- `mount(app)` and its ceremony rails: passkey (WebAuthn, same-device and cross-device), credential
  (age and membership over OpenID4VP), and dc-payment (Digital Credentials API, amount-bound).
  The OpenID4VP rails are `presence-only-demo`.
- A signed Cart Mandate (`ap2.CartMandate`), reconciled with the payment mandate so the amount
  agrees across every payment path (#1, #6).
- The storefront: `createStorefront()`, a runnable catalog-injected MCP shopping server, and the
  pure pricing / order model.

[Unreleased]: https://github.com/openmobilehub/credentagent/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/openmobilehub/credentagent/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/openmobilehub/credentagent/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/openmobilehub/credentagent/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/openmobilehub/credentagent/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/openmobilehub/credentagent/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/openmobilehub/credentagent/compare/v0.2.0-credentagent...v0.3.0
[0.2.0]: https://github.com/openmobilehub/credentagent/compare/v0.2.0...v0.2.0-credentagent
