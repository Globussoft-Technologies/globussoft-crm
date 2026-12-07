import { describe, expect, it } from "vitest";
import service from "../../lib/wellnessWhatsAppCampaign.js";

describe("Wellness WhatsApp campaign reporting", () => {
  it("counts unique recipients and uses cumulative delivery milestones", () => {
    const groups = [["QUEUED", 2], ["SENT", 1], ["DELIVERED", 2], ["READ", 4], ["FAILED", 1]]
      .map(([status, n]) => ({ status, _count: { _all: n } }));
    expect(service.summary({ scheduledAt: new Date(0) }, groups)).toMatchObject({
      status: "Sending", counts: { all: 10, pending: 2, sent: 7, delivered: 6, read: 4, failed: 1 },
    });
    expect(service.summary({}, [groups[4]]).status).toBe("Failed");
  });
  it("checks the actual template parameter positions including repeated fields", () => {
    const variables = [{ source: "name" }, { source: "text", value: "Friday" }];
    expect(() => service.validateVariables({ body: "Hi {{1}}, see you {{2}}, {{1}}" }, variables)).not.toThrow();
    for (const template of [{ body: "{{2}}" }, { body: "{{name}}" }, { body: "{{1" }, { body: "Hi", headerType: "IMAGE" },
      { body: "Hi", footer: "{{1}}" }, { body: "Hi", buttons: '[{"type":"URL","url":"https://example.org/{{1}}"}]' }]) {
      expect(() => service.validateVariables(template, [])).toThrow();
    }
    expect(() => service.validateVariables({ body: "{{1}}" }, [{ source: "text", value: "  " }])).toThrow();
  });
});
