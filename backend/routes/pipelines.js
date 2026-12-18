const express = require("express");
const router = express.Router();
const prisma = require("../lib/prisma");
const { verifyToken } = require("../middleware/auth");
const { roleOrGenericPermission } = require("../middleware/genericRolePermissionGate");
const { writeAudit, diffFields } = require("../lib/audit");
const { DEFAULT_PIPELINE_STAGES } = require("../lib/defaultPipeline");
// #527 (CRIT-02 hardening): admin-config writes are admin-only. GET routes
// stay open to all authenticated tenant members (USERs need to see the
// pipeline list to file deals against it).
const genericPipelineWriteOrAdmin = [
  verifyToken,
  roleOrGenericPermission(["ADMIN"], "pipeline", "write"),
];

function isGenericCrm(req) {
  return req.user?.vertical !== "wellness" && req.user?.vertical !== "travel";
}

function pipelineInputError(message, code, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function normalizePipelineStages(rawStages) {
  if (rawStages === undefined) return null;
  if (!Array.isArray(rawStages) || rawStages.length === 0) {
    throw pipelineInputError("At least one pipeline stage is required", "PIPELINE_STAGES_REQUIRED");
  }
  if (rawStages.length > 100) {
    throw pipelineInputError("A pipeline cannot contain more than 100 stages", "TOO_MANY_PIPELINE_STAGES");
  }

  const identities = new Set();
  return rawStages.map((rawStage, position) => {
    if (!rawStage || typeof rawStage !== "object" || Array.isArray(rawStage)) {
      throw pipelineInputError("Each pipeline stage must be an object", "INVALID_PIPELINE_STAGE");
    }

    const stageId = rawStage.stageId == null ? null : Number(rawStage.stageId);
    const name = String(rawStage.name || "").trim();
    if (stageId != null && (!Number.isInteger(stageId) || stageId < 1)) {
      throw pipelineInputError("Each stageId must be a positive integer", "INVALID_PIPELINE_STAGE_ID");
    }
    if (stageId == null && !name) {
      throw pipelineInputError("Each new pipeline stage requires a name", "PIPELINE_STAGE_NAME_REQUIRED");
    }

    const identity = stageId == null ? `name:${name.toLowerCase()}` : `id:${stageId}`;
    if (identities.has(identity)) {
      throw pipelineInputError("A pipeline cannot contain the same stage more than once", "DUPLICATE_PIPELINE_STAGE");
    }
    identities.add(identity);

    return {
      stageId,
      name,
      color: typeof rawStage.color === "string" && rawStage.color.trim()
        ? rawStage.color.trim()
        : "#3b82f6",
      position,
    };
  });
}

const defaultProvisioningByTenant = new Map();

async function ensureDefaultPipelineStages(tx, tenantId, pipelineId) {
  const assignmentCount = await tx.pipelineStageAssignment.count({ where: { tenantId, pipelineId } });
  for (const [index, defaultStage] of DEFAULT_PIPELINE_STAGES.entries()) {
    let stage = await tx.pipelineStage.findFirst({
      where: { tenantId, name: { equals: defaultStage.name } },
    });
    if (!stage) {
      stage = await tx.pipelineStage.create({
        data: { ...defaultStage, position: assignmentCount + index, tenantId },
      });
    }
    const assignment = await tx.pipelineStageAssignment.findUnique({
      where: { pipelineId_stageId: { pipelineId, stageId: stage.id } },
    });
    if (!assignment) {
      await tx.pipelineStageAssignment.create({
        data: { pipelineId, stageId: stage.id, tenantId, position: index },
      });
    } else {
      // Preserve the assignment's existing position. Default provisioning runs
      // during normal pipeline reads, so rewriting this value would undo any
      // custom-stage reordering saved by the tenant.
    }
  }
}

async function isCanonicalDefaultPipeline(tx, tenantId, pipeline) {
  if (pipeline.name === "Default Pipeline") return true;
  const assignments = await tx.pipelineStageAssignment.findMany({
    where: { tenantId, pipelineId: pipeline.id },
    include: { stage: { select: { name: true } } },
  });
  const names = new Set(assignments.map(({ stage }) => String(stage?.name || "").trim().toLowerCase()));
  return ["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost"]
    .filter((name) => names.has(name)).length >= 5;
}

function provisionDefaultPipeline(tenantId) {
  const existingProvision = defaultProvisioningByTenant.get(tenantId);
  if (existingProvision) return existingProvision;

  const provision = prisma.$transaction(async (tx) => {
    const defaults = await tx.pipeline.findMany({
      where: { tenantId, isDefault: true },
      orderBy: { id: "asc" },
    });
    let pipeline = defaults[0] || null;
    let created = false;

    // Repair the duplicate produced by simultaneous legacy page loads. Keep
    // the oldest default and remove only empty auto-provisioned duplicates.
    for (const duplicate of defaults.slice(1)) {
      await tx.pipeline.update({ where: { id: duplicate.id }, data: { isDefault: false } });
      if (duplicate.name === "Default Pipeline") {
        const dealCount = await tx.deal.count({ where: { tenantId, pipelineId: duplicate.id, deletedAt: null } });
        if (dealCount === 0) await tx.pipeline.delete({ where: { id: duplicate.id } });
      }
    }

    if (!pipeline) {
      const existingNamedPipeline = await tx.pipeline.findFirst({
        where: { tenantId, name: { equals: "Default Pipeline" } },
      });
      if (existingNamedPipeline) {
        pipeline = await tx.pipeline.update({ where: { id: existingNamedPipeline.id }, data: { isDefault: true } });
      } else {
        pipeline = await tx.pipeline.create({
          data: {
            name: "Default Pipeline",
            description: "Default sales pipeline",
            isDefault: true,
            tenantId,
          },
        });
        created = true;
      }
    }

    if (pipeline && (defaults.length === 1 || await isCanonicalDefaultPipeline(tx, tenantId, pipeline)) && pipeline.name !== "Default Pipeline") {
      pipeline = await tx.pipeline.update({
        where: { id: pipeline.id },
        data: { name: "Default Pipeline" },
      });
    }

    if (pipeline.name === "Default Pipeline") {
      await ensureDefaultPipelineStages(tx, tenantId, pipeline.id);
    }
    return { pipeline, created };
  });

  defaultProvisioningByTenant.set(tenantId, provision);
  provision.then(
    () => defaultProvisioningByTenant.delete(tenantId),
    () => defaultProvisioningByTenant.delete(tenantId),
  );
  return provision;
}

// ── GET /?fields=summary ─ list all pipelines for tenant (with deal counts) ─
router.get("/", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    // #920 slice 23: ?fields=summary slim-shape opt-in. Mirrors slices 1-20.
    // Pipeline is a thin model (no nested includes today — Generic CRM stage
    // membership is represented by PipelineStageAssignment). When the
    // caller passes ?fields=summary we drop the tenantId (leaks tenant
    // identity to clients that don't need it), description (free-form text
    // not needed by dropdown / picker chrome), createdAt + updatedAt
    // (metadata). Returns only id + name + isDefault. dealCount is still
    // attached post-query because it's the headline metric the Pipelines
    // page selector renders alongside the name. Opt-in additive — existing
    // callers (no ?fields, or any non-exact value) get the full row shape
    // unchanged.
    const isSummary = req.query.fields === "summary";
    const orderBy = isGenericCrm(req)
      ? [{ createdAt: "asc" }, { id: "asc" }]
      : [{ isDefault: "desc" }, { createdAt: "asc" }];
    const findManyArgs = {
      where: { tenantId },
      // Generic pipeline cards retain their stable creation order when the
      // default changes. Other verticals keep the established default-first
      // contract; their pipeline consumers are intentionally unaffected.
      orderBy,
    };
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        name: true,
        isDefault: true,
      };
    }
    const pipelines = await prisma.pipeline.findMany(findManyArgs);

    // Generic CRM uses soft-deleted deals. Keep its pipeline counts aligned
    // with the Deals board, which only shows active deals by default. Other
    // verticals retain their established counting behaviour.
    const dealCountWhere = {
      tenantId,
      pipelineId: { in: pipelines.map((p) => p.id) },
    };
    if (isGenericCrm(req)) dealCountWhere.deletedAt = null;

    // Attach deal counts per pipeline
    const counts = await prisma.deal.groupBy({
      by: ["pipelineId"],
      where: dealCountWhere,
      _count: { _all: true },
    });
    const countMap = Object.fromEntries(counts.map((c) => [c.pipelineId, c._count._all]));

    res.json(pipelines.map((p) => ({ ...p, dealCount: countMap[p.id] || 0 })));
  } catch (err) {
    console.error("[pipelines][GET /]", err);
    res.status(500).json({ error: "Failed to fetch pipelines" });
  }
});

