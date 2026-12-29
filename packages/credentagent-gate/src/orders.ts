// credentagent.orders — the human-present checkout resource (spec 009).
//
//   const { id, approveUrl, manifest } = await credentagent.orders.create({ order, policy });
//   // hand approveUrl to the human; they prove on the checkout page (renderRequirements + the rails).
//   const res = await credentagent.orders.retrieve(id);   // the DOOR: ok | pending+approveUrl | reason
//
// It wraps machinery the gate already has: requirements() (the manifest), the ceremony
// rails + renderRequirements() (the approveUrl page), and completeOrder() (whose write to the
// completed-order store emits the in-process `order.settled` event — FR-009 — so a single-
// process server reacts to it instead of polling; it is an in-process listener, NOT an HTTP webhook).
//
// Stores default to in-memory and are per-order keyed (Security invariant 4 — never
// process-global); inject a shared store (Redis) for multi-instance deploys.

import type { GateOrder, Step, VerificationManifestEntry, TrustLevel } from "./types.js";
import { withoutPresentations, type ProofEntry } from "./ceremony/proofs.js";

/** A created-but-not-yet-completed order: the inputs the door + page re-derive from. */
export interface CreatedOrder {
  order: GateOrder;
  policy: Step[];
}

/** The lean record completeOrder writes when an order finishes (mirrors the storefront shape). */
export interface CompletedOrder {
  orderId: string;
  amount?: number;
  currency?: string;
  method?: string;
  txId?: string;
  network?: string;
  completedAt?: string;
  /** The signed AP2 records, when the completion path surfaces them. */
  mandateBundle?: unknown;
  /** What was proven for this order (the order proof receipt) — each with its own trust_level. */
  proofs?: ProofEntry[];
  /** `"delegated"` when an agent bought it under a spending grant while the person was away; absent
   *  means a person was present (`"direct"`). `orders.retrieve` reports it (spec 009 HR-002). */
  authorization?: "direct" | "delegated";
  /** What was bought — sku, quantity and unit price — so a handler of `order.settled` can ship it. */
  lines?: { id: string; quantity: number; unitPrice: number }[];
  /** Dollars taken off the lines' list prices (a loyalty discount): lines total minus `discount` is `amount`. */
  discount?: number;
  /** Which spending grant paid, for a delegated order: a one-way hash of the grant id: the same grant gives the same
   *  value while the gate's secret (`gateSecret`) stays the same (set it to match refs across restarts or
   *  instances), and the value opens nothing. This record is served by order id (status
   *  route, `orders.retrieve`, `order.settled`, webhooks); a grant id itself would open the grant's routes. */
  grantRef?: string;
}

/** Minimal per-order KV, mirroring VerificationStore. In-memory default; inject for prod. */
export interface OrderStore<T> {
  read(id: string): T | undefined | Promise<T | undefined>;
  write(id: string, value: T): void | Promise<void>;
  clear(id: string): void | Promise<void>;
}

export class MemoryOrderStore<T> implements OrderStore<T> {
  private readonly m = new Map<string, T>();
  read(id: string): T | undefined { return this.m.get(id); }
  write(id: string, value: T): void { this.m.set(id, value); }
  clear(id: string): void { this.m.delete(id); }
}

/** The completed-order store as every reader gets it (the status route, the paid page,
 *  `orders.retrieve`): proofs without the wallet's raw answer, even on an order stored before
 *  #320 fixed the write side. Those reads need only the order id. */
export function receiptsOnly(store: OrderStore<CompletedOrder>): OrderStore<CompletedOrder> {
  return {
    read: async (id) => {
      const done = await store.read(id);
      return done?.proofs ? { ...done, proofs: withoutPresentations(done.proofs) } : done;
    },
    write: (id, value) => store.write(id, value),
    clear: (id) => store.clear(id),
  };
}

/**
 * The refusal codes the door's `{ ok:false, code }` branch can carry — a TYPED union, not
 * `string`, so `res.code === "not-found"` autocompletes, a typo fails to compile, and a
 * `switch` on it is exhaustiveness-checked (#95 review — a bare string is a footgun).
 *
 * Today `orders.retrieve` reads stores and only refuses with `"not-found"`; it does not surface
 * policy failures — an age/payment gate refuses at the ceremony, not here. Widen this union
 * DELIBERATELY when a new orders refusal path lands; the compile error at each `switch` is the
 * reminder to handle it. (Sibling of the delegated `RefusalCode` and the webhook `WebhookRefusalCode`.)
 */
export type OrderDoorCode = "not-found";

/** The one result shape every consent path shares (spec 009 FR-003). */
export type OrderDoor =
  | { ok: true; mandateBundle?: unknown; authorization: "direct" | "delegated"; trustLevel: TrustLevel; completion: Omit<CompletedOrder, "orderId" | "mandateBundle" | "authorization"> }
  | { ok: false; pending: true; approveUrl: string; trustLevel: TrustLevel }
  | { ok: false; code: OrderDoorCode; credential?: string; trustLevel: TrustLevel };

