const express = require("express");
const prisma = require("../lib/prisma");
const { verifyToken, verifyRole } = require("../middleware/auth");

const router = express.Router();
// #527 (CRIT-02 hardening): territory CRUD + assignment is admin-only.
// GET stays open (USERs need to see their territory).
const adminOnly = [verifyToken, verifyRole(["ADMIN"])];

function safeJson(str, fallback) {
  if (!str) return fallback;
  if (typeof str === "object") return str;
  try { return JSON.parse(str); } catch { return fallback; }
}

function shape(t, extra = {}, includeGenericFields = false) {
  const shaped = {
    ...t,
    regions: safeJson(t.regions, []),
    assignedUserIds: safeJson(t.assignedUserIds, []),
    ...extra,
  };
  if (includeGenericFields) {
    shaped.states = safeJson(t.states, []);
    shaped.isActive = t.isActive !== false;
  }
  else {
    delete shaped.code;
    delete shaped.description;
    delete shaped.country;
    delete shaped.states;
    delete shaped.city;
    delete shaped.managerId;
    delete shaped.isActive;
  }
  return shaped;
}

function normalizedRole(user) {
  const role = user?.userRoles?.[0]?.role?.key || user?.role || "";
  return String(role).toUpperCase().replace(/[ _-]+/g, "");
}

async function resolveGenericAssignment(req, assignedIds, requestedManagerId) {
  const body = req.body || {};
  const managerId = requestedManagerId === undefined || requestedManagerId === "" || requestedManagerId === null
    ? null
    : Number(requestedManagerId);
  if (managerId !== null && (!Number.isInteger(managerId) || managerId <= 0)) {
    const error = new Error("Select a valid territory manager");
    error.statusCode = 400;
    throw error;
  }

  const manager = managerId === null ? null : await prisma.user.findFirst({
    where: { id: managerId, tenantId: req.user.tenantId, userType: { in: ["STAFF", "OWNER"] }, deactivatedAt: null },
    select: { id: true, role: true, userRoles: { take: 1, orderBy: { assignedAt: "desc" }, select: { role: { select: { key: true } } } } },
  });
  if (managerId !== null && (!manager || ["USER", "CUSTOMER", "SALESPERSON", "SALESREPRESENTATIVE", "SALESREP"].includes(normalizedRole(manager)))) {
    const error = new Error("Territory manager must be an eligible staff manager");
    error.statusCode = 400;
    throw error;
  }

  const teamUsers = assignedIds.length ? await prisma.user.findMany({
    where: { id: { in: assignedIds }, tenantId: req.user.tenantId, userType: { in: ["STAFF", "OWNER"] }, deactivatedAt: null },
    select: { id: true },
  }) : [];
  if (teamUsers.length !== assignedIds.length) {
    const error = new Error("Team members must be active staff in this organization");
    error.statusCode = 400;
    throw error;
  }

  const data = {};
  if (body.code !== undefined) data.code = body.code ? String(body.code).trim() : null;
  if (body.description !== undefined) data.description = body.description ? String(body.description).trim() : null;
  if (body.country !== undefined) data.country = body.country ? String(body.country).trim() : null;
  if (body.states !== undefined) {
    const states = Array.isArray(body.states) ? body.states.map(String).map(s => s.trim()).filter(Boolean) : [];
    data.states = JSON.stringify(states);
  }
  if (body.city !== undefined) data.city = body.city ? String(body.city).trim() : null;
  if (requestedManagerId !== undefined) data.managerId = managerId;
  if (body.isActive !== undefined) data.isActive = body.isActive !== false;
  return data;
}