// ── POST / ─ create new pipeline ─────────────────────────────────
router.post("/", ...genericPipelineWriteOrAdmin, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { name, description, isDefault, stages: rawStages } = req.body || {};
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Pipeline name is required" });
    }
    if (isGenericCrm(req) && name.length > 30) {
      return res.status(400).json({ error: "Pipeline name cannot exceed 30 characters.", code: "PIPELINE_NAME_TOO_LONG" });
    }
    if (isGenericCrm(req) && !/^[A-Za-z ]+$/.test(name.trim())) {
      return res.status(400).json({ error: "Pipeline name can contain only letters and spaces.", code: "PIPELINE_NAME_LETTERS_ONLY" });
    }
    if (rawStages !== undefined && !isGenericCrm(req)) {
      return res.status(400).json({
        error: "Pipeline-specific stages are available only in Generic CRM",
        code: "PIPELINE_STAGES_UNSUPPORTED_FOR_VERTICAL",
      });
    }
    if (isGenericCrm(req) && rawStages === undefined) {
      throw pipelineInputError("At least one pipeline stage is required", "PIPELINE_STAGES_REQUIRED");
    }
    const stages = normalizePipelineStages(rawStages);

    // Atomic create: default selection, pipeline row, newly-created shared
    // stages, and per-pipeline assignments either all commit or all roll back.
    const pipeline = await prisma.$transaction(async (tx) => {
      const existingPipelines = (await tx.pipeline.findMany({
        where: { tenantId },
        select: { name: true },
      })) || [];
      if (existingPipelines.some((existing) => String(existing.name || '').trim().toLowerCase() === name.trim().toLowerCase())) {
        throw pipelineInputError(
          "A pipeline with this name already exists. Please choose a different name.",
          "PIPELINE_NAME_ALREADY_EXISTS",
          409,
        );
      }
      if (isDefault) {
        await tx.pipeline.updateMany({
          where: { tenantId, isDefault: true },
          data: { isDefault: false },
        });
      }
      // If this is the first pipeline for tenant, force it as default
      const count = await tx.pipeline.count({ where: { tenantId } });
      const shouldBeDefault = isDefault === true || count === 0;

      const createdPipeline = await tx.pipeline.create({
        data: {
          name: name.trim(),
          description: description || null,
          isDefault: shouldBeDefault,
          tenantId,
        },
      });

      for (const stageInput of stages || []) {
        let stage;
        if (stageInput.stageId != null) {
          stage = await tx.pipelineStage.findFirst({
            where: { id: stageInput.stageId, tenantId },
          });
          if (!stage) {
            throw pipelineInputError("Pipeline stage not found", "PIPELINE_STAGE_NOT_FOUND", 404);
          }
        } else {
          const duplicate = await tx.pipelineStage.findFirst({
            where: { tenantId, name: { equals: stageInput.name } },
            select: { id: true, name: true },
          });
          if (duplicate) {
            throw pipelineInputError(
              `Stage "${duplicate.name}" already exists. Select the existing stage instead.`,
              "STAGE_ALREADY_EXISTS",
              409,
            );
          }
          stage = await tx.pipelineStage.create({
            data: {
              name: stageInput.name,
              color: stageInput.color,
              position: stageInput.position,
              tenantId,
            },
          });
        }

        await tx.pipelineStageAssignment.create({
          data: {
            pipelineId: createdPipeline.id,
            stageId: stage.id,
            tenantId,
            position: stageInput.position,
          },
        });
      }

      return createdPipeline;
    });

    // #568: audit Pipeline CREATE — admin-config write must be discoverable
    // via /api/audit for SOC2 / DPDP / HIPAA review. Wrapped in try/catch so
    // an audit failure never breaks the response.
    try {
      await writeAudit('Pipeline', 'CREATE', pipeline.id, req.user.userId, req.user.tenantId, {
        name: pipeline.name,
        isDefault: pipeline.isDefault,
      });
    } catch (auditErr) {
      console.warn('[pipelines][POST /] audit failed:', auditErr.message);
    }

    res.status(201).json(pipeline);
  } catch (err) {
    if (err?.status && err?.code) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    if (err?.code === "P2002") {
      return res.status(409).json({ error: "Pipeline contains a duplicate stage", code: "DUPLICATE_PIPELINE_STAGE" });
    }
    console.error("[pipelines][POST /]", err);
    res.status(500).json({ error: "Failed to create pipeline" });
  }
});

