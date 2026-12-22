// Round trip for the `delegate` entry's `format` (Delegate SD-JWT §7.1): what the request ASKS the
// wallet for must agree with what the chain verifier ACCEPTS back.
//
// Multipaz demands `dSD-JWT+KB` exactly when a mandate carries `cnf`; `serialize.ts` says this
// package only handles a dSD-JWT (ends in `~`), never a dSD-JWT+KB (trailing KB-JWT). Those two
// facts only fit together if a wallet that is asked for `+KB` still answers in the AP2 shape.
// These tests pin both halves so a change to either one is a deliberate, visible decision.
import { describe, expect, it } from "vitest";
import { delegateEntries } from "../../ceremony/intent-sign/mandates.js";
import { appendAgentHop } from "./hop.js";
import { walletChain } from "./serialize.js";
import { verifyChain } from "./verify.js";
import { testGrant } from "./test-wallet.js";

const MERCHANT = "https://other-shop.example";
const closedCheckout = { vct: "closed-checkout", checkout_jwt: "h.p.s", checkout_hash: "hash" };

const sign = async (which: 0 | 1) => {
  const g = await testGrant();
  const chain = await appendAgentHop({
    chain: walletChain(g.presentation, g.disclosures[which])!,
    agentKey: g.agent.privateKey,
    content: closedCheckout,
    audience: MERCHANT,
    nonce: "n-1",
  });
  return { g, chain };
};

describe("the format the request names vs the chain the verifier accepts", () => {
  it("asks for dSD-JWT+KB exactly for the mandates that name the agent's key (Multipaz's rule)", async () => {
    const g = await testGrant();
    expect(g.open.every((m) => Object.hasOwn(m, "cnf"))).toBe(true); // a spending grant binds the agent key
    const { entries } = delegateEntries({ mandates: g.open, credentialId: "dpc", secret: "s".repeat(32), grantId: "grant-1" });
    expect(entries.map((e) => e.format)).toEqual(["dSD-JWT+KB", "dSD-JWT+KB"]);
  });

  it("round trip: a ceremony's wallet hop + the agent's hop verify, for the checkout and the payment mandate", async () => {
    for (const which of [0, 1] as const) {
      const { g, chain } = await sign(which);
      const v = await verifyChain(chain, { audience: MERCHANT, nonce: "n-1" });
      expect(v.ok, JSON.stringify(v)).toBe(true);
      if (v.ok) expect(v.open).toEqual(g.open[which]);
    }
  });

  // THE OPEN QUESTION. If Multipaz, asked for `dSD-JWT+KB`, appends a trailing KB-JWT to what it
  // returns, the chain no longer ends in `~` and is refused here. This pins today's behaviour: it
  // documents that the verifier does NOT accept the draft's `+KB` serialization.
  it("refuses a chain that ends in a trailing KB-JWT — the dSD-JWT+KB serialization", async () => {
    const { chain } = await sign(0);
    expect(chain.endsWith("~")).toBe(true);
    const v = await verifyChain(`${chain}h.p.s`, { audience: MERCHANT, nonce: "n-1" });
    expect(v).toMatchObject({ ok: false, code: "malformed" });
  });

});