// GET /?fields=summary — list territories with counts
router.get("/", async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const isGeneric = req.user.vertical === "generic";
    // #920 slice 22: ?fields=summary slim-shape opt-in. Mirrors slices 1-20.
    // Territory is a thin model — when the caller passes ?fields=summary we
    // drop tenantId (leaks tenant identity to clients that don't need it),
    // createdAt + updatedAt (timestamp metadata not needed by list-view
    // chrome), AND skip the contact.groupBy rollup (cross-table aggregate
    // not needed by dropdown / picker-style list rendering). Returns only:
    // id, name, regions (parsed), assignedUserIds (parsed). Opt-in additive
    // — existing callers (no ?fields, or any non-exact value) get the full
    // row shape with contactCount unchanged.
    const isSummary = req.query.fields === "summary";

    if (isSummary) {
      const rows = await prisma.territory.findMany({
        where: { tenantId, ...(isGeneric ? { isActive: true } : {}) },
        orderBy: { id: "asc" },
        select: {
          id: true,
          name: true,
          regions: true,
          assignedUserIds: true,
        },
      });
      return res.json(rows.map(t => ({
        id: t.id,
        name: t.name,
        regions: safeJson(t.regions, []),
        assignedUserIds: safeJson(t.assignedUserIds, []),
      })));
    }

    const territories = await prisma.territory.findMany({
      where: { tenantId },
      orderBy: { id: "asc" },
    });

    // Count contacts per territory in one go
    const ids = territories.map(t => t.id);
    let counts = {};
    if (ids.length) {
      const grouped = await prisma.contact.groupBy({
        by: ["territoryId"],
        where: { tenantId, territoryId: { in: ids } },
        _count: { _all: true },
      });
      counts = Object.fromEntries(grouped.map(g => [g.territoryId, g._count._all]));

      const territoryIdsByUser = new Map();
      territories.forEach((territory) => {
        safeJson(territory.assignedUserIds, []).forEach((userId) => {
          const numericUserId = Number(userId);
          if (!Number.isInteger(numericUserId)) return;
          const territoryIds = territoryIdsByUser.get(numericUserId) || [];
          territoryIds.push(territory.id);
          territoryIdsByUser.set(numericUserId, territoryIds);
        });
      });
      const assignedUserIds = [...territoryIdsByUser.keys()];
      if (isGeneric && assignedUserIds.length) {
        const assignedContacts = await prisma.contact.findMany({
          where: {
            tenantId,
            OR: [
              { territoryId: { in: ids } },
              { assignedToId: { in: assignedUserIds } },
            ],
          },
          select: { territoryId: true, assignedToId: true },
        });
        const resolvedCounts = Object.fromEntries(ids.map((id) => [id, 0]));
        assignedContacts.forEach((contact) => {
          const matchingTerritoryIds = new Set();
          if (ids.includes(contact.territoryId)) matchingTerritoryIds.add(contact.territoryId);
          (territoryIdsByUser.get(Number(contact.assignedToId)) || []).forEach((id) => matchingTerritoryIds.add(id));
          matchingTerritoryIds.forEach((id) => { resolvedCounts[id] += 1; });
        });
        counts = resolvedCounts;
      }
    }

    res.json(territories.map(t => shape(t, { contactCount: counts[t.id] || 0 }, isGeneric)));
  } catch (err) {
    console.error("territories GET / error:", err);
    res.status(500).json({ error: "Failed to load territories" });
  }
});

// POST / — create
router.post("/", ...adminOnly, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const isGeneric = req.user.vertical === "generic";
    const { name, regions, assignedUserIds } = req.body || {};
    if (!name) return res.status(400).json({ error: "Name is required" });
    if (isGeneric && (String(name).trim().length < 2 || !/^\p{L}/u.test(String(name).trim()))) return res.status(400).json({ error: "Territory name must be at least 2 characters and start with a letter", code: "TERRITORY_NAME_INVALID" });
    if (isGeneric && !String(req.body?.country || "").trim()) return res.status(400).json({ error: "Country is required", code: "TERRITORY_COUNTRY_REQUIRED" });

    const assignedIds = Array.isArray(assignedUserIds) ? assignedUserIds.map(Number).filter(n => Number.isInteger(n) && n > 0) : [];
    const genericData = isGeneric ? await resolveGenericAssignment(req, assignedIds, req.body?.managerId) : {};

    const territory = await prisma.territory.create({
      data: {
        name,
        regions: JSON.stringify(Array.isArray(regions) ? regions : []),
        assignedUserIds: JSON.stringify(assignedIds),
        ...genericData,
        tenantId,
      },
    });
    res.status(201).json(shape(territory, { contactCount: 0 }, isGeneric));
  } catch (err) {
    console.error("territories POST / error:", err);
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to create territory" });
  }
});

