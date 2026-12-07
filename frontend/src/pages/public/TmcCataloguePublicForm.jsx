import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { useParams, useSearchParams } from "react-router-dom";
import TmcCataloguePdfCard from "../../components/travel/TmcCataloguePdfCard";
import { validateGenericCrmPhone } from "../../utils/genericCrmPhoneValidation";

const PAGE_SIZE = 20;

const fieldStyle = {
  width: "100%",
  boxSizing: "border-box",
  border: "1px solid var(--tmc-border)",
  borderRadius: 8,
  padding: "8px 10px",
  background: "var(--tmc-surface)",
  color: "var(--tmc-text)",
  font: "inherit",
};

function paginationButtonStyle(active, disabled = false) {
  return {
    display: "inline-grid",
    placeItems: "center",
    boxSizing: "border-box",
    minWidth: 36,
    height: 36,
    padding: "0 9px",
    border: `1px solid ${active ? "var(--tmc-primary)" : "var(--tmc-border)"}`,
    borderRadius: 8,
    background: active ? "var(--tmc-primary)" : "var(--tmc-surface)",
    color: active ? "var(--tmc-primary-contrast)" : "var(--tmc-text)",
    font: "inherit",
    fontSize: 13,
    fontWeight: active ? 750 : 600,
    lineHeight: 1,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
  };
}

