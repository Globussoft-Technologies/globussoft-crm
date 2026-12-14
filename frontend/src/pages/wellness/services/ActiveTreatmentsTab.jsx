import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { srOnly } from "./shared";
import TreatmentCard from "./TreatmentCard";

const PAGE_SIZE = 12;
const STATUS_FILTERS = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];

export default function ActiveTreatmentsTab({
  treatments,
  loading,
  canUpdate = false,
  onChanged,
  onSelectTreatment,
}) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const scrollRef = useRef(null);
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const filteredTreatments = useMemo(
    () =>
      treatments.filter((treatment) => {
        const status = String(treatment.status || "active").toLocaleLowerCase();
        if (statusFilter !== "all" && status !== statusFilter) return false;
        if (!normalizedSearch) return true;

        const searchableFields = [
          treatment.name,
          treatment.patient?.name,
          treatment.patient?.phone,
          treatment.patient?.email,
          treatment.service?.name,
          ...(treatment.packageServices || []).map((service) => service.name),
        ];
        return searchableFields
          .filter((value) => value !== null && value !== undefined)
          .some((value) =>
            String(value).toLocaleLowerCase().includes(normalizedSearch),
          );
      }),
    [normalizedSearch, statusFilter, treatments],
  );
  const displayedTreatments = useMemo(
    () =>
      filteredTreatments.slice(
        0,
        Math.min(visibleCount, filteredTreatments.length),
      ),
    [filteredTreatments, visibleCount],
  );

  useEffect(() => {
    setVisibleCount(Math.min(PAGE_SIZE, filteredTreatments.length));
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [filteredTreatments.length, searchQuery, statusFilter]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || loading) return;
    if (visibleCount >= filteredTreatments.length) return;
    if (el.scrollHeight <= 0 || el.clientHeight <= 0) return;
    if (el.scrollHeight <= el.clientHeight + 8) {
      setVisibleCount((current) =>
        Math.min(current + PAGE_SIZE, filteredTreatments.length),
      );
    }
  }, [
    loading,
    filteredTreatments.length,
    visibleCount,
    displayedTreatments.length,
  ]);

  const handleScroll = useCallback(
    (e) => {
      const el = e.currentTarget;
      if (!el) return;
      const threshold = 72;
      const nearBottom =
        el.scrollTop + el.clientHeight >= el.scrollHeight - threshold;
      if (!nearBottom) return;
      if (visibleCount >= filteredTreatments.length) return;
      setVisibleCount((current) =>
        Math.min(current + PAGE_SIZE, filteredTreatments.length),
      );
    },
    [filteredTreatments.length, visibleCount],
  );

  return (
    <>
      <h2 style={srOnly}>Active packages</h2>
      {loading && <div>Loading packages…</div>}
      <div
        className="glass"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.75rem",
          padding: "1rem",
          minHeight: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "0.65rem",
          }}
        >
          <label
            style={{ position: "relative", flex: "1 1 280px", minWidth: 0 }}
          >
            <span style={srOnly}>Search patient packages</span>
            <Search
              size={16}
              aria-hidden="true"
              style={{
                position: "absolute",
                left: 12,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--text-secondary)",
                pointerEvents: "none",
              }}
            />
            <input
              type="search"
              aria-label="Search patient packages"
              placeholder="Search by patient, package, or service…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              style={{
                width: "100%",
                minHeight: 40,
                boxSizing: "border-box",
                padding: "0.55rem 0.75rem 0.55rem 2.25rem",
                border: "1px solid var(--border-color)",
                borderRadius: 9,
                background: "var(--bg-color)",
                color: "var(--text-primary)",
                fontSize: "0.82rem",
                outlineColor: "var(--primary-color, var(--accent-color))",
              }}
            />
          </label>
          <select
            aria-label="Filter patient packages by status"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            style={{
              flex: "0 0 164px",
              width: "100%",
              maxWidth: 220,
              minHeight: 40,
              boxSizing: "border-box",
              padding: "0.55rem 0.75rem",
              border: "1px solid var(--border-color)",
              borderRadius: 9,
              background: "var(--bg-color)",
              color: "var(--text-primary)",
              fontSize: "0.82rem",
            }}
          >
            {STATUS_FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <span
            role="status"
            aria-live="polite"
            style={{
              flex: "1 0 auto",
              color: "var(--text-secondary)",
              fontSize: "0.75rem",
              textAlign: "right",
            }}
          >
            {filteredTreatments.length}{" "}
            {filteredTreatments.length === 1 ? "package" : "packages"}
          </span>
        </div>
        <div
          ref={scrollRef}
          data-testid="active-treatments-scroll"
          onScroll={handleScroll}
          style={{
            display: "block",
            maxHeight: "calc(100dvh - 280px)",
            overflowY: "auto",
            overflowX: "hidden",
            paddingRight: "0.25rem",
            scrollbarWidth: "thin",
          }}
        >
          {!loading && filteredTreatments.length === 0 ? (
            <div
              style={{
                textAlign: "center",
                padding: "2.5rem 1rem",
                color: "var(--text-secondary)",
              }}
            >
              <div
                style={{
                  color: "var(--text-primary)",
                  fontSize: "0.92rem",
                  fontWeight: 600,
                }}
              >
                {treatments.length === 0
                  ? "No patient packages yet"
                  : "No matching packages"}
              </div>
              <div style={{ marginTop: "0.35rem", fontSize: "0.8rem" }}>
                {treatments.length === 0
                  ? "Patient packages will appear here once they are created."
                  : "Try a different search or status filter."}
              </div>
            </div>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns:
                  "repeat(auto-fill, minmax(min(100%, 280px), 1fr))",
                gap: "1rem",
              }}
            >
              {displayedTreatments.map((t) => (
                <TreatmentCard
                  key={t.id}
                  treatment={t}
                  canUpdate={canUpdate}
                  onChanged={onChanged}
                  onSelect={onSelectTreatment}
                />
              ))}
            </div>
          )}

          {!loading &&
            displayedTreatments.length < filteredTreatments.length && (
              <div
                data-testid="active-treatments-scroll-sentinel"
                aria-hidden="true"
                style={{ height: 1 }}
              />
            )}
        </div>
      </div>
    </>
  );
}
