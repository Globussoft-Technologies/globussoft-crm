import { useContext, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  CalendarClock,
  Check,
  ClipboardCheck,
  Copy,
  ExternalLink,
  FileText,
  Globe2,
  GraduationCap,
  Link2,
  Search,
} from "lucide-react";
import { AuthContext } from "../../App";
import { fetchApi } from "../../utils/api";
import { getTeacherRegistrationLink } from "../../utils/tmcLinks";
import {
  accessibleSubBrands,
  SUB_BRAND_IDS,
  subBrandLabel,
} from "../../utils/travelSubBrand";
import {
  getLandingPageShareUrl,
  isTravelLandingPage,
} from "../../utils/landingPageUtils";
import { useNotify } from "../../utils/notify";
import IconTooltipScope from "../../components/ui/IconTooltipScope";
import { DashboardBackLink } from "../../components/PageHeader";
import "./Links.css";

const GROUPS = [
  { id: "forms", label: "Public forms" },
  { id: "pages", label: "Public pages" },
];

function rowsFrom(result, keys = []) {
  if (Array.isArray(result)) return result;
  for (const key of keys) {
    if (Array.isArray(result?.[key])) return result[key];
  }
  return [];
}

function resolveTenantSlug(tenant) {
  if (tenant?.slug) return String(tenant.slug);
  try {
    const saved = JSON.parse(localStorage.getItem("tenant") || "null");
    if (saved?.slug) return String(saved.slug);
  } catch {
    // The page can still render its tenant-independent links.
  }
  return "travelstall";
}

function statusTooltip(status) {
  if (status === "Published")
    return "This public diagnostic form is published and ready to share.";
  if (status === "Draft")
    return "This form is not published. Publish it in Diagnostic Settings before sharing.";
  if (status === "Status unavailable")
    return "The form status could not be checked. Confirm it in Diagnostic Settings before sharing.";
  return `Link status: ${status}`;
}

function buildDiagnosticRows(subBrands, tenantSlug, origin) {
  return Promise.all(
    subBrands.map(async (subBrand) => {
      const href = `${origin}/diagnostic-form/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(subBrand)}`;
      try {
        const result = await fetchApi(
          `/api/travel/diagnostic-public-forms/${encodeURIComponent(subBrand)}`,
          { silent: true },
        );
        const form = result?.form || result;
        const published = form?.isPublished === true;
        return {
          id: `diagnostic-${subBrand}`,
          group: "forms",
          title: `${subBrandLabel(subBrand)} diagnostic form`,
          description:
            "Public diagnostic visitors can complete and submit this form.",
          href,
          status: published ? "Published" : "Draft",
          disabled: !published,
          Icon: ClipboardCheck,
        };
      } catch {
        return {
          id: `diagnostic-${subBrand}`,
          group: "forms",
          title: `${subBrandLabel(subBrand)} diagnostic form`,
          description:
            "Check the form’s publish status in Diagnostic Settings before sharing.",
          href,
          status: "Status unavailable",
          disabled: true,
          Icon: ClipboardCheck,
        };
      }
    }),
  );
}

