import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TallyExportActions from "./TallyExportActions";
import { fetchApi } from "../../../utils/api";

const { success, error, info, confirm } = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), confirm: vi.fn() }));

vi.mock("../../../components/PermissionGate", () => ({ default: ({ children }) => children }));
vi.mock("../../../utils/notify", () => ({ useNotify: () => ({ success, error, info, confirm }) }));
vi.mock("../../../utils/api", () => ({
  fetchApi: vi.fn(),
  getAuthToken: vi.fn(() => null),
  getActiveTenantId: vi.fn(() => null),
}));

const props = {
  accounts: [],
  commonRows: [],
  customers: [{
    reference: "INV-1",
    paymentReference: "REC-1",
    name: "Customer One",
    invoiceTotal: 1000,
    amount: 1000,
    status: "paid",
    transactionDate: "2026-09-07",
    itineraryId: 1,
  }],
  payables: [],
  trips: [{ id: 1, destination: "Test Trip" }],
  tripTaxes: {},
  master: { companyName: "Test Travel Company", from: "2026-09-07", to: "2026-09-07" },
  selectedSubBrandLabel: "Travel",
  ledgerRows: [],
  ledgerMappings: [],
  voucherTypes: [],
  onDownloadPdf: vi.fn(),
};

describe("TallyExportActions direct connector", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    URL.createObjectURL = vi.fn(() => "blob:tally-export");
    URL.revokeObjectURL = vi.fn();
    confirm.mockResolvedValue(true);
  });

  it("does not rotate connector credentials when the executable download fails", async () => {
    fetchApi.mockResolvedValue({ configured: false, online: false });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      json: vi.fn().mockResolvedValue({ error: "Connector binary is unavailable" }),
    }));
    render(<TallyExportActions {...props} />);

    fireEvent.click(await screen.findByRole("button", { name: /Download Tally Connector/i }));

    await waitFor(() => expect(error).toHaveBeenCalledWith("Connector binary is unavailable"));
    expect(fetchApi).not.toHaveBeenCalledWith(
      "/api/travel/tally/connector/credentials",
      expect.anything(),
    );
  });

  it("does not rotate connector credentials when deployment files are missing", async () => {
    fetchApi.mockResolvedValue({ configured: false, online: false });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce({ ok: true, arrayBuffer: vi.fn().mockResolvedValue(new Uint8Array([1]).buffer) })
      .mockResolvedValueOnce({
        ok: false,
        json: vi.fn().mockResolvedValue({ error: "Deployment files are unavailable" }),
      }));
    render(<TallyExportActions {...props} />);

    fireEvent.click(await screen.findByRole("button", { name: /Download Tally Connector/i }));

    await waitFor(() => expect(error).toHaveBeenCalledWith("Deployment files are unavailable"));
    expect(fetchApi).not.toHaveBeenCalledWith(
      "/api/travel/tally/connector/credentials",
      expect.anything(),
    );
  });

  it("downloads Masters and Voucher XML when push is attempted while the connector is offline", async () => {
    fetchApi.mockResolvedValue({ configured: true, online: false });
    render(<TallyExportActions {...props} />);
    await screen.findByText("Configured, but currently offline");
    expect(screen.getByRole("button", { name: /Download Tally Connector/i })).toBeInTheDocument();
    const push = screen.getByRole("button", { name: /Push directly to Tally/i });
    expect(push).toBeEnabled();

    fireEvent.click(push);

    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(2));
    expect(fetchApi).not.toHaveBeenCalledWith(
      "/api/travel/tally/connector/push",
      expect.anything(),
    );
    expect(info).toHaveBeenCalledWith(expect.stringContaining("downloaded for manual import"));
    expect(screen.getByRole("button", { name: /Download CSV/i })).toBeEnabled();
  });

  it("sends masters and vouchers together when the connector is online", async () => {
    fetchApi.mockImplementation(async (url) => {
      if (url.endsWith("/status")) return { configured: true, online: true, machineId: "office-pc-1" };
      if (url.endsWith("/push")) return { success: true, results: [{ stage: "vouchers", tally: { created: 2, altered: 0 } }] };
      return {};
    });
    render(<TallyExportActions {...props} />);
    const push = await screen.findByRole("button", { name: /Push directly to Tally/i });
    expect(screen.queryByRole("button", { name: /Download Tally Connector/i })).not.toBeInTheDocument();
    await waitFor(() => expect(push).toBeEnabled());
    fireEvent.click(push);
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith(
      "/api/travel/tally/connector/push",
      expect.objectContaining({ method: "POST" }),
    ));
    const pushCall = fetchApi.mock.calls.find(([url]) => url.endsWith("/push"));
    const payload = JSON.parse(pushCall[1].body);
    expect(payload.mastersXml).toContain("<ENVELOPE>");
    expect(payload.vouchersXml).toContain("<ENVELOPE>");
    expect(success).toHaveBeenCalledWith(expect.stringContaining("Created 2"));
  });

  it("downloads Masters and Voucher XML automatically when the direct push fails", async () => {
    fetchApi.mockImplementation(async (url) => {
      if (url.endsWith("/status")) return { configured: true, online: true, machineId: "office-pc-1" };
      if (url.endsWith("/push")) throw new Error("Tally is not responding");
      return {};
    });
    render(<TallyExportActions {...props} />);
    const push = await screen.findByRole("button", { name: /Push directly to Tally/i });
    await waitFor(() => expect(push).toBeEnabled());

    fireEvent.click(push);

    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(2));
    expect(error).toHaveBeenCalledWith(expect.stringContaining("XML files were downloaded automatically"));
  });

  it("offers to update existing vouchers while recreating vouchers deleted from Tally", async () => {
    let pushes = 0;
    fetchApi.mockImplementation(async (url, options = {}) => {
      if (url.endsWith("/status")) return { configured: true, online: true, machineId: "office-pc-1" };
      if (url.endsWith("/push")) {
        pushes += 1;
        const payload = JSON.parse(options.body);
        if (!payload.updateExisting) {
          const existing = new Error("One voucher exists");
          existing.code = "TALLY_EXISTING_VOUCHERS_FOUND";
          throw existing;
        }
        return { success: true, results: [{ stage: "vouchers", tally: { created: 1, altered: 1 } }] };
      }
      return {};
    });
    render(<TallyExportActions {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: /Push directly to Tally/i }));

    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmText: "Update existing" })));
    await waitFor(() => expect(pushes).toBe(2));
    const pushCalls = fetchApi.mock.calls.filter(([url]) => url.endsWith("/push"));
    const retryPayload = JSON.parse(pushCalls[1][1].body);
    expect(retryPayload.updateExisting).toBe(true);
    expect(pushCalls.every(([, options]) => options.silent)).toBe(true);
    expect(success).toHaveBeenCalledWith("Tally synchronized. Created 1 new voucher(s), updated 1.");
  });
});
