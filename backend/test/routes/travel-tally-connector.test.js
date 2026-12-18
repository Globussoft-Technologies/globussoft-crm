import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { createRequire } from "node:module";
import fs from "node:fs";
import prisma from "../../lib/prisma.js";

const requireCJS = createRequire(import.meta.url);
const JWT_SECRET = process.env.JWT_SECRET || "enterprise_super_secret_key_2026";
const tallyConnectorBridge = requireCJS("../../lib/tallyConnectorBridge");
const originalConnectorPublicUrl = process.env.TALLY_CONNECTOR_PUBLIC_URL;
const originalConnectorExePath = process.env.TALLY_CONNECTOR_EXE_PATH;
const SAFE_VOUCHER_XML = '<?xml version="1.0"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><VOUCHER ACTION="Create"><VOUCHERNUMBER>TEST-1</VOUCHERNUMBER></VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>';
const SAFE_COST_CENTRE_XML = '<?xml version="1.0"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><COSTCENTRE NAME="TRIP-1" ACTION="Create"><NAME>TRIP-1</NAME></COSTCENTRE></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>';
const SAFE_COST_CATEGORY_XML = '<?xml version="1.0"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><COSTCATEGORY NAME="Paid Sales" ACTION="Create"><NAME>Paid Sales</NAME><ALLOCATEREVENUE>Yes</ALLOCATEREVENUE><ALLOCATENONREVENUE>Yes</ALLOCATENONREVENUE></COSTCATEGORY></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>';
const REFERENCED_VOUCHER_XML = '<?xml version="1.0"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>Travel Test</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><VOUCHER VCHTYPE="Sales" ACTION="Create"><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><REFERENCE>INV-1</REFERENCE><COSTCENTREALLOCATIONS.LIST><NAME>TRIP-1</NAME></COSTCENTREALLOCATIONS.LIST></VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>';

prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findUnique = vi.fn();
prisma.revokedToken = prisma.revokedToken || {};
prisma.revokedToken.findUnique = vi.fn();
prisma.integration = { findUnique: vi.fn(), upsert: vi.fn() };
prisma.auditLog = { create: vi.fn(), findFirst: vi.fn() };
prisma.travelTallySyncLog = { findMany: vi.fn(), create: vi.fn() };
prisma.travelTallyCostCentre = { findMany: vi.fn(), updateMany: vi.fn() };

const connectorStatusSpy = vi.spyOn(tallyConnectorBridge, "getConnectorStatus");
const sendTallyJobSpy = vi.spyOn(tallyConnectorBridge, "sendTallyJob");

const connectorRouter = requireCJS("../../routes/travel_tally_connector");

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/travel/tally/connector", connectorRouter);
  return app;
}

function auth() {
  const token = jwt.sign({ userId: 7, tenantId: 1, role: "ADMIN", email: "admin@test.local" }, JWT_SECRET, { expiresIn: "1h" });
  return { Authorization: `Bearer ${token}` };
}

beforeEach(() => {
  delete process.env.TALLY_CONNECTOR_PUBLIC_URL;
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ id: 1, vertical: "travel", name: "Travel Test", slug: "travel-test" });
  prisma.user.findUnique.mockReset().mockResolvedValue({ id: 7, role: "ADMIN", deactivatedAt: null, sessionVersion: 0 });
  prisma.revokedToken.findUnique.mockReset().mockResolvedValue(null);
  prisma.integration.findUnique.mockReset().mockResolvedValue(null);
  prisma.integration.upsert.mockReset().mockResolvedValue({ id: 10 });
  prisma.auditLog.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.auditLog.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelTallySyncLog.findMany.mockReset().mockResolvedValue([]);
  prisma.travelTallySyncLog.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.travelTallyCostCentre.findMany.mockReset().mockResolvedValue([{ id: 4, code: "TRIP-1", name: "TRIP-1" }]);
  prisma.travelTallyCostCentre.updateMany.mockReset().mockResolvedValue({ count: 1 });
  connectorStatusSpy.mockReset().mockReturnValue({ online: false });
  sendTallyJobSpy.mockReset();
});

afterEach(() => {
  if (originalConnectorPublicUrl === undefined) delete process.env.TALLY_CONNECTOR_PUBLIC_URL;
  else process.env.TALLY_CONNECTOR_PUBLIC_URL = originalConnectorPublicUrl;
  if (originalConnectorExePath === undefined) delete process.env.TALLY_CONNECTOR_EXE_PATH;
  else process.env.TALLY_CONNECTOR_EXE_PATH = originalConnectorExePath;
});