function LinkCard({ link, copiedHref, onCopy }) {
  const Icon = link.Icon || Link2;
  const isCopied = copiedHref === link.href;
  return (
    <article className="travel-links__card">
      <div className="travel-links__card-top">
        <span className="travel-links__icon">
          <Icon size={17} aria-hidden="true" />
        </span>
        <div className="travel-links__card-title">
          <h3
            data-icon-tip={link.title}
            data-tip-wrap="true"
            data-tip-position="below"
            data-tip-gap="8"
            tabIndex={0}
          >
            {link.title}
          </h3>
          <p>{link.description}</p>
        </div>
        {link.status && (
          <span
            className={`travel-links__status${link.disabled ? " is-muted" : ""}`}
            data-icon-tip={statusTooltip(link.status)}
            data-tip-wrap="true"
            data-tip-position="below"
            tabIndex={0}
          >
            {link.status}
          </span>
        )}
      </div>
      <a
        className={`travel-links__url${link.disabled ? " is-disabled" : ""}`}
        href={link.href}
        target="_blank"
        rel="noopener noreferrer"
        aria-disabled={link.disabled ? "true" : undefined}
        onClick={link.disabled ? (event) => event.preventDefault() : undefined}
        title={link.href}
      >
        {link.href}
      </a>
      <div className="travel-links__actions">
        <button
          type="button"
          className="travel-links__button"
          onClick={() => onCopy(link)}
          disabled={link.disabled}
          data-icon-tip={
            !link.disabled
              ? isCopied
                ? "Link copied to clipboard."
                : "Copy this reusable link to the clipboard."
              : undefined
          }
          data-tip-position="below"
        >
          {isCopied ? (
            <Check size={14} aria-hidden="true" />
          ) : (
            <Copy size={14} aria-hidden="true" />
          )}
          {isCopied ? "Copied" : "Copy link"}
        </button>
        <a
          className="travel-links__button travel-links__button--secondary"
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-disabled={link.disabled ? "true" : undefined}
          onClick={
            link.disabled ? (event) => event.preventDefault() : undefined
          }
          tabIndex={link.disabled ? -1 : undefined}
          data-icon-tip={
            link.disabled
              ? statusTooltip(link.status)
              : "Open this link in a new tab."
          }
          data-tip-wrap="true"
          data-tip-position="below"
        >
          <ExternalLink size={14} aria-hidden="true" /> Open
        </a>
      </div>
    </article>
  );
}

