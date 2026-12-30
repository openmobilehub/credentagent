// The two tools `cards.register()` adds around an approval (spec 015 FR-12, FR-13): the card's own
// read-only status tool, and the model's wait tool. Both take only a `trackingId` — never an address.

import type { PermissionInternals, PermissionResult, Permissions } from "../agent/permissions.js";
import type { CardsServer, TrackingIdSchema } from "./meta.js";

export const PERMISSION_STATUS_TOOL = "credentagent-permission-status";
/** How long the card's status tool holds. */
const STATUS_HOLD_MS = 25_000;

export interface ToolNames {
  wait: string;
  buy: string;
}

const TRACKING_ID_JSON = { type: "object", properties: { trackingId: { type: "string" } }, required: ["trackingId"], additionalProperties: false };

/** Written by hand, so the kit needs no schema library. Any other argument — an address above all — is refused. */
export const TRACKING_ID_INPUT: TrackingIdSchema = {
  "~standard": {
    version: 1,
    vendor: "credentagent",
    validate(value) {
      const args = value as { trackingId?: unknown } | null;
      if (typeof args?.trackingId !== "string" || Object.keys(args).length !== 1) {
        return { issues: [{ message: "expected only { trackingId: string }" }] };
      }
      return { value: { trackingId: args.trackingId } };
    },
    jsonSchema: { input: () => ({ ...TRACKING_ID_JSON }), output: () => ({ ...TRACKING_ID_JSON }) },
  },
};

function duration(ms: number): string {
  const [n, unit] = ms % 60_000 === 0 ? [Math.round(ms / 60_000), "minute"] : [Math.round(ms / 1_000), "second"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** The fixed reply for each way a wait can end (spec 015 FR-3): the kit's words only, never a store's. */
export function waitReply(result: PermissionResult, tools: ToolNames, limits: Pick<PermissionInternals, "approvalWindowMs" | "readFailureMs">): string {
  switch (result.status) {
    case "authorized":
      return `Approved. Call ${tools.buy} with this trackingId.`;
    case "pending":
      return result.stop
        ? `Not approved after ${duration(limits.approvalWindowMs)}. Stop waiting, and tell the person they can approve later and ask you to check again.`
        : `Not approved yet — call ${tools.wait} again now; don't end your turn.`;
    case "denied":
      return "The person declined this permission. Don't ask again unless they say so.";
    case "revoked":
      return "This permission was withdrawn; nothing can be bought with it.";
    case "unknown":
      return "This server no longer knows this permission (it may have restarted). Ask for a new one.";
    case "read-failed":
      return result.stop
        ? `Couldn't reach the store for ${duration(limits.readFailureMs)}. Stop waiting, and tell the person.`
        : `Couldn't check with the store just now — call ${tools.wait} again.`;
  }
}

export type ToolServer = CardsServer & Required<Pick<CardsServer, "registerTool">>;

export function registerStatusTool(server: ToolServer, internals: PermissionInternals): void {
  server.registerTool(
    PERMISSION_STATUS_TOOL,
    {
      title: "Permission status (card only)",
      description: "Used by the permission card to follow the approval. Not for the model.",
      inputSchema: TRACKING_ID_INPUT,
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["app"] }, "openai/widgetAccessible": true },
    },
    async ({ trackingId }) => {
      const result = await internals.follow(trackingId, STATUS_HOLD_MS);
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: { ...result } };
    },
  );
}

export function registerWaitTool(server: ToolServer, permissions: Permissions, internals: PermissionInternals, tools: ToolNames): void {
  server.registerTool(
    tools.wait,
    {
      title: "Wait for approval",
      description:
        `Waits up to ${Math.round(internals.approvalHoldMs / 1_000)} seconds for the person to approve a spending permission, ` +
        "then says what to do next. Call it right after asking for a permission, and again whenever it says to.",
      inputSchema: TRACKING_ID_INPUT,
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["model"] }, "openai/widgetAccessible": false },
    },
    async ({ trackingId }) => {
      const result = await permissions.wait(trackingId);
      return { content: [{ type: "text", text: `${waitReply(result, tools, internals)}\n\n${JSON.stringify(result)}` }] };
    },
  );
}