export interface OrdersDeps {
  walletOrigin: string;
  /** Resolve the policy to the serializable manifest (CredentAgent.requirements). */
  requirements: (order: GateOrder, policy: Step[]) => VerificationManifestEntry[];
  created: OrderStore<CreatedOrder>;
  /** The completed-order store; its write() fires "order.settled". */
  completed: OrderStore<CompletedOrder>;
  emit: (event: "order.settled", payload: { id: string }) => void;
  /** Fan the settled order out to registered HTTP webhook endpoints (fire-and-forget). */
  deliverWebhook?: (type: "order.settled", object: CompletedOrder) => void;
  /** Wire the checkout (rails + page + completion) onto an Express app — `orders.serve(app)`. */
  serve: (app: unknown) => void;
}

const genId = (): string => `ord_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
const TRUST: TrustLevel = "presence-only-demo";

export class Orders {
  constructor(private readonly deps: OrdersDeps) {}

  /** Open an order that needs consent. Returns the id, the approve link, and the manifest. */
  async create({ order, policy }: { order: GateOrder; policy: Step[] }): Promise<{
    id: string;
    approveUrl: string;
    manifest: VerificationManifestEntry[];
  }> {
    const id = order.id && order.id.trim() !== "" ? order.id : genId();
    const withId: GateOrder = { ...order, id };
    const manifest = this.deps.requirements(withId, policy);   // re-priced/resolved server-side (invariant 2)
    // Fail fast at the developer's desk, not the shopper's checkout: payment refuses an
    // age-restricted line until age is proven, and the checkout page offers an age step only
    // when the policy has one for this order — without it the order could never complete.
    // The strictest line, so the suggested age step is the one the whole order needs.
    const restricted = withId.lines
      .filter((l) => typeof l.minimumAge === "number" && l.minimumAge > 0)
      .sort((a, b) => b.minimumAge! - a.minimumAge!)[0];
    if (restricted && !manifest.some((e) => e.credential === "age")) {
      throw new Error(
        `orders.create(): line "${restricted.id}" has minimumAge ${restricted.minimumAge}, but the policy has no age step for this order, ` +
          `so it could never be paid. Add required(age.over(${restricted.minimumAge})) to the policy.`,
      );
    }
    // Await persistence BEFORE handing out approveUrl: with an injected async/shared store
    // (Redis, multi-instance) an unawaited write can still be in flight when the human opens
    // the link on another instance — the page would 404 on an order create() reported.
    await this.deps.created.write(id, { order: withId, policy });
    return { id, approveUrl: `${this.deps.walletOrigin}/credentagent/orders/${id}`, manifest };
  }

  /** Read the current outcome — a single call (use in an order.settled handler, never a poll loop). */
  async retrieve(id: string): Promise<OrderDoor> {
    const done = await this.deps.completed.read(id);
    if (done) {
      const { orderId: _o, mandateBundle, authorization, ...completion } = done;
      return { ok: true, authorization: authorization ?? "direct", trustLevel: TRUST, ...(mandateBundle !== undefined ? { mandateBundle } : {}), completion };
    }
    const created = await this.deps.created.read(id);
    if (created) return { ok: false, pending: true, approveUrl: `${this.deps.walletOrigin}/credentagent/orders/${id}`, trustLevel: TRUST };
    return { ok: false, code: "not-found", trustLevel: TRUST };
  }

  /**
   * Wire the checkout onto your Express app in one call: the ceremony rails, the checkout
   * page at each order's `approveUrl` (`/credentagent/orders/:id`), and completion — a
   * finished ceremony records the order and fires `order.settled`. No seams to assemble.
   *
   *   ca.orders.serve(app);
   *   ca.on("order.settled", ({ id }) => fulfill(id));
   *   const { approveUrl } = await ca.orders.create({ order, policy });
   */
  serve(app: unknown): void {
    this.deps.serve(app);
  }

  /** Called by the completion path when an order finishes — records it and emits the
   *  in-process `order.settled` event (see `CredentAgent.on` — a local listener, not a webhook). */
  async _complete(completion: CompletedOrder): Promise<void> {
    // Never the wallet's raw answer (#320): the stored order is served by id to anyone (the
    // status route, orders.retrieve), and the webhook goes to ANOTHER service. The receipt —
    // gate, rail, checks, trust level — stays; the raw answer goes only to the browser that
    // presented it, in its own verify response.
    const record = completion.proofs ? { ...completion, proofs: withoutPresentations(completion.proofs) } : completion;
    await this.deps.completed.write(record.orderId, record);
    // One completion choke point feeds both signals: the in-process listener AND the HTTP
    // webhook fan-out. Delivery is fire-and-forget — it never blocks or rolls back completion.
    this.deps.emit("order.settled", { id: record.orderId });
    this.deps.deliverWebhook?.("order.settled", record);
  }
}