export default function TmcCataloguePublicForm() {
  const { tenantSlug: routeTenantSlug = "" } = useParams();
  const [searchParams] = useSearchParams();
  const tenantSlug = searchParams.get("tenant") || routeTenantSlug;
  const apiRoot = `/api/portal/tmc/public/catalogues/${encodeURIComponent(tenantSlug)}`;
  const [tenant, setTenant] = useState(null);
  const [catalogues, setCatalogues] = useState([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [detailsError, setDetailsError] = useState("");
  const [phoneError, setPhoneError] = useState("");
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    fetch(apiRoot)
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok)
          throw new Error(body.error || "This catalogue form is unavailable.");
        return body;
      })
      .then((body) => {
        if (!active) return;
        setTenant(body.tenant || null);
        setConnected(Boolean(body.connected));
        setCatalogues(Array.isArray(body.catalogues) ? body.catalogues : []);
      })
      .catch((error) => {
        if (active) setLoadError(error.message || "Unable to load catalogues.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiRoot]);

  useEffect(
    () => () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    },
    [preview?.url],
  );

  const visibleCatalogues = useMemo(() => {
    const term = query.trim().toLowerCase();
    return catalogues.filter((file) =>
      `${file.fileName || ""} ${file.folderPath || ""}`
        .toLowerCase()
        .includes(term),
    );
  }, [catalogues, query]);
  const totalPages = Math.max(
    1,
    Math.ceil(visibleCatalogues.length / PAGE_SIZE),
  );
  const safePage = Math.min(page, totalPages);
  const pageCatalogues = visibleCatalogues.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );
  const pageControls = useMemo(() => {
    const start = Math.max(1, Math.min(safePage - 2, totalPages - 4));
    const end = Math.min(totalPages, start + 4);
    const middle = Array.from(
      { length: end - start + 1 },
      (_, index) => start + index,
    );
    const pages = [...new Set([1, ...middle, totalPages])];
    return pages.map((pageNumber, index) => ({
      pageNumber,
      gapBefore: index > 0 && pageNumber - pages[index - 1] > 1,
    }));
  }, [safePage, totalPages]);

  const toggleSelection = (file) => {
    const id = String(file.driveFileId);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openPreview = async (file) => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview({ file, loading: true, url: null });
    try {
      const response = await fetch(
        `${apiRoot}/${encodeURIComponent(file.driveFileId)}/file`,
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Unable to open this catalogue.");
      }
      const url = URL.createObjectURL(await response.blob());
      setPreview({ file, loading: false, url });
    } catch (error) {
      setPreview(null);
      setSubmitError(error.message || "Unable to open this catalogue.");
    }
  };

  const openDetailsDialog = (event) => {
    event.preventDefault();
    setSubmitError("");
    if (selectedIds.size === 0) {
      setSubmitError("Select at least one catalogue before submitting.");
      return;
    }
    setDetailsError("");
    setPhoneError("");
    setDetailsDialogOpen(true);
  };

  const submit = async (event) => {
    event.preventDefault();
    setDetailsError("");
    if (selectedIds.size === 0) {
      setDetailsError("Select at least one catalogue before submitting.");
      return;
    }
    const invalidPhone = validateGenericCrmPhone(phone, "phone number");
    if (invalidPhone) {
      setPhoneError(invalidPhone);
      return;
    }
    setPhoneError("");
    setSubmitting(true);
    try {
      const response = await fetch(`${apiRoot}/response`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          phone: phone.trim(),
          selectedFileIds: [...selectedIds],
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(body.error || "Submission failed. Please try again.");
      setDetailsDialogOpen(false);
      setSubmitted(true);
    } catch (error) {
      setDetailsError(error.message || "Submission failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const startAnotherResponse = () => {
    setSubmitted(false);
    setDetailsDialogOpen(false);
    setDetailsError("");
    setPhoneError("");
    setSelectedIds(new Set());
    setName("");
    setEmail("");
    setPhone("");
  };

  const themeVars = {
    "--tmc-bg": "var(--bg-color, #f6f8fb)",
    "--tmc-surface": "var(--modal-bg, #ffffff)",
    "--tmc-border": "var(--border-color, #dfe7eb)",
    "--tmc-text": "var(--text-primary, #172b3a)",
    "--tmc-heading": "var(--text-primary, #173b50)",
    "--tmc-muted": "var(--text-secondary, #71808a)",
    "--tmc-primary": "var(--primary-color, var(--accent-color, #315c78))",
    "--tmc-primary-contrast": "#ffffff",
    "--tmc-link": "var(--accent-color, #315c78)",
    "--tmc-error-text": "var(--danger-color, #b42318)",
  };

  return (
    <main
      className="tmc-public-form-root"
      style={{
        ...themeVars,
        height: "100dvh",
        minHeight: 0,
        boxSizing: "border-box",
        overflow: "hidden",
        padding: "clamp(12px, 2vw, 28px)",
        background: "var(--tmc-bg)",
        color: "var(--tmc-text)",
        fontFamily: "var(--font-family, inherit)",
      }}
    >
      <div
        style={{
          width: "100%",
          height: "100%",
          minHeight: 0,
          margin: "0 auto",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <header
          className="tmc-public-form-page-header"
          style={{ flex: "0 0 auto", marginBottom: 12 }}
        >
          <div
            className="tmc-public-form-title"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              minWidth: 0,
            }}
          >
            <FileText size={22} aria-hidden />
            <h1
              className="tmc-public-form-heading"
              style={{
                flex: "1 1 auto",
                minWidth: 0,
                margin: 0,
                color: "var(--tmc-heading)",
                fontSize: "clamp(24px, 4vw, 34px)",
                lineHeight: 1.15,
                overflowWrap: "anywhere",
              }}
            >
              {tenant?.name
                ? `${tenant.name} catalogue request`
                : "TMC catalogue request"}
            </h1>
          </div>
          <p
            style={{
              margin: "6px 0 0",
              color: "var(--tmc-muted)",
              lineHeight: 1.4,
            }}
          >
            Browse the available TMC catalogues, select the brochures you are
            interested in, and send your request to the travel team.
          </p>
        </header>

        {loading ? (
          <div
            role="status"
            style={{
              padding: 24,
              textAlign: "center",
              color: "var(--tmc-muted)",
            }}
          >
            <Loader2
              size={20}
              className="tmc-catalogue-public-spin"
              aria-hidden
            />{" "}
            Loading catalogues…
          </div>
        ) : loadError ? (
          <div
            role="alert"
            style={{
              border: "1px solid var(--tmc-border)",
              borderRadius: 10,
              padding: 18,
              background: "var(--tmc-surface)",
            }}
          >
            {loadError}
          </div>
        ) : !connected ? (
          <div
            role="status"
            style={{
              border: "1px solid var(--tmc-border)",
              borderRadius: 10,
              padding: 18,
              background: "var(--tmc-surface)",
            }}
          >
            The TMC catalogue library is not connected right now. Please contact
            the travel team.
          </div>
        ) : submitted ? (
          <section
            aria-label="Submission confirmation"
            style={{
              border: "1px solid var(--tmc-border)",
              borderRadius: 12,
              padding: "clamp(20px, 4vw, 36px)",
              background: "var(--tmc-surface)",
              textAlign: "center",
            }}
          >
            <CheckCircle2 size={38} color="var(--tmc-primary)" aria-hidden />
            <h2 style={{ margin: "12px 0 6px" }}>
              Your catalogue request has been received
            </h2>
            <p style={{ margin: "0 0 18px", color: "var(--tmc-muted)" }}>
              The travel team will review your {selectedIds.size} selected
              catalogue{selectedIds.size === 1 ? "" : "s"}.
            </p>
            <button
              type="button"
              onClick={startAnotherResponse}
              style={{
                border: 0,
                borderRadius: 8,
                padding: "10px 16px",
                background: "var(--tmc-primary)",
                color: "var(--tmc-primary-contrast)",
                font: "inherit",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Submit another response
            </button>
          </section>
        ) : (
          <form
            onSubmit={openDetailsDialog}
            style={{
              display: "flex",
              flex: "1 1 auto",
              flexDirection: "column",
              minHeight: 0,
              gap: 12,
            }}
          >
            <section
              className="tmc-public-form-catalogues"
              aria-label="Available catalogues"
              style={{
                display: "flex",
                flex: "1 1 auto",
                flexDirection: "column",
                minHeight: 0,
                overflow: "hidden",
                border: "1px solid var(--tmc-border)",
                borderRadius: 12,
                padding: 12,
                background: "var(--tmc-surface)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  flex: "0 0 auto",
                  flexDirection: "column",
                  gap: 10,
                  marginBottom: 12,
                }}
              >
                <div
                  data-tmc-public-catalogue-title="true"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    flexWrap: "wrap",
                  }}
                >
                  <h2 style={{ margin: 0, fontSize: 19 }}>
                    Available catalogues
                  </h2>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      border: "1px solid var(--tmc-border)",
                      borderRadius: 999,
                      padding: "5px 10px",
                      background: "var(--tmc-bg)",
                      color: "var(--tmc-muted)",
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    {visibleCatalogues.length} brochure
                    {visibleCatalogues.length === 1 ? "" : "s"} |{" "}
                    {selectedIds.size} selected
                  </span>
                </div>
                <div
                  className="tmc-public-form-catalogue-controls"
                  data-tmc-public-catalogue-controls="true"
                  style={{
                    display: "flex",
                    flex: "0 0 auto",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    minWidth: 0,
                  }}
                >
                  <label
                    style={{
                      display: "flex",
                      flex: "0 1 420px",
                      alignItems: "center",
                      gap: 8,
                      width: "min(100%, 420px)",
                      maxWidth: 420,
                      minWidth: "min(100%, 220px)",
                      border: "1px solid var(--tmc-border)",
                      borderRadius: 8,
                      padding: "9px 12px",
                      background: "var(--tmc-surface)",
                    }}
                  >
                    <Search
                      size={15}
                      aria-hidden
                      style={{ color: "var(--tmc-muted)", flexShrink: 0 }}
                    />
                    <input
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setPage(1);
                      }}
                      placeholder="Search catalogues"
                      aria-label="Search catalogues"
                      style={{
                        width: "100%",
                        minWidth: 0,
                        border: 0,
                        outline: 0,
                        background: "transparent",
                        color: "var(--tmc-text)",
                        font: "inherit",
                      }}
                    />
                  </label>
                  <button
                    type="submit"
                    aria-label={
                      selectedIds.size === 1
                        ? "Submit 1 selected catalogue"
                        : `Submit ${selectedIds.size} selected catalogues`
                    }
                    title="Submit selected catalogues"
                    disabled={submitting || selectedIds.size === 0}
                    style={{
                      display: "inline-flex",
                      flex: "0 0 auto",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 7,
                      boxSizing: "border-box",
                      width: 136,
                      minWidth: 136,
                      maxWidth: 136,
                      minHeight: 38,
                      border: 0,
                      borderRadius: 8,
                      padding: "8px 10px",
                      background: "var(--tmc-primary)",
                      color: "var(--tmc-primary-contrast)",
                      font: "inherit",
                      fontSize: 14,
                      fontWeight: 750,
                      whiteSpace: "nowrap",
                      cursor:
                        submitting || selectedIds.size === 0
                          ? "not-allowed"
                          : "pointer",
                      opacity: submitting || selectedIds.size === 0 ? 0.65 : 1,
                    }}
                  >
                    {submitting ? (
                      <Loader2
                        size={16}
                        className="tmc-catalogue-public-spin"
                        aria-hidden
                      />
                    ) : (
                      <CheckCircle2 size={16} aria-hidden />
                    )}
                    {submitting ? "Submitting..." : "Submit"}
                  </button>
                </div>
              </div>
              {submitError && (
                <div
                  role="alert"
                  style={{
                    flex: "0 0 auto",
                    margin: "-3px 0 8px",
                    color: "var(--tmc-error-text)",
                    fontWeight: 600,
                  }}
                >
                  {submitError}
                </div>
              )}
              <div
                data-tmc-public-catalogue-scroll="true"
                style={{
                  display: "flex",
                  flex: "1 1 auto",
                  flexDirection: "column",
                  minHeight: 0,
                  overflowY: "auto",
                  overflowX: "hidden",
                  overscrollBehavior: "contain",
                  paddingRight: 4,
                }}
              >
                {pageCatalogues.length === 0 ? (
                  <p style={{ color: "var(--tmc-muted)" }}>
                    {catalogues.length
                      ? "No catalogues match your search."
                      : "No catalogues are available right now."}
                  </p>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        "repeat(auto-fill, minmax(min(100%, 230px), 1fr))",
                      alignItems: "stretch",
                      gap: 10,
                    }}
                  >
                    {pageCatalogues.map((file) => (
                      <TmcCataloguePdfCard
                        key={file.driveFileId}
                        file={file}
                        selected={selectedIds.has(String(file.driveFileId))}
                        onToggle={toggleSelection}
                        onOpen={openPreview}
                        thumbnailEndpoint={`${apiRoot}/${encodeURIComponent(file.driveFileId)}/thumbnail`}
                      />
                    ))}
                  </div>
                )}
              </div>
              {totalPages > 1 && (
                <nav
                  aria-label="Catalogue pages"
                  style={{
                    display: "flex",
                    flex: "0 0 auto",
                    justifyContent: "center",
                    alignItems: "center",
                    gap: 6,
                    flexWrap: "wrap",
                    marginTop: 8,
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setPage((current) => Math.max(1, current - 1))
                    }
                    disabled={safePage <= 1}
                    aria-label="Previous catalogue page"
                    style={paginationButtonStyle(false, safePage <= 1)}
                  >
                    <ChevronLeft size={16} aria-hidden />
                  </button>
                  {pageControls.map(({ pageNumber, gapBefore }) => (
                    <span
                      key={pageNumber}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      {gapBefore && (
                        <span
                          aria-hidden="true"
                          style={{
                            color: "var(--tmc-muted)",
                            padding: "0 2px",
                          }}
                        >
                          …
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setPage(pageNumber)}
                        aria-label={`Catalogue page ${pageNumber}`}
                        aria-current={
                          pageNumber === safePage ? "page" : undefined
                        }
                        style={paginationButtonStyle(pageNumber === safePage)}
                      >
                        {pageNumber}
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setPage((current) => Math.min(totalPages, current + 1))
                    }
                    disabled={safePage >= totalPages}
                    aria-label="Next catalogue page"
                    style={paginationButtonStyle(false, safePage >= totalPages)}
                  >
                    <ChevronRight size={16} aria-hidden />
                  </button>
                </nav>
              )}
            </section>
          </form>
        )}
      </div>

      {preview && (
        <div
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPreview(null);
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            display: "grid",
            placeItems: "center",
            padding: 18,
            background: "rgba(12, 22, 33, .72)",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label={`PDF preview: ${preview.file.fileName}`}
            style={{
              width: "min(1100px, 100%)",
              height: "min(90vh, 900px)",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              border: "1px solid var(--tmc-border)",
              borderRadius: 12,
              background: "var(--tmc-surface)",
              color: "var(--tmc-text)",
            }}
          >
            <header
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                padding: "12px 16px",
                borderBottom: "1px solid var(--tmc-border)",
              }}
            >
              <strong
                style={{
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {preview.file.fileName}
              </strong>
              <button
                type="button"
                onClick={() => setPreview(null)}
                aria-label="Close PDF preview"
                style={{
                  display: "grid",
                  placeItems: "center",
                  width: 34,
                  height: 34,
                  border: "1px solid var(--tmc-border)",
                  borderRadius: 7,
                  color: "inherit",
                  background: "transparent",
                  cursor: "pointer",
                }}
              >
                <X size={17} />
              </button>
            </header>
            {preview.loading ? (
              <div
                role="status"
                style={{ flex: 1, display: "grid", placeItems: "center" }}
              >
                <Loader2
                  size={28}
                  className="tmc-catalogue-public-spin"
                  aria-hidden
                />
              </div>
            ) : (
              <iframe
                title={`PDF preview: ${preview.file.fileName}`}
                src={preview.url}
                style={{
                  flex: 1,
                  width: "100%",
                  border: 0,
                  background: "var(--tmc-bg)",
                }}
              />
            )}
          </section>
        </div>
      )}
      {detailsDialogOpen && !submitted && (
        <div
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setDetailsDialogOpen(false);
              setDetailsError("");
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setDetailsDialogOpen(false);
              setDetailsError("");
            }
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1001,
            display: "grid",
            placeItems: "center",
            padding: 16,
            background: "rgba(12, 22, 33, .62)",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="tmc-request-details-title"
            style={{
              width: "min(460px, 100%)",
              maxHeight: "90dvh",
              overflowY: "auto",
              boxSizing: "border-box",
              border: "1px solid var(--tmc-border)",
              borderRadius: 14,
              background: "var(--tmc-surface)",
              color: "var(--tmc-text)",
              boxShadow: "0 24px 72px rgba(10, 20, 35, .28)",
            }}
          >
            <header
              style={{
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: 12,
                padding: "18px 20px 14px",
                borderBottom: "1px solid var(--tmc-border)",
              }}
            >
              <div>
                <h2
                  id="tmc-request-details-title"
                  style={{ margin: 0, fontSize: 20 }}
                >
                  Your details
                </h2>
                <p
                  style={{
                    margin: "5px 0 0",
                    color: "var(--tmc-muted)",
                    fontSize: 13,
                  }}
                >
                  Where should the travel team send your catalogue request
                  follow-up?
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDetailsDialogOpen(false);
                  setDetailsError("");
                }}
                aria-label="Close request details"
                style={{
                  display: "grid",
                  flex: "0 0 auto",
                  placeItems: "center",
                  width: 34,
                  height: 34,
                  border: "1px solid var(--tmc-border)",
                  borderRadius: 8,
                  background: "transparent",
                  color: "var(--tmc-text)",
                  cursor: "pointer",
                }}
              >
                <X size={17} aria-hidden />
              </button>
            </header>
            <form
              onSubmit={submit}
              style={{ display: "grid", gap: 16, padding: 20 }}
            >
              <div style={{ display: "grid", gap: 12 }}>
                <label
                  style={{
                    display: "grid",
                    gap: 5,
                    fontSize: 13,
                    fontWeight: 650,
                  }}
                >
                  <span>
                    Name{" "}
                    <span
                      aria-hidden
                      style={{ color: "var(--tmc-error-text)" }}
                    >
                      *
                    </span>
                  </span>
                  <input
                    name="name"
                    autoComplete="name"
                    autoFocus
                    required
                    maxLength={120}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    style={fieldStyle}
                  />
                </label>
                <label
                  style={{
                    display: "grid",
                    gap: 5,
                    fontSize: 13,
                    fontWeight: 650,
                  }}
                >
                  <span>
                    Email{" "}
                    <span
                      aria-hidden
                      style={{ color: "var(--tmc-error-text)" }}
                    >
                      *
                    </span>
                  </span>
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    style={fieldStyle}
                  />
                </label>
                <label
                  style={{
                    display: "grid",
                    gap: 5,
                    fontSize: 13,
                    fontWeight: 650,
                  }}
                >
                  <span>
                    Phone{" "}
                    <span
                      style={{ color: "var(--tmc-muted)", fontWeight: 400 }}
                    >
                      (optional)
                    </span>
                  </span>
                  <input
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    maxLength={40}
                    value={phone}
                    aria-invalid={Boolean(phoneError)}
                    aria-describedby={
                      phoneError ? "tmc-public-phone-error" : undefined
                    }
                    onChange={(event) => {
                      setPhone(event.target.value);
                      if (phoneError) setPhoneError("");
                    }}
                    style={fieldStyle}
                  />
                  {phoneError && (
                    <span
                      id="tmc-public-phone-error"
                      role="alert"
                      style={{
                        color: "var(--tmc-error-text)",
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      {phoneError}
                    </span>
                  )}
                </label>
              </div>
              {detailsError && (
                <div
                  role="alert"
                  style={{
                    color: "var(--tmc-error-text)",
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  {detailsError}
                </div>
              )}
              <footer
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: 9,
                  paddingTop: 12,
                  borderTop: "1px solid var(--tmc-border)",
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setDetailsDialogOpen(false);
                    setDetailsError("");
                  }}
                  style={{
                    minHeight: 38,
                    border: "1px solid var(--tmc-border)",
                    borderRadius: 8,
                    padding: "8px 13px",
                    background: "var(--tmc-surface)",
                    color: "var(--tmc-text)",
                    font: "inherit",
                    fontWeight: 650,
                    cursor: "pointer",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  aria-label="Submit catalogue request"
                  disabled={submitting}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 7,
                    minHeight: 38,
                    border: 0,
                    borderRadius: 8,
                    padding: "8px 14px",
                    background: "var(--tmc-primary)",
                    color: "var(--tmc-primary-contrast)",
                    font: "inherit",
                    fontWeight: 700,
                    cursor: submitting ? "not-allowed" : "pointer",
                    opacity: submitting ? 0.65 : 1,
                  }}
                >
                  {submitting && (
                    <Loader2
                      size={16}
                      className="tmc-catalogue-public-spin"
                      aria-hidden
                    />
                  )}
                  {submitting ? "Submitting..." : "Submit request"}
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}
      <style
        data-tmc-public-form-styles
      >{`@keyframes tmc-catalogue-public-spin { to { transform: rotate(360deg); } }
.tmc-catalogue-public-spin { animation: tmc-catalogue-public-spin 1s linear infinite; }
.tmc-public-form-root {
  --tmc-public-card-height: 210px;
  --tmc-public-thumb-height: 92px;
  --tmc-public-card-padding: 8px 10px 7px;
  --tmc-public-title-height: 34px;
  --tmc-public-title-size: 13px;
  --tmc-public-folder-size: 11px;
  --tmc-public-folder-margin: 3px 0 5px;
  --tmc-public-action-height: 30px;
  --tmc-public-action-padding: 5px;
}
@media (max-height: 720px) {
  .tmc-public-form-root { padding: 8px clamp(12px, 2vw, 28px) !important; }
  .tmc-public-form-page-header { margin-bottom: 8px !important; }
  .tmc-public-form-heading { font-size: clamp(22px, 3vw, 28px) !important; }
  .tmc-public-form-page-header > p { margin-top: 4px !important; font-size: 14px; line-height: 1.25 !important; }
  .tmc-public-form-root form { gap: 8px !important; }
  .tmc-public-form-details { padding: 8px 12px !important; }
  .tmc-public-form-details h2 { margin-bottom: 4px !important; font-size: 16px !important; }
  .tmc-public-form-details input { padding: 6px 9px !important; }
  .tmc-public-form-catalogues { padding: 10px !important; }
  .tmc-public-form-catalogues > div:first-child { gap: 6px !important; margin-bottom: 8px !important; }
  .tmc-public-form-catalogues [data-tmc-public-catalogue-title] h2 { font-size: 17px !important; }
  .tmc-public-form-catalogues [data-tmc-public-catalogue-title] > span { padding: 3px 8px !important; }
  .tmc-public-form-catalogue-controls label { padding: 7px 10px !important; }
  .tmc-public-form-catalogue-controls button { min-height: 36px !important; padding: 7px 12px !important; }
  .tmc-public-form-root {
    --tmc-public-card-height: 182px;
    --tmc-public-thumb-height: 72px;
    --tmc-public-card-padding: 6px 8px 5px;
    --tmc-public-title-height: 30px;
    --tmc-public-title-size: 12px;
    --tmc-public-folder-size: 10px;
    --tmc-public-folder-margin: 2px 0 4px;
    --tmc-public-action-height: 26px;
    --tmc-public-action-padding: 4px;
  }
}
@media (max-width: 600px) {
  .tmc-public-form-root {
    height: auto !important;
    min-height: 100dvh !important;
    overflow: visible !important;
    padding: 12px !important;
  }
  .tmc-public-form-root > div { height: auto !important; min-height: 0 !important; }
  .tmc-public-form-title { align-items: flex-start !important; }
  .tmc-public-form-heading { font-size: clamp(22px, 7vw, 28px) !important; }
  .tmc-public-form-details { padding: 10px 12px !important; }
  .tmc-public-form-catalogues { flex: 0 0 auto !important; min-height: 0 !important; overflow: visible !important; padding: 10px !important; }
  .tmc-public-form-root form { flex: 0 0 auto !important; min-height: 0 !important; }
  .tmc-public-form-catalogue-controls { display: grid !important; grid-template-columns: minmax(0, 1fr) !important; }
  .tmc-public-form-catalogue-controls label { min-width: 0 !important; }
  .tmc-public-form-catalogue-controls button { width: 100% !important; max-width: none !important; }
  .tmc-public-form-catalogues [data-tmc-public-catalogue-scroll] { flex: 0 0 auto !important; min-height: 0 !important; overflow: visible !important; padding-right: 0 !important; }
  .tmc-public-form-root {
    --tmc-public-card-height: 184px;
    --tmc-public-thumb-height: 72px;
    --tmc-public-card-padding: 6px 8px 5px;
    --tmc-public-title-height: 30px;
    --tmc-public-title-size: 12px;
    --tmc-public-folder-size: 10px;
    --tmc-public-folder-margin: 2px 0 4px;
    --tmc-public-action-height: 26px;
    --tmc-public-action-padding: 4px;
  }
}
`}</style>
    </main>
  );
}
