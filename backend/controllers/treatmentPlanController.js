const prisma = require("../lib/prisma");
const { writeAudit } = require("../lib/audit");
const { sanitizeJsonForStringColumn } = require("../lib/sanitizeJson");

const SERVICE_STATUSES = new Set(["active", "in_treatment", "completed"]);
const SERVICE_STATUS_PROGRESS = {
  active: 0,
  in_treatment: 0.5,
  completed: 1,
};

function parseJson(value, fallback) {
  if (value == null || value === "") return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function getServiceIds(plan) {
  const packageIds = parseJson(plan.servicePackage?.serviceIds, []);
  const ids = Array.isArray(packageIds)
    ? packageIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  if (ids.length) return [...new Set(ids)];
  const serviceId = Number(plan.serviceId || plan.service?.id);
  return Number.isInteger(serviceId) && serviceId > 0 ? [serviceId] : [];
}

function getFallbackServiceStatus(plan) {
  if (String(plan.status || "").toLowerCase() === "completed")
    return "completed";
  if (
    Number(plan.totalSessions) > 0 &&
    Number(plan.completedSessions) >= Number(plan.totalSessions)
  )
    return "completed";
  return Number(plan.completedSessions) > 0 ? "in_treatment" : "active";
}

function makeServiceStatuses(plan, serviceIds) {
  const stored = parseJson(plan.serviceStatuses, {});
  const fallback = getFallbackServiceStatus(plan);
  return Object.fromEntries(
    serviceIds.map((id) => {
      const value = stored?.[id] ?? stored?.[String(id)];
      return [
        String(id),
        fallback === "completed"
          ? "completed"
          : SERVICE_STATUSES.has(value)
            ? value
            : fallback,
      ];
    }),
  );
}

function makeServiceProgress(services, statuses) {
  const totalUnits = services.reduce(
    (sum, service) => sum + service.sessions,
    0,
  );
  const completedUnits = services.reduce(
    (sum, service) =>
      sum +
      service.sessions * SERVICE_STATUS_PROGRESS[statuses[String(service.id)]],
    0,
  );
  const roundedCompleted = Math.round(completedUnits * 10) / 10;
  return {
    completedUnits: roundedCompleted,
    totalUnits,
    percent:
      totalUnits > 0 ? Math.round((completedUnits / totalUnits) * 100) : 0,
  };
}

async function decorateTreatmentPlans(plans, tenantId) {
  if (!plans.length) return plans;
  const idsByPlan = plans.map((plan) => getServiceIds(plan));
  const knownServices = new Map();
  for (const plan of plans) {
    if (plan.service?.id) knownServices.set(plan.service.id, plan.service);
  }
  const missingIds = [
    ...new Set(idsByPlan.flat().filter((id) => !knownServices.has(id))),
  ];
  if (missingIds.length) {
    const rows = await prisma.service.findMany({
      where: { tenantId, id: { in: missingIds } },
      select: { id: true, name: true, category: true },
    });
    for (const service of rows) knownServices.set(service.id, service);
  }

  return plans.map((plan, index) => {
    const sessionCounts = parseJson(plan.servicePackage?.serviceSessions, null);
    const statuses = makeServiceStatuses(plan, idsByPlan[index]);
    const services = idsByPlan[index].map((id) => {
      const rawSessions = sessionCounts
        ? (sessionCounts[id] ?? sessionCounts[String(id)])
        : (plan.servicePackage?.sessions ?? plan.totalSessions);
      const sessionValue = Number(rawSessions);
      return {
        id,
        name: knownServices.get(id)?.name || `Service ${id}`,
        category: knownServices.get(id)?.category || null,
        sessions:
          Number.isInteger(sessionValue) && sessionValue > 0 ? sessionValue : 1,
        status: statuses[String(id)],
      };
    });

    return {
      ...plan,
      packageServices: services,
      serviceStatuses: statuses,
      serviceProgress: makeServiceProgress(services, statuses),
    };
  });
}

function validateServiceStatuses(value, plan) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { error: "Service statuses must be an object" };
  }
  const ids = getServiceIds(plan);
  if (!ids.length)
    return { error: "This treatment plan has no package services" };
  const expectedKeys = ids.map(String).sort();
  const suppliedKeys = Object.keys(value).sort();
  if (
    expectedKeys.length !== suppliedKeys.length ||
    expectedKeys.some((id, index) => id !== suppliedKeys[index])
  ) {
    return { error: "Provide a status for every service in this package" };
  }
  for (const id of expectedKeys) {
    if (!SERVICE_STATUSES.has(value[id])) {
      return { error: `Invalid service status for service ${id}` };
    }
  }
  return {
    statuses: Object.fromEntries(expectedKeys.map((id) => [id, value[id]])),
  };
}

