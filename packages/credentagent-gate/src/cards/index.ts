// `@openmobilehub/credentagent-gate/cards` — the card kit (spec 015): one card page any MCP server
// serves to Claude and ChatGPT, and the tool results that render as cards on it.
//
//   const cards = createCards({ permissions, tools: { buy: "buy", revoke: "revoke-grant" } }); // once per process
//   cards.register(server);                                          // per server instance
//   server.registerTool("request-permission", { inputSchema, _meta: cards.toolMeta() }, async (a) => cards.permission({ … }));
//   server.registerTool("get-grant", { inputSchema, _meta: cards.toolMeta() }, async () => cards.grant(view));
//   server.registerTool("revoke-grant", { inputSchema, _meta: cards.toolMeta({ callableFromCard: true }) }, revoke);
//
// A card only shows; it never decides — every limit is enforced on the server (security invariant 1).

import { loadCardsPage } from "./page.js";
import { cardToolMeta, cardUris, registerCardResources, type CardsServer, type CardToolMeta, type CardToolMetaOptions } from "./meta.js";
import { cardResult, type CardResult } from "./results.js";
import { REVOKE_TOOL_META, type GrantViewData } from "./grant-view.js";
import { isSafeLink } from "./links.js";
import { PERMISSION_INTERNALS, type PermissionInternals, type Permissions } from "../agent/permissions.js";
import { registerStatusTool, registerWaitTool, type ToolNames, type ToolServer } from "./permission-tools.js";
import { qrDataUrl } from "./qr.js";
import { NOTICE_KIND, PERMISSION_KIND, QR_META_KEY, type PermissionCardData, type PermissionInput } from "./permission-view.js";

export interface CardsOptions {
  /** Your `createPermissions()` result. Needed for `permission()`, the card's status tool and the
   *  model's wait tool; without it `register()` registers only the page. */
  permissions?: Permissions;
  /** `false` when you register your own wait tool under `tools.wait`, around `permissions.wait()`. */
  registerWait?: boolean;
  /** The tools a card's buttons call. `revoke`: your tool a grant card's Revoke button calls with
   *  `{ grantId }`, registered with `toolMeta({ callableFromCard: true })`. Without it the card draws no
   *  Revoke: the page never guesses a tool name (spec 015 FR-6). */
  tools?: {
    revoke?: string;
    /** Your purchase tool, named in the wait tool's "Approved" reply. Required with `permissions`. */
    buy?: string;
    /** The model's wait tool. Default "wait-for-approval". */
    wait?: string;
  };
}

export interface Cards {
  /** The card page itself — serve it on a route to preview every card without a chat (`?view=`). */
  readonly html: string;
  /** Register the card page on an MCP server, once per server instance (a stateless server builds one per request). */
  register(server: CardsServer): void;
  /** The tool `_meta` that makes a tool's result render as a card, in Claude and ChatGPT alike. Only the
   *  model calls the tool unless `callableFromCard: true` — for a card's own button, never for a tool that spends. */
  toolMeta(options?: CardToolMetaOptions): CardToolMeta;
  /** A tool result that shows a grant; the gallery picks the view that fits it. Names `tools.revoke`
   *  in `_meta` under `REVOKE_TOOL_META`, so the card can draw Revoke. */
  grant(view: GrantViewData, options?: { note?: string }): CardResult;
  /** A tool result that asks the person to approve a new permission: tracks it in `permissions` and
   *  carries the `trackingId`, the approval link and its QR. Requires `permissions`. */
  permission(input: PermissionInput, options?: { note?: string }): Promise<CardResult>;
}

const GRANT_NOTE = "If the person can see this grant in a card, don't repeat its numbers; say in a sentence what changed.";
/** Added to any note, the developer's own too, when the grant's link fails the check (spec 015 FR-11). */
const UNSAFE_LINK_NOTE = "The merchant's approveUrl isn't a safe web address: don't show it to the person or pass it on.";

const NEEDS_PERMISSIONS = "createCards({ permissions, tools: { buy } }) is required for permission cards: pass your createPermissions() result.";
const NO_GRANT_NOTE = "The store didn't return a permission, so there is nothing for the person to approve. Tell them.";

const approveNote = (wait: string) =>
  `Ask the person to approve this permission: give them the approveUrl link and the limits below. The trustLevel is the store's own claim, not checked here. Then, without ending your turn, call ${wait} with the trackingId.`;
const NO_PRODUCTS_NOTE = "The store didn't say what this permission covers, so don't ask the person to approve it. Tell them.";
const NO_LINK_NOTE = "Tell the person this permission can't be approved from here.";