// Generic CRM always has one usable default pipeline. This explicit mutation
// endpoint lets the Pipelines page repair legacy tenants that have no default
// without making the read-only GET route write data.
router.post("/ensure-default", ...genericPipelineWriteOrAdmin, async (req, res) => {
  try {
    if (!isGenericCrm(req)) {
      return res.status(400).json({
        error: "Default pipeline provisioning is available only in Generic CRM",
        code: "DEFAULT_PIPELINE_UNSUPPORTED_FOR_VERTICAL",
      });
    }
    const tenantId = req.user.tenantId;
    const result = await provisionDefaultPipeline(tenantId);

    if (result.created) {
      try {
        await writeAudit('Pipeline', 'CREATE', result.pipeline.id, req.user.userId, tenantId, {
          name: result.pipeline.name,
          isDefault: true,
          provisioned: true,
        });
      } catch (auditErr) {
        console.warn('[pipelines][POST /ensure-default] audit failed:', auditErr.message);
      }
    }
    return res.status(result.created ? 201 : 200).json(result.pipeline);
  } catch (err) {
    console.error("[pipelines][POST /ensure-default]", err);
    return res.status(500).json({ error: "Failed to ensure default pipeline" });
  }
});

// ============================================================================
// GET /api/pipelines/stats — tenant-wide pipeline rollup (CRM polish)
// ============================================================================
// First /stats endpoint for the Pipeline route. Read-only KPI surface for the
// sales dashboard's pipeline strip. Aggregates:
//
//   - totalPipelines       count of Pipeline rows for tenant
//   - totalStages          count of shared PipelineStage rows for the tenant;
//                          pipeline membership is represented separately by
//                          PipelineStageAssignment.
//   - avgStagesPerPipeline totalStages / totalPipelines, rounded half-up to
//                          2dp; null when totalPipelines = 0
//   - defaultPipelineId    id of the Pipeline where isDefault=true (null when
//                          tenant has no default — empty tenant or pre-seed)
//   - lastCreatedAt        max(Pipeline.createdAt) as ISO string; null when
//                          totalPipelines = 0
//
// Query params:
//   - ?from / ?to (ISO date bounds on Pipeline.createdAt). Bounds apply to
//     pipeline aggregates (totalPipelines, defaultPipelineId, lastCreatedAt).
//     totalStages stays unbounded — shared stages have no temporal relation to
//     a specific Pipeline. Invalid date → 400 INVALID_DATE.
//
// Auth: mirrors GET / (verifyToken, all authenticated tenant members).
// NO audit row written — read-only meta surface, mirrors deals/stats +
// accounting/stats posture.
//
// Express route ordering: literal-path /stats MUST be declared BEFORE the
// /:id family or `:id="stats"` would NaN-parse + 400 "Invalid pipeline id"
// before reaching this handler.
// ============================================================================
router.get("/stats", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    // Optional ISO date bounds on Pipeline.createdAt
    const pipelineWhere = { tenantId };
    const fromRaw = req.query.from ? String(req.query.from) : null;
    const toRaw = req.query.to ? String(req.query.to) : null;
    if (fromRaw) {
      const d = new Date(fromRaw);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({
          error: "from must be a valid ISO date",
          code: "INVALID_DATE",
        });
      }
      pipelineWhere.createdAt = Object.assign(
        pipelineWhere.createdAt || {},
        { gte: d },
      );
    }
    if (toRaw) {
      const d = new Date(toRaw);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({
          error: "to must be a valid ISO date",
          code: "INVALID_DATE",
        });
      }
      pipelineWhere.createdAt = Object.assign(
        pipelineWhere.createdAt || {},
        { lte: d },
      );
    }

    const [totalPipelines, totalStages, defaultPipeline, latest] = await Promise.all([
      prisma.pipeline.count({ where: pipelineWhere }),
      prisma.pipelineStage.count({ where: { tenantId } }),
      prisma.pipeline.findFirst({
        where: { ...pipelineWhere, isDefault: true },
        select: { id: true },
      }),
      prisma.pipeline.findFirst({
        where: pipelineWhere,
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
    ]);

    // Half-up 2dp rounding; null when totalPipelines = 0
    let avgStagesPerPipeline = null;
    if (totalPipelines > 0) {
      const raw = totalStages / totalPipelines;
      avgStagesPerPipeline = Math.round(raw * 100) / 100;
    }

    res.json({
      totalPipelines,
      totalStages,
      avgStagesPerPipeline,
      defaultPipelineId: defaultPipeline ? defaultPipeline.id : null,
      lastCreatedAt:
        latest && latest.createdAt ? new Date(latest.createdAt).toISOString() : null,
    });
  } catch (err) {
    console.error("[pipelines][GET /stats]", err);
    res.status(500).json({ error: "Failed to fetch pipeline stats" });
  }
});

