// The card kit's exact wire values (spec 015). A server that types the spec's value instead of
// importing the constant must still match what the card page reads.
import { describe, it, expect } from "vitest";
import { GRANT_VIEW_KIND, NOTICE_KIND, PERMISSION_KIND, PERMISSION_STATUS_TOOL, QR_META_KEY, REVOKE_TOOL_META } from "./index.js";

describe("@openmobilehub/credentagent-gate/cards", () => {
  it("carries the spec's exact values", () => {
    expect(GRANT_VIEW_KIND).toBe("credentagent.grant");
    expect(REVOKE_TOOL_META).toBe("credentagent/revokeTool");
    expect(PERMISSION_KIND).toBe("credentagent.permission");
    expect(NOTICE_KIND).toBe("credentagent.notice");
    expect(PERMISSION_STATUS_TOOL).toBe("credentagent-permission-status");
    expect(QR_META_KEY).toBe("credentagent/qr");
  });
});
