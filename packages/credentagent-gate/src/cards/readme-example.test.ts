// The README's "Ask the person to approve a permission" snippet, as a test. This file is also
// typechecked by the package build. Keep it in step with README.md.
import { describe, it, expect } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { createPermissions, type PermissionRead } from "../agent.js";
import { createCards } from "./index.js";

describe("README — Cards, permission", () => {
  it("the snippet asks for a permission", async () => {
    const server = new McpServer({ name: "readme", version: "1.0.0" });
    const read: PermissionRead = async () => ({ status: "pending" });
    const askTheStoreForAGrant = async (..._args: unknown[]) => ({
      store: "BeanBarn", grantId: "g1", approveUrl: "https://beanbarn.example/approve/g1", products: [{ name: "House Blend" }], trustLevel: "device-signed",
    });

    // ── README block ──
    const STORES = new Map([["beanbarn", "https://beanbarn.example"]]);
    const inputSchema = z.object({ store: z.enum([...STORES.keys()]), perSpend: z.number().positive(), budget: z.number().positive(), why: z.string().optional() });

    const permissions = createPermissions({ read });
    const cards = createCards({ permissions, tools: { buy: "buy" } });
    cards.register(server);

    server.registerTool("request-permission", { inputSchema, _meta: cards.toolMeta() }, async (args) => {
      const grant = await askTheStoreForAGrant(STORES.get(args.store), args);
      return cards.permission({
        store: { id: args.store, name: grant.store },
        grantId: grant.grantId,
        approveUrl: grant.approveUrl,
        products: grant.products,
        limits: { perSpend: args.perSpend, budget: args.budget, currency: "USD" },
        why: args.why,
        trustLevel: grant.trustLevel,
      });
    });
    // ── end README block ──

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "readme", version: "1.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const result = await client.callTool({ name: "request-permission", arguments: { store: "beanbarn", perSpend: 25, budget: 50 } });
    expect(result.structuredContent).toMatchObject({ kind: "credentagent.permission", approveUrl: "https://beanbarn.example/approve/g1" });
  });
});