// ── PUT /:id ─ update name/description ───────────────────────────
router.put("/:id", ...genericPipelineWriteOrAdmin, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid pipeline id" });

    const existing = await prisma.pipeline.findFirst({ where: { id, tenantId } });
    if (!existing) return res.status(404).json({ error: "Pipeline not found" });

    const { name, description } = req.body || {};
    const data = {};
    if (isGenericCrm(req) && typeof name === "string" && name.length > 30) {
      return res.status(400).json({ error: "Pipeline name cannot exceed 30 characters.", code: "PIPELINE_NAME_TOO_LONG" });
    }
    if (isGenericCrm(req) && typeof name === "string" && name.trim() && !/^[A-Za-z ]+$/.test(name.trim())) {
      return res.status(400).json({ error: "Pipeline name can contain only letters and spaces.", code: "PIPELINE_NAME_LETTERS_ONLY" });
    }
    if (isGenericCrm(req) && existing.isDefault && existing.name === "Default Pipeline" && name != null && String(name).trim() !== "Default Pipeline") {
      return res.status(400).json({
        error: "The default pipeline must be named Default Pipeline",
        code: "DEFAULT_PIPELINE_NAME_REQUIRED",
      });
    }
    if (typeof name === "string" && name.trim()) data.name = name.trim();
    if (description !== undefined) data.description = description || null;

    const updated = await prisma.pipeline.update({ where: { id }, data });

    // #568: audit Pipeline UPDATE — record only the fields that actually
    // changed. Pattern mirrors routes/contacts.js PUT (~line 183).
    try {
      const changes = diffFields(existing, updated, Object.keys(data));
      if (Object.keys(changes).length > 0) {
        await writeAudit('Pipeline', 'UPDATE', updated.id, req.user.userId, req.user.tenantId, {
          changedFields: changes,
        });
      }
    } catch (auditErr) {
      console.warn('[pipelines][PUT /:id] audit failed:', auditErr.message);
    }

    res.json(updated);
  } catch (err) {
    console.error("[pipelines][PUT /:id]", err);
    res.status(500).json({ error: "Failed to update pipeline" });
  }
});