export default function TravelLinks() {
  const { tenant, user } = useContext(AuthContext) || {};
  const notify = useNotify();
  const origin =
    typeof window === "undefined"
      ? "https://crm.globusdemos.com"
      : window.location.origin;
  const tenantSlug = resolveTenantSlug(tenant);
  const subBrands = useMemo(() => {
    const allowed = new Set(accessibleSubBrands(user));
    return SUB_BRAND_IDS.filter((id) => allowed.has(id));
  }, [user]);
  const [links, setLinks] = useState([]);
  const [search, setSearch] = useState("");
  const [copiedHref, setCopiedHref] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      const [diagnosticRows, meetingFormsResult, landingPagesResult] =
        await Promise.all([
          buildDiagnosticRows(subBrands, tenantSlug, origin),
          fetchApi("/api/travel/meeting-forms", { silent: true }).catch(
            () => [],
          ),
          fetchApi("/api/landing-pages", { silent: true }).catch(() => []),
        ]);
      if (!active) return;

      const staticLinks = [
        {
          id: "tmc-catalogue-form",
          group: "forms",
          title: "TMC catalogue request",
          description:
            "Let visitors browse catalogues and submit their selections.",
          href: `${origin}/tmc/catalogue-form/tmc?tenant=${encodeURIComponent(tenantSlug)}`,
          Icon: BookOpen,
        },
        {
          id: "tmc-readiness",
          group: "forms",
          title: "TMC readiness assessment",
          description: "Share the public travel readiness questionnaire.",
          href: `${origin}/p/tmc/readiness?tenant=${encodeURIComponent(tenantSlug)}`,
          Icon: ClipboardCheck,
        },
        {
          id: "teacher-registration",
          group: "forms",
          title: "Teacher registration",
          description: "Reusable sign-up link for TMC teachers.",
          href: getTeacherRegistrationLink(),
          Icon: GraduationCap,
        },
        {
          id: "trips-index",
          group: "pages",
          title: "Travel trips directory",
          description: "Public entry point for published travel trip pages.",
          href: `${origin}/trips`,
          Icon: Globe2,
        },
      ];

      const meetingFormLinks = rowsFrom(meetingFormsResult, ["forms", "items"])
        .filter(
          (form) =>
            form?.publicKey &&
            form.createZoom !== false &&
            form.isActive !== false,
        )
        .map((form) => ({
          id: `meeting-form-${form.id ?? form.publicKey}`,
          group: "forms",
          title: form.name || "Travel meeting booking form",
          description:
            "Reusable hosted booking form for prospective travellers.",
          href: `${origin}/embed/meeting-form.html?form=${encodeURIComponent(form.publicKey)}&font=${encodeURIComponent(form.embedFontFamily || "Inter")}`,
          Icon: CalendarClock,
        }));

      const tripPageLinks = rowsFrom(landingPagesResult, ["pages", "items"])
        .filter(
          (page) => page?.status === "PUBLISHED" && isTravelLandingPage(page),
        )
        .map((page) => ({
          id: `trip-page-${page.id ?? page.slug}`,
          group: "pages",
          title: page.name || page.title || page.slug || "Published trip page",
          description:
            "Published travel page; this link can be shared with multiple visitors.",
          href: getLandingPageShareUrl(page, origin),
          Icon: Globe2,
        }));

      setLinks([
        ...staticLinks,
        ...diagnosticRows,
        ...meetingFormLinks,
        ...tripPageLinks,
      ]);
      setLoading(false);
    };
    load();
    return () => {
      active = false;
    };
  }, [origin, subBrands, tenantSlug]);

  const filteredGroups = useMemo(() => {
    const term = search.trim().toLowerCase();
    return GROUPS.map((group) => ({
      ...group,
      links: links.filter(
        (link) =>
          link.group === group.id &&
          (!term ||
            `${link.title} ${link.description} ${link.href}`
              .toLowerCase()
              .includes(term)),
      ),
    })).filter((group) => group.links.length > 0);
  }, [links, search]);

  const copyLink = async (link) => {
    try {
      await navigator.clipboard.writeText(link.href);
      setCopiedHref(link.href);
      window.setTimeout(
        () =>
          setCopiedHref((current) => (current === link.href ? "" : current)),
        1800,
      );
      notify.success("Link copied to clipboard");
    } catch {
      notify.error(
        "Could not copy the link. Select the URL and copy it manually.",
      );
    }
  };

  return (
    <main className="travel-links-page">
      <IconTooltipScope className="travel-links__tooltip-scope">
        <DashboardBackLink />
        <header className="travel-links__header">
          <div className="travel-links__heading-copy">
            <span className="travel-links__header-icon">
              <Link2 size={20} aria-hidden="true" />
            </span>
            <div>
              <h1>Links</h1>
              <p>
                Reusable links your team can share with customers, teachers, and
                parents.
              </p>
            </div>
          </div>
          <label className="travel-links__search">
            <Search size={16} aria-hidden="true" />
            <span className="travel-links__sr-only">Search links</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search links"
              type="search"
              data-icon-tip="Search by link name, description, or URL."
              data-tip-position="below"
            />
          </label>
        </header>

        {loading && (
          <p className="travel-links__message" role="status">
            Loading available links…
          </p>
        )}
        {!loading && filteredGroups.length === 0 && (
          <p className="travel-links__message" role="status">
            No links match your search.
          </p>
        )}
        <div className="travel-links__groups">
          {filteredGroups.map((group) => (
            <section
              className="travel-links__group"
              key={group.id}
              aria-labelledby={`travel-links-${group.id}`}
            >
              <div className="travel-links__group-heading">
                <h2 id={`travel-links-${group.id}`}>{group.label}</h2>
                <span
                  data-icon-tip={`${group.links.length} ${group.label.toLowerCase()} listed.`}
                  data-tip-position="below"
                  aria-label={`${group.links.length} ${group.label.toLowerCase()}`}
                  tabIndex={0}
                >
                  {group.links.length}
                </span>
              </div>
              <div className="travel-links__grid">
                {group.links.map((link) => (
                  <LinkCard
                    key={link.id}
                    link={link}
                    copiedHref={copiedHref}
                    onCopy={copyLink}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </IconTooltipScope>
    </main>
  );
}