exports.getAllTreatmentPlans = async (req, res) => {
  try {
    // Strict tenant scope. The global auth guard guarantees req.user;
    // never fall back to tenantId=1 (silently leaks across tenants on
    // a malformed token). Reject with 401 if no tenant.
    if (!req.user?.tenantId)
      return res.status(401).json({ error: "no tenant" });
    const tenantId = req.user.tenantId;

    const treatmentPlans = await prisma.treatmentPlan.findMany({
      where: {
        tenantId: tenantId,
      },
      include: {
        patient: true,
        service: true,
        servicePackage: {
          select: {
            id: true,
            serviceIds: true,
            serviceSessions: true,
            sessions: true,
          },
        },
      },
      // TreatmentPlan schema has no `createdAt` field; sort by id desc
      // (newest-first equivalent for autoincrement PKs). Real fix would
      // be to add createdAt to the schema in a future migration.
      orderBy: {
        id: "desc",
      },
    });

    const decoratedPlans = await decorateTreatmentPlans(
      treatmentPlans,
      tenantId,
    );
    return res.status(200).json({
      success: true,
      count: decoratedPlans.length,
      data: decoratedPlans,
    });
  } catch (error) {
    console.error("Error fetching treatment plans:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch treatment plans",
      error: error.message,
    });
  }
};

exports.updateTreatmentPlan = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, serviceStatuses } = req.body || {};
    const hasServiceStatuses = Object.prototype.hasOwnProperty.call(
      req.body || {},
      "serviceStatuses",
    );
    // Strict tenant scope. The global auth guard guarantees req.user;
    // never fall back to tenantId=1 (silently leaks across tenants on
    // a malformed token). Reject with 401 if no tenant.
    if (!req.user?.tenantId)
      return res.status(401).json({ error: "no tenant" });
    const tenantId = req.user.tenantId;

    if (!id)
      return res.status(400).json({ error: "Treatment plan ID required" });
    if (!status && !hasServiceStatuses)
      return res
        .status(400)
        .json({ error: "Status or service statuses required" });

    const plan = await prisma.treatmentPlan.findFirst({
      where: { id: parseInt(id), tenantId },
      include: {
        service: true,
        servicePackage: {
          select: {
            id: true,
            serviceIds: true,
            serviceSessions: true,
            sessions: true,
          },
        },
      },
    });

    if (!plan)
      return res.status(404).json({ error: "Treatment plan not found" });

    const data = {};
    if (status) data.status = status;
    if (hasServiceStatuses) {
      const validated = validateServiceStatuses(serviceStatuses, plan);
      if (validated.error)
        return res
          .status(400)
          .json({ error: validated.error, code: "INVALID_SERVICE_STATUSES" });
      data.serviceStatuses = sanitizeJsonForStringColumn(validated.statuses);
      if (!status) {
        const allCompleted = Object.values(validated.statuses).every(
          (value) => value === "completed",
        );
        const planStatus = String(plan.status || "").toLowerCase();
        if (
          allCompleted &&
          planStatus !== "cancelled" &&
          planStatus !== "canceled"
        )
          data.status = "completed";
        else if (String(plan.status || "").toLowerCase() === "completed")
          data.status = "active";
      }
    }

    const updated = await prisma.treatmentPlan.update({
      where: { id: parseInt(id) },
      data,
      include: {
        patient: true,
        service: true,
        servicePackage: {
          select: {
            id: true,
            serviceIds: true,
            serviceSessions: true,
            sessions: true,
          },
        },
      },
    });

    // #179: PHI-adjacent treatment plan status change — audit per PRD §11.
    try {
      const details = {
        patientId: updated.patientId,
        ...(status || updated.status !== plan.status
          ? { fromStatus: plan.status, toStatus: updated.status }
          : {}),
        ...(hasServiceStatuses
          ? { serviceStatuses: JSON.parse(data.serviceStatuses) }
          : {}),
      };
      await writeAudit(
        "TreatmentPlan",
        "UPDATE",
        updated.id,
        req.user.userId,
        tenantId,
        details,
      );
    } catch (auditErr) {
      console.warn("[audit]", auditErr.message);
    }

    const [decorated] = await decorateTreatmentPlans([updated], tenantId);

    return res.status(200).json({
      success: true,
      data: decorated,
    });
  } catch (error) {
    console.error("Error updating treatment plan:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to update treatment plan",
    });
  }
};