// ── DELETE /:id ─ delete pipeline (no default, no deals) ─────────
router.delete("/:id", ...genericPipelineWriteOrAdmin, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid pipeline id" });

    const existing = await prisma.pipeline.findFirst({ where: { id, tenantId } });
    if (!existing) return res.status(404).json({ error: "Pipeline not found" });
    if (existing.isDefault) {
      return res.status(400).json({ error: "Cannot delete the default pipeline. Set another pipeline as default first." });
    }

    const dealCountWhere = { tenantId, pipelineId: id };
    if (isGenericCrm(req)) dealCountWhere.deletedAt = null;
    const dealCount = await prisma.deal.count({ where: dealCountWhere });
    if (dealCount > 0) {
      return res.status(400).json({ error: `Cannot delete pipeline with ${dealCount} deal(s). Move or remove deals first.` });
    }

    await prisma.pipeline.delete({ where: { id } });

    // #568: audit Pipeline DELETE — hard-delete (Pipeline has no soft-delete
    // column today) so action verb is plain DELETE, mirroring the wellness.js
    // patient DELETE pattern (~line 794). Pipeline name preserved in details
    // since the row is gone after this point.
    try {
      await writeAudit('Pipeline', 'DELETE', id, req.user.userId, req.user.tenantId, {
        name: existing.name,
      });
    } catch (auditErr) {
      console.warn('[pipelines][DELETE /:id] audit failed:', auditErr.message);
    }

    res.json({ success: true });
  } catch (err) {
    console.error("[pipelines][DELETE /:id]", err);
    res.status(500).json({ error: "Failed to delete pipeline" });
  }
});

