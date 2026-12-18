import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import TallySyncHistoryPage from "./TallySyncHistoryPage";

const fetchApiMock = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/api", () => ({ fetchApi: fetchApiMock }));

afterEach(() => {
  cleanup();
  fetchApiMock.mockReset();
});

describe("Tally Sync History responsive records", () => {
  it("shows each record in a mobile card with a working details action", async () => {
    fetchApiMock.mockResolvedValue({ history: [{
      id: 7,
      createdAt: "2026-12-18T09:15:00.000Z",
      sourceType: "DIRECT_EXPORT",
      voucherType: "PAYMENT",
      status: "SYNCED",
      tallyVoucherNumber: "TV-42",
      queue: { reference: "EXP-123", partyName: "Example Supplier" },
    }] });

    render(<MemoryRouter initialEntries={["/travel/tally/sync-history"]}><TallySyncHistoryPage /></MemoryRouter>);

    const card = await screen.findByRole("article");
    expect(within(card).getByText("EXP-123")).toBeInTheDocument();
    expect(within(card).getByText("Example Supplier")).toBeInTheDocument();
    expect(within(card).getByText("TV-42")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "View details" }));
    expect(screen.getByRole("dialog", { name: "EXP-123" })).toBeInTheDocument();
  });
});