const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** Configure once per process. Reads the built page now, so a missing build fails at startup, not mid-chat. */
export function createCards(options: CardsOptions = {}): Cards {
  const page = loadCardsPage();
  const uris = cardUris(page.hash);
  const revoke = options.tools?.revoke;
  const grantMeta = revoke ? { [REVOKE_TOOL_META]: revoke } : undefined;
  const { permissions } = options;
  const internals = permissions && (permissions as Permissions & { [PERMISSION_INTERNALS]?: PermissionInternals })[PERMISSION_INTERNALS];
  if (permissions && !internals) throw new TypeError("createCards: `permissions` must be the result of createPermissions().");
  if (permissions && !text(options.tools?.buy)) {
    throw new TypeError('createCards: `tools.buy` is required with `permissions` — the name of your purchase tool, e.g. `tools: { buy: "buy" }`.');
  }
  const tools: ToolNames = { wait: options.tools?.wait ?? "wait-for-approval", buy: options.tools?.buy ?? "" };
  return {
    html: page.html,
    register(server) {
      if (permissions && typeof server.registerTool !== "function") {
        throw new TypeError("cards.register: `permissions` needs a server with `registerTool` (an McpServer has it) for the wait and status tools.");
      }
      registerCardResources(server, page.html, uris);
      if (!permissions || !internals) return;
      registerStatusTool(server as ToolServer, internals);
      if (options.registerWait !== false) registerWaitTool(server as ToolServer, permissions, internals, tools);
    },
    toolMeta: (metaOptions) => cardToolMeta(uris, metaOptions),
    grant: (view, opts) => {
      const note = opts?.note ?? GRANT_NOTE;
      return cardResult(view, isSafeLink(view.approveUrl) ? note : `${note} ${UNSAFE_LINK_NOTE}`, grantMeta);
    },
    async permission(input, opts) {
      if (!permissions) throw new Error(NEEDS_PERMISSIONS);
      const grantId = text(input.grantId); // from the store's answer: missing is its mistake, not a throw
      if (!grantId) return cardResult({ kind: NOTICE_KIND }, NO_GRANT_NOTE);
      // Also the store's answer. What can't be shown is refused, never shown as an empty list.
      if (!Array.isArray(input.products)) return cardResult({ kind: NOTICE_KIND }, NO_PRODUCTS_NOTE);
      const { perSpend, budget, currency } = input.limits ?? {};
      if (!Number.isFinite(perSpend) || !Number.isFinite(budget) || !text(currency)) {
        throw new TypeError("cards.permission needs `limits: { perSpend, budget, currency }`: two numbers and a currency code.");
      }
      const { id, name, url, merchantId } = input.store;
      const trackingId = await permissions.track({ store: { id, name: text(name) }, grantId });
      const approveUrl = isSafeLink(input.approveUrl) ? input.approveUrl : undefined;
      const qr = approveUrl === undefined ? undefined : qrDataUrl(approveUrl);
      const data: PermissionCardData = {
        kind: PERMISSION_KIND,
        trackingId,
        store: { id, name: text(name), url: isSafeLink(url ?? "") ? url : undefined, merchantId: text(merchantId) },
        products: input.products,
        limits: input.limits,
        why: text(input.why),
        approveUrl,
        trustLevel: text(input.trustLevel), // missing shows as "not recognised", never a default
      };
      // Through JSON once, so the card's data has no `undefined` keys.
      return cardResult(
        JSON.parse(JSON.stringify(data)) as PermissionCardData,
        // The unsafe-link warning stays on the developer's own note too, as on `grant()` (FR-11).
        approveUrl === undefined ? `${opts?.note ?? NO_LINK_NOTE} ${UNSAFE_LINK_NOTE}` : (opts?.note ?? approveNote(tools.wait)),
        qr ? { [QR_META_KEY]: qr } : undefined,
      );
    },
  };
}

export { GRANT_VIEW_KIND, REVOKE_TOOL_META } from "./grant-view.js";
export { PERMISSION_KIND, NOTICE_KIND, QR_META_KEY } from "./permission-view.js";
export type { PermissionInput, PermissionCardData, PermissionProduct } from "./permission-view.js";
export { PERMISSION_STATUS_TOOL } from "./permission-tools.js";
export type { GrantViewData, GrantViewProduct } from "./grant-view.js";
export type { TrackingIdSchema, CardsServer, CardToolMeta, CardToolMetaOptions } from "./meta.js";
export type { CardResult } from "./results.js";
