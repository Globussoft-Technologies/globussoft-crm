import { useContext, useEffect, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { Layers, Package, Plus } from "lucide-react";
import { AuthContext } from "../../App";
import { fetchApi } from "../../utils/api";
import { usePermissions } from "../../hooks/usePermissions";
import CsvImportExportToolbar from "../../components/wellness/CsvImportExportToolbar";
import PageHeader, { DashboardBackLink } from "../../components/PageHeader";
import TabBtn from "./services/TabBtn";
import PackageBuilder from "./services/PackageBuilder";
import ActivePackagesTab from "./services/ActivePackagesTab";
import ActiveTreatmentsTab from "./services/ActiveTreatmentsTab";
import SessionRequestsPanel from "./services/SessionRequestsPanel";
import TreatmentDetailModal from "./services/TreatmentDetailModal";

const tabs = [
  { key: "create", label: "Add Packages", icon: Plus },
  { key: "offered", label: "Packages you offer", icon: Package },
  { key: "patients", label: "Patient packages in progress", icon: Layers },
];

function resolveTab(requested) {
  if (
    requested === "activepackages" ||
    requested === "activetreatments" ||
    requested === "patients"
  )
    return "patients";
  if (requested === "offered" || requested === "active") return "offered";
  return "create";
}

export default function Packages() {
  const { user } = useContext(AuthContext) || {};
  const {
    hasPermission,
    isReady: permissionsReady,
    userType,
  } = usePermissions();
  const canManagePackages =
    permissionsReady && hasPermission("services", "write");
  const isCustomer = userType === "CUSTOMER" || user?.role === "CUSTOMER";
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState(() => resolveTab(searchParams.get("tab")));
  const [packageServiceOptions, setPackageServiceOptions] = useState([]);
  const [packages, setPackages] = useState([]);
  const [treatments, setTreatments] = useState([]);
  const [doctors, setDoctors] = useState([]);
  const [packagesLoading, setPackagesLoading] = useState(false);
  const [treatmentsLoading, setTreatmentsLoading] = useState(false);
  const [selectedTreatment, setSelectedTreatment] = useState(null);

  const loadPackages = ({ quiet = false } = {}) => {
    if (!quiet) setPackagesLoading(true);
    fetchApi("/api/wellness/packages")
      .then((response) =>
        setPackages(Array.isArray(response?.packages) ? response.packages : []),
      )
      .catch(() => setPackages([]))
      .finally(() => setPackagesLoading(false));
  };

  const loadTreatments = ({ quiet = false } = {}) => {
    if (!quiet) setTreatmentsLoading(true);
    fetchApi("/api/wellness/activetreatment")
      .then((response) =>
        setTreatments(Array.isArray(response?.data) ? response.data : []),
      )
      .catch(() => setTreatments([]))
      .finally(() => setTreatmentsLoading(false));
  };

  useEffect(() => {
    if (!permissionsReady) return;
    if (!canManagePackages && tab === "create") {
      setTab("offered");
      setSearchParams({ tab: "offered" }, { replace: true });
    }
  }, [canManagePackages, permissionsReady, setSearchParams, tab]);

  useEffect(() => {
    if (tab !== "create" || !canManagePackages) return;
    fetchApi("/api/wellness/services")
      .then((services) =>
        setPackageServiceOptions(Array.isArray(services) ? services : []),
      )
      .catch(() => setPackageServiceOptions([]));
  }, [canManagePackages, tab]);

  useEffect(() => {
    if (tab === "offered") loadPackages();
    if (tab === "patients") {
      loadTreatments();
      let cancelled = false;
      fetchApi("/api/staff", { silent: true })
        .then((response) => {
          if (cancelled) return;
          const staff = Array.isArray(response) ? response : [];
          setDoctors(
            staff.filter(
              (person) =>
                person.wellnessRole === "doctor" ||
                person.primaryRole?.key === "DOCTOR",
            ),
          );
        })
        .catch(() => setDoctors([]));
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [tab]);

  const selectTab = (nextTab) => {
    setTab(nextTab);
    setSearchParams({ tab: nextTab }, { replace: true });
  };

  if (isCustomer)
    return <Navigate to="/wellness/services?tab=packages" replace />;

  return (
    <div style={{ padding: "2rem", animation: "fadeIn 0.5s ease-out" }}>
      <DashboardBackLink />
      <PageHeader
        icon={Package}
        title="Packages"
        description="Create packages, manage what your clinic offers, and follow patient package progress."
        inlineBadge={
          permissionsReady && !canManagePackages ? (
            <span
              title="You can view packages but can't make changes."
              style={{
                fontSize: "0.7rem",
                padding: "0.2rem 0.55rem",
                borderRadius: 999,
                background: "var(--subtle-bg)",
                color: "var(--text-secondary)",
                border: "1px solid var(--border-color)",
                fontWeight: 500,
              }}
            >
              View only
            </span>
          ) : null
        }
      >
        {tab === "offered" && canManagePackages && (
          <CsvImportExportToolbar
            entity="packages"
            label="Packages"
            formats={["csv", "xlsx"]}
            onImported={() => loadPackages({ quiet: true })}
          />
        )}
      </PageHeader>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "0.5rem",
          marginBottom: "1.5rem",
          borderBottom: "1px solid rgba(255,255,255,0.06)",
        }}
      >
        {tabs
          .filter((item) => item.key !== "create" || canManagePackages)
          .map((item) => (
            <TabBtn
              key={item.key}
              active={tab === item.key}
              onClick={() => selectTab(item.key)}
              icon={item.icon}
              label={item.label}
            />
          ))}
      </div>

      {tab === "create" && canManagePackages && (
        <PackageBuilder
          services={packageServiceOptions}
          onSaved={(created) => {
            if (created?.assignedTreatmentPlan?.id) {
              selectTab("patients");
            } else {
              loadPackages();
              selectTab("offered");
            }
          }}
        />
      )}

      {tab === "offered" && (
        <ActivePackagesTab
          packages={packages}
          loading={packagesLoading}
          onChanged={() => loadPackages({ quiet: true })}
          readOnly={!canManagePackages}
        />
      )}

      {tab === "patients" && (
        <>
          <SessionRequestsPanel
            doctors={doctors}
            onHandled={() => loadTreatments({ quiet: true })}
          />
          <ActiveTreatmentsTab
            treatments={treatments}
            loading={treatmentsLoading}
            onChanged={() => loadTreatments({ quiet: true })}
            onSelectTreatment={setSelectedTreatment}
          />
        </>
      )}

      {selectedTreatment && (
        <TreatmentDetailModal
          treatment={selectedTreatment}
          onClose={() => setSelectedTreatment(null)}
          onChanged={(updatedTreatment) => {
            loadTreatments({ quiet: true });
            if (updatedTreatment) setSelectedTreatment(updatedTreatment);
            else setSelectedTreatment(null);
          }}
        />
      )}
    </div>
  );
}