describe("travel Tally connector routes", () => {
  test("builds a read-only filtered voucher-presence request", () => {
    const xml = connectorRouter.__testHooks.buildVoucherPresenceRequest(
      "Travel & Tours",
      new Set(["Sales\u0000INV-1", "Receipt\u0000REC-INV-1"]),
    );

    expect(xml).toContain("<TALLYREQUEST>Export</TALLYREQUEST>");
    expect(xml).toContain("<TYPE>Collection</TYPE>");
    expect(xml).toContain("<SVCURRENTCOMPANY>Travel &amp; Tours</SVCURRENTCOMPANY>");
    expect(xml).toContain("$Reference = &quot;INV-1&quot;");
    expect(xml).not.toContain("ACTION=");
  });

  test("recreates only history entries that are missing from live Tally", () => {
    const exportedKeys = new Set(["Sales\u0000INV-1", "Receipt\u0000REC-INV-1"]);
    const legacyCoverage = new Map([["OLD-INV", 100]]);
    const legacyFingerprints = new Map([["purchase-fingerprint", 1]]);
    const legacyFingerprintKeys = new Map([["purchase-fingerprint", ["Purchase\u0000TRV-0001"]]]);
    const liveVoucherKeys = new Set(["Sales\u0000INV-1"]);

    connectorRouter.__testHooks.retainOnlyLiveVoucherHistory(
      exportedKeys,
      legacyCoverage,
      legacyFingerprints,
      legacyFingerprintKeys,
      liveVoucherKeys,
    );

    expect([...exportedKeys]).toEqual(["Sales\u0000INV-1"]);
    expect(legacyCoverage.size).toBe(0);
    expect(legacyFingerprints.size).toBe(0);
  });

  test("updates live vouchers by exact Tally Master ID and leaves deleted vouchers as Create", () => {
    const tallyExport = '<ENVELOPE><VOUCHER><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><REFERENCE>INV-1</REFERENCE><MASTERID>501</MASTERID></VOUCHER></ENVELOPE>';
    const presence = connectorRouter.__testHooks.liveVoucherPresence(tallyExport);
    const incoming = '<ENVELOPE><TALLYMESSAGE><VOUCHER VCHTYPE="Sales" ACTION="Create"><DATE>20260924</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><REFERENCE>INV-1</REFERENCE></VOUCHER></TALLYMESSAGE><TALLYMESSAGE><VOUCHER VCHTYPE="Receipt" ACTION="Create"><DATE>20260924</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><REFERENCE>REC-INV-1</REFERENCE></VOUCHER></TALLYMESSAGE></ENVELOPE>';

    const result = connectorRouter.__testHooks.markLiveVouchersForAlter(incoming, presence);

    expect(result.altered).toBe(1);
    expect(result.xml).toContain('VCHTYPE="Sales" TAGNAME="Master ID" TAGVALUE="501" ACTION="Alter"');
    expect(result.xml).toContain('<VOUCHER VCHTYPE="Receipt" ACTION="Create">');
  });

  test("reallocates an existing On Account receipt when its Sales bill is first created", () => {
    const incoming = '<ENVELOPE><REQUESTDATA><TALLYMESSAGE><VOUCHER VCHTYPE="Sales" ACTION="Create"><REFERENCE>INV-1</REFERENCE></VOUCHER></TALLYMESSAGE><TALLYMESSAGE><VOUCHER VCHTYPE="Receipt" ACTION="Create"><REFERENCE>REC-PAY-1</REFERENCE><BILLALLOCATIONS.LIST><NAME>INV-1</NAME><BILLTYPE>Agst Ref</BILLTYPE><AMOUNT>400.00</AMOUNT></BILLALLOCATIONS.LIST></VOUCHER></TALLYMESSAGE></REQUESTDATA></ENVELOPE>';
    const presence = new Map([["Receipt\u0000REC-PAY-1", ["501"]]]);
    const filtered = connectorRouter.__testHooks.omitPreviouslyExportedVouchers(incoming, new Set(["Receipt\u0000REC-PAY-1"]), new Map(), new Map());
    const result = connectorRouter.__testHooks.reallocateExistingReceipts(incoming, filtered, presence);
    expect(result.xml).toContain('VCHTYPE="Sales" ACTION="Create"');
    expect(result.xml).toContain('TAGNAME="Master ID" TAGVALUE="501" ACTION="Alter"');
    expect(result.xml).toContain('<NAME>INV-1</NAME><BILLTYPE>Agst Ref</BILLTYPE>');
    expect(result.included).toBe(2);
    const allLive = new Map([...presence, ["Sales\u0000INV-1", ["600"]]]);
    const retryFiltered = connectorRouter.__testHooks.omitPreviouslyExportedVouchers(incoming, new Set(["Receipt\u0000REC-PAY-1", "Sales\u0000INV-1"]), new Map(), new Map());
    const retry = connectorRouter.__testHooks.reallocateExistingReceipts(incoming, retryFiltered, allLive);
    expect(retry.included).toBe(1);
    expect(retry.xml).toContain('TAGNAME="Master ID" TAGVALUE="501" ACTION="Alter"');
    expect(retry.xml).not.toContain('VCHTYPE="Sales" ACTION="Create"');
  });

  test("allows the Paid Sales cost category master", () => {
    expect(connectorRouter.__testHooks.validateImportXml(SAFE_COST_CATEGORY_XML, "masters").valid).toBe(true);
  });

  test("pushes newly added trip vouchers without prompting about older vouchers", () => {
    const existing = new Set(["Sales\u0000INV-1", "Receipt\u0000REC-INV-1"]);

    expect(connectorRouter.__testHooks.shouldOfferExistingVoucherUpdate(existing, { included: 1, skipped: 2 })).toBe(false);
    expect(connectorRouter.__testHooks.shouldOfferExistingVoucherUpdate(existing, { included: 0, skipped: 2 })).toBe(true);
  });

  test("keeps full trip context in voucher sync history after filtering", () => {
    const filteredReceipt = "<ENVELOPE><VOUCHER><REFERENCE>REC-2</REFERENCE></VOUCHER></ENVELOPE>";
    const fullTripXml = "<ENVELOPE><VOUCHER><NAME>QUOTE-3</NAME><REFERENCE>INV-1</REFERENCE></VOUCHER><VOUCHER><REFERENCE>REC-2</REFERENCE></VOUCHER></ENVELOPE>";

    expect(connectorRouter.__testHooks.syncLogRequestPayload("vouchers", filteredReceipt, fullTripXml)).toBe(fullTripXml);
    expect(connectorRouter.__testHooks.syncLogRequestPayload("masters", "<MASTERS />", fullTripXml)).toBe("<MASTERS />");
  });

  test("recognizes a legacy GST journal after its generated reference changes", () => {
    const legacy = '<ENVELOPE><TALLYMESSAGE><VOUCHER VCHTYPE="Journal" ACTION="Create"><DATE>20260901</DATE><VOUCHERNUMBER>JRN-0007</VOUCHERNUMBER><REFERENCE>JRN-0007</REFERENCE><LEDGERENTRIES.LIST><LEDGERNAME>Sales Ledger</LEDGERNAME><AMOUNT>-19999.44</AMOUNT><COSTCENTREALLOCATIONS.LIST><NAME>QUOTE-3</NAME></COSTCENTREALLOCATIONS.LIST></LEDGERENTRIES.LIST><LEDGERENTRIES.LIST><LEDGERNAME>GST Payable</LEDGERNAME><AMOUNT>19999.44</AMOUNT></LEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE></ENVELOPE>';
    const current = legacy.replaceAll("JRN-0007", "SALES-LEDGER-quote-3");
    const [entry] = connectorRouter.__testHooks.legacyPurchasePaymentEntries(legacy);
    const fingerprints = new Map([[entry.fingerprint, 1]]);

    const filtered = connectorRouter.__testHooks.omitPreviouslyExportedVouchers(current, new Set(), new Map(), fingerprints);

    expect(filtered.included).toBe(0);
    expect(filtered.skipped).toBe(1);
  });

  test("requires authentication and the travel vertical", async () => {
    expect((await request(makeApp()).get("/api/travel/tally/connector/status")).status).toBeGreaterThanOrEqual(401);
    prisma.tenant.findUnique.mockResolvedValue({ id: 1, vertical: "generic", name: "Generic", slug: "generic" });
    const wrongVertical = await request(makeApp()).get("/api/travel/tally/connector/status").set(auth());
    expect(wrongVertical.status).toBe(403);
    expect(wrongVertical.body.code).toBe("WRONG_VERTICAL");
  });

  test("returns safe status without exposing the stored token hash", async () => {
    prisma.integration.findUnique.mockResolvedValue({
      isActive: true,
      settings: JSON.stringify({ connectorId: "tally_public_id", createdAt: "2026-09-09T00:00:00.000Z" }),
    });
    const response = await request(makeApp()).get("/api/travel/tally/connector/status").set(auth());
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.body).toMatchObject({ configured: true, online: false, credentials: { connectorId: "tally_public_id" } });
    expect(JSON.stringify(response.body)).not.toContain("tokenHash");
    expect(response.body).not.toHaveProperty("token");
  });

  test("derives the connector URL from forwarded deployment headers", async () => {
    const response = await request(makeApp())
      .get("/api/travel/tally/connector/status")
      .set(auth())
      .set("X-Forwarded-Proto", "https")
      .set("X-Forwarded-Host", "tenant.example.test");

    expect(response.status).toBe(200);
    expect(response.body.connectorUrl).toBe("wss://tenant.example.test/ws/tally-connector");
  });

  test("supports a deployment-provided connector URL without a source-code hostname", async () => {
    process.env.TALLY_CONNECTOR_PUBLIC_URL = "https://connector.example.test";
    const response = await request(makeApp())
      .get("/api/travel/tally/connector/status")
      .set(auth());

    expect(response.status).toBe(200);
    expect(response.body.connectorUrl).toBe("wss://connector.example.test/ws/tally-connector");
  });

  test("protects the binary route and reports a missing executable without rotating credentials", async () => {
    const existsSpy = vi.spyOn(fs, "existsSync").mockReturnValue(false);
    try {
      const unauthenticated = await request(makeApp()).get("/api/travel/tally/connector/binary");
      expect(unauthenticated.status).toBeGreaterThanOrEqual(401);

      const unavailable = await request(makeApp())
        .get("/api/travel/tally/connector/binary")
        .set(auth());
      expect(unavailable.status).toBe(503);
      expect(unavailable.body.code).toBe("TALLY_CONNECTOR_BINARY_UNAVAILABLE");
      expect(prisma.integration.upsert).not.toHaveBeenCalled();
    } finally {
      existsSpy.mockRestore();
    }
  });

  test("falls back to the packaged binary when a deployment override is stale", () => {
    process.env.TALLY_CONNECTOR_EXE_PATH = "/obsolete/deployment/TallyConnector.exe";
    const existsSpy = vi.spyOn(fs, "existsSync").mockImplementation((candidate) => (
      String(candidate).includes("tally-connector") && !String(candidate).includes("obsolete")
    ));
    try {
      const resolved = connectorRouter.__testHooks.resolveConnectorBinaryPath();
      expect(resolved).toMatch(/[\\/]tally-connector[\\/]dist[\\/]TallyConnector\.exe$/);
      expect(resolved).not.toContain("obsolete");
    } finally {
      existsSpy.mockRestore();
    }
  });

  test("serves the deployment files needed by the downloaded ZIP", async () => {
    const unauthenticated = await request(makeApp()).get("/api/travel/tally/connector/deployment-files");
    expect(unauthenticated.status).toBeGreaterThanOrEqual(401);

    const response = await request(makeApp())
      .get("/api/travel/tally/connector/deployment-files")
      .set(auth());
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.body.files.map((file) => file.name)).toEqual([
      "run-hidden.vbs",
      "install-startup.ps1",
      "uninstall-startup.ps1",
      "README.md",
    ]);
    expect(response.body.files.find((file) => file.name === "install-startup.ps1").data).toContain("Unblock-File");
    expect(response.body.files.find((file) => file.name === "install-startup.ps1").data).toContain("process verified");
    expect(response.body.files.find((file) => file.name === "uninstall-startup.ps1").data).toContain("Stop-Process");
    for (const name of ["install-startup.ps1", "uninstall-startup.ps1"]) {
      const script = response.body.files.find((file) => file.name === name).data;
      expect(script).toContain("Temporarily distributed unsigned");
      expect(script).not.toContain("# SIG # Begin signature block");
      expect(script).not.toContain("# SIG # End signature block");
    }
    expect(response.body.files.find((file) => file.name === "README.md").data).toContain("Temporary unsigned installer scripts");
  });

  test("generates a one-time token and stores only its hash", async () => {
    const response = await request(makeApp()).post("/api/travel/tally/connector/credentials").set(auth()).send({});
    expect(response.status).toBe(201);
    expect(response.body.token).toMatch(/^[a-f0-9]{64}$/);
    expect(response.body.customerId).toBe(1);
    const args = prisma.integration.upsert.mock.calls[0][0];
    expect(args.create.token).toMatch(/^[a-f0-9]{64}$/);
    expect(args.create.token).not.toBe(response.body.token);
    expect(args.create.settings).not.toContain(response.body.token);
  });

  test("rejects malformed XML and reports an offline connector safely", async () => {
    const malformed = await request(makeApp()).post("/api/travel/tally/connector/push").set(auth()).send({ vouchersXml: "<bad />" });
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe("INVALID_TALLY_XML");

    const offline = await request(makeApp()).post("/api/travel/tally/connector/push").set(auth()).send({ vouchersXml: SAFE_VOUCHER_XML });
    expect(offline.status).toBe(503);
    expect(offline.body.code).toBe("TALLY_CONNECTOR_OFFLINE");
  });

  test("accepts cost centres as safe master objects", async () => {
    const response = await request(makeApp())
      .post("/api/travel/tally/connector/push")
      .set(auth())
      .send({ mastersXml: SAFE_COST_CENTRE_XML, vouchersXml: SAFE_VOUCHER_XML });

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("TALLY_CONNECTOR_OFFLINE");
  });

  test("checks live Tally and blocks an existing voucher even without local sync history", async () => {
    connectorStatusSpy.mockReturnValue({ online: true });
    sendTallyJobSpy.mockResolvedValueOnce({
      responseXml: "<ENVELOPE><VOUCHER><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><REFERENCE>INV-1</REFERENCE><MASTERID>501</MASTERID></VOUCHER></ENVELOPE>",
    });

    const response = await request(makeApp())
      .post("/api/travel/tally/connector/push")
      .set(auth())
      .send({ vouchersXml: REFERENCED_VOUCHER_XML });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe("TALLY_EXISTING_VOUCHERS_FOUND");
    expect(sendTallyJobSpy).toHaveBeenCalledTimes(1);
    expect(sendTallyJobSpy.mock.calls[0][1]).toContain("<TALLYREQUEST>Export</TALLYREQUEST>");
    expect(prisma.travelTallySyncLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 1 }),
    }));
  });

  test("imports a new voucher and persists its cost-centre status", async () => {
    connectorStatusSpy.mockReturnValue({ online: true });
    sendTallyJobSpy
      .mockResolvedValueOnce({ responseXml: "<ENVELOPE></ENVELOPE>" })
      .mockResolvedValueOnce({ responseXml: "<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS></RESPONSE>" });

    const response = await request(makeApp())
      .post("/api/travel/tally/connector/push")
      .set(auth())
      .send({ vouchersXml: REFERENCED_VOUCHER_XML });

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(sendTallyJobSpy).toHaveBeenCalledTimes(2);
    expect(prisma.travelTallyCostCentre.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 1, id: { in: [4] } },
      data: { voucherSyncStatus: "SYNCED", lastVoucherSyncAt: expect.any(Date) },
    });
  });

  test("matches a TMC voucher display name to its stored cost centre", async () => {
    prisma.travelTallyCostCentre.findMany.mockResolvedValue([{ id: 13, code: "TMC-TRIP-13", name: "bangalore-26 - bangalore" }]);
    connectorStatusSpy.mockReturnValue({ online: true });
    sendTallyJobSpy
      .mockResolvedValueOnce({ responseXml: "<ENVELOPE></ENVELOPE>" })
      .mockResolvedValueOnce({ responseXml: "<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS></RESPONSE>" });
    const vouchersXml = REFERENCED_VOUCHER_XML.replace("TRIP-1", "Paid - bangalore-26 — bangalore");

    const response = await request(makeApp())
      .post("/api/travel/tally/connector/push")
      .set(auth())
      .send({ vouchersXml });

    expect(response.status).toBe(200);
    expect(prisma.travelTallyCostCentre.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 1, id: { in: [13] } },
      data: { voucherSyncStatus: "SYNCED", lastVoucherSyncAt: expect.any(Date) },
    });
  });

  test.each([
    ["delete action", SAFE_VOUCHER_XML.replace('ACTION="Create"', 'ACTION="Delete"')],
    ["alter action", SAFE_VOUCHER_XML.replace('ACTION="Create"', 'ACTION="Alter"')],
    ["DTD declaration", SAFE_VOUCHER_XML.replace("<ENVELOPE>", '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><ENVELOPE>')],
    ["TDL operation", SAFE_VOUCHER_XML.replace("<REQUESTDATA>", "<REQUESTDATA><TDL><TDLMESSAGE /></TDL>")],
    ["master object in voucher payload", SAFE_VOUCHER_XML.replace("<VOUCHER ACTION=\"Create\"><VOUCHERNUMBER>TEST-1</VOUCHERNUMBER></VOUCHER>", '<LEDGER NAME="Bad" ACTION="Create"><NAME>Bad</NAME></LEDGER>')],
  ])("rejects unsafe Tally XML: %s", async (_label, vouchersXml) => {
    const response = await request(makeApp())
      .post("/api/travel/tally/connector/push")
      .set(auth())
      .send({ vouchersXml });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("UNSAFE_TALLY_XML");
    expect(prisma.travelTallySyncLog.create).not.toHaveBeenCalled();
  });
});