// ── POST /:id/set-default ─ atomically swap default ──────────────
router.post("/:id/set-default", ...genericPipelineWriteOrAdmin, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid pipeline id" });

    const existing = await prisma.pipeline.findFirst({ where: { id, tenantId } });
    if (!existing) return res.status(404).json({ error: "Pipeline not found" });
    const result = await prisma.$transaction(async (tx) => {
      await tx.pipeline.updateMany({
        where: { tenantId, isDefault: true },
        data: { isDefault: false },
      });
      return tx.pipeline.update({ where: { id }, data: { isDefault: true } });
    });

    res.json(result);
  } catch (err) {
    console.error("[pipelines][POST /:id/set-default]", err);
    res.status(500).json({ error: "Failed to set default pipeline" });
  }
});

router.post("/:id/remove-default", ...genericPipelineWriteOrAdmin, async (req, res) => {
  try {
    if (isGenericCrm(req)) {
      return res.status(400).json({ error: "Generic CRM must always have a default pipeline", code: "DEFAULT_PIPELINE_REQUIRED" });
    }
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.pipeline.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ error: "Pipeline not found" });
    await prisma.pipeline.update({ where: { id }, data: { isDefault: false } });
    res.json({ ok: true });
  } catch (err) {
    console.error("[pipelines][POST /:id/remove-default]", err);
    res.status(500).json({ error: "Failed to remove default pipeline" });
  }
});

// ── GET /:id/deals ─ list deals in this pipeline ─────────────────
router.get("/:id/deals", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid pipeline id" });

    const pipeline = await prisma.pipeline.findFirst({ where: { id, tenantId } });
    if (!pipeline) return res.status(404).json({ error: "Pipeline not found" });

    const deals = await prisma.deal.findMany({
      where: { tenantId, pipelineId: id },
      orderBy: { createdAt: "desc" },
      include: {
        contact: { select: { id: true, name: true, email: true, company: true } },
        owner: { select: { id: true, name: true, email: true } },
      },
    });
    res.json(deals);
  } catch (err) {
    console.error("[pipelines][GET /:id/deals]", err);
    res.status(500).json({ error: "Failed to fetch deals" });
  }
});

// ── GET /:id/stats ─ count deals per stage ───────────────────────
router.get("/:id/stats", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid pipeline id" });

    const pipeline = await prisma.pipeline.findFirst({ where: { id, tenantId } });
    if (!pipeline) return res.status(404).json({ error: "Pipeline not found" });

    const grouped = await prisma.deal.groupBy({
      by: ["stage"],
      where: { tenantId, pipelineId: id },
      _count: { _all: true },
      _sum: { amount: true },
    });

    const totalDeals = grouped.reduce((sum, g) => sum + g._count._all, 0);
    const totalValue = grouped.reduce((sum, g) => sum + (g._sum.amount || 0), 0);

    res.json({
      pipelineId: id,
      pipelineName: pipeline.name,
      totalDeals,
      totalValue,
      byStage: grouped.map((g) => ({
        stage: g.stage,
        count: g._count._all,
        value: g._sum.amount || 0,
      })),
    });
  } catch (err) {
    console.error("[pipelines][GET /:id/stats]", err);
    res.status(500).json({ error: "Failed to fetch pipeline stats" });
  }
});

module.exports = router;