// PUT /:id — update
router.put("/:id", ...adminOnly, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = Number(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const existing = await prisma.territory.findFirst({ where: { id, tenantId } });
    if (!existing) return res.status(404).json({ error: "Territory not found" });

    const { name, regions, assignedUserIds } = req.body || {};
    const isGeneric = req.user.vertical === "generic";
    if (isGeneric && name !== undefined && (String(name).trim().length < 2 || !/^\p{L}/u.test(String(name).trim()))) return res.status(400).json({ error: "Territory name must be at least 2 characters and start with a letter", code: "TERRITORY_NAME_INVALID" });
    if (isGeneric && req.body?.country !== undefined && !String(req.body.country || "").trim()) return res.status(400).json({ error: "Country is required", code: "TERRITORY_COUNTRY_REQUIRED" });
    const assignedIds = Array.isArray(assignedUserIds) ? assignedUserIds.map(Number).filter(n => Number.isInteger(n) && n > 0) : [];
    if (isGeneric && assignedUserIds !== undefined) {
      const currentAssignedIds = new Set(safeJson(existing.assignedUserIds, []).map(Number));
      const nextAssignedIds = new Set(assignedIds);
      const removedIds = [...currentAssignedIds].filter((userId) => !nextAssignedIds.has(userId));
      if (removedIds.length) {
        const lockedTeams = await prisma.salesTeam.findMany({
          where: { tenantId, territoryMode: "team", territoryId: id },
          select: {
            name: true,
            members: {
              where: { userId: { in: removedIds }, tenantId },
              select: { userId: true, user: { select: { name: true, email: true } } },
            },
          },
        });
        const blocked = lockedTeams.flatMap((team) => team.members.map((member) => ({
          teamName: team.name,
          staffName: member.user?.name || member.user?.email || `Staff #${member.userId}`,
        })));
        if (blocked.length) {
          const details = blocked.map(({ staffName, teamName }) => `${staffName} (${teamName})`).join(", ");
          return res.status(409).json({
            error: `Cannot remove staff assigned through a team: ${details}. Remove the team territory assignment first.`,
            code: "TERRITORY_TEAM_STAFF_LOCKED",
          });
        }
      }
    }
    const genericData = isGeneric ? await resolveGenericAssignment(req, assignedIds, req.body?.managerId) : {};
    const updated = await prisma.territory.update({
      where: { id },
      data: {
        ...(name !== undefined && { name }),
        ...(regions !== undefined && { regions: JSON.stringify(Array.isArray(regions) ? regions : []) }),
        ...(assignedUserIds !== undefined && {
          assignedUserIds: JSON.stringify(assignedIds),
        }),
        ...genericData,
      },
    });
    res.json(shape(updated, {}, isGeneric));
  } catch (err) {
    console.error("territories PUT /:id error:", err);
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : "Failed to update territory" });
  }
});

// DELETE /:id
router.delete("/:id", ...adminOnly, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = Number(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const existing = await prisma.territory.findFirst({ where: { id, tenantId } });
    if (!existing) return res.status(404).json({ error: "Territory not found" });

    // Detach contacts
    await prisma.contact.updateMany({
      where: { tenantId, territoryId: id },
      data: { territoryId: null },
    });
    await prisma.territory.delete({ where: { id } });
    res.json({ success: true });
  } catch (err) {
    console.error("territories DELETE /:id error:", err);
    res.status(500).json({ error: "Failed to delete territory" });
  }
});

// POST /:id/assign-contact — assign contact to territory
router.post("/:id/assign-contact", ...adminOnly, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = Number(req.params.id);
    const { contactId } = req.body || {};
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid territory id" });
    if (!contactId) return res.status(400).json({ error: "contactId is required" });

    const territory = await prisma.territory.findFirst({ where: { id, tenantId } });
    if (!territory) return res.status(404).json({ error: "Territory not found" });

    const contact = await prisma.contact.findFirst({
      where: { id: Number(contactId), tenantId },
    });
    if (!contact) return res.status(404).json({ error: "Contact not found" });

    const updated = await prisma.contact.update({
      where: { id: contact.id },
      data: { territoryId: id },
    });
    res.json({ success: true, contact: { id: updated.id, territoryId: updated.territoryId } });
  } catch (err) {
    console.error("territories assign-contact error:", err);
    res.status(500).json({ error: "Failed to assign contact" });
  }
});

// GET /:id/contacts — list contacts in territory
router.get("/:id/contacts", async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const id = Number(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const territory = await prisma.territory.findFirst({ where: { id, tenantId } });
    if (!territory) return res.status(404).json({ error: "Territory not found" });

    const contacts = await prisma.contact.findMany({
      where: { tenantId, territoryId: id },
      select: {
        id: true, name: true, email: true, phone: true, company: true,
        status: true, source: true, assignedToId: true,
      },
      orderBy: { id: "desc" },
    });
    res.json(contacts);
  } catch (err) {
    console.error("territories GET /:id/contacts error:", err);
    res.status(500).json({ error: "Failed to load territory contacts" });
  }
});

module.exports = router;
