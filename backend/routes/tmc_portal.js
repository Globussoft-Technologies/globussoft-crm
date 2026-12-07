const express = require("express");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const router = express.Router();
const prisma = require("../lib/prisma");
const { JWT_SECRET } = require("../config/secrets");
const { verifyToken, verifyRole } = require("../middleware/auth");
const { requireAnyPermission } = require("../middleware/requirePermission");
const { requireTravelTenant } = require("../middleware/travelGuards");
const {
  sanitizeText,
  sanitizeJsonForStringColumn,
} = require("../lib/sanitizeJson");
const {
  validateIdentitySubmission,
} = require("../lib/diagnosticIdentityFields");
const { getFrontendUrlFromRequest } = require("../lib/requestOrigin");
const { notifyMany } = require("../lib/notificationService");
const { renderTravelEmailHtml } = require("../lib/travelEmailAutomation");
const { writeAudit } = require("../lib/audit");
const tmcEngine = require("../lib/tmcDiagnosticEngine");
const tmcLeadQuality = require("../lib/tmcLeadQuality");
const {
  parseBank,
  scoreDiagnostic,
} = require("../lib/travelDiagnosticScoring");
const travelRag = require("../lib/travelRag");
const diagnosticChosenInterests = require("../lib/diagnosticChosenInterests");
const {
  resolveSharingCapacity,
  serializeRoomCapacity,
} = require("../lib/roomingCapacity");
const diagnosticNotifications = require("../lib/diagnosticNotifications");
const visaDocStore = require("../lib/visaDocStore");
const visaLetterStore = require("../lib/visaLetterStore");
const {
  PDF_MIME_TYPE,
  convertTmcConsentTemplateToPdf,
  pdfFilename,
  renderTmcDigitalConsentPdf,
} = require("../lib/tmcConsentPdf");
const {
  validateParentSubmission,
  buildParentForm,
} = require("../lib/travelReviewQuestions");
const { buildExternalReviewCta } = require("../lib/travelReviewExternal");
const {
  buildTmcParentRegistrationUrl,
  verifyTmcRegistrationToken,
  getTmcRegistrationContext,
  setTmcRegistrationContext,
} = require("../lib/tmcRegistrationContext");
const {
  TMC_DOCUMENT_FILE_TYPES,
  normalizeAcceptedFileTypes,
  acceptedFileTypeMatches,
  normalizeCaptureMode,
  projectTripDocumentRequirement,
} = require("../lib/travelDocumentPolicy");
const {
  DEFAULT_TMC_CONSENT_TERMS,
  projectDigitalConsentRequirement,
} = require("../lib/tmcDigitalConsent");
const { loadBundledTmcConsentTerms } = require("../lib/tmcConsentTerms");
const { ensureTmcTripTypeBank } = require("../lib/tmcTripTypePreference");
const travelKnowledgeBaseSync = require("../lib/travelKnowledgeBaseSync");
const driveOAuth = require("../lib/googleDriveOAuth");

const TMC_KNOWLEDGE_ROOT_KEY = "travel.knowledgeBase.rootFolderId";
const GOOGLE_DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const TMC_CATALOGUE_CACHE_TTL_MS = 60_000;
const TMC_CATALOGUE_DRIVE_CONCURRENCY = 6;
const tmcCatalogueCache = new Map();
const tmcCatalogueLoads = new Map();

const TMC_CONSENT_TEMPLATE_ASSETS = Object.freeze({
  day_trip: {
    filename: "day-tour-terms.pdf",
    sourceFile: "day-tour-terms.pdf",
  },
  domestic: {
    filename: "domestic-terms.pdf",
    sourceFile: "domestic-terms.pdf",
  },
  international: {
    filename: "international-terms.pdf",
    sourceFile: "international-terms.pdf",
  },
});
const TMC_CONSENT_TEMPLATE_ASSET_DIR = path.resolve(
  __dirname,
  "../assets/tmc-consent-templates",
);

function escapeEmailHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );
}

function verifyPortalToken(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token)
    return res
      .status(401)
      .json({ error: "Portal token required", code: "PORTAL_TOKEN_REQUIRED" });
  try {
    const claims = jwt.verify(token, JWT_SECRET);
    if (claims.type !== "PORTAL") {
      return res
        .status(401)
        .json({ error: "Invalid portal token", code: "INVALID_PORTAL_TOKEN" });
    }
    req.portal = claims;
    next();
  } catch (_err) {
    return res.status(401).json({
      error: "Invalid or expired portal token",
      code: "INVALID_PORTAL_TOKEN",
    });
  }
}

async function requireTmcTenant(req, res, next) {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: Number(req.portal?.tenantId) },
      select: { id: true, vertical: true, slug: true },
    });
    if (!tenant)
      return res
        .status(404)
        .json({ error: "Tenant not found", code: "TENANT_NOT_FOUND" });
    if (tenant.vertical !== "travel") {
      return res.status(403).json({
        error: "TMC portal requires a travel tenant",
        code: "NOT_TRAVEL_TENANT",
      });
    }
    req.tmcTenant = tenant;
    next();
  } catch (err) {
    console.error("[tmc-portal][tenant-guard]", err);
    res.status(500).json({ error: "Tenant lookup failed" });
  }
}

async function requirePortalPersona(persona, req, res, next) {
  try {
    const contact = await prisma.contact.findFirst({
      where: {
        id: Number(req.portal.contactId),
        tenantId: Number(req.portal.tenantId),
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        subBrand: true,
        portalRole: true,
      },
    });
    if (!contact)
      return res.status(404).json({
        error: "Portal profile not found",
        code: "PORTAL_CONTACT_NOT_FOUND",
      });
    if (contact.subBrand !== "tmc" || contact.portalRole !== persona) {
      return res.status(403).json({
        error: "This TMC portal is not available for this account",
        code: "TMC_PORTAL_PERSONA_REQUIRED",
      });
    }
    req.tmcContact = contact;
    next();
  } catch (err) {
    console.error("[tmc-portal][persona-guard]", err);
    res.status(500).json({ error: "Portal profile lookup failed" });
  }
}

function requireTeacher(req, res, next) {
  return requirePortalPersona("TEACHER", req, res, next);
}

function requireParent(req, res, next) {
  return requirePortalPersona("PARENT", req, res, next);
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await mapper(items[index], index);
      }
    }),
  );
  return results;
}

async function loadTmcCatalogueFilesFresh(tenantId) {
  const [rootSetting, indexedRows, generatedItineraries] = await Promise.all([
    prisma.tenantSetting.findUnique({
      where: { tenantId_key: { tenantId, key: TMC_KNOWLEDGE_ROOT_KEY } },
      select: { value: true },
    }),
    prisma.travelKnowledgeBaseFile.findMany({
      where: { tenantId, subBrand: "tmc" },
      select: {
        driveFileId: true,
        fileName: true,
        folderPath: true,
        driveViewLink: true,
      },
    }),
    prisma.itinerary.findMany({
      where: { tenantId, subBrand: "tmc", catalogueDriveFileId: { not: null } },
      select: {
        destination: true,
        catalogueDriveFileId: true,
        catalogueDriveViewLink: true,
      },
    }),
  ]);

  const indexedById = new Map(
    indexedRows.map((row) => [String(row.driveFileId), row]),
  );
  const filesById = new Map();
  const rootFolderId = String(rootSetting?.value || "").trim();

  if (rootFolderId) {
    const drive = await driveOAuth.getDriveClient(tenantId);
    const rootItems = await travelKnowledgeBaseSync.listFolderChildren(
      drive,
      rootFolderId,
    );
    const tmcFolder = rootItems.find(
      (item) =>
        item.mimeType === GOOGLE_DRIVE_FOLDER_MIME &&
        String(item.name || "")
          .replace(/[^a-z0-9]/gi, "")
          .toLowerCase() === "tmc",
    );
    if (tmcFolder) {
      const visitedFolders = new Set();
      let folders = [{ id: tmcFolder.id, path: tmcFolder.name || "TMC" }];
      while (folders.length > 0) {
        const currentFolders = folders.filter((folder) => {
          const id = String(folder.id);
          if (visitedFolders.has(id)) return false;
          visitedFolders.add(id);
          return true;
        });
        folders = [];
        const folderItems = await mapWithConcurrency(
          currentFolders,
          TMC_CATALOGUE_DRIVE_CONCURRENCY,
          (folder) =>
            travelKnowledgeBaseSync.listFolderChildren(drive, folder.id),
        );
        for (let index = 0; index < currentFolders.length; index += 1) {
          const folder = currentFolders[index];
          for (const item of folderItems[index]) {
            if (item.mimeType === GOOGLE_DRIVE_FOLDER_MIME) {
              folders.push({
                id: item.id,
                path: `${folder.path}/${item.name}`,
              });
            } else if (
              item.mimeType === "application/pdf" ||
              String(item.name || "")
                .toLowerCase()
                .endsWith(".pdf")
            ) {
              const indexed = indexedById.get(String(item.id));
              filesById.set(String(item.id), {
                driveFileId: String(item.id),
                fileName: item.name || indexed?.fileName || "TMC brochure.pdf",
                folderPath: folder.path || "TMC",
                indexed: Boolean(indexed),
                driveViewLink:
                  item.webViewLink ||
                  indexed?.driveViewLink ||
                  `https://drive.google.com/file/d/${encodeURIComponent(item.id)}/view`,
                thumbnailLink: item.thumbnailLink || null,
              });
            }
          }
        }
      }
    }
  }

  for (const itinerary of generatedItineraries) {
    const driveFileId = String(itinerary.catalogueDriveFileId || "");
    if (
      !driveFileId ||
      filesById.has(driveFileId) ||
      indexedById.has(driveFileId)
    )
      continue;
    const indexed = indexedById.get(driveFileId);
    filesById.set(driveFileId, {
      driveFileId,
      fileName:
        indexed?.fileName || `${itinerary.destination || "Itinerary"} PDF`,
      folderPath: indexed?.folderPath || "TMC/CRM Itineraries",
      indexed: Boolean(indexed),
      driveViewLink:
        itinerary.catalogueDriveViewLink ||
        indexed?.driveViewLink ||
        `https://drive.google.com/file/d/${encodeURIComponent(driveFileId)}/view`,
      thumbnailLink: null,
    });
  }

  return {
    connected: Boolean(rootFolderId),
    catalogues: [...filesById.values()],
  };
}

function startTmcCatalogueLoad(tenantId) {
  const cacheKey = String(tenantId);
  const inFlight = tmcCatalogueLoads.get(cacheKey);
  if (inFlight) return inFlight;

  const load = loadTmcCatalogueFilesFresh(tenantId)
    .then((result) => {
      tmcCatalogueCache.set(cacheKey, {
        value: result,
        expiresAt: Date.now() + TMC_CATALOGUE_CACHE_TTL_MS,
      });
      return result;
    })
    .finally(() => {
      if (tmcCatalogueLoads.get(cacheKey) === load)
        tmcCatalogueLoads.delete(cacheKey);
    });
  tmcCatalogueLoads.set(cacheKey, load);
  return load;
}

async function loadTmcCatalogueFiles(tenantId) {
  const cacheKey = String(tenantId);
  const cached = tmcCatalogueCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  return startTmcCatalogueLoad(tenantId);
}

function parseSelectedCatalogueFiles(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (_err) {
    return [];
  }
}

function parseVisibleCatalogueFileIds(value) {
  try {
    const parsed = Array.isArray(value) ? value : JSON.parse(value || "[]");
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed
      .filter((fileId) => typeof fileId === "string" || typeof fileId === "number")
      .map((fileId) => String(fileId).trim())
      .filter((fileId) => fileId.length > 0 && fileId.length <= 255))];
  } catch (_err) {
    return [];
  }
}

async function getTeacherCatalogueVisibility(tenantId, teacherContactId) {
  return prisma.tmcTeacherCatalogueVisibility.findUnique({
    where: {
      tenantId_teacherContactId: { tenantId, teacherContactId },
    },
    select: { visibleFileIdsJson: true },
  });
}

function filterTeacherCatalogueFiles(catalogues, visibility) {
  if (!visibility) return catalogues;
  const visibleIds = new Set(
    parseVisibleCatalogueFileIds(visibility.visibleFileIdsJson),
  );
  return catalogues.filter((file) => visibleIds.has(String(file.driveFileId)));
}

async function teacherCanViewCatalogueFile(tenantId, teacherContactId, fileId) {
  const visibility = await getTeacherCatalogueVisibility(tenantId, teacherContactId);
  if (!visibility) return true;
  return parseVisibleCatalogueFileIds(visibility.visibleFileIdsJson)
    .includes(String(fileId));
}

function isCatalogueResponseSchemaUnavailable(err) {
  return (
    err?.code === "P2021" ||
    err?.code === "P2022" ||
    (err instanceof TypeError &&
      /reading ['"](?:findUnique|upsert|create)['"]/.test(err.message || ""))
  );
}

async function resolvePublicTmcTenant(tenantSlug) {
  const slug = String(tenantSlug || "").trim();
  if (!slug || slug.length > 100) return null;
  return prisma.tenant.findFirst({
    where: { slug, vertical: "travel", isActive: true },
    select: { id: true, slug: true, name: true },
  });
}

async function getAllowedTmcDriveFile(tenantId, driveFileId) {
  const rootSetting = await prisma.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId, key: TMC_KNOWLEDGE_ROOT_KEY } },
    select: { value: true },
  });
  const rootFolderId = String(rootSetting?.value || "").trim();
  if (!rootFolderId) return null;

  const drive = await driveOAuth.getDriveClient(tenantId);
  const result = await drive.files.get({
    fileId: String(driveFileId),
    fields: "id,name,mimeType,parents,thumbnailLink,webViewLink",
  });
  const file = result?.data;
  if (
    !file ||
    (file.mimeType !== "application/pdf" &&
      !String(file.name || "")
        .toLowerCase()
        .endsWith(".pdf"))
  )
    return null;

  let parentIds = Array.isArray(file.parents) ? file.parents : [];
  let foundTmcFolder = false;
  let reachedRoot = false;
  for (let depth = 0; depth < 12 && parentIds.length > 0; depth += 1) {
    const parentId = String(parentIds[0]);
    if (parentId === rootFolderId) {
      reachedRoot = true;
      break;
    }
    const parent = await drive.files.get({
      fileId: parentId,
      fields: "id,name,parents,mimeType",
    });
    if (
      parent.data?.mimeType === GOOGLE_DRIVE_FOLDER_MIME &&
      String(parent.data.name || "")
        .replace(/[^a-z0-9]/gi, "")
        .toLowerCase() === "tmc"
    ) {
      foundTmcFolder = true;
    }
    parentIds = Array.isArray(parent.data?.parents) ? parent.data.parents : [];
  }
  return reachedRoot && foundTmcFolder ? { drive, file } : null;
}

const TMC_PARENT_DOCUMENT_MIME_TYPES = new Set(
  Object.values(TMC_DOCUMENT_FILE_TYPES).flatMap((rule) => rule.mimeTypes),
);

const tmcParentDocumentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (
      TMC_PARENT_DOCUMENT_MIME_TYPES.has((file.mimetype || "").toLowerCase())
    ) {
      return cb(null, true);
    }
    return cb(new Error("UNSUPPORTED_MIME"));
  },
});

const tmcParentDocumentUploadHandler = (req, res, next) => {
  tmcParentDocumentUpload.single("file")(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res
          .status(400)
          .json({
            error: "File too large (max 10 MB)",
            code: "FILE_TOO_LARGE",
          });
      }
      return res
        .status(400)
        .json({ error: "Upload error", code: "UPLOAD_ERROR" });
    }
    if (err) {
      return res
        .status(400)
        .json({
          error: "This file type is not supported by the TMC document portal",
          code: "UNSUPPORTED_MIME",
        });
    }
    return next();
  });
};

const tmcParentVisaLetterUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if ((file.mimetype || "").toLowerCase() === "application/pdf")
      return cb(null, true);
    return cb(new Error("UNSUPPORTED_MIME"));
  },
});

const portalVisaLetterUploadHandler = (req, res, next) => {
  tmcParentVisaLetterUpload.single("file")(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res
          .status(400)
          .json({
            error: "File too large (max 10 MB)",
            code: "FILE_TOO_LARGE",
          });
      }
      return res
        .status(400)
        .json({ error: "Upload error", code: "UPLOAD_ERROR" });
    }
    if (err) {
      return res
        .status(400)
        .json({
          error: "Only PDF files are allowed",
          code: "UNSUPPORTED_MIME",
        });
    }
    return next();
  });
};

async function getParentAccessibleTripIds(req) {
  const tenantId = Number(req.portal.tenantId);
  const parentContactId = Number(req.tmcContact.id);
  const email = String(req.tmcContact.email || "")
    .trim()
    .toLowerCase();
  const [parentLinks, participantRows] = await Promise.all([
    prisma.tmcParentTrip.findMany({
      where: { tenantId, parentContactId },
      select: { tripId: true },
    }),
    email
      ? prisma.tripParticipant.findMany({
          where: { parentEmail: email, trip: { tenantId } },
          select: { tripId: true },
        })
      : [],
  ]);
  return [
    ...new Set(
      [
        ...parentLinks.map((row) => Number(row.tripId)),
        ...participantRows.map((row) => Number(row.tripId)),
      ].filter((id) => Number.isInteger(id) && id > 0),
    ),
  ];
}

function projectTmcParentDocument(document, trip = null) {
  return {
    id: document.id,
    documentType: document.documentType,
    documentRequirementId: document.documentRequirementId || null,
    captureMode: normalizeCaptureMode(document.captureMode),
    filename: document.filename,
    fileSize: document.fileSize,
    mimeType: document.mimeType,
    status: document.status,
    notes: document.notes,
    signatureName: document.signatureName || null,
    agreedAt: document.agreedAt || null,
    uploadedAt: document.uploadedAt,
    createdAt: document.createdAt,
    tripId: document.tripId,
    trip: trip
      ? {
          id: trip.id,
          tripCode: trip.tripCode,
          destination: trip.destination,
          tripType: trip.tripType,
          departDate: trip.departDate,
          returnDate: trip.returnDate,
        }
      : null,
  };
}

function projectTmcParentConsentDocument(document) {
  let answers = {};
  try {
    const parsed = JSON.parse(String(document?.answersJson || "{}"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      answers = parsed;
  } catch (_err) {
    answers = {};
  }

  return {
    id: document.id,
    documentType: document.documentType,
    captureMode: normalizeCaptureMode(document.captureMode),
    status: document.status,
    tripId: document.tripId,
    signatureName: document.signatureName || answers.signatureName || null,
    agreedAt: document.agreedAt || null,
    uploadedAt: document.uploadedAt || null,
    termsSnapshot: document.termsSnapshot || "",
    answers: {
      parentName: answers.parentName || "",
      participantName: answers.participantName || "",
      relationship: answers.relationship || "",
      signatureName: answers.signatureName || document.signatureName || "",
      notes: answers.notes || document.notes || "",
    },
  };
}

function parentConsentTerms(
  requirement,
  fallbackTerms = "",
  tripConsentTerms = "",
) {
  const tripConfigured = String(tripConsentTerms || "").trim();
  if (tripConfigured && tripConfigured !== DEFAULT_TMC_CONSENT_TERMS)
    return tripConfigured;
  const configured = String(requirement?.consentTerms || "").trim();
  if (configured && configured !== DEFAULT_TMC_CONSENT_TERMS) return configured;
  return tripConfigured || String(fallbackTerms || "").trim();
}

function projectTmcParentRequirement(
  requirement,
  consentTerms = "",
  tripConsentTerms = "",
) {
  const projected = projectTripDocumentRequirement(requirement);
  const terms = parentConsentTerms(requirement, consentTerms, tripConsentTerms);
  if (
    normalizeCaptureMode(projected.captureMode) === "digital_consent" &&
    terms
  ) {
    projected.consentTerms = terms;
  }
  return projectDigitalConsentRequirement(projected);
}

function normalizeConsentField(value, maxLength = 500) {
  return sanitizeText(String(value || "").trim()).slice(0, maxLength);
}

function buildTmcConsentAnswers(body, contact) {
  return {
    parentName: normalizeConsentField(body?.parentName, 255),
    participantName: normalizeConsentField(body?.participantName, 255),
    relationship: normalizeConsentField(body?.relationship, 120),
    signatureName: normalizeConsentField(body?.signatureName, 255),
    notes: normalizeConsentField(body?.notes, 2000),
    parentEmail: normalizeConsentField(contact?.email, 255),
    parentPhone: normalizeConsentField(contact?.phone, 80),
  };
}

const TMC_PARENT_VISA_LETTER_STATUSES = ["SENT", "SIGNED_UPLOADED"];

function projectTmcParentVisaLetter(document) {
  return {
    id: document.id,
    generationId: document.generationId,
    documentType: document.documentType,
    docType: document.documentType,
    status: document.status,
    generatedFileName: document.generatedFileName,
    signedFileName: document.signedFileName || null,
    generatedAt: document.generatedAt,
    sentAt: document.sentAt || null,
    signedUploadedAt: document.signedUploadedAt || null,
  };
}

function projectTmcParentVisaApplication(application) {
  return {
    id: application.id,
    applicationType: application.applicationType,
    destinationCountry: application.destinationCountry,
    status: application.status,
    createdAt: application.createdAt,
    trip: application.trip
      ? {
          id: application.trip.id,
          tripCode: application.trip.tripCode,
          destination: application.trip.destination,
          departDate: application.trip.departDate,
          returnDate: application.trip.returnDate,
        }
      : null,
    participant: application.participant
      ? {
          id: application.participant.id,
          fullName: application.participant.fullName,
        }
      : null,
    visaLetters: (application.visaLetterDocuments || []).map(
      projectTmcParentVisaLetter,
    ),
  };
}

const TMC_CONSENT_TRIP_TYPES = new Set([
  "day_trip",
  "domestic",
  "international",
]);

function normalizeTmcConsentTripType(value) {
  const normalized = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (normalized === "day" || normalized === "day_tour") return "day_trip";
  return TMC_CONSENT_TRIP_TYPES.has(normalized) ? normalized : null;
}

function projectTmcConsentTemplate(template, terms = "") {
  if (!template) return null;
  const filename = pdfFilename(template.filename);
  return {
    id: template.id,
    tripType: template.tripType,
    filename,
    mimeType: PDF_MIME_TYPE,
    fileSize: template.mimeType === PDF_MIME_TYPE ? template.fileSize : null,
    terms: terms || null,
  };
}

function projectTmcConsentDocument(document) {
  return document
    ? {
        id: document.id,
        filename: document.filename,
        fileSize: document.fileSize,
        mimeType: document.mimeType,
        status: document.status,
        uploadedAt: document.uploadedAt,
      }
    : null;
}

function isMissingTmcConsentTemplateStoreError(err) {
  if (!err) return false;
  // P2021 means the table is not present and P2022 means the generated
  // client/schema is out of sync with the database. Both can occur briefly
  // during a rolling demo deploy, before the Prisma sync step has completed.
  if (err.code === "P2021" || err.code === "P2022") return true;
  return /tmcConsentTemplate|TmcConsentTemplate|does not exist|unknown field/i.test(
    String(err.message || err),
  );
}

function loadBundledTmcConsentTemplate(tripType) {
  const asset = TMC_CONSENT_TEMPLATE_ASSETS[tripType];
  if (!asset) return null;
  const filePath = path.join(TMC_CONSENT_TEMPLATE_ASSET_DIR, asset.sourceFile);
  if (!fs.existsSync(filePath)) return null;
  const fileBlob = fs.readFileSync(filePath);
  return {
    id: null,
    tripType,
    filename: asset.filename,
    mimeType: PDF_MIME_TYPE,
    fileSize: fileBlob.length,
    fileBlob,
  };
}

async function loadTmcConsentTemplate(tenantId, tripType) {
  if (
    prisma.tmcConsentTemplate &&
    typeof prisma.tmcConsentTemplate.findUnique === "function"
  ) {
    try {
      const template = await prisma.tmcConsentTemplate.findUnique({
        where: { tenantId_tripType: { tenantId, tripType } },
      });
      if (template) return template;
    } catch (err) {
      if (!isMissingTmcConsentTemplateStoreError(err)) throw err;
      console.warn(
        `[tmc-portal] consent template store unavailable; using bundled ${tripType} terms: ${err.message || err}`,
      );
    }
  } else {
    console.warn(
      "[tmc-portal] generated Prisma client has no tmcConsentTemplate model; using bundled terms",
    );
  }

  // The database remains the source of truth when available. This fallback
  // keeps parent documents usable during a deploy where the new table/client
  // has not reached every demo process yet; the bundled files are the same
  // assets used by seed-tmc-consent-templates.js.
  return loadBundledTmcConsentTemplate(tripType);
}

async function loadParentConsentContext(req, tripId) {
  const accessibleTripIds = await getParentAccessibleTripIds(req);
  if (!accessibleTripIds.includes(tripId)) return null;
  const trip = await prisma.tmcTrip.findFirst({
    where: {
      id: tripId,
      tenantId: Number(req.portal.tenantId),
      status: { not: "cancelled" },
    },
    select: {
      id: true,
      tripCode: true,
      destination: true,
      tripType: true,
      departDate: true,
      returnDate: true,
    },
  });
  if (!trip) return null;
  const tripType = normalizeTmcConsentTripType(trip.tripType);
  if (!tripType) return { trip, tripType: null, template: null };
  const template = await loadTmcConsentTemplate(
    Number(req.portal.tenantId),
    tripType,
  );
  const signedDocument = await prisma.tmcParentDocument.findFirst({
    where: {
      tenantId: Number(req.portal.tenantId),
      parentContactId: Number(req.tmcContact.id),
      tripId,
      documentType: "consent-form",
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      filename: true,
      fileSize: true,
      mimeType: true,
      status: true,
      uploadedAt: true,
    },
  });
  return { trip, tripType, template, signedDocument };
}

async function loadParentVisaLetter(req, letterId) {
  const accessibleTripIds = await getParentAccessibleTripIds(req);
  const parentEmail = String(req.tmcContact.email || "")
    .trim()
    .toLowerCase();
  if (!accessibleTripIds.length || !parentEmail) return null;
  return prisma.visaLetterDocument.findFirst({
    where: {
      id: letterId,
      tenantId: Number(req.portal.tenantId),
      tripId: { in: accessibleTripIds },
      participant: {
        parentEmail,
        tripId: { in: accessibleTripIds },
      },
      status: { in: TMC_PARENT_VISA_LETTER_STATUSES },
    },
  });
}

async function streamTmcParentVisaLetter(
  res,
  descriptor,
  fileName,
  { download = false } = {},
) {
  const buffer = await visaLetterStore.readLetterBuffer(descriptor);
  if (!buffer) {
    return res
      .status(404)
      .json({ error: "Letter file not found", code: "NOT_FOUND" });
  }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `${download ? "attachment" : "inline"}; filename="${fileName || "visa-letter.pdf"}"`,
  );
  return res.send(buffer);
}

function parseReviewAnswers(raw) {
  if (raw && typeof raw === "object") return raw;
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function parentReviewShape(review) {
  if (!review) return null;
  return {
    id: review.id,
    tmcTripId: review.tmcTripId,
    status: review.status,
    overallRating: review.overallRating,
    answers: parseReviewAnswers(review.answersJson),
    submittedAt: review.submittedAt,
  };
}

function buildTeacherReportPdfUrl(diagnostic) {
  const id = Number(diagnostic?.id);
  const token = String(diagnostic?.reportSlugToken || "").trim();
  if (!Number.isInteger(id) || id <= 0 || !/^[0-9a-f]{16}$/i.test(token)) {
    return null;
  }
  return `/api/travel/diagnostics/public/readiness-report/${id}-${token.toLowerCase()}.pdf`;
}

async function ensureTeacherReportPdfUrl(diagnostic) {
  const existingUrl = buildTeacherReportPdfUrl(diagnostic);
  if (existingUrl) return existingUrl;
  const reportSlugToken = crypto.randomBytes(8).toString("hex");
  const result = await prisma.travelDiagnostic.updateMany({
    where: {
      id: diagnostic.id,
      tenantId: diagnostic.tenantId,
      contactId: diagnostic.contactId,
      subBrand: "tmc",
      reportSlugToken: null,
    },
    data: { reportSlugToken },
  });
  if (result.count)
    return buildTeacherReportPdfUrl({ ...diagnostic, reportSlugToken });
  const current = await prisma.travelDiagnostic.findFirst({
    where: {
      id: diagnostic.id,
      tenantId: diagnostic.tenantId,
      contactId: diagnostic.contactId,
      subBrand: "tmc",
    },
    select: { id: true, reportSlugToken: true },
  });
  return buildTeacherReportPdfUrl(current);
}

async function loadParentReviewTrip(req, res) {
  const tripId = Number(req.params.tripId);
  if (!Number.isInteger(tripId) || tripId <= 0) {
    res.status(400).json({
      error: "tripId must be a positive integer",
      code: "INVALID_TRIP_ID",
    });
    return null;
  }

  const email = String(req.tmcContact.email || "")
    .trim()
    .toLowerCase();
  const trip = await prisma.tmcTrip.findFirst({
    where: {
      id: tripId,
      tenantId: Number(req.portal.tenantId),
      OR: [
        {
          parentPortalLinks: {
            some: {
              tenantId: Number(req.portal.tenantId),
              parentContactId: Number(req.tmcContact.id),
            },
          },
        },
        ...(email ? [{ participants: { some: { parentEmail: email } } }] : []),
      ],
    },
    select: {
      id: true,
      tripCode: true,
      destination: true,
      tripType: true,
      departDate: true,
      returnDate: true,
      status: true,
    },
  });
  if (!trip) {
    res.status(404).json({ error: "Trip not found", code: "TRIP_NOT_FOUND" });
    return null;
  }
  if (trip.status !== "completed") {
    res.status(409).json({
      error: "Reviews are available after the trip is completed",
      code: "TRIP_NOT_COMPLETED",
    });
    return null;
  }
  return trip;
}

function buildPublishedTripUrl(landingPage) {
  if (landingPage?.status !== "PUBLISHED" || landingPage.id == null)
    return null;
  return `/trips/${encodeURIComponent(String(landingPage.id))}`;
}

function parseJson(raw, fallback) {
  if (raw && typeof raw === "object") return raw;
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function normalizeDiagnosticType(type, options = []) {
  const normalized = String(type || "single-choice")
    .trim()
    .toLowerCase();
  if (
    [
      "multi",
      "multiple",
      "multi-select",
      "multi-choice",
      "multiple-choice",
      "checkbox",
      "checkboxes",
      "select-multiple",
    ].includes(normalized)
  )
    return "multi";
  if (["group", "fieldset", "object"].includes(normalized)) return "group";
  if (
    [
      "single",
      "single-choice",
      "radio",
      "select",
      "dropdown",
      "select-one",
    ].includes(normalized)
  ) {
    return options.some((option) => option?.mappedSkill)
      ? "single-mapped"
      : "single";
  }
  if (
    [
      "text",
      "textarea",
      "email",
      "tel",
      "number",
      "date",
      "time",
      "url",
    ].includes(normalized)
  )
    return normalized;
  return options.some((option) => option?.mappedSkill)
    ? "single-mapped"
    : "single";
}

function isDiagnosticRequired(value) {
  return (
    value === true ||
    value === 1 ||
    String(value || "")
      .trim()
      .toLowerCase() === "true"
  );
}

function normalizeIdentityFieldType(type) {
  const normalized = String(type || "text")
    .trim()
    .toLowerCase();
  return ["email", "tel", "number", "date", "time", "url", "textarea"].includes(
    normalized,
  )
    ? normalized
    : "text";
}

function projectTeacherIdentityField(field) {
  return {
    id: field.id,
    label: field.label || field.id,
    helper: field.helper || null,
    type: normalizeIdentityFieldType(field.type),
    enabled: field.enabled !== false,
    required: isDiagnosticRequired(field.required),
    placeholder: field.placeholder || null,
    minLength: Number.isInteger(field.minLength) ? field.minLength : undefined,
    maxLength: Number.isInteger(field.maxLength) ? field.maxLength : undefined,
    pattern: field.pattern || undefined,
    min:
      field.min != null &&
      field.min !== "" &&
      Number.isFinite(Number(field.min))
        ? Number(field.min)
        : undefined,
    max:
      field.max != null &&
      field.max !== "" &&
      Number.isFinite(Number(field.max))
        ? Number(field.max)
        : undefined,
    validationMessage: field.validationMessage || undefined,
    autocomplete: field.autocomplete || undefined,
  };
}

const DEFAULT_TEACHER_IDENTITY_FIELDS = [
  { id: "name", label: "Name", type: "text", enabled: true, required: true },
  { id: "email", label: "Email", type: "email", enabled: true, required: true },
  { id: "phone", label: "Phone", type: "tel", enabled: true, required: false },
];

const TEACHER_CONTACT_FIELD_IDS = {
  name: "contact_name",
  email: "email",
  phone: "phone",
};

function configuredTeacherIdentityFields(parsed) {
  const saved = Array.isArray(parsed?.identityFields)
    ? parsed.identityFields
    : [];
  return DEFAULT_TEACHER_IDENTITY_FIELDS.map((fallback) => {
    const configured = saved.find((field) => field?.id === fallback.id);
    return projectTeacherIdentityField({ ...fallback, ...(configured || {}) });
  });
}

function applyTeacherIdentityFields(parsed) {
  if (!Array.isArray(parsed?.questions)) return parsed;
  const contactIndex = parsed.questions.findIndex(
    (question) => (question?.field || question?.id) === "contact",
  );
  if (contactIndex < 0) return parsed;

  const contactQuestion = parsed.questions[contactIndex];
  const existingFields = Array.isArray(contactQuestion.fields)
    ? contactQuestion.fields
    : [];
  const existingById = new Map(
    existingFields
      .filter((field) => field?.id)
      .map((field) => [field.id, field]),
  );
  const fields = configuredTeacherIdentityFields(parsed)
    .filter((field) => field.enabled)
    .map((field) => {
      const id = TEACHER_CONTACT_FIELD_IDS[field.id] || field.id;
      const existing = existingById.get(id) || {};
      return {
        ...existing,
        id,
        label: field.label || existing.label || field.id,
        helper: field.helper || existing.helper || null,
        type: field.type || existing.type || "text",
        required: field.required,
        placeholder: field.placeholder || existing.placeholder || null,
      };
    });

  return {
    ...parsed,
    questions: parsed.questions.map((question, index) =>
      index === contactIndex ? { ...question, fields } : question,
    ),
  };
}

function buildTeacherQuestions(parsed) {
  // The teacher portal must render the same question list the administrator
  // saved. In particular, do not synthesize a contact question from the
  // legacy `identityFields` companion config: that would add fields that are
  // not present in the active question bank. Identity fields remain exposed
  // separately in the response for consumers that explicitly use them.
  return Array.isArray(parsed?.questions) ? parsed.questions.slice() : [];
}

function teacherQuestionType(question) {
  return normalizeDiagnosticType(question?.type, question?.options || []);
}

function projectTeacherQuestion(question) {
  const minSelections = Number.isInteger(question.minSelections)
    ? question.minSelections
    : question.min;
  const maxSelections = Number.isInteger(question.maxSelections)
    ? question.maxSelections
    : question.max;
  return {
    id: question.id,
    field: question.field || question.id,
    text: question.text || "",
    helper: question.helper || null,
    type: teacherQuestionType(question),
    hardWall: question.hardWall === true,
    required: isDiagnosticRequired(question.required),
    min: Number.isInteger(minSelections) ? minSelections : undefined,
    max: Number.isInteger(maxSelections) ? maxSelections : undefined,
    options: Array.isArray(question.options)
      ? question.options.map((option) => ({
          value: option.value,
          label: option.label,
          mappedSkill: option.mappedSkill || undefined,
        }))
      : undefined,
    fields: Array.isArray(question.fields)
      ? question.fields.map((field) => {
          const minFieldSelections = Number.isInteger(field.minSelections)
            ? field.minSelections
            : field.min;
          const maxFieldSelections = Number.isInteger(field.maxSelections)
            ? field.maxSelections
            : field.max;
          return {
            id: field.id,
            label: field.label,
            helper: field.helper || null,
            type: normalizeDiagnosticType(field.type, field.options || []),
            required: isDiagnosticRequired(field.required),
            placeholder: field.placeholder || undefined,
            minLength: Number.isInteger(field.minLength)
              ? field.minLength
              : undefined,
            maxLength: Number.isInteger(field.maxLength)
              ? field.maxLength
              : undefined,
            pattern: field.pattern || undefined,
            validationMessage: field.validationMessage || undefined,
            autocomplete: field.autocomplete || undefined,
            min: Number.isInteger(minFieldSelections)
              ? minFieldSelections
              : undefined,
            max: Number.isInteger(maxFieldSelections)
              ? maxFieldSelections
              : undefined,
            options: Array.isArray(field.options)
              ? field.options.map((option) => ({
                  value: option.value,
                  label: option.label,
                  mappedSkill: option.mappedSkill || undefined,
                }))
              : undefined,
          };
        })
      : undefined,
  };
}

function normalizeDiagnosticAnswerValue(value, question) {
  const type = teacherQuestionType(question);
  if (type === "multi") {
    return (Array.isArray(value) ? value : [value])
      .filter(
        (item) =>
          item != null && ["string", "number", "boolean"].includes(typeof item),
      )
      .map((item) => String(item));
  }
  if (type === "group") {
    const sourceGroup =
      value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return (Array.isArray(question.fields) ? question.fields : []).reduce(
      (group, child) => {
        if (sourceGroup[child.id] != null)
          group[child.id] = normalizeDiagnosticAnswerValue(
            sourceGroup[child.id],
            child,
          );
        return group;
      },
      {},
    );
  }
  return String(value);
}

function normalizeTeacherAnswers(raw, questions) {
  const source =
    raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const answers = {};
  for (const question of questions) {
    const field = question.field || question.id;
    const value = source[field];
    if (value == null) continue;
    answers[field] = normalizeDiagnosticAnswerValue(value, question);
    if (
      teacherQuestionType(question) !== "group" &&
      teacherQuestionType(question) !== "multi"
    ) {
      const selectedOption = Array.isArray(question.options)
        ? question.options.find(
            (option) => String(option.value) === answers[field],
          )
        : null;
      if (selectedOption?.mappedSkill)
        answers[`${field}_skill`] = String(selectedOption.mappedSkill);
    }
  }
  return answers;
}

function emptyDiagnosticValue(value) {
  return (
    value == null ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0) ||
    (value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  );
}

function diagnosticValidationError(message, code, questionId) {
  return { message, code, ...(questionId ? { questionId } : {}) };
}

function validateOptionValue(question, value, label) {
  const options = Array.isArray(question.options) ? question.options : [];
  if (!options.length || emptyDiagnosticValue(value)) return null;
  const allowed = new Set(options.map((option) => String(option.value)));
  const values = Array.isArray(value) ? value : [value];
  if (values.some((item) => !allowed.has(String(item)))) {
    return diagnosticValidationError(
      `${label} contains an invalid option.`,
      "INVALID_OPTION",
      question.id,
    );
  }
  return null;
}

function validateDiagnosticValueType(question, value, label) {
  if (
    teacherQuestionType(question) === "email" &&
    !emptyDiagnosticValue(value)
  ) {
    const email = String(value).trim();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return diagnosticValidationError(
        `${label} must be a valid email address.`,
        "EMAIL_INVALID",
        question.id,
      );
    }
  }
  return null;
}

function validateSelectionBounds(question, value, label) {
  // A non-required multi-select with no answer is still optional. Selection
  // bounds apply once the teacher has started answering the question; the
  // required flag is the source of truth for whether an empty answer fails.
  if (!Array.isArray(value) || value.length === 0) return null;
  const minSelections = Number.isInteger(question.minSelections)
    ? question.minSelections
    : question.min;
  const maxSelections = Number.isInteger(question.maxSelections)
    ? question.maxSelections
    : question.max;
  if (Number.isInteger(minSelections) && value.length < minSelections) {
    return diagnosticValidationError(
      `${label} requires at least ${minSelections} selection${minSelections === 1 ? "" : "s"}.`,
      "MIN_SELECTIONS",
      question.id,
    );
  }
  if (Number.isInteger(maxSelections) && value.length > maxSelections) {
    return diagnosticValidationError(
      `${label} allows at most ${maxSelections} selection${maxSelections === 1 ? "" : "s"}.`,
      "MAX_SELECTIONS",
      question.id,
    );
  }
  return null;
}

function validateDiagnosticQuestion(
  question,
  value,
  label,
  requiredCode = "REQUIRED_FIELD_MISSING",
) {
  const type = teacherQuestionType(question);
  if (isDiagnosticRequired(question.required) && emptyDiagnosticValue(value)) {
    return diagnosticValidationError(
      type === "group" || requiredCode !== "REQUIRED_QUESTION_MISSING"
        ? `${label} is required.`
        : `"${label}" is required.`,
      requiredCode,
      question.id,
    );
  }
  if (type === "group") {
    const group =
      value && typeof value === "object" && !Array.isArray(value) ? value : {};
    for (const child of Array.isArray(question.fields) ? question.fields : []) {
      const childError = validateDiagnosticQuestion(
        child,
        group[child.id],
        child.label || child.id,
      );
      if (childError) return childError;
    }
    return null;
  }
  if (type === "multi") {
    const boundsError = validateSelectionBounds(question, value, label);
    if (boundsError) return boundsError;
  }
  return (
    validateOptionValue(question, value, label) ||
    validateDiagnosticValueType(question, value, label)
  );
}

function validateDiagnosticAnswers(answers, questions) {
  for (const question of questions) {
    const field = question.field || question.id;
    const validationError = validateDiagnosticQuestion(
      question,
      answers[field],
      question.text || field,
      "REQUIRED_QUESTION_MISSING",
    );
    if (validationError) return validationError;
  }
  return null;
}

function recommendationFromTrip(trip) {
  const anchorExperiences = parseJson(trip.anchorExperiencesJson, []);
  const learnings = Array.isArray(anchorExperiences)
    ? anchorExperiences
        .map((experience) => experience?.what_students_do || experience?.name)
        .filter(Boolean)
        .slice(0, 4)
    : [];
  return {
    name: trip.title || trip.tripId,
    tripId: trip.tripId || null,
    category: trip.tier
      ? String(trip.tier).replace(/_/g, " ")
      : "Recommended trip",
    summary:
      trip.tagline ||
      trip.summaryForBrief ||
      "A curriculum-aligned TMC school programme.",
    learnings,
    driveLink: "",
  };
}

function recommendationsFromEngine(engineOutput) {
  const seen = new Set();
  const recommendations = [];
  const addRecommendation = (recommendation) => {
    const key = String(recommendation?.name || "")
      .trim()
      .toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    recommendations.push(recommendation);
    return recommendations.length >= 10;
  };

  // Keep the curriculum-first ordering used by the public report. The TMC
  // engine's curriculum matches are already persisted in its compact array
  // shape, while older/public rows use the nested `recommendations` shape.
  const curriculumFit = Array.isArray(engineOutput?.curriculumFit)
    ? engineOutput.curriculumFit
    : engineOutput?.curriculumFit?.recommendations || [];
  for (const match of curriculumFit) {
    const name = String(
      match?.destinationLabel || match?.destination || "",
    ).trim();
    if (!name) continue;
    if (
      addRecommendation({
        name,
        tripId: match.destinationId || null,
        category: match.subject || match.category || "Curriculum match",
        summary:
          match.fitRationale ||
          (match.reasons || [])
            .map(
              (reason) =>
                reason?.rationale || reason?.learningOutcome || reason?.subject,
            )
            .filter(Boolean)
            .slice(0, 2)
            .join(" ") ||
          "A curriculum-aligned destination match for your school.",
        learnings: match.learningOutcome
          ? [match.learningOutcome]
          : (match.reasons || [])
              .map((reason) => reason?.learningOutcome)
              .filter(Boolean)
              .slice(0, 4),
        driveLink: match.brochurePdfUrl || "",
      })
    )
      break;
  }

  // The public report's remaining cards come from the persisted Travel
  // Knowledge/RAG result. Supplying it here keeps this authenticated portal
  // flow visually and functionally equivalent to that picker.
  for (const trip of engineOutput?.ragResult?.recommendations
    ?.recommendedTrips || []) {
    if (
      addRecommendation({
        name: String(trip?.name || trip?.tripName || "").trim(),
        tripId: trip?.tripId || null,
        category: trip?.category || "Other",
        summary: trip?.summary || "",
        learnings: Array.isArray(trip?.learnings) ? trip.learnings : [],
        driveLink:
          trip?.driveLink || trip?.brochurePdfUrl || trip?.driveViewLink || "",
      })
    )
      break;
  }

  for (const scored of engineOutput?.scores?.survivors || []) {
    const trip = scored?.trip;
    if (!trip) continue;
    const recommendation = recommendationFromTrip(trip);
    if (addRecommendation(recommendation)) break;
  }
  if (recommendations.length > 0) return recommendations;

  // A curriculum mapping can still give the teacher useful options when the
  // catalogue filters produce no survivors. Keep this fallback shape aligned
  // with the native trip-picker cards.
  for (const match of engineOutput?.curriculumFit || []) {
    const name = String(
      match.destinationLabel || match.destination || "",
    ).trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    recommendations.push({
      name,
      tripId: match.destinationId || null,
      category: match.subject || "Curriculum match",
      summary:
        match.fitRationale ||
        "A curriculum-aligned destination match for your school.",
      learnings: match.learningOutcome ? [match.learningOutcome] : [],
      driveLink: match.brochurePdfUrl || "",
    });
    if (recommendations.length >= 10) break;
  }
  return recommendations;
}

function recommendationPayloadFromDiagnostic(diagnostic, ragResult = null) {
  const engineScores = parseJson(diagnostic.engineScoresJson, {});
  const curriculumFit = parseJson(diagnostic.curriculumFitJson, []);
  return recommendationsFromEngine({
    scores: engineScores,
    curriculumFit: Array.isArray(curriculumFit) ? curriculumFit : [],
    ragResult,
  });
}

const TEACHER_REVIEW_RATINGS = new Set(["excellent", "good", "fair", "poor"]);
const TEACHER_REVIEW_TEXT_FIELDS = [
  "institution",
  "tourDestination",
  "coordinator",
  "grade",
  "signature",
];
const TEACHER_REVIEW_RATING_FIELDS = [
  "travelRating",
  "foodRating",
  "activitiesRating",
  "careSupportRating",
  "overallRating",
];

function validateTeacherReview(body = {}) {
  const errors = {};
  const clean = {};

  TEACHER_REVIEW_TEXT_FIELDS.forEach((field) => {
    const value =
      typeof body[field] === "string" ? sanitizeText(body[field]).trim() : "";
    if (!value) errors[field] = "This field is required";
    else clean[field] = value.slice(0, field === "signature" ? 160 : 191);
  });

  const reportDate =
    typeof body.reportDate === "string" ? body.reportDate.trim() : "";
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(reportDate) ||
    Number.isNaN(new Date(`${reportDate}T00:00:00.000Z`).getTime())
  ) {
    errors.reportDate = "Enter a valid report date";
  } else {
    clean.reportDate = new Date(`${reportDate}T00:00:00.000Z`);
  }

  TEACHER_REVIEW_RATING_FIELDS.forEach((field) => {
    const value =
      typeof body[field] === "string" ? body[field].trim().toLowerCase() : "";
    if (!TEACHER_REVIEW_RATINGS.has(value)) errors[field] = "Choose a rating";
    else clean[field] = value;
  });

  const feedback =
    typeof body.feedback === "string" ? sanitizeText(body.feedback).trim() : "";
  clean.feedback = feedback ? feedback.slice(0, 5000) : null;

  ["studentCount", "staffCount", "totalPassengers"].forEach((field) => {
    const value = Number(body[field]);
    if (!Number.isInteger(value) || value < 0 || value > 100000)
      errors[field] = "Enter a valid non-negative number";
    else clean[field] = value;
  });

  return { ok: Object.keys(errors).length === 0, errors, clean };
}

function teacherReviewSelect() {
  return {
    id: true,
    tenantId: true,
    tripId: true,
    teacherContactId: true,
    reportDate: true,
    institution: true,
    tourDestination: true,
    coordinator: true,
    grade: true,
    travelRating: true,
    foodRating: true,
    activitiesRating: true,
    careSupportRating: true,
    overallRating: true,
    feedback: true,
    studentCount: true,
    staffCount: true,
    totalPassengers: true,
    signature: true,
    submittedAt: true,
    updatedAt: true,
  };
}

function whereAndReviewData(where, clean) {
  return { ...where, ...clean };
}

// Staff-only lookup used by the trip admin surface when assigning a TMC trip
// to a teacher. Teachers are Contacts, not CRM staff Users, so this is kept
// separate from the portal-token endpoints below.
router.get(
  "/staff/teachers",
  verifyToken,
  requireTravelTenant,
  requireAnyPermission([
    { module: "teacher_onboarding", action: "read" },
    { module: "trips", action: "update" },
  ]),
  async (req, res) => {
    try {
      const teachers = await prisma.contact.findMany({
        where: {
          tenantId: req.travelTenant.id,
          subBrand: "tmc",
          portalRole: "TEACHER",
          deletedAt: null,
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          company: true,
          createdAt: true,
          _count: {
            select: {
              tmcTripTeacherAssignments: {
                where: { tenantId: req.travelTenant.id },
              },
            },
          },
        },
      });
      res.json({
        teachers: teachers.map(({ _count, ...teacher }) => ({
          ...teacher,
          assignedTripCount: Number(_count?.tmcTripTeacherAssignments || 0),
        })),
      });
    } catch (err) {
      console.error("[tmc-portal][staff/teachers]", err);
      res.status(500).json({ error: "Failed to load TMC teachers" });
    }
  },
);

// Admin-managed catalogue visibility for one TMC teacher. An absent row means
// the teacher retains the default access to every PDF in the TMC library.
router.get(
  "/staff/teachers/:teacherId/catalogues",
  verifyToken,
  requireTravelTenant,
  requireAnyPermission([{ module: "teacher_onboarding", action: "read" }]),
  async (req, res) => {
    try {
      const rawTeacherId = String(req.params.teacherId || "");
      const teacherId = Number(rawTeacherId);
      if (!/^\d+$/.test(rawTeacherId) || !Number.isSafeInteger(teacherId) || teacherId < 1) {
        return res.status(400).json({
          error: "teacherId must be a positive integer",
          code: "INVALID_TEACHER_ID",
        });
      }

      const tenantId = req.travelTenant.id;
      const teacher = await prisma.contact.findFirst({
        where: {
          id: teacherId,
          tenantId,
          subBrand: "tmc",
          portalRole: "TEACHER",
          deletedAt: null,
        },
        select: { id: true, name: true, email: true },
      });
      if (!teacher) {
        return res.status(404).json({
          error: "TMC teacher not found",
          code: "TEACHER_NOT_FOUND",
        });
      }

      const [library, visibility] = await Promise.all([
        loadTmcCatalogueFiles(tenantId),
        getTeacherCatalogueVisibility(tenantId, teacherId),
      ]);
      const visibleFileIds = visibility
        ? parseVisibleCatalogueFileIds(visibility.visibleFileIdsJson)
          .filter((fileId) => library.catalogues.some((file) => String(file.driveFileId) === fileId))
        : [];
      return res.json({
        teacher,
        connected: library.connected,
        showAll: !visibility,
        visibleFileIds,
        catalogues: library.catalogues,
      });
    } catch (err) {
      if (err.code === "DRIVE_NOT_CONNECTED" || err.code === "OAUTH_NOT_CONFIGURED") {
        return res.status(503).json({
          error: "The TMC brochure library is temporarily unavailable",
          code: "DRIVE_NOT_CONNECTED",
        });
      }
      console.error("[tmc-portal][staff/teacher-catalogues] load error:", err);
      return res.status(500).json({
        error: "Failed to load teacher catalogue visibility",
        code: "TMC_TEACHER_CATALOGUE_VISIBILITY_LOAD_FAILED",
      });
    }
  },
);

router.put(
  "/staff/teachers/:teacherId/catalogues",
  verifyToken,
  requireTravelTenant,
  requireAnyPermission([{ module: "teacher_onboarding", action: "update" }]),
  async (req, res) => {
    try {
      const rawTeacherId = String(req.params.teacherId || "");
      const teacherId = Number(rawTeacherId);
      if (!/^\d+$/.test(rawTeacherId) || !Number.isSafeInteger(teacherId) || teacherId < 1) {
        return res.status(400).json({
          error: "teacherId must be a positive integer",
          code: "INVALID_TEACHER_ID",
        });
      }
      if (typeof req.body?.showAll !== "boolean") {
        return res.status(400).json({
          error: "Choose whether to show all catalogues",
          code: "INVALID_CATALOGUE_VISIBILITY",
        });
      }

      const tenantId = req.travelTenant.id;
      const teacher = await prisma.contact.findFirst({
        where: {
          id: teacherId,
          tenantId,
          subBrand: "tmc",
          portalRole: "TEACHER",
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!teacher) {
        return res.status(404).json({
          error: "TMC teacher not found",
          code: "TEACHER_NOT_FOUND",
        });
      }

      if (req.body.showAll) {
        await prisma.tmcTeacherCatalogueVisibility.deleteMany({
          where: { tenantId, teacherContactId: teacherId },
        });
        return res.json({ showAll: true, visibleFileIds: [] });
      }

      const rawFileIds = req.body.visibleFileIds;
      if (!Array.isArray(rawFileIds) || rawFileIds.length > 500) {
        return res.status(400).json({
          error: "Choose up to 500 catalogue PDFs",
          code: "INVALID_CATALOGUE_IDS",
        });
      }
      const visibleFileIds = parseVisibleCatalogueFileIds(rawFileIds);
      const hasInvalidIds = visibleFileIds.length !== new Set(rawFileIds.map(String)).size
        || rawFileIds.some((fileId) =>
          !((typeof fileId === "string" || typeof fileId === "number")
            && String(fileId).trim().length > 0
            && String(fileId).trim().length <= 255));
      if (hasInvalidIds) {
        return res.status(400).json({
          error: "Catalogue selection contains invalid file ids",
          code: "INVALID_CATALOGUE_IDS",
        });
      }

      const library = await loadTmcCatalogueFiles(tenantId);
      const availableIds = new Set(library.catalogues.map((file) => String(file.driveFileId)));
      if (visibleFileIds.some((fileId) => !availableIds.has(fileId))) {
        return res.status(400).json({
          error: "Some selected catalogues are no longer available",
          code: "CATALOGUE_NOT_AVAILABLE",
        });
      }

      await prisma.tmcTeacherCatalogueVisibility.upsert({
        where: { tenantId_teacherContactId: { tenantId, teacherContactId: teacherId } },
        create: {
          tenantId,
          teacherContactId: teacherId,
          visibleFileIdsJson: sanitizeJsonForStringColumn(visibleFileIds),
        },
        update: {
          visibleFileIdsJson: sanitizeJsonForStringColumn(visibleFileIds),
        },
      });
      return res.json({ showAll: false, visibleFileIds });
    } catch (err) {
      if (err.code === "DRIVE_NOT_CONNECTED" || err.code === "OAUTH_NOT_CONFIGURED") {
        return res.status(503).json({
          error: "The TMC brochure library is temporarily unavailable",
          code: "DRIVE_NOT_CONNECTED",
        });
      }
      console.error("[tmc-portal][staff/teacher-catalogues] save error:", err);
      return res.status(500).json({
        error: "Failed to save teacher catalogue visibility",
        code: "TMC_TEACHER_CATALOGUE_VISIBILITY_SAVE_FAILED",
      });
    }
  },
);

// Staff-only parent registration link generation. Parent links are issued by
// the travel administrator after a teacher has been assigned to the trip;
// teachers can still review their trip data, but cannot mint/share links.
// The URL is deliberately derived from the same deterministic token helper
// used by the Roles page and the public landing-page decorator.
router.post(
  "/staff/trips/:tripId/parent-link",
  verifyToken,
  verifyRole(["ADMIN"]),
  requireTravelTenant,
  async (req, res) => {
    try {
      const tripId = Number(req.params.tripId);
      if (!Number.isInteger(tripId) || tripId <= 0) {
        return res.status(400).json({
          error: "tripId must be a positive integer",
          code: "INVALID_TRIP_ID",
        });
      }

      const trip = await prisma.tmcTrip.findFirst({
        where: { id: tripId, tenantId: req.travelTenant.id },
        select: {
          id: true,
          tripCode: true,
          destination: true,
          teacherContactId: true,
          teacherAssignments: {
            orderBy: { id: "asc" },
            select: { teacherContactId: true },
          },
        },
      });
      if (!trip) {
        return res
          .status(404)
          .json({ error: "Trip not found", code: "TRIP_NOT_FOUND" });
      }
      const teacherContactId =
        trip.teacherContactId || trip.teacherAssignments?.[0]?.teacherContactId;
      if (!teacherContactId) {
        return res.status(409).json({
          error:
            "Assign a teacher before generating a parent registration link",
          code: "TEACHER_REQUIRED",
        });
      }

      const baseUrl = getFrontendUrlFromRequest(req);
      return res.json({
        link: buildTmcParentRegistrationUrl({
          baseUrl,
          tenantId: req.travelTenant.id,
          teacherContactId,
          tripId: trip.id,
        }),
        linkType: "trip-specific",
        trip: {
          id: trip.id,
          tripCode: trip.tripCode,
          destination: trip.destination,
        },
      });
    } catch (err) {
      console.error("[tmc-portal][staff/parent-link]", err);
      return res
        .status(500)
        .json({ error: "Failed to generate parent registration link" });
    }
  },
);

// Staff-only teacher workspace data. This powers the admin onboarding
// drill-down without exposing portal tokens or requiring a teacher portal
// session. The response includes the teacher's assigned trips, the canonical
// parent-registration link for each trip, the canonical participant list,
// and completed parent portal accounts.
router.get(
  "/staff/teachers/:teacherId/overview",
  verifyToken,
  requireTravelTenant,
  requireAnyPermission([{ module: "teacher_onboarding", action: "read" }]),
  async (req, res) => {
    try {
      const teacherId = Number(req.params.teacherId);
      if (!Number.isInteger(teacherId) || teacherId <= 0) {
        return res.status(400).json({
          error: "teacherId must be a positive integer",
          code: "INVALID_TEACHER_ID",
        });
      }

      const teacher = await prisma.contact.findFirst({
        where: {
          id: teacherId,
          tenantId: req.travelTenant.id,
          subBrand: "tmc",
          portalRole: "TEACHER",
          deletedAt: null,
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          company: true,
          createdAt: true,
        },
      });
      if (!teacher) {
        return res
          .status(404)
          .json({ error: "TMC teacher not found", code: "TEACHER_NOT_FOUND" });
      }

      const trips = await prisma.tmcTrip.findMany({
        where: {
          tenantId: req.travelTenant.id,
          OR: [
            { teacherContactId: teacher.id },
            {
              teacherAssignments: {
                some: {
                  tenantId: req.travelTenant.id,
                  teacherContactId: teacher.id,
                },
              },
            },
          ],
          status: { not: "cancelled" },
        },
        orderBy: [{ departDate: "asc" }, { id: "asc" }],
        select: {
          id: true,
          tripCode: true,
          destination: true,
          tripType: true,
          departDate: true,
          returnDate: true,
          status: true,
          landingPage: { select: { id: true, title: true, status: true } },
        },
      });

      const tripIds = trips.map((trip) => trip.id);
      if (tripIds.length === 0) {
        return res.json({ teacher, trips: [] });
      }

      // A parent portal registration is recorded in TmcParentTrip after the
      // parent completes sign-up through the trip-specific portal link. Keep
      // this count independent from TripParticipant rows: one parent can
      // register multiple students, and a participant can exist before the
      // parent creates portal credentials.
      const [participants, parentLinks] = await Promise.all([
        prisma.tripParticipant.findMany({
          // The parent TmcTrip query is tenant-scoped above; TripParticipant
          // carries tripId but has no tenantId column of its own.
          // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic
          where: { tripId: { in: tripIds } },
          orderBy: { id: "asc" },
          select: {
            id: true,
            tripId: true,
            fullName: true,
            applicationStatus: true,
            parentName: true,
            parentEmail: true,
            parentPhone: true,
            consentCapturedAt: true,
            createdAt: true,
            pendingRegistration: {
              select: {
                studentName: true,
                studentDob: true,
                studentSchool: true,
                studentClass: true,
                studentGender: true,
                parentName: true,
                parentEmail: true,
                parentPhone: true,
                parentRelation: true,
              },
            },
          },
        }),
        prisma.tmcParentTrip.findMany({
          where: {
            tenantId: req.travelTenant.id,
            tripId: { in: tripIds },
          },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            tripId: true,
            createdAt: true,
            parent: {
              select: { id: true, name: true, email: true, phone: true },
            },
          },
        }),
      ]);

      const participantsByTrip = new Map();
      participants.forEach((participant) => {
        const current = participantsByTrip.get(participant.tripId) || [];
        const registration = participant.pendingRegistration || {};
        const normalizedParticipant = {
          ...participant,
          fullName: participant.fullName || registration.studentName || null,
          parentName: participant.parentName || registration.parentName || null,
          parentEmail:
            participant.parentEmail || registration.parentEmail || null,
          parentPhone:
            participant.parentPhone || registration.parentPhone || null,
          studentDob: registration.studentDob || null,
          studentSchool: registration.studentSchool || null,
          studentClass: registration.studentClass || null,
          studentGender: registration.studentGender || null,
          parentRelation: registration.parentRelation || null,
        };
        current.push(normalizedParticipant);
        participantsByTrip.set(participant.tripId, current);
      });
      const parentLinksByTrip = new Map();
      parentLinks.forEach((link) => {
        const current = parentLinksByTrip.get(link.tripId) || [];
        current.push(link);
        parentLinksByTrip.set(link.tripId, current);
      });

      const baseUrl = getFrontendUrlFromRequest(req);
      const tripDetails = trips.map((trip) => {
        const tripParticipants = participantsByTrip.get(trip.id) || [];
        const tripParentRegistrations = (
          parentLinksByTrip.get(trip.id) || []
        ).map((link) => ({
          id: link.id,
          name: link.parent?.name || "Unnamed parent",
          email: link.parent?.email || null,
          phone: link.parent?.phone || null,
          createdAt: link.createdAt,
        }));
        return {
          ...trip,
          parentPortalLink: buildTmcParentRegistrationUrl({
            baseUrl,
            tenantId: req.travelTenant.id,
            teacherContactId: teacher.id,
            tripId: trip.id,
          }),
          participants: tripParticipants,
          parentRegistrations: tripParentRegistrations,
          participantCount: tripParticipants.length,
          parentCount: tripParentRegistrations.length,
        };
      });

      return res.json({ teacher, trips: tripDetails });
    } catch (err) {
      console.error("[tmc-portal][staff/teacher-overview]", err);
      return res
        .status(500)
        .json({ error: "Failed to load teacher trip details" });
    }
  },
);

async function loadTeacherTrip(req, res) {
  const tripId = Number(req.params.tripId);
  if (!Number.isInteger(tripId) || tripId <= 0) {
    res.status(400).json({
      error: "tripId must be a positive integer",
      code: "INVALID_TRIP_ID",
    });
    return null;
  }
  const trip = await prisma.tmcTrip.findFirst({
    where: {
      id: tripId,
      tenantId: Number(req.portal.tenantId),
      OR: [
        { teacherContactId: Number(req.tmcContact.id) },
        {
          teacherAssignments: {
            some: {
              tenantId: Number(req.portal.tenantId),
              teacherContactId: Number(req.tmcContact.id),
            },
          },
        },
      ],
    },
    select: {
      id: true,
      tripCode: true,
      destination: true,
      tripType: true,
      departDate: true,
      returnDate: true,
      status: true,
      teacherContactId: true,
      _count: {
        select: {
          participants: true,
          // Converted/rejected registration drafts are historical records.
          // Their students are either already in TripParticipant or were not
          // accepted, so they must not inflate the teacher-facing count.
          pendingRegistrations: {
            where: {
              status: { not: "REJECTED" },
              convertedToParticipantId: null,
            },
          },
        },
      },
    },
  });
  if (!trip) {
    res.status(404).json({
      error: "Trip not found for this teacher",
      code: "TRIP_NOT_ASSIGNED",
    });
    return null;
  }
  return trip;
}

// GET /api/portal/tmc/registration-context?token=...
// Public entry point for the TMC registration links. It stores only the
// signed token in an HttpOnly cookie, then the shared registration form can
// submit normally without adding TMC-specific fields.
router.get("/registration-context", async (req, res) => {
  let context =
    verifyTmcRegistrationToken(req.query?.token) ||
    getTmcRegistrationContext(req);
  if (
    !context &&
    req.query?.registrationType === "TEACHER" &&
    !req.query?.token
  ) {
    // The teacher URL is permanent and shared by all TMC teachers. The short
    // lived signed cookie only carries the route context while the user fills
    // out the shared registration form; it is not an expiring URL/invitation.
    const token = jwt.sign(
      {
        type: "TMC_REGISTRATION",
        registrationType: "TEACHER",
        subBrand: "tmc",
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );
    context = verifyTmcRegistrationToken(token);
    setTmcRegistrationContext(res, token, 60 * 60 * 1000);
    return res.json({
      ok: true,
      registrationType: "TEACHER",
      next: "/tmc/teacher-portal",
    });
  }
  if (!context)
    return res.status(400).json({
      error: "Invalid or expired TMC registration link",
      code: "INVALID_REGISTRATION_LINK",
    });
  const tenant = context.tenantId
    ? await prisma.tenant.findUnique({
        where: { id: context.tenantId },
        select: { id: true, vertical: true, slug: true },
      })
    : null;
  if (context.tenantId && (!tenant || tenant.vertical !== "travel")) {
    return res.status(400).json({
      error: "This registration link is not available",
      code: "INVALID_REGISTRATION_TENANT",
    });
  }
  if (context.registrationType === "PARENT") {
    const teacher = await prisma.contact.findFirst({
      where: {
        id: context.teacherContactId,
        tenantId: context.tenantId,
        subBrand: "tmc",
        portalRole: "TEACHER",
        deletedAt: null,
      },
      select: { id: true },
    });
    const trip = await prisma.tmcTrip.findFirst({
      where: {
        id: context.tripId,
        tenantId: context.tenantId,
        OR: [
          { teacherContactId: context.teacherContactId },
          {
            teacherAssignments: {
              some: {
                tenantId: context.tenantId,
                teacherContactId: context.teacherContactId,
              },
            },
          },
        ],
      },
      select: { id: true },
    });
    if (!teacher || !trip)
      return res.status(400).json({
        error: "This parent registration link is no longer valid",
        code: "REGISTRATION_LINK_REVOKED",
      });
  }
  if (req.query?.token) setTmcRegistrationContext(res, String(req.query.token));
  let prefill = null;
  const draftToken = String(req.query?.draftToken || "").trim();
  if (draftToken && context.registrationType === "PARENT") {
    const draft = await prisma.pendingTripRegistration.findUnique({
      where: { draftToken },
      select: {
        tenantId: true,
        tripId: true,
        parentName: true,
        parentEmail: true,
      },
    });
    if (
      !draft ||
      Number(draft.tenantId) !== Number(context.tenantId) ||
      Number(draft.tripId) !== Number(context.tripId)
    ) {
      return res.status(400).json({
        error: "This registration draft is not valid for this parent link",
        code: "INVALID_REGISTRATION_DRAFT",
      });
    }
    prefill = {
      name: draft.parentName || "",
      email: draft.parentEmail || "",
    };
  }
  res.json({
    ok: true,
    registrationType: context.registrationType,
    tenantSlug: tenant?.slug || null,
    ...(prefill ? { prefill } : {}),
    next:
      context.registrationType === "TEACHER"
        ? "/tmc/teacher-portal"
        : "/tmc/parent-portal",
  });
});

router.get(
  "/teacher/me",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    res.json({
      contact: req.tmcContact,
      tenant: req.tmcTenant,
      portalRole: "TEACHER",
      subBrand: "tmc",
    });
  },
);

// Public TMC catalogue form. Responses keep respondent details on the response
// row so an unauthenticated visitor neither needs a Contact account nor can
// overwrite an existing teacher's portal selection.
router.get("/public/catalogues/:tenantSlug", async (req, res) => {
  try {
    const tenant = await resolvePublicTmcTenant(req.params.tenantSlug);
    if (!tenant)
      return res
        .status(404)
        .json({ error: "Travel tenant not found", code: "TENANT_NOT_FOUND" });
    const library = await loadTmcCatalogueFiles(tenant.id);
    res.setHeader("Cache-Control", "public, max-age=30");
    return res.json({
      tenant: { slug: tenant.slug, name: tenant.name },
      connected: library.connected,
      catalogues: library.catalogues,
    });
  } catch (err) {
    if (
      err.code === "DRIVE_NOT_CONNECTED" ||
      err.code === "OAUTH_NOT_CONFIGURED"
    ) {
      return res
        .status(503)
        .json({
          error: "The TMC brochure library is temporarily unavailable",
          code: "DRIVE_NOT_CONNECTED",
        });
    }
    console.error("[tmc-portal][public/catalogues]", err);
    return res
      .status(500)
      .json({
        error: "Failed to load TMC catalogues",
        code: "TMC_CATALOGUES_LOAD_FAILED",
      });
  }
});

router.post("/public/catalogues/:tenantSlug/response", async (req, res) => {
  try {
    const tenant = await resolvePublicTmcTenant(req.params.tenantSlug);
    if (!tenant)
      return res
        .status(404)
        .json({ error: "Travel tenant not found", code: "TENANT_NOT_FOUND" });

    const body = req.body || {};
    const name =
      typeof body.name === "string" ? sanitizeText(body.name).trim() : "";
    const email =
      typeof body.email === "string"
        ? sanitizeText(body.email).trim().toLowerCase()
        : "";
    if (body.phone != null && typeof body.phone !== "string") {
      return res.status(400).json({
        error: "Enter a valid phone number",
        code: "INVALID_RESPONDENT_PHONE",
      });
    }
    const phone =
      typeof body.phone === "string" ? sanitizeText(body.phone).trim() : "";
    if (!name || name.length > 120) {
      return res
        .status(400)
        .json({
          error: "Enter your name (up to 120 characters)",
          code: "INVALID_RESPONDENT_NAME",
        });
    }
    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return res
        .status(400)
        .json({
          error: "Enter a valid email address",
          code: "INVALID_RESPONDENT_EMAIL",
        });
    }
    if (phone.length > 40) {
      return res
        .status(400)
        .json({
          error: "Phone number must be 40 characters or fewer",
          code: "INVALID_RESPONDENT_PHONE",
        });
    }
    if (phone && !/^\+?[0-9][0-9\s().-]*$/.test(phone)) {
      return res.status(400).json({
        error:
          "Enter a valid phone number using digits and an optional leading +, spaces, hyphens, parentheses, or periods.",
        code: "INVALID_RESPONDENT_PHONE",
      });
    }
    const phoneDigits = phone.replace(/\D/g, "");
    if (phone && (phoneDigits.length < 7 || phoneDigits.length > 15)) {
      return res.status(400).json({
        error: "Phone number must contain 7 to 15 digits",
        code: "INVALID_RESPONDENT_PHONE",
      });
    }

    const rawIds = body.selectedFileIds;
    if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 500) {
      return res
        .status(400)
        .json({
          error: "Select between 1 and 500 catalogues before submitting",
          code: "INVALID_CATALOGUE_SELECTION",
        });
    }
    const selectedIds = rawIds
      .filter((value) => typeof value === "string" || typeof value === "number")
      .map((value) => String(value).trim())
      .filter((value) => value.length > 0 && value.length <= 255);
    if (
      selectedIds.length !== rawIds.length ||
      new Set(selectedIds).size !== selectedIds.length
    ) {
      return res
        .status(400)
        .json({
          error: "Catalogue selection contains invalid file ids",
          code: "INVALID_CATALOGUE_SELECTION",
        });
    }

    const library = await loadTmcCatalogueFiles(tenant.id);
    const filesById = new Map(
      library.catalogues.map((file) => [String(file.driveFileId), file]),
    );
    const selectedCatalogues = selectedIds
      .map((id) => filesById.get(id))
      .filter(Boolean);
    if (selectedCatalogues.length !== selectedIds.length) {
      return res
        .status(400)
        .json({
          error: "Some selected catalogues are no longer available",
          code: "CATALOGUE_NOT_AVAILABLE",
        });
    }

    // Catalogue respondents should also appear in the Travel Leads page.
    // Email is required by this form, so reuse the tenant's live Contact by
    // email; the persisted idempotency key closes the race when two first
    // submissions for the same address arrive at once.
    const leadSource = "brochure_request";
    const idempotencyKey = `tmc-catalogue:${crypto
      .createHash("sha256")
      .update(email)
      .digest("hex")}`;
    let leadContact = await prisma.contact.findFirst({
      where: { tenantId: tenant.id, email, deletedAt: null },
      select: { id: true, phone: true },
    });
    if (leadContact) {
      if (!leadContact.phone && phone) {
        leadContact = await prisma.contact.update({
          where: { id: leadContact.id },
          data: { phone, lastTouchSource: "tmc_catalogue_public" },
        });
      }
    } else {
      leadContact = await prisma.contact.upsert({
        where: {
          tenant_source_idempkey: {
            tenantId: tenant.id,
            source: leadSource,
            idempotencyKey,
          },
        },
        create: {
          tenantId: tenant.id,
          name,
          email,
          phone: phone || null,
          status: "Lead",
          source: leadSource,
          subBrand: "tmc",
          idempotencyKey,
        },
        update: {
          name,
          email,
          ...(phone ? { phone } : {}),
          deletedAt: null,
          lastTouchSource: "tmc_catalogue_public",
        },
      });
    }

    const submittedAt = new Date();
    const saved = await prisma.tmcTeacherCatalogueResponse.create({
      data: {
        tenantId: tenant.id,
        teacherContactId: null,
        respondentName: name,
        respondentEmail: email,
        respondentPhone: phone || null,
        selectedFilesJson: sanitizeJsonForStringColumn(selectedCatalogues),
        submittedAt,
      },
      select: { selectedFilesJson: true, submittedAt: true },
    });

    // Keep delivery best-effort: the saved public response is the source of
    // truth, and a notification outage must not make it look unsaved.
    try {
      const admins = await prisma.user.findMany({
        where: { tenantId: tenant.id, role: "ADMIN" },
        select: { id: true },
      });
      if (admins.length) {
        const names = selectedCatalogues.map(
          (file) => file.fileName || file.name || "Unnamed catalogue",
        );
        await notifyMany({
          userIds: admins.map((admin) => admin.id),
          tenantId: tenant.id,
          title: "TMC catalogue selection received",
          message: `${name} submitted ${selectedCatalogues.length} catalogue${selectedCatalogues.length === 1 ? "" : "s"} through the public form. Email: ${email}. Selected catalogues: ${names.join(", ")}`,
          type: "info",
          category: "tmc_catalogue",
          priority: "high",
          link: "/travel/diagnostics?tab=catalogues",
          channels: ["db", "socket"],
          io: req.io || null,
        });
      }
    } catch (notifyErr) {
      console.warn(
        "[tmc-portal][public/catalogues/response] admin notification failed:",
        notifyErr.message,
      );
    }

    return res.status(201).json({
      ok: true,
      response: {
        respondent: { name, email, phone: phone || null },
        selectedCatalogues: parseSelectedCatalogueFiles(
          saved.selectedFilesJson,
        ),
        submittedAt: saved.submittedAt,
      },
    });
  } catch (err) {
    if (isCatalogueResponseSchemaUnavailable(err)) {
      return res.status(503).json({
        error:
          "Catalogue response storage is not ready. Sync the database schema and restart the backend.",
        code: "TMC_CATALOGUE_RESPONSE_STORAGE_NOT_READY",
      });
    }
    console.error("[tmc-portal][public/catalogues/response]", err);
    return res
      .status(500)
      .json({
        error: "Failed to submit catalogue selection",
        code: "TMC_CATALOGUES_SUBMIT_FAILED",
      });
  }
});

router.get(
  "/public/catalogues/:tenantSlug/:fileId/thumbnail",
  async (req, res) => {
    try {
      const tenant = await resolvePublicTmcTenant(req.params.tenantSlug);
      if (!tenant)
        return res
          .status(404)
          .json({ error: "Travel tenant not found", code: "TENANT_NOT_FOUND" });
      const fileId = String(req.params.fileId || "").trim();
      if (!fileId || fileId.length > 255)
        return res
          .status(400)
          .json({ error: "Invalid file id", code: "INVALID_FILE_ID" });
      const allowed = await getAllowedTmcDriveFile(tenant.id, fileId);
      if (!allowed?.file?.thumbnailLink)
        return res
          .status(404)
          .json({
            error: "Thumbnail not available",
            code: "THUMBNAIL_NOT_AVAILABLE",
          });
      const authClient = allowed.drive.context?._options?.auth;
      const token = await authClient?.getAccessToken();
      const thumbnail = await fetch(allowed.file.thumbnailLink, {
        headers: token?.token ? { Authorization: `Bearer ${token.token}` } : {},
      });
      if (!thumbnail.ok)
        return res
          .status(404)
          .json({
            error: "Thumbnail not available",
            code: "THUMBNAIL_NOT_AVAILABLE",
          });
      res.setHeader("Cache-Control", "public, max-age=1800");
      res.setHeader(
        "Content-Type",
        thumbnail.headers.get("content-type") || "image/jpeg",
      );
      return res.send(Buffer.from(await thumbnail.arrayBuffer()));
    } catch (err) {
      console.error("[tmc-portal][public/catalogues/thumbnail]", err);
      return res
        .status(404)
        .json({
          error: "Thumbnail not available",
          code: "THUMBNAIL_NOT_AVAILABLE",
        });
    }
  },
);

router.get("/public/catalogues/:tenantSlug/:fileId/file", async (req, res) => {
  try {
    const tenant = await resolvePublicTmcTenant(req.params.tenantSlug);
    if (!tenant)
      return res
        .status(404)
        .json({ error: "Travel tenant not found", code: "TENANT_NOT_FOUND" });
    const fileId = String(req.params.fileId || "").trim();
    if (!fileId || fileId.length > 255)
      return res
        .status(400)
        .json({ error: "Invalid file id", code: "INVALID_FILE_ID" });
    const allowed = await getAllowedTmcDriveFile(tenant.id, fileId);
    if (!allowed)
      return res
        .status(404)
        .json({ error: "Catalogue PDF not found", code: "NOT_FOUND" });
    const pdf = await allowed.drive.files.get(
      { fileId, alt: "media" },
      { responseType: "arraybuffer" },
    );
    const originalName = String(
      allowed.file.name || "tmc-catalogue.pdf",
    ).replace(/[\r\n"]+/g, "_");
    const safeName = originalName.replace(/[^\x20-\x7E]/g, "_");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(originalName)}`,
    );
    res.setHeader("Cache-Control", "public, max-age=60");
    return res.send(Buffer.from(pdf.data));
  } catch (err) {
    console.error("[tmc-portal][public/catalogues/file]", err);
    return res
      .status(404)
      .json({ error: "Catalogue PDF not found", code: "NOT_FOUND" });
  }
});

// Teacher catalogue browsing uses the same TMC Drive folder and indexed-file
// metadata as the admin library. Only brochure metadata is returned here;
// portal-authenticated file and thumbnail routes below proxy the Drive bytes.
router.get(
  "/teacher/catalogues",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const tenantId = Number(req.portal.tenantId);
      let responseStorageAvailable = true;
      const savedResponsePromise = Promise.resolve()
        .then(() =>
          prisma.tmcTeacherCatalogueResponse.findUnique({
            where: {
              tenantId_teacherContactId: {
                tenantId,
                teacherContactId: Number(req.tmcContact.id),
              },
            },
            select: { selectedFilesJson: true, submittedAt: true },
          }),
        )
        .catch((err) => {
          if (!isCatalogueResponseSchemaUnavailable(err)) throw err;
          responseStorageAvailable = false;
          console.error(
            "[tmc-portal][teacher/catalogues] response storage schema is unavailable:",
            err.message,
          );
          return null;
        });
      const [library, savedResponse, visibility] = await Promise.all([
        loadTmcCatalogueFiles(tenantId),
        savedResponsePromise,
        getTeacherCatalogueVisibility(tenantId, Number(req.tmcContact.id)),
      ]);
      const catalogues = filterTeacherCatalogueFiles(
        library.catalogues,
        visibility,
      );
      const visibleIds = new Set(catalogues.map((file) => String(file.driveFileId)));
      res.json({
        connected: library.connected,
        catalogues,
        responseStorageAvailable,
        response: savedResponse
          ? {
              selectedCatalogues: parseSelectedCatalogueFiles(savedResponse.selectedFilesJson)
                .filter((file) => visibleIds.has(String(file.driveFileId))),
              submittedAt: savedResponse.submittedAt,
            }
          : null,
      });
    } catch (err) {
      if (
        err.code === "DRIVE_NOT_CONNECTED" ||
        err.code === "OAUTH_NOT_CONFIGURED"
      ) {
        return res
          .status(503)
          .json({
            error: "The TMC brochure library is temporarily unavailable",
            code: "DRIVE_NOT_CONNECTED",
          });
      }
      console.error("[tmc-portal][teacher/catalogues]", err);
      return res
        .status(500)
        .json({
          error: "Failed to load TMC catalogues",
          code: "TMC_CATALOGUES_LOAD_FAILED",
        });
    }
  },
);

router.post(
  "/teacher/catalogues/response",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const rawIds = req.body?.selectedFileIds;
      if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 500) {
        return res.status(400).json({
          error: "Select between 1 and 500 catalogues before submitting",
          code: "INVALID_CATALOGUE_SELECTION",
        });
      }
      const selectedIds = [
        ...new Set(
          rawIds
            .filter(
              (value) => typeof value === "string" || typeof value === "number",
            )
            .map((value) => String(value).trim())
            .filter((value) => value.length > 0 && value.length <= 255),
        ),
      ];
      if (selectedIds.length !== rawIds.length) {
        return res
          .status(400)
          .json({
            error: "Catalogue selection contains invalid file ids",
            code: "INVALID_CATALOGUE_SELECTION",
          });
      }

      const tenantId = Number(req.portal.tenantId);
      const [library, visibility] = await Promise.all([
        loadTmcCatalogueFiles(tenantId),
        getTeacherCatalogueVisibility(tenantId, Number(req.tmcContact.id)),
      ]);
      const catalogues = filterTeacherCatalogueFiles(
        library.catalogues,
        visibility,
      );
      const filesById = new Map(
        catalogues.map((file) => [String(file.driveFileId), file]),
      );
      const selectedCatalogues = selectedIds
        .map((id) => filesById.get(id))
        .filter(Boolean);
      if (selectedCatalogues.length !== selectedIds.length) {
        return res
          .status(400)
          .json({
            error: "Some selected catalogues are no longer available",
            code: "CATALOGUE_NOT_AVAILABLE",
          });
      }

      const submittedAt = new Date();
      const saved = await prisma.tmcTeacherCatalogueResponse.upsert({
        where: {
          tenantId_teacherContactId: {
            tenantId,
            teacherContactId: Number(req.tmcContact.id),
          },
        },
        create: {
          tenantId,
          teacherContactId: Number(req.tmcContact.id),
          selectedFilesJson: sanitizeJsonForStringColumn(selectedCatalogues),
          submittedAt,
        },
        update: {
          selectedFilesJson: sanitizeJsonForStringColumn(selectedCatalogues),
          submittedAt,
        },
        select: { selectedFilesJson: true, submittedAt: true },
      });

      // A successful teacher submission (including a later update through
      // this same upsert endpoint) should appear in each tenant admin's bell.
      // Notification failures must never make the portal submission fail.
      try {
        const tenantId = Number(req.portal.tenantId);
        const adminUserIds = await prisma.user
          .findMany({
            where: { tenantId, role: "ADMIN" },
            select: { id: true },
          })
          .then((rows) => rows.map((row) => row.id));
        if (adminUserIds.length > 0) {
          const teacherName =
            req.tmcContact.name || req.tmcContact.email || "A TMC teacher";
          const catalogueLabel =
            selectedCatalogues.length === 1 ? "catalogue" : "catalogues";
          const catalogueNames = selectedCatalogues
            .map((file) => file.fileName || file.name || "Unnamed catalogue")
            .join(", ");
          const catalogueLink = `/travel/diagnostics?tab=catalogues&teacherId=${encodeURIComponent(String(req.tmcContact.id))}`;
          const catalogueUrl = `${String(process.env.FRONTEND_URL || "https://crm.globusdemos.com").replace(/\/$/, "")}${catalogueLink}`;
          const catalogueList = selectedCatalogues
            .map(
              (file) =>
                `<li>${escapeEmailHtml(file.fileName || file.name || "Unnamed catalogue")}</li>`,
            )
            .join("");
          const emailBody = [
            `<h1 style="margin:0 0 12px;font-size:24px;line-height:1.3;color:#172b3a;">TMC catalogue selection received</h1>`,
            `<p style="margin:0 0 22px;">${escapeEmailHtml(teacherName)} submitted ${selectedCatalogues.length} ${catalogueLabel} for review. Here are the submission details:</p>`,
            `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;">`,
            `<tr><th align="left" style="padding:10px;border-bottom:1px solid #e5e9ec;">Teacher</th><td style="padding:10px;border-bottom:1px solid #e5e9ec;">${escapeEmailHtml(teacherName)}</td></tr>`,
            `<tr><th align="left" style="padding:10px;border-bottom:1px solid #e5e9ec;">Email</th><td style="padding:10px;border-bottom:1px solid #e5e9ec;">${escapeEmailHtml(req.tmcContact.email || "Not provided")}</td></tr>`,
            `<tr><th align="left" style="padding:10px;border-bottom:1px solid #e5e9ec;">Teacher contact ID</th><td style="padding:10px;border-bottom:1px solid #e5e9ec;">${escapeEmailHtml(req.tmcContact.id)}</td></tr>`,
            `<tr><th align="left" style="padding:10px;border-bottom:1px solid #e5e9ec;">Catalogues (${selectedCatalogues.length})</th><td style="padding:10px;border-bottom:1px solid #e5e9ec;"><ul style="margin:0;padding-left:20px;">${catalogueList}</ul></td></tr>`,
            `<tr><th align="left" style="padding:10px;">Submitted (UTC)</th><td style="padding:10px;">${escapeEmailHtml(submittedAt.toISOString())}</td></tr>`,
            `</table>`,
            `<p style="margin:24px 0 0;text-align:center;"><a href="${escapeEmailHtml(catalogueUrl)}" style="display:inline-block;padding:12px 20px;border-radius:6px;background:#0f766e;color:#ffffff;text-decoration:none;font-weight:700;">Open TMC Catalogue Responses</a></p>`,
          ].join("");
          const emailHtml = await renderTravelEmailHtml({
            tenantId,
            subBrand: "tmc",
            body: emailBody,
            tenantName: "TMC Travel Team",
          });
          await notifyMany({
            userIds: adminUserIds,
            tenantId,
            title: "TMC catalogue selection received",
            message: [
              `${teacherName} submitted a selection of ${selectedCatalogues.length} ${catalogueLabel} for review.`,
              `Email: ${req.tmcContact.email || "Not provided"}`,
              `Teacher contact ID: ${req.tmcContact.id}`,
              `Selected catalogues: ${catalogueNames}`,
              `Submitted: ${submittedAt.toISOString()}`,
              `Open submission: ${catalogueUrl}`,
            ].join("\n"),
            type: "info",
            category: "tmc_catalogue",
            priority: "high",
            link: catalogueLink,
            channels: ["db", "socket"],
            emailHtml,
            io: req.io || null,
          });
        }
      } catch (notifyErr) {
        console.warn(
          "[tmc-portal][teacher/catalogues/response] admin notification failed:",
          notifyErr.message,
        );
      }

      // Notify the teacher through the configured travel email automation.
      // Delivery is best-effort so an email-provider failure never makes a
      // successfully saved catalogue selection look like it failed.
      require("../lib/eventBus")
        .emitEvent(
          "catalogue.request_submitted",
          {
            contactId: Number(req.tmcContact.id),
            recipientEmail: req.tmcContact.email,
            recipientName: req.tmcContact.name,
            catalogue: {
              name: selectedCatalogues
                .map((file) => file.fileName || file.name || "TMC catalogue")
                .join(", "),
            },
            catalogueFiles: selectedCatalogues,
            subBrand: "tmc",
          },
          tenantId,
          req.io,
        )
        .catch((error) => {
          console.error(
            "[tmc-portal][teacher/catalogues] catalogue email failed:",
            error.message,
          );
        });
      return res.status(201).json({
        ok: true,
        response: {
          selectedCatalogues: parseSelectedCatalogueFiles(
            saved.selectedFilesJson,
          ),
          submittedAt: saved.submittedAt,
        },
      });
    } catch (err) {
      if (isCatalogueResponseSchemaUnavailable(err)) {
        return res.status(503).json({
          error:
            "Catalogue response storage is not ready. Sync the database schema and restart the backend.",
          code: "TMC_CATALOGUE_RESPONSE_STORAGE_NOT_READY",
        });
      }
      console.error("[tmc-portal][teacher/catalogues/response]", err);
      return res
        .status(500)
        .json({
          error: "Failed to submit catalogue selection",
          code: "TMC_CATALOGUES_SUBMIT_FAILED",
        });
    }
  },
);

router.get(
  "/teacher/catalogues/:fileId/thumbnail",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const fileId = String(req.params.fileId || "").trim();
      if (!fileId || fileId.length > 255)
        return res
          .status(400)
          .json({ error: "Invalid file id", code: "INVALID_FILE_ID" });
      if (!(await teacherCanViewCatalogueFile(
        Number(req.portal.tenantId),
        Number(req.tmcContact.id),
        fileId,
      ))) {
        return res
          .status(404)
          .json({ error: "Thumbnail not available", code: "THUMBNAIL_NOT_AVAILABLE" });
      }
      const allowed = await getAllowedTmcDriveFile(
        Number(req.portal.tenantId),
        fileId,
      );
      if (!allowed?.file?.thumbnailLink)
        return res
          .status(404)
          .json({
            error: "Thumbnail not available",
            code: "THUMBNAIL_NOT_AVAILABLE",
          });
      const authClient = allowed.drive.context?._options?.auth;
      const token = await authClient?.getAccessToken();
      const thumbnail = await fetch(allowed.file.thumbnailLink, {
        headers: token?.token ? { Authorization: `Bearer ${token.token}` } : {},
      });
      if (!thumbnail.ok)
        return res
          .status(404)
          .json({
            error: "Thumbnail not available",
            code: "THUMBNAIL_NOT_AVAILABLE",
          });
      res.setHeader("Cache-Control", "private, max-age=1800");
      res.setHeader(
        "Content-Type",
        thumbnail.headers.get("content-type") || "image/jpeg",
      );
      return res.send(Buffer.from(await thumbnail.arrayBuffer()));
    } catch (err) {
      console.error("[tmc-portal][teacher/catalogues/thumbnail]", err);
      return res
        .status(404)
        .json({
          error: "Thumbnail not available",
          code: "THUMBNAIL_NOT_AVAILABLE",
        });
    }
  },
);

router.get(
  "/teacher/catalogues/:fileId/file",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const fileId = String(req.params.fileId || "").trim();
      if (!fileId || fileId.length > 255)
        return res
          .status(400)
          .json({ error: "Invalid file id", code: "INVALID_FILE_ID" });
      if (!(await teacherCanViewCatalogueFile(
        Number(req.portal.tenantId),
        Number(req.tmcContact.id),
        fileId,
      ))) {
        return res
          .status(404)
          .json({ error: "Catalogue PDF not found", code: "NOT_FOUND" });
      }
      const allowed = await getAllowedTmcDriveFile(
        Number(req.portal.tenantId),
        fileId,
      );
      if (!allowed)
        return res
          .status(404)
          .json({ error: "Catalogue PDF not found", code: "NOT_FOUND" });
      const pdf = await allowed.drive.files.get(
        { fileId, alt: "media" },
        { responseType: "arraybuffer" },
      );
      const originalName = String(
        allowed.file.name || "tmc-catalogue.pdf",
      ).replace(/[\r\n"]+/g, "_");
      const safeName = originalName.replace(/[^\x20-\x7E]/g, "_");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(originalName)}`,
      );
      res.setHeader("Cache-Control", "private, no-store");
      return res.send(Buffer.from(pdf.data));
    } catch (err) {
      console.error("[tmc-portal][teacher/catalogues/file]", err);
      return res
        .status(404)
        .json({ error: "Catalogue PDF not found", code: "NOT_FOUND" });
    }
  },
);

// GET /api/portal/tmc/teacher/diagnostic
//
// The teacher portal owns this diagnostic flow. It reads the active TMC bank
// directly instead of loading the published public-form configuration. The
// response deliberately projects only answerable fields; scoring weights and
// other operator-only bank data never leave the server.
router.get(
  "/teacher/diagnostic",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const bank = await prisma.travelDiagnosticQuestionBank.findFirst({
        where: {
          tenantId: Number(req.portal.tenantId),
          subBrand: "tmc",
          isActive: true,
        },
        orderBy: { version: "desc" },
        select: {
          id: true,
          version: true,
          tenantId: true,
          subBrand: true,
          questionsJson: true,
        },
      });
      if (!bank)
        return res.status(404).json({
          error: "No TMC diagnostic is available right now",
          code: "BANK_NOT_FOUND",
        });
      const normalizedBank = await ensureTmcTripTypeBank({ prisma, bank });
      const parsed = parseJson(normalizedBank.questionsJson, null);
      if (!parsed || !Array.isArray(parsed.questions)) {
        return res.status(500).json({
          error: "TMC diagnostic is temporarily unavailable",
          code: "BANK_CORRUPTED",
        });
      }
      res.json({
        available: true,
        bankId: normalizedBank.id,
        version: normalizedBank.version,
        questions: buildTeacherQuestions(
          applyTeacherIdentityFields(parsed),
        ).map(projectTeacherQuestion),
        identityFields: configuredTeacherIdentityFields(parsed).filter(
          (field) => field.enabled,
        ),
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/diagnostic]", err);
      res.status(500).json({ error: "Failed to load TMC diagnostic" });
    }
  },
);

// POST /api/portal/tmc/teacher/diagnostics
//
// Authenticated equivalent of the public TMC readiness submission. It runs
// the existing deterministic TMC engine against the tenant's active
// catalogue, binds the diagnostic to the logged-in teacher Contact, and does
// not mint a public report slug.
router.post(
  "/teacher/diagnostics",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const rawAnswers = req.body?.answers;
      if (
        !rawAnswers ||
        typeof rawAnswers !== "object" ||
        Array.isArray(rawAnswers)
      ) {
        return res
          .status(400)
          .json({ error: "answers object required", code: "MISSING_FIELDS" });
      }

      const bank = await prisma.travelDiagnosticQuestionBank.findFirst({
        where: {
          tenantId: Number(req.portal.tenantId),
          subBrand: "tmc",
          isActive: true,
        },
        orderBy: { version: "desc" },
      });
      if (!bank)
        return res.status(404).json({
          error: "No TMC diagnostic is available right now",
          code: "BANK_NOT_FOUND",
        });

      const normalizedBank = await ensureTmcTripTypeBank({ prisma, bank });
      const parsedBank = parseJson(normalizedBank.questionsJson, {});
      const bankQuestions = buildTeacherQuestions(
        applyTeacherIdentityFields(parsedBank),
      );
      if (!Array.isArray(bankQuestions)) {
        return res.status(500).json({
          error: "TMC diagnostic is temporarily unavailable",
          code: "BANK_CORRUPTED",
        });
      }

      const answers = normalizeTeacherAnswers(rawAnswers, bankQuestions);
      const contactQuestion = bankQuestions.find(
        (question) => (question.field || question.id) === "contact",
      );
      const contactFields = Array.isArray(contactQuestion?.fields)
        ? contactQuestion.fields
        : [];
      const emailField = contactFields.find((field) => field.id === "email");
      const suppliedContact =
        answers.contact && typeof answers.contact === "object"
          ? answers.contact
          : {};
      const email = emailField
        ? String(suppliedContact.email || req.tmcContact.email || "").trim()
        : "";
      if (isDiagnosticRequired(emailField?.required) && !email) {
        return res.status(400).json({
          error: "Email is required to generate your readiness report.",
          code: "EMAIL_REQUIRED",
        });
      }
      if (
        email &&
        (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
      ) {
        return res.status(400).json({
          error: "Please enter a valid email address.",
          code: "EMAIL_INVALID",
        });
      }
      if (contactQuestion) {
        const configuredContactIds = new Set(
          contactFields.map((field) => field.id),
        );
        const contact = {};
        for (const field of contactFields) {
          if (suppliedContact[field.id] != null)
            contact[field.id] = suppliedContact[field.id];
        }
        if (configuredContactIds.has("contact_name")) {
          contact.contact_name = String(
            suppliedContact.contact_name || req.tmcContact.name || "",
          )
            .trim()
            .slice(0, 120);
        }
        if (configuredContactIds.has("email") && email) contact.email = email;
        if (configuredContactIds.has("phone")) {
          contact.phone = String(
            suppliedContact.phone || req.tmcContact.phone || "",
          )
            .trim()
            .slice(0, 40);
        }
        const identityResult = validateIdentitySubmission({
          fields: contactFields,
          identity: contact,
        });
        if (identityResult.error) {
          return res.status(400).json({
            ...identityResult.error,
            code:
              identityResult.error.fieldId === "email"
                ? identityResult.error.reason === "required"
                  ? "EMAIL_REQUIRED"
                  : "EMAIL_INVALID"
                : identityResult.error.code,
          });
        }
        answers.contact = identityResult.values;
      }
      const validationError = validateDiagnosticAnswers(answers, bankQuestions);
      if (validationError) {
        return res.status(400).json({
          error: validationError.message,
          code: validationError.code,
          ...(validationError.questionId
            ? { questionId: validationError.questionId }
            : {}),
        });
      }

      const [catalogue, weightsRow, curriculumMappings] = await Promise.all([
        prisma.tmcTripCatalogue.findMany({
          where: { tenantId: Number(req.portal.tenantId), status: "active" },
        }),
        prisma.engineWeights
          .findUnique({ where: { tenantId: Number(req.portal.tenantId) } })
          .catch(() => null),
        prisma.travelCurriculumMapping
          .findMany({
            where: { tenantId: Number(req.portal.tenantId), isActive: true },
          })
          .catch(() => []),
      ]);
      const weights = weightsRow
        ? {
            weightPrimaryOutcome: weightsRow.weightPrimaryOutcome,
            weightSecondarySkill: weightsRow.weightSecondarySkill,
            weightGrowthArea: weightsRow.weightGrowthArea,
            weightCurriculumHook: weightsRow.weightCurriculumHook,
            weightGradeBandCenter: weightsRow.weightGradeBandCenter,
            weightTierValueLean: weightsRow.weightTierValueLean,
            scoresWellThreshold: weightsRow.scoresWellThreshold,
          }
        : undefined;
      const engineOutput = tmcEngine.runTmcDiagnosticEngine(
        answers,
        catalogue,
        weights,
        curriculumMappings,
      );
      const leadQuality = tmcLeadQuality.classifyLeadQuality(answers, {
        priorSubmissionsLast24h: 0,
      });
      const flags = Array.isArray(engineOutput.flags)
        ? [...engineOutput.flags]
        : [];
      if (leadQuality.leadQuality === "suspect" && !flags.includes("suspect")) {
        flags.push("suspect");
      }

      // TMC diagnostics use the deterministic engine's per-trip score rather
      // than the generic weighted-sum diagnostic score. Persist the winning
      // survivor's total in the shared score column so the CRM detail page
      // does not display the old hardcoded zero for every teacher submission.
      const primaryEngineScore =
        engineOutput.primary && Array.isArray(engineOutput.scores?.survivors)
          ? engineOutput.scores.survivors.find(
              (row) => row.tripId === engineOutput.primary.tripId,
            )?.total
          : null;

      // Some tenants still have the retired 2–3 question TMC placeholder
      // bank. Those rows cannot produce a TMC engine survivor, but they do
      // have the generic weighted-sum rules that were used by that bank. Keep
      // those submissions useful until the tenant's bank is upgraded.
      let primaryScore = primaryEngineScore;
      if (primaryScore == null && normalizedBank.scoringRulesJson) {
        try {
          const legacyBank = parseBank(
            normalizedBank.questionsJson,
            normalizedBank.scoringRulesJson,
          ).bank;
          if (legacyBank?.method === "weighted-sum") {
            const legacyAnswers = { ...answers };
            for (const question of legacyBank.questions || []) {
              const field = question?.field || question?.id;
              if (
                question?.id &&
                field !== question.id &&
                legacyAnswers[question.id] == null &&
                legacyAnswers[field] != null
              ) {
                legacyAnswers[question.id] = legacyAnswers[field];
              }
            }
            primaryScore = scoreDiagnostic(legacyBank, legacyAnswers).score;
          }
        } catch {
          // The TMC engine remains the source of truth for current banks.
        }
      }

      const reportSlugToken = crypto.randomBytes(8).toString("hex");
      const diag = await prisma.travelDiagnostic.create({
        data: {
          tenantId: Number(req.portal.tenantId),
          subBrand: "tmc",
          contactId: Number(req.tmcContact.id),
          questionBankId: bank.id,
          questionsJson: JSON.stringify({
            bankId: bank.id,
            bankVersion: bank.version,
            specVersion: "TMC_DIAGNOSTIC_ENGINE_V1_2026-06-08",
            questionsJson: normalizedBank.questionsJson,
          }),
          answersJson: JSON.stringify(answers),
          score: Number.isFinite(Number(primaryScore))
            ? Number(primaryScore)
            : null,
          classification: engineOutput.state,
          classificationLabel: "Routed by TMC Engine",
          recommendedTier: "engine",
          engineState: engineOutput.state,
          engineScoresJson: JSON.stringify({
            ...engineOutput.scores,
            weightsUsed: engineOutput.scores.weightsUsed,
          }),
          recommendedTripId: engineOutput.primary?.id || null,
          alternativeTripId: engineOutput.alternative?.id || null,
          icpTier: engineOutput.icpTier,
          leadQuality: leadQuality.leadQuality,
          leadQualityReasonsJson: JSON.stringify(leadQuality.reasons || []),
          flagsJson: JSON.stringify(flags),
          weightsVersion: weightsRow
            ? String(weightsRow.version || "v1")
            : "v1",
          curriculumFitJson: JSON.stringify(engineOutput.curriculumFit || []),
          source: "tmc_teacher_portal",
          reportSlugToken,
        },
      });

      // Match the public report's brochure-backed shortlist when Travel
      // Knowledge is configured. This is best-effort; deterministic catalogue
      // recommendations remain available if RAG is unavailable.
      let ragResult = null;
      try {
        ragResult = await travelRag.runRagForDiagnostic({
          tenantId: Number(req.portal.tenantId),
          diagnosticId: diag.id,
          subBrand: "tmc",
          answers,
          bank,
        });
      } catch (ragErr) {
        console.warn(
          "[tmc-portal][teacher/diagnostics] RAG failed (non-fatal):",
          ragErr.message,
        );
      }

      try {
        await diagnosticNotifications.notifyDiagnosticSubmitted({
          tenantId: Number(req.portal.tenantId),
          subBrand: "tmc",
          diagnosticId: diag.id,
          contactLabel:
            answers.contact?.contact_name ||
            req.tmcContact.email ||
            `Diagnostic #${diag.id}`,
          classificationLabel: engineOutput.state,
          recommendedTier: leadQuality.leadQuality,
        });
      } catch (notifyErr) {
        console.warn(
          "[tmc-portal][teacher/diagnostics] notification failed (non-fatal):",
          notifyErr.message,
        );
      }

      const recommendations = recommendationsFromEngine({
        ...engineOutput,
        ragResult,
      });
      // The existing readiness-report endpoint validates this random slug
      // against the tenant-scoped diagnostic before rendering. Do not expose
      // the generated /api/uploads filename directly from the teacher portal.
      const reportPdfUrl = buildTeacherReportPdfUrl({
        id: diag.id,
        reportSlugToken,
      });
      const reportReady = recommendations.length === 0;
      res.status(201).json({
        id: diag.id,
        diagnosticId: diag.id,
        engineState: engineOutput.state,
        classificationLabel: "Routed by TMC Engine",
        recommendedTier: "engine",
        curriculumFit: engineOutput.curriculumFit || [],
        recommendations,
        reportPdfUrl,
        reportReady,
        createdAt: diag.createdAt,
        chosenInterests: null,
      });
    } catch (err) {
      if (err?.status)
        return res
          .status(err.status)
          .json({ error: err.message, code: err.code });
      console.error("[tmc-portal][teacher/diagnostics POST]", err);
      res.status(500).json({
        error: "Failed to submit TMC diagnostic",
        code: "TMC_SUBMIT_FAILED",
      });
    }
  },
);

// The TMC diagnostic submit/report engine already exists in the travel
// diagnostic routes. This endpoint gives a teacher an authenticated history
// surface for reports submitted from this portal. New dynamic-form reports
// use the same signed report slug as the customer flow; older rows receive a
// signed slug when the teacher opens their report history.
router.get(
  "/teacher/diagnostics",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const tenantId = Number(req.portal.tenantId);
      const where = {
        tenantId,
        subBrand: "tmc",
        contactId: Number(req.tmcContact.id),
      };
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const requestedLimit = Number.parseInt(req.query.limit, 10) || 20;
      const limit = Math.min(100, Math.max(1, requestedLimit));
      const [diagnostics, total] = await Promise.all([
        prisma.travelDiagnostic.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (page - 1) * limit,
          take: limit,
          select: {
            id: true,
            tenantId: true,
            contactId: true,
            engineState: true,
            createdAt: true,
            curriculumFitJson: true,
            reportSlugToken: true,
          },
        }),
        prisma.travelDiagnostic.count({ where }),
      ]);
      const chosenByDiagnostic =
        await diagnosticChosenInterests.getChosenInterestsMap({
          tenantId,
          diagnosticIds: diagnostics.map((diagnostic) => diagnostic.id),
        });
      const history = await Promise.all(
        diagnostics.map(async (diagnostic) => {
          const chosenInterests = chosenByDiagnostic.get(diagnostic.id) || null;
          const reportPdfUrl = await ensureTeacherReportPdfUrl(diagnostic);
          const reportSlug = reportPdfUrl
            ? reportPdfUrl.match(
                /readiness-report\/(\d+-[0-9a-f]{16})\.pdf$/i,
              )?.[1] || null
            : null;
          return {
            id: diagnostic.id,
            engineState: diagnostic.engineState,
            createdAt: diagnostic.createdAt,
            reportPdfUrl,
            reportSlug,
            reportReady: Boolean(chosenInterests),
            hasCurriculumRecommendations: Boolean(diagnostic.curriculumFitJson),
          };
        }),
      );
      const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
      res.json({
        diagnostics: history,
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNextPage: page < totalPages,
          hasPreviousPage: page > 1,
        },
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/diagnostics]", err);
      res.status(500).json({ error: "Failed to load diagnostic reports" });
    }
  },
);

// GET /api/portal/tmc/teacher/diagnostics/:id
//
// Returns the native report/trip-picker data for one report. The diagnostic
// is scoped to the logged-in teacher, tenant, and TMC sub-brand.
router.get(
  "/teacher/diagnostics/:id",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id <= 0)
        return res.status(400).json({
          error: "id must be a positive integer",
          code: "INVALID_ID",
        });
      const diagnostic = await prisma.travelDiagnostic.findFirst({
        where: {
          id,
          tenantId: Number(req.portal.tenantId),
          contactId: Number(req.tmcContact.id),
          subBrand: "tmc",
        },
        select: {
          id: true,
          engineState: true,
          createdAt: true,
          engineScoresJson: true,
          curriculumFitJson: true,
          tenantId: true,
          contactId: true,
          questionBankId: true,
          subBrand: true,
          score: true,
          classification: true,
          classificationLabel: true,
          recommendedTier: true,
          questionsJson: true,
          answersJson: true,
          reportPdfUrl: true,
          reportSlugToken: true,
        },
      });
      if (!diagnostic)
        return res.status(404).json({
          error: "Diagnostic report not found",
          code: "NOT_FOUND",
        });

      let ragResult = null;
      try {
        ragResult = await travelRag.getRagResultForDiagnostic(id);
      } catch (ragErr) {
        console.warn(
          "[tmc-portal][teacher/diagnostics/:id] RAG load failed (non-fatal):",
          ragErr.message,
        );
      }
      const chosenInterests =
        await diagnosticChosenInterests.getChosenInterests({
          tenantId: Number(req.portal.tenantId),
          diagnosticId: id,
        });
      res.json({
        diagnostic: {
          id: diagnostic.id,
          engineState: diagnostic.engineState,
          classificationLabel: "Routed by TMC Engine",
          recommendedTier: "engine",
          createdAt: diagnostic.createdAt,
          reportPdfUrl: await ensureTeacherReportPdfUrl(diagnostic),
          reportReady: Boolean(chosenInterests),
          recommendations: recommendationPayloadFromDiagnostic(
            diagnostic,
            ragResult,
          ),
          chosenInterests,
        },
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/diagnostics/:id]", err);
      res.status(500).json({ error: "Failed to load diagnostic report" });
    }
  },
);

// POST /api/portal/tmc/teacher/diagnostics/:id/interests
//
// Saves the teacher's chosen trips without a public report slug. The storage
// helper keeps the existing overwrite semantics used by the public report and
// the generic customer portal.
router.post(
  "/teacher/diagnostics/:id/interests",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id <= 0)
        return res.status(400).json({
          error: "id must be a positive integer",
          code: "INVALID_ID",
        });
      const diagnostic = await prisma.travelDiagnostic.findFirst({
        where: {
          id,
          tenantId: Number(req.portal.tenantId),
          contactId: Number(req.tmcContact.id),
          subBrand: "tmc",
        },
        select: {
          id: true,
          tenantId: true,
          contactId: true,
          questionBankId: true,
          subBrand: true,
          createdAt: true,
          score: true,
          classification: true,
          classificationLabel: true,
          recommendedTier: true,
          questionsJson: true,
          answersJson: true,
          engineScoresJson: true,
          curriculumFitJson: true,
          reportPdfUrl: true,
          reportSlugToken: true,
        },
      });
      if (!diagnostic)
        return res.status(404).json({
          error: "Diagnostic report not found",
          code: "NOT_FOUND",
        });
      const interests = Array.isArray(req.body?.interests)
        ? req.body.interests
        : [];
      const saved = await diagnosticChosenInterests.saveChosenInterests({
        tenantId: diagnostic.tenantId,
        diagnosticId: diagnostic.id,
        interests,
      });
      res.json({
        ok: true,
        ...saved,
        reportReady: true,
        reportPdfUrl: buildTeacherReportPdfUrl(diagnostic),
      });
    } catch (err) {
      if (err?.status)
        return res
          .status(err.status)
          .json({ error: err.message, code: err.code });
      console.error("[tmc-portal][teacher/diagnostics/:id/interests]", err);
      res.status(500).json({ error: "Failed to save chosen trips" });
    }
  },
);

router.get(
  "/teacher/trips",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trips = await prisma.tmcTrip.findMany({
        where: {
          tenantId: Number(req.portal.tenantId),
          OR: [
            { teacherContactId: Number(req.tmcContact.id) },
            {
              teacherAssignments: {
                some: {
                  tenantId: Number(req.portal.tenantId),
                  teacherContactId: Number(req.tmcContact.id),
                },
              },
            },
          ],
        },
        orderBy: [{ departDate: "asc" }, { id: "asc" }],
        select: {
          id: true,
          tripCode: true,
          destination: true,
          tripType: true,
          departDate: true,
          returnDate: true,
          status: true,
          _count: {
            select: {
              participants: true,
              // A converted draft is retained for audit history and points to
              // its TripParticipant. Count only registrations still awaiting
              // conversion so the same student is not counted twice.
              pendingRegistrations: {
                where: {
                  status: { not: "REJECTED" },
                  convertedToParticipantId: null,
                },
              },
            },
          },
        },
      });
      res.json({ trips });
    } catch (err) {
      console.error("[tmc-portal][teacher/trips]", err);
      res.status(500).json({ error: "Failed to load assigned trips" });
    }
  },
);

// List completed trips assigned to this teacher and attach the teacher's
// existing report, if one has already been submitted. The portal loads this
// collection during startup, so it must remain independent from the
// per-trip-detail endpoint below.
router.get(
  "/teacher/reviews",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const tenantId = Number(req.portal.tenantId);
      const teacherContactId = Number(req.tmcContact.id);
      const trips = await prisma.tmcTrip.findMany({
        where: {
          tenantId,
          OR: [
            { teacherContactId },
            { teacherAssignments: { some: { tenantId, teacherContactId } } },
          ],
          status: "completed",
        },
        orderBy: [{ returnDate: "desc" }, { id: "desc" }],
        select: {
          id: true,
          tripCode: true,
          destination: true,
          tripType: true,
          departDate: true,
          returnDate: true,
          status: true,
        },
      });

      const reviews = trips.length
        ? await prisma.tmcTripTeacherReview.findMany({
            where: {
              tenantId,
              teacherContactId,
              tripId: { in: trips.map((trip) => trip.id) },
            },
            orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
            select: teacherReviewSelect(),
          })
        : [];
      const reviewByTrip = new Map(
        reviews.map((review) => [review.tripId, review]),
      );

      res.json({
        trips: trips.map((trip) => ({
          ...trip,
          review: reviewByTrip.get(trip.id) || null,
          reviewSubmitted: reviewByTrip.has(trip.id),
        })),
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/reviews]", err);
      res.status(500).json({ error: "Failed to load teacher reviews" });
    }
  },
);

router.get(
  "/teacher/trips/:tripId/review",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      if (trip.status !== "completed") {
        return res.status(409).json({
          error: "Teacher reports are available after the trip is completed",
          code: "TRIP_NOT_COMPLETED",
        });
      }
      const review = await prisma.tmcTripTeacherReview.findFirst({
        where: {
          tenantId: Number(req.portal.tenantId),
          tripId: trip.id,
          teacherContactId: Number(req.tmcContact.id),
        },
        select: teacherReviewSelect(),
      });
      res.json({ trip, review: review || null });
    } catch (err) {
      console.error("[tmc-portal][teacher/review]", err);
      res.status(500).json({ error: "Failed to load the teacher report" });
    }
  },
);

router.put(
  "/teacher/trips/:tripId/review",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      if (trip.status !== "completed") {
        return res.status(409).json({
          error: "Teacher reports are available after the trip is completed",
          code: "TRIP_NOT_COMPLETED",
        });
      }
      const { ok, errors, clean } = validateTeacherReview(req.body || {});
      if (!ok)
        return res.status(400).json({
          error: "Please complete all required report fields",
          code: "INVALID_TEACHER_REVIEW",
          errors,
        });

      const where = {
        tenantId: Number(req.portal.tenantId),
        tripId: trip.id,
        teacherContactId: Number(req.tmcContact.id),
      };
      const existing = await prisma.tmcTripTeacherReview.findFirst({
        where,
        select: { id: true },
      });
      const review = existing
        ? await prisma.tmcTripTeacherReview.update({
            where: { id: existing.id },
            data: clean,
            select: teacherReviewSelect(),
          })
        : await prisma.tmcTripTeacherReview.create({
            data: whereAndReviewData(where, clean),
            select: teacherReviewSelect(),
          });
      res.status(existing ? 200 : 201).json({ ok: true, review });
    } catch (err) {
      console.error("[tmc-portal][teacher/review-submit]", err);
      res.status(500).json({ error: "Failed to submit the teacher report" });
    }
  },
);

router.get(
  "/teacher/trips/:tripId/registrations",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      const [registrations, parentLinks] = await Promise.all([
        prisma.pendingTripRegistration.findMany({
          where: {
            tenantId: Number(req.portal.tenantId),
            tripId: trip.id,
            status: { not: "REJECTED" },
            convertedToParticipantId: null,
          },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            tripId: true,
            studentName: true,
            studentDob: true,
            studentSchool: true,
            studentClass: true,
            studentGender: true,
            parentName: true,
            parentEmail: true,
            parentPhone: true,
            parentRelation: true,
            status: true,
            otpVerified: true,
            convertedToParticipantId: true,
            createdAt: true,
            updatedAt: true,
          },
        }),
        prisma.tmcParentTrip.findMany({
          where: {
            tenantId: Number(req.portal.tenantId),
            tripId: trip.id,
          },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            tripId: true,
            createdAt: true,
            parent: {
              select: { id: true, name: true, email: true, phone: true },
            },
          },
        }),
      ]);
      res.json({ trip, registrations, parentLinks });
    } catch (err) {
      console.error("[tmc-portal][teacher/registrations]", err);
      res.status(500).json({ error: "Failed to load registrations" });
    }
  },
);

router.get(
  "/teacher/trips/:tripId/participants",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      // loadTeacherTrip has already tenant-scoped the parent TmcTrip; the
      // participant model carries tripId rather than its own tenantId.
      const participants = await prisma.tripParticipant.findMany({
        // The parent TmcTrip was tenant-scoped by loadTeacherTrip; TripParticipant
        // has no tenantId column of its own.
        // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic
        where: { tripId: trip.id },
        orderBy: { id: "asc" },
        select: {
          id: true,
          tripId: true,
          fullName: true,
          applicationStatus: true,
          parentName: true,
          parentEmail: true,
          parentPhone: true,
          consentCapturedAt: true,
          createdAt: true,
          pendingRegistration: {
            select: {
              studentDob: true,
              studentSchool: true,
              studentClass: true,
              studentGender: true,
              parentRelation: true,
            },
          },
        },
      });
      res.json({
        trip,
        participants: participants.map((participant) => ({
          ...participant,
          studentDob: participant.pendingRegistration?.studentDob || null,
          studentSchool: participant.pendingRegistration?.studentSchool || null,
          studentClass: participant.pendingRegistration?.studentClass || null,
          studentGender: participant.pendingRegistration?.studentGender || null,
          parentRelation:
            participant.pendingRegistration?.parentRelation || null,
          pendingRegistration: undefined,
        })),
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/participants]", err);
      res.status(500).json({ error: "Failed to load participants" });
    }
  },
);

// Trip-management data is deliberately exposed through the portal-token
// surface instead of reusing the staff JWT routes. loadTeacherTrip scopes every
// operation to both the tenant and the logged-in teacher's assignment.
function parseTeacherParticipantIds(value) {
  if (!Array.isArray(value)) return null;
  const ids = value.map((item) => Number(item));
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) return null;
  return [...new Set(ids)];
}

async function validateTeacherRoomParticipants(tripId, participantIds) {
  if (!participantIds.length) return true;
  const count = await prisma.tripParticipant.count({
    // The parent trip is tenant + teacher scoped by loadTeacherTrip.
    where: { id: { in: participantIds }, tripId },
  });
  return count === participantIds.length;
}

async function teacherRoomParticipantConflict(
  tripId,
  participantIds,
  excludedRoomId = null,
) {
  if (!participantIds.length) return null;
  const existing = await prisma.roomingAssignment.findMany({
    where: {
      tripId,
      ...(excludedRoomId ? { id: { not: excludedRoomId } } : {}),
    },
    select: { participantIds: true },
  });
  const requested = new Set(participantIds);
  for (const room of existing) {
    let ids = [];
    try {
      ids = JSON.parse(room.participantIds || "[]");
    } catch (_err) {
      ids = [];
    }
    const conflict = ids.find((id) => requested.has(Number(id)));
    if (conflict != null) return Number(conflict);
  }
  return null;
}

router.get(
  "/teacher/trips/:tripId/payment-plan",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      const plan = await prisma.tripPaymentPlan.findUnique({
        where: { tripId: trip.id },
      });
      if (!plan)
        return res
          .status(404)
          .json({ error: "Payment plan not found", code: "NOT_FOUND" });
      return res.json(plan);
    } catch (err) {
      console.error("[tmc-portal][teacher/payment-plan]", err);
      return res.status(500).json({ error: "Failed to load payment plan" });
    }
  },
);

router.get(
  "/teacher/trips/:tripId/instalments",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      const where = { tripId: trip.id };
      if (req.query.participantId) {
        const participantId = Number.parseInt(req.query.participantId, 10);
        if (Number.isInteger(participantId))
          where.participantId = participantId;
      }
      const instalments = await prisma.tripInstalmentPayment.findMany({
        where,
        orderBy: [{ participantId: "asc" }, { instalmentIndex: "asc" }],
        take: 500,
      });
      return res.json({ instalments });
    } catch (err) {
      console.error("[tmc-portal][teacher/instalments]", err);
      return res.status(500).json({ error: "Failed to load instalments" });
    }
  },
);

router.get(
  "/teacher/trips/:tripId/rooming",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      // RoomingAssignment has no tenantId; loadTeacherTrip scopes its trip FK.
      const rooming = await prisma.roomingAssignment.findMany({
        // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic
        where: { tripId: trip.id },
        orderBy: { roomNumber: "asc" },
      });
      return res.json({ rooming: rooming.map(serializeRoomCapacity) });
    } catch (err) {
      console.error("[tmc-portal][teacher/rooming]", err);
      return res.status(500).json({ error: "Failed to load rooming" });
    }
  },
);

router.post(
  "/teacher/trips/:tripId/rooming",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      return res.status(403).json({
        error: "Room inventory can only be created by trip admins",
        code: "ROOM_CONFIGURATION_ADMIN_ONLY",
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/rooming-create]", err);
      return res.status(500).json({ error: "Failed to create room" });
    }
  },
);

router.patch(
  "/teacher/trips/:tripId/rooming/:roomId",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      const roomId = Number.parseInt(req.params.roomId, 10);
      if (!Number.isInteger(roomId))
        return res
          .status(400)
          .json({ error: "roomId must be a number", code: "INVALID_ROOM_ID" });
      const existing = await prisma.roomingAssignment.findFirst({
        where: { id: roomId, tripId: trip.id },
      });
      if (!existing)
        return res
          .status(404)
          .json({ error: "Room not found", code: "ROOM_NOT_FOUND" });
      const body = req.body || {};
      const unsupportedField = Object.keys(body).find(
        (key) => key !== "participantIds",
      );
      if (unsupportedField) {
        return res.status(403).json({
          error:
            "Teachers can assign participants but cannot change room inventory",
          code: "ROOM_CONFIGURATION_ADMIN_ONLY",
        });
      }
      if (!Object.prototype.hasOwnProperty.call(body, "participantIds")) {
        return res
          .status(400)
          .json({
            error: "participantIds is required",
            code: "MISSING_FIELDS",
          });
      }
      const participantIds = parseTeacherParticipantIds(body.participantIds);
      if (!participantIds)
        return res
          .status(400)
          .json({
            error: "participantIds must be an array of positive integers",
            code: "INVALID_PARTICIPANTS",
          });
      const sharingCapacity = resolveSharingCapacity(existing);
      if (!sharingCapacity) {
        return res
          .status(409)
          .json({
            error: "Room sharing capacity is not configured",
            code: "ROOM_CAPACITY_NOT_CONFIGURED",
          });
      }
      if (participantIds.length > sharingCapacity) {
        return res
          .status(400)
          .json({
            error: `This room allows at most ${sharingCapacity} participants`,
            code: "ROOM_CAPACITY_EXCEEDED",
          });
      }
      if (!(await validateTeacherRoomParticipants(trip.id, participantIds)))
        return res
          .status(400)
          .json({
            error: "one or more participants are not on this trip",
            code: "PARTICIPANTS_OFF_TRIP",
          });
      const conflict = await teacherRoomParticipantConflict(
        trip.id,
        participantIds,
        roomId,
      );
      if (conflict != null)
        return res
          .status(409)
          .json({
            error: `Participant #${conflict} is already assigned to another room`,
            code: "DUPLICATE_ASSIGNMENT",
          });
      const room = await prisma.roomingAssignment.update({
        where: { id: roomId },
        data: { participantIds: JSON.stringify(participantIds) },
      });
      return res.json(serializeRoomCapacity(room));
    } catch (err) {
      console.error("[tmc-portal][teacher/rooming-update]", err);
      return res.status(500).json({ error: "Failed to update room" });
    }
  },
);

router.delete(
  "/teacher/trips/:tripId/rooming/:roomId",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      return res.status(403).json({
        error: "Room inventory can only be changed by trip admins",
        code: "ROOM_CONFIGURATION_ADMIN_ONLY",
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/rooming-delete]", err);
      return res.status(500).json({ error: "Failed to delete room" });
    }
  },
);

router.post(
  "/teacher/trips/:tripId/rooming/auto",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      return res.status(403).json({
        error:
          "Room inventory is configured by a trip admin before assignments are made",
        code: "ROOM_CONFIGURATION_ADMIN_ONLY",
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/rooming-auto]", err);
      return res.status(500).json({ error: "Failed to auto-allocate rooming" });
    }
  },
);

// Teachers can view the published landing page for trips assigned to them.
// This endpoint intentionally exposes no builder fields or write operation;
// loadTeacherTrip enforces both tenant and teacher ownership first.
router.get(
  "/teacher/trips/:tripId/landing-page",
  verifyPortalToken,
  requireTmcTenant,
  requireTeacher,
  async (req, res) => {
    try {
      const trip = await loadTeacherTrip(req, res);
      if (!trip) return;
      const landingPage = await prisma.landingPage.findFirst({
        where: {
          tenantId: Number(req.portal.tenantId),
          tripId: trip.id,
          status: "PUBLISHED",
        },
        select: {
          id: true,
          tripId: true,
          slug: true,
          title: true,
          status: true,
          destination: true,
          publishedAt: true,
          updatedAt: true,
        },
      });
      if (!landingPage) {
        return res.status(404).json({
          error: "No published landing page is linked to this trip",
          code: "NO_PUBLISHED_LANDING_PAGE",
        });
      }
      res.json({
        landingPage,
        publicUrl: buildPublishedTripUrl(landingPage),
      });
    } catch (err) {
      console.error("[tmc-portal][teacher/landing-page]", err);
      res.status(500).json({ error: "Failed to load the trip landing page" });
    }
  },
);

router.get(
  "/parent/me",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    res.json({
      contact: req.tmcContact,
      portalRole: "PARENT",
      subBrand: "tmc",
    });
  },
);

router.get(
  "/parent/trips",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const email = String(req.tmcContact.email || "")
        .trim()
        .toLowerCase();
      const [participants, registrations, parentLinks] = await Promise.all([
        prisma.tripParticipant.findMany({
          where: {
            parentEmail: email,
            trip: { tenantId: Number(req.portal.tenantId) },
          },
          orderBy: { id: "desc" },
          select: {
            id: true,
            tripId: true,
            fullName: true,
            applicationStatus: true,
            trip: {
              select: {
                id: true,
                tripCode: true,
                destination: true,
                tripType: true,
                departDate: true,
                returnDate: true,
                status: true,
                teacher: { select: { id: true, name: true, email: true } },
              },
            },
          },
        }),
        prisma.pendingTripRegistration.findMany({
          where: {
            tenantId: Number(req.portal.tenantId),
            parentEmail: email,
            status: { not: "REJECTED" },
          },
          orderBy: { id: "desc" },
          select: {
            id: true,
            tripId: true,
            studentName: true,
            status: true,
            createdAt: true,
            trip: {
              select: {
                id: true,
                tripCode: true,
                destination: true,
                tripType: true,
                departDate: true,
                returnDate: true,
                status: true,
                teacher: { select: { id: true, name: true, email: true } },
              },
            },
          },
        }),
        prisma.tmcParentTrip.findMany({
          where: {
            tenantId: Number(req.portal.tenantId),
            parentContactId: Number(req.tmcContact.id),
          },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            tripId: true,
            createdAt: true,
            teacher: { select: { id: true, name: true, email: true } },
            trip: {
              select: {
                id: true,
                tripCode: true,
                destination: true,
                tripType: true,
                departDate: true,
                returnDate: true,
                status: true,
                landingPage: {
                  select: { id: true, slug: true, title: true, status: true },
                },
              },
            },
          },
        }),
      ]);
      const linkedTrips = parentLinks.map((row) => ({
        ...row,
        landingUrl: buildPublishedTripUrl(row.trip?.landingPage),
      }));
      const teacherIds = [
        ...new Set(
          [
            ...parentLinks.map((row) => row.teacher?.id),
            ...participants.map((row) => row.trip?.teacher?.id),
            ...registrations.map((row) => row.trip?.teacher?.id),
          ]
            .map(Number)
            .filter((id) => Number.isInteger(id) && id > 0),
        ),
      ];
      // A parent link establishes the parent-to-teacher relationship. Once
      // that relationship exists, the parent can discover every non-cancelled
      // trip assigned to that teacher, including trips added later.
      const assignedTrips = teacherIds.length
        ? await prisma.tmcTrip.findMany({
            where: {
              tenantId: Number(req.portal.tenantId),
              OR: [
                { teacherContactId: { in: teacherIds } },
                {
                  teacherAssignments: {
                    some: {
                      tenantId: Number(req.portal.tenantId),
                      teacherContactId: { in: teacherIds },
                    },
                  },
                },
              ],
              status: { not: "cancelled" },
            },
            orderBy: [{ departDate: "asc" }, { id: "asc" }],
            select: {
              id: true,
              tripCode: true,
              destination: true,
              tripType: true,
              departDate: true,
              returnDate: true,
              status: true,
              teacher: { select: { id: true, name: true, email: true } },
              landingPage: {
                select: { id: true, slug: true, title: true, status: true },
              },
            },
          })
        : [];
      const trips = assignedTrips.map((trip) => ({
        ...trip,
        tripId: trip.id,
        landingUrl: buildPublishedTripUrl(trip.landingPage),
      }));
      res.json({
        participants,
        registrations,
        parentLinks: linkedTrips,
        trips,
      });
    } catch (err) {
      console.error("[tmc-portal][parent/trips]", err);
      res.status(500).json({ error: "Failed to load parent trips" });
    }
  },
);

// Visa letter packets sent to a parent. A TMC parent is scoped by the trips
// linked to the parent account (and participant parent-email fallback), rather
// than by VisaApplication.contactId. Visa applications are often created for
// a participant while the portal account belongs to that participant's parent.
router.get(
  "/parent/visa-letters",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const tenantId = Number(req.portal.tenantId);
      const tripIds = await getParentAccessibleTripIds(req);
      const parentEmail = String(req.tmcContact.email || "")
        .trim()
        .toLowerCase();
      if (!tripIds.length || !parentEmail)
        return res.json({ applications: [] });

      const applications = await prisma.visaApplication.findMany({
        where: {
          tenantId,
          tripId: { in: tripIds },
          participant: {
            parentEmail,
            tripId: { in: tripIds },
          },
          visaLetterDocuments: {
            some: {
              tenantId,
              status: { in: TMC_PARENT_VISA_LETTER_STATUSES },
            },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          applicationType: true,
          destinationCountry: true,
          status: true,
          createdAt: true,
          trip: {
            select: {
              id: true,
              tripCode: true,
              destination: true,
              departDate: true,
              returnDate: true,
            },
          },
          participant: {
            select: { id: true, fullName: true },
          },
          visaLetterDocuments: {
            where: {
              tenantId,
              status: { in: TMC_PARENT_VISA_LETTER_STATUSES },
            },
            orderBy: [{ generationId: "desc" }, { id: "asc" }],
          },
        },
      });
      return res.json({
        applications: applications.map(projectTmcParentVisaApplication),
      });
    } catch (err) {
      console.error("[tmc-portal][parent/visa-letters]", err);
      return res.status(500).json({ error: "Failed to load visa letters" });
    }
  },
);

router.get(
  "/parent/visa-letters/:letterId/generated",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const letterId = Number.parseInt(req.params.letterId, 10);
      if (!Number.isInteger(letterId) || letterId <= 0) {
        return res
          .status(400)
          .json({
            error: "letterId must be a positive integer",
            code: "INVALID_ID",
          });
      }
      const document = await loadParentVisaLetter(req, letterId);
      if (!document)
        return res
          .status(404)
          .json({ error: "Letter not found", code: "NOT_FOUND" });
      return streamTmcParentVisaLetter(
        res,
        {
          storage: document.generatedFileStorage,
          key: document.generatedFileKey,
        },
        document.generatedFileName,
        { download: req.query.download === "1" },
      );
    } catch (err) {
      console.error("[tmc-portal][parent/visa-letters/generated]", err);
      return res.status(500).json({ error: "Failed to open letter" });
    }
  },
);

router.get(
  "/parent/visa-letters/:letterId/signed",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const letterId = Number.parseInt(req.params.letterId, 10);
      if (!Number.isInteger(letterId) || letterId <= 0) {
        return res
          .status(400)
          .json({
            error: "letterId must be a positive integer",
            code: "INVALID_ID",
          });
      }
      const document = await loadParentVisaLetter(req, letterId);
      if (
        !document ||
        document.status !== "SIGNED_UPLOADED" ||
        !document.signedFileKey
      ) {
        return res
          .status(404)
          .json({ error: "Signed letter not found", code: "NOT_FOUND" });
      }
      return streamTmcParentVisaLetter(
        res,
        { storage: document.signedFileStorage, key: document.signedFileKey },
        document.signedFileName || document.generatedFileName,
        { download: req.query.download === "1" },
      );
    } catch (err) {
      console.error("[tmc-portal][parent/visa-letters/signed]", err);
      return res.status(500).json({ error: "Failed to open signed letter" });
    }
  },
);

router.post(
  "/parent/visa-letters/:letterId/signed-upload",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  portalVisaLetterUploadHandler,
  async (req, res) => {
    try {
      const letterId = Number.parseInt(req.params.letterId, 10);
      if (!Number.isInteger(letterId) || letterId <= 0) {
        return res
          .status(400)
          .json({
            error: "letterId must be a positive integer",
            code: "INVALID_ID",
          });
      }
      if (!req.file || !req.file.buffer) {
        return res
          .status(400)
          .json({
            error: "no file uploaded (field name: 'file')",
            code: "NO_FILE",
          });
      }

      const document = await loadParentVisaLetter(req, letterId);
      if (!document)
        return res
          .status(404)
          .json({ error: "Letter not found", code: "NOT_FOUND" });

      let stored;
      try {
        stored = await visaLetterStore.storeLetterPdf(req.file.buffer, {
          applicationId: document.visaApplicationId,
          participantId: document.participantId,
          kind: "signed",
          fileName: (req.file.originalname || "signed-visa-letter.pdf").slice(
            0,
            160,
          ),
        });
      } catch (err) {
        console.error(
          "[tmc-portal][parent/visa-letters/signed-upload] storage error:",
          err.message,
        );
        return res
          .status(502)
          .json({
            error: "Couldn't store the uploaded file. Please try again.",
            code: "STORAGE_FAILED",
          });
      }

      const signedFileName = (
        req.file.originalname || "signed-visa-letter.pdf"
      ).slice(0, 255);
      const updated = await prisma.visaLetterDocument.update({
        where: { id: document.id },
        data: {
          status: "SIGNED_UPLOADED",
          signedFileUrl: stored.url,
          signedFileKey: stored.key,
          signedFileStorage: stored.storage,
          signedFileName,
          signedUploadedAt: new Date(),
          signedUploadedByContactId: Number(req.tmcContact.id),
        },
      });
      if (document.signedFileKey && document.signedFileKey !== stored.key) {
        await visaLetterStore.removeLetter({
          storage: document.signedFileStorage,
          key: document.signedFileKey,
        });
      }

      const generationDocuments = await prisma.visaLetterDocument.findMany({
        where: {
          generationId: document.generationId,
          tenantId: Number(req.portal.tenantId),
        },
        select: { status: true },
      });
      const allSigned =
        generationDocuments.length > 0 &&
        generationDocuments.every((row) => row.status === "SIGNED_UPLOADED");
      await prisma.visaLetterGeneration
        .update({
          where: { id: document.generationId },
          data: { status: allSigned ? "SIGNED_COMPLETE" : "PARTIALLY_SIGNED" },
        })
        .catch(() => {});

      try {
        const staffUserIds = await prisma.user
          .findMany({
            where: {
              tenantId: Number(req.portal.tenantId),
              role: { in: ["ADMIN", "MANAGER"] },
            },
            select: { id: true },
          })
          .then((rows) => rows.map((row) => row.id));
        if (staffUserIds.length > 0) {
          await notifyMany({
            userIds: staffUserIds,
            tenantId: Number(req.portal.tenantId),
            title: "Signed visa letter uploaded",
            message: `${req.tmcContact.name || "A parent"} uploaded ${document.documentType} for application #${document.visaApplicationId}.`,
            type: "info",
            category: "travel_visa",
            link: `/travel/visa/applications/${document.visaApplicationId}`,
            io: req.io || null,
          });
        }
      } catch (notifyErr) {
        console.warn(
          "[tmc-portal][parent/visa-letters/signed-upload] staff notification failed:",
          notifyErr.message,
        );
      }

      writeAudit(
        "VisaLetterDocument",
        "signed.uploaded",
        document.id,
        null,
        Number(req.portal.tenantId),
        {
          visaApplicationId: document.visaApplicationId,
          storage: stored.storage,
          portalContactId: Number(req.tmcContact.id),
        },
        { actorType: "portal" },
      ).catch(() => {});

      return res
        .status(201)
        .json({ letter: projectTmcParentVisaLetter(updated) });
    } catch (err) {
      console.error("[tmc-portal][parent/visa-letters/signed-upload]", err);
      return res.status(500).json({ error: "Failed to upload signed letter" });
    }
  },
);

// Consent terms follow the same authenticated, trip-scoped file flow as visa
// letters. The source PDF is selected by the TMC trip type and is stored in
// the database, so parents always receive the current terms for that trip.
router.get(
  "/parent/consent-forms/:tripId",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const tripId = Number.parseInt(req.params.tripId, 10);
      if (!Number.isInteger(tripId) || tripId <= 0) {
        return res
          .status(400)
          .json({
            error: "tripId must be a positive integer",
            code: "INVALID_TRIP_ID",
          });
      }
      const context = await loadParentConsentContext(req, tripId);
      if (!context)
        return res
          .status(404)
          .json({ error: "Trip not found", code: "TRIP_NOT_FOUND" });
      const terms = await loadBundledTmcConsentTerms(context.tripType);
      return res.json({
        trip: context.trip,
        tripType: context.tripType,
        template: projectTmcConsentTemplate(context.template, terms),
        signedDocument: projectTmcConsentDocument(context.signedDocument),
      });
    } catch (err) {
      console.error("[tmc-portal][parent/consent-forms]", err);
      return res.status(500).json({ error: "Failed to load consent form" });
    }
  },
);

router.get(
  "/parent/consent-forms/:tripId/file",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const tripId = Number.parseInt(req.params.tripId, 10);
      if (!Number.isInteger(tripId) || tripId <= 0) {
        return res
          .status(400)
          .json({
            error: "tripId must be a positive integer",
            code: "INVALID_TRIP_ID",
          });
      }
      const context = await loadParentConsentContext(req, tripId);
      if (!context || !context.template || !context.template.fileBlob) {
        return res
          .status(404)
          .json({ error: "Consent form not found", code: "NOT_FOUND" });
      }
      const rendered = await convertTmcConsentTemplateToPdf(context.template);
      const filename = rendered.filename.replace(/[\r\n"]/g, "");
      res.setHeader("Content-Type", rendered.mimeType);
      res.setHeader(
        "Content-Disposition",
        `${req.query.download === "1" ? "attachment" : "inline"}; filename="${filename}"`,
      );
      return res.send(rendered.buffer);
    } catch (err) {
      console.error("[tmc-portal][parent/consent-forms:file]", err);
      return res.status(500).json({ error: "Failed to open consent form" });
    }
  },
);

// Digital TMC consent capture. This is intentionally separate from the
// multipart document endpoint: a consent form is a structured, immutable
// submission, not a file that the parent must download and upload again.
router.post(
  "/parent/consents",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const tripId = Number.parseInt(req.body?.tripId, 10);
      const documentRequirementId = Number.parseInt(
        req.body?.documentRequirementId,
        10,
      );
      if (!Number.isInteger(tripId) || tripId <= 0) {
        return res
          .status(400)
          .json({
            error: "tripId must be a positive integer",
            code: "INVALID_TRIP_ID",
          });
      }
      if (
        !Number.isInteger(documentRequirementId) ||
        documentRequirementId <= 0
      ) {
        return res
          .status(400)
          .json({
            error: "Choose a consent form requirement",
            code: "DOCUMENT_REQUIREMENT_REQUIRED",
          });
      }

      const accessibleTripIds = await getParentAccessibleTripIds(req);
      if (!accessibleTripIds.includes(tripId)) {
        return res
          .status(404)
          .json({ error: "Trip not found", code: "TRIP_NOT_FOUND" });
      }

      const trip = await prisma.tmcTrip.findFirst({
        where: {
          id: tripId,
          tenantId: Number(req.portal.tenantId),
          status: { not: "cancelled" },
        },
        select: {
          id: true,
          destination: true,
          tripType: true,
          consentTerms: true,
          documentRequirements: {
            where: { required: true },
            orderBy: { id: "asc" },
          },
        },
      });
      if (!trip)
        return res
          .status(404)
          .json({ error: "Trip not found", code: "TRIP_NOT_FOUND" });

      const requirement = (trip.documentRequirements || []).find(
        (row) => row.id === documentRequirementId,
      );
      if (!requirement) {
        return res.status(400).json({
          error:
            "This consent form requirement is not available for the selected trip",
          code: "DOCUMENT_REQUIREMENT_NOT_FOUND",
        });
      }
      if (normalizeCaptureMode(requirement.captureMode) !== "digital_consent") {
        return res.status(400).json({
          error:
            "This requirement accepts a file upload, not a digital consent submission",
          code: "DIGITAL_CONSENT_NOT_ENABLED",
        });
      }

      const answers = buildTmcConsentAnswers(req.body, req.tmcContact);
      const requiredAnswerKeys = [
        "parentName",
        "participantName",
        "relationship",
        "signatureName",
      ];
      const missingField = requiredAnswerKeys.find((key) => !answers[key]);
      if (missingField) {
        return res.status(400).json({
          error: "Complete all required consent fields before submitting",
          code: "CONSENT_FIELDS_REQUIRED",
          field: missingField,
        });
      }
      const agreedToTerms =
        req.body?.agreedToTerms === true ||
        String(req.body?.agreedToTerms || "").toLowerCase() === "true";
      if (!agreedToTerms) {
        return res.status(400).json({
          error: "You must agree to the terms and conditions before submitting",
          code: "CONSENT_TERMS_REQUIRED",
        });
      }

      const existing = await prisma.tmcParentDocument.findFirst({
        where: {
          tenantId: Number(req.portal.tenantId),
          parentContactId: Number(req.tmcContact.id),
          tripId,
          documentRequirementId,
          captureMode: "digital_consent",
          status: { not: "rejected" },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          documentType: true,
          documentRequirementId: true,
          captureMode: true,
          filename: true,
          fileSize: true,
          mimeType: true,
          status: true,
          notes: true,
          signatureName: true,
          agreedAt: true,
          uploadedAt: true,
          createdAt: true,
          tripId: true,
        },
      });
      if (existing) {
        return res.json({
          alreadySubmitted: true,
          document: projectTmcParentDocument(existing, trip),
        });
      }

      const now = new Date();
      const approvedTerms =
        String(trip.consentTerms || "").trim() ||
        (await loadBundledTmcConsentTerms(trip.tripType));
      const termsSnapshot =
        sanitizeText(
          parentConsentTerms(requirement, approvedTerms, trip.consentTerms),
        ) || DEFAULT_TMC_CONSENT_TERMS;
      const document = await prisma.tmcParentDocument.create({
        data: {
          tenantId: Number(req.portal.tenantId),
          parentContactId: Number(req.tmcContact.id),
          tripId,
          documentRequirementId: requirement.id,
          documentType: String(requirement.docType || "Consent form")
            .trim()
            .slice(0, 255),
          captureMode: "digital_consent",
          filename: "digital-consent.json",
          fileUrl: null,
          fileBlob: null,
          fileSize: null,
          mimeType: "application/json",
          storage: null,
          storageKey: null,
          status: "in_review",
          notes: null,
          answersJson: JSON.stringify(answers),
          termsSnapshot,
          signatureName: answers.signatureName,
          agreedAt: now,
          uploadedAt: now,
        },
        select: {
          id: true,
          documentType: true,
          documentRequirementId: true,
          captureMode: true,
          filename: true,
          fileSize: true,
          mimeType: true,
          status: true,
          notes: true,
          signatureName: true,
          agreedAt: true,
          uploadedAt: true,
          createdAt: true,
          tripId: true,
        },
      });

      if (prisma.tripParticipant?.updateMany) {
        await prisma.tripParticipant.updateMany({
          where: {
            tripId,
            parentEmail: String(req.tmcContact.email || "")
              .trim()
              .toLowerCase(),
          },
          data: { consentCapturedAt: now },
        });
      }

      writeAudit(
        "TmcParentDocument",
        "DIGITAL_CONSENT_SUBMITTED",
        document.id,
        null,
        Number(req.portal.tenantId),
        {
          tripId,
          documentRequirementId,
          parentContactId: Number(req.tmcContact.id),
          signatureName: answers.signatureName,
          agreedAt: now.toISOString(),
        },
        { actorType: "portal" },
      ).catch(() => {});

      return res.status(201).json({
        alreadySubmitted: false,
        document: projectTmcParentDocument(document, trip),
      });
    } catch (err) {
      console.error("[tmc-portal][parent/consents]", err);
      return res
        .status(500)
        .json({ error: "Failed to submit digital consent" });
    }
  },
);

// Parent travel documents. Every parent-uploaded file uses the private
// visa-document store, which selects OCI when configured and local disk when
// cloud storage is unavailable. Legacy database-backed consent images remain
// readable through the same authenticated, owner-scoped routes.
router.get(
  "/parent/documents",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const tenantId = Number(req.portal.tenantId);
      const parentContactId = Number(req.tmcContact.id);
      const accessibleTripIds = await getParentAccessibleTripIds(req);
      const [documents, trips] = await Promise.all([
        prisma.tmcParentDocument.findMany({
          where: { tenantId, parentContactId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            id: true,
            documentType: true,
            documentRequirementId: true,
            captureMode: true,
            filename: true,
            fileSize: true,
            mimeType: true,
            status: true,
            notes: true,
            signatureName: true,
            agreedAt: true,
            uploadedAt: true,
            createdAt: true,
            tripId: true,
          },
        }),
        accessibleTripIds.length
          ? prisma.tmcTrip.findMany({
              where: {
                tenantId,
                id: { in: accessibleTripIds },
                status: { not: "cancelled" },
              },
              select: {
                id: true,
                tripCode: true,
                destination: true,
                tripType: true,
                consentTerms: true,
                departDate: true,
                returnDate: true,
                documentRequirements: {
                  where: { required: true },
                  orderBy: { id: "asc" },
                },
              },
            })
          : [],
      ]);
      const tripById = new Map(trips.map((trip) => [trip.id, trip]));
      const documentRequirements = (
        await Promise.all(
          trips.map(async (trip) => {
            const hasDigitalConsent = (trip.documentRequirements || []).some(
              (requirement) =>
                normalizeCaptureMode(requirement.captureMode) ===
                "digital_consent",
            );
            const consentTerms = hasDigitalConsent
              ? String(trip.consentTerms || "").trim() ||
                (await loadBundledTmcConsentTerms(trip.tripType))
              : "";
            return (trip.documentRequirements || []).map((requirement) => ({
              ...projectTmcParentRequirement(
                requirement,
                consentTerms,
                trip.consentTerms,
              ),
              tripId: trip.id,
            }));
          }),
        )
      ).flat();
      res.json({
        documents: documents.map((document) =>
          projectTmcParentDocument(document, tripById.get(document.tripId)),
        ),
        documentRequirements,
      });
    } catch (err) {
      console.error("[tmc-portal][parent/documents]", err);
      res.status(500).json({ error: "Failed to load parent documents" });
    }
  },
);

router.get(
  "/parent/documents/:documentId/consent",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const documentId = Number(req.params.documentId);
      if (!Number.isInteger(documentId) || documentId <= 0) {
        return res
          .status(400)
          .json({
            error: "documentId must be a positive integer",
            code: "INVALID_DOCUMENT_ID",
          });
      }
      const document = await prisma.tmcParentDocument.findFirst({
        where: {
          id: documentId,
          tenantId: Number(req.portal.tenantId),
          parentContactId: Number(req.tmcContact.id),
        },
        select: {
          id: true,
          documentType: true,
          captureMode: true,
          status: true,
          notes: true,
          answersJson: true,
          termsSnapshot: true,
          signatureName: true,
          agreedAt: true,
          uploadedAt: true,
          tripId: true,
        },
      });
      if (!document)
        return res
          .status(404)
          .json({ error: "Document not found", code: "NOT_FOUND" });
      if (normalizeCaptureMode(document.captureMode) !== "digital_consent") {
        return res
          .status(400)
          .json({
            error: "This document is not a digital consent form",
            code: "NOT_DIGITAL_CONSENT",
          });
      }
      return res.json({ consent: projectTmcParentConsentDocument(document) });
    } catch (err) {
      console.error("[tmc-portal][parent/documents:consent]", err);
      return res.status(500).json({ error: "Failed to load consent details" });
    }
  },
);

router.post(
  "/parent/documents",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  tmcParentDocumentUploadHandler,
  async (req, res) => {
    try {
      if (!req.file || !req.file.buffer) {
        return res
          .status(400)
          .json({
            error: "Please choose a document to upload",
            code: "NO_FILE",
          });
      }
      if (
        req.body?.tripId === undefined ||
        String(req.body.tripId).trim() === ""
      ) {
        return res.status(400).json({
          error: "Select the related trip before uploading a document",
          code: "TRIP_REQUIRED",
        });
      }
      const tripId = Number(req.body.tripId);
      if (!Number.isInteger(tripId) || tripId <= 0) {
        return res
          .status(400)
          .json({
            error: "tripId must be a positive integer",
            code: "INVALID_TRIP_ID",
          });
      }
      const accessibleTripIds = await getParentAccessibleTripIds(req);
      if (!accessibleTripIds.includes(tripId)) {
        return res
          .status(404)
          .json({ error: "Trip not found", code: "TRIP_NOT_FOUND" });
      }
      const trip = await prisma.tmcTrip.findFirst({
        where: { id: tripId, tenantId: Number(req.portal.tenantId) },
        select: {
          id: true,
          documentRequirements: {
            where: { required: true },
            orderBy: { id: "asc" },
          },
        },
      });
      if (!trip)
        return res
          .status(404)
          .json({ error: "Trip not found", code: "TRIP_NOT_FOUND" });
      const documentRequirementId = Number(req.body?.documentRequirementId);
      if (
        !Number.isInteger(documentRequirementId) ||
        documentRequirementId <= 0
      ) {
        return res
          .status(400)
          .json({
            error: "Choose a document requirement for this trip",
            code: "DOCUMENT_REQUIREMENT_REQUIRED",
          });
      }
      const requirement = (trip.documentRequirements || []).find(
        (row) => row.id === documentRequirementId,
      );
      if (!requirement) {
        return res.status(400).json({
          error:
            "This document requirement is not available for the selected trip",
          code: "DOCUMENT_REQUIREMENT_NOT_FOUND",
        });
      }
      if (normalizeCaptureMode(requirement.captureMode) === "digital_consent") {
        return res.status(400).json({
          error:
            "Complete this consent form in the parent portal instead of uploading a file",
          code: "DIGITAL_CONSENT_USE_FORM",
        });
      }
      const acceptedFileTypes = normalizeAcceptedFileTypes(
        requirement.acceptedFileTypes,
      );
      if (!acceptedFileTypeMatches(req.file, acceptedFileTypes)) {
        return res.status(400).json({
          error: `This trip accepts: ${acceptedFileTypes.join(", ")}`,
          code: "UNSUPPORTED_FILE_TYPE_FOR_DOCUMENT",
          acceptedFileTypes,
        });
      }
      const documentType = String(
        requirement.docType || "Travel document",
      ).trim();
      let stored;
      try {
        stored = await visaDocStore.storeDoc(
          req.file.buffer,
          req.file.mimetype,
        );
      } catch (err) {
        console.error(
          "[tmc-portal][parent/documents:upload] storage error:",
          err.message,
        );
        return res
          .status(502)
          .json({
            error: "Couldn't store the uploaded file. Please try again.",
            code: "STORAGE_FAILED",
          });
      }

      const document = await prisma.tmcParentDocument.create({
        data: {
          tenantId: Number(req.portal.tenantId),
          parentContactId: Number(req.tmcContact.id),
          tripId,
          documentRequirementId: requirement.id,
          documentType,
          captureMode: "file",
          filename: (req.file.originalname || "travel-document").slice(0, 255),
          fileUrl: stored.url,
          fileBlob: null,
          fileSize: req.file.size || null,
          mimeType: req.file.mimetype || null,
          storage: stored.storage,
          storageKey: stored.key,
          status: "in_review",
          uploadedAt: new Date(),
        },
        select: {
          id: true,
          documentType: true,
          documentRequirementId: true,
          captureMode: true,
          filename: true,
          fileSize: true,
          mimeType: true,
          status: true,
          notes: true,
          signatureName: true,
          agreedAt: true,
          uploadedAt: true,
          createdAt: true,
          tripId: true,
        },
      });
      return res
        .status(201)
        .json({ document: projectTmcParentDocument(document) });
    } catch (err) {
      console.error("[tmc-portal][parent/documents:upload]", err);
      return res.status(500).json({ error: "Failed to upload document" });
    }
  },
);

router.get(
  "/parent/documents/:documentId/file",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const documentId = Number(req.params.documentId);
      if (!Number.isInteger(documentId) || documentId <= 0) {
        return res
          .status(400)
          .json({
            error: "documentId must be a positive integer",
            code: "INVALID_DOCUMENT_ID",
          });
      }
      const document = await prisma.tmcParentDocument.findFirst({
        where: {
          id: documentId,
          tenantId: Number(req.portal.tenantId),
          parentContactId: Number(req.tmcContact.id),
        },
        select: {
          id: true,
          captureMode: true,
          documentType: true,
          fileBlob: true,
          fileUrl: true,
          storage: true,
          storageKey: true,
          mimeType: true,
          filename: true,
          answersJson: true,
          termsSnapshot: true,
          signatureName: true,
          agreedAt: true,
          uploadedAt: true,
          tripId: true,
        },
      });
      if (!document)
        return res
          .status(404)
          .json({ error: "Document not found", code: "NOT_FOUND" });
      if (normalizeCaptureMode(document.captureMode) === "digital_consent") {
        const buffer = await renderTmcDigitalConsentPdf(document);
        res.setHeader("Content-Type", PDF_MIME_TYPE);
        res.setHeader(
          "Content-Disposition",
          `${req.query.download === "1" ? "attachment" : "inline"}; filename="consent-form-${document.id}.pdf"`,
        );
        return res.send(buffer);
      }
      const buffer = document.fileBlob
        ? Buffer.from(document.fileBlob)
        : await visaDocStore.readDocBuffer({
            url: document.fileUrl,
            storage: document.storage,
            key: document.storageKey,
          });
      if (!buffer)
        return res
          .status(404)
          .json({ error: "Document file not found", code: "NOT_FOUND" });
      const filename = String(document.filename || "travel-document").replace(
        /[\r\n"]/g,
        "",
      );
      res.setHeader(
        "Content-Type",
        document.mimeType || "application/octet-stream",
      );
      res.setHeader(
        "Content-Disposition",
        `${req.query.download === "1" ? "attachment" : "inline"}; filename="${filename}"`,
      );
      return res.send(buffer);
    } catch (err) {
      console.error("[tmc-portal][parent/documents:file]", err);
      return res.status(500).json({ error: "Failed to open document" });
    }
  },
);

router.get(
  "/parent/documents/:documentId/view-url",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const documentId = Number(req.params.documentId);
      if (!Number.isInteger(documentId) || documentId <= 0) {
        return res
          .status(400)
          .json({
            error: "documentId must be a positive integer",
            code: "INVALID_DOCUMENT_ID",
          });
      }
      const document = await prisma.tmcParentDocument.findFirst({
        where: {
          id: documentId,
          tenantId: Number(req.portal.tenantId),
          parentContactId: Number(req.tmcContact.id),
        },
        select: {
          id: true,
          captureMode: true,
          fileUrl: true,
          storage: true,
          storageKey: true,
          mimeType: true,
          filename: true,
          fileBlob: true,
          answersJson: true,
          termsSnapshot: true,
          signatureName: true,
          agreedAt: true,
          uploadedAt: true,
          tripId: true,
        },
      });
      if (!document)
        return res
          .status(404)
          .json({ error: "Document not found", code: "NOT_FOUND" });

      // Consent forms are rendered from their signed answers and historically
      // had no object-storage key. Materialise the PDF once so the client can
      // use the same short-lived cloud URL flow as uploaded documents.
      if (
        normalizeCaptureMode(document.captureMode) === "digital_consent" &&
        !document.fileUrl &&
        !document.storageKey
      ) {
        const pdfBuffer = await renderTmcDigitalConsentPdf(document);
        const stored = await visaDocStore.storeDoc(pdfBuffer, PDF_MIME_TYPE);
        await prisma.tmcParentDocument.update({
          where: { id: document.id },
          data: {
            fileUrl: stored.url,
            storage: stored.storage,
            storageKey: stored.key,
            mimeType: PDF_MIME_TYPE,
            filename: `consent-form-${document.id}.pdf`,
          },
        });
        document.fileUrl = stored.url;
        document.storage = stored.storage;
        document.storageKey = stored.key;
      }
      const url = await visaDocStore.resolveViewUrl({
        attachmentUrl: document.fileUrl,
        attachmentStorage: document.storage,
        attachmentKey: document.storageKey,
      });
      if (!url)
        return res
          .status(404)
          .json({ error: "Document not found", code: "NOT_FOUND" });
      return res.json({ url, expiresIn: visaDocStore.DEFAULT_VIEW_TTL_SEC });
    } catch (err) {
      console.error("[tmc-portal][parent/documents:view-url]", err);
      return res.status(500).json({ error: "Failed to open document" });
    }
  },
);

// Parent customer reviews. Only completed trips that belong to the logged-in
// parent are returned; this prevents a parent who shares a teacher from
// reviewing another parent's trip registration.
router.get(
  "/parent/reviews",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const tenantId = Number(req.portal.tenantId);
      const parentContactId = Number(req.tmcContact.id);
      const email = String(req.tmcContact.email || "")
        .trim()
        .toLowerCase();
      const [parentLinks, participantRows] = await Promise.all([
        prisma.tmcParentTrip.findMany({
          where: { tenantId, parentContactId },
          select: { tripId: true },
        }),
        email
          ? prisma.tripParticipant.findMany({
              where: { parentEmail: email, trip: { tenantId } },
              select: { tripId: true },
            })
          : [],
      ]);
      const tripIds = [
        ...new Set([
          ...parentLinks
            .map((row) => Number(row.tripId))
            .filter((id) => Number.isInteger(id) && id > 0),
          ...participantRows
            .map((row) => Number(row.tripId))
            .filter((id) => Number.isInteger(id) && id > 0),
        ]),
      ];
      if (!tripIds.length) return res.json({ trips: [] });

      const trips = await prisma.tmcTrip.findMany({
        where: { tenantId, id: { in: tripIds }, status: "completed" },
        orderBy: [{ returnDate: "desc" }, { id: "desc" }],
        select: {
          id: true,
          tripCode: true,
          destination: true,
          tripType: true,
          departDate: true,
          returnDate: true,
          status: true,
        },
      });
      const reviews = await prisma.travelTripReview.findMany({
        where: {
          tenantId,
          tmcTripId: { in: trips.map((trip) => trip.id) },
          contactId: parentContactId,
        },
        orderBy: { submittedAt: "desc" },
        select: {
          id: true,
          tmcTripId: true,
          status: true,
          overallRating: true,
          answersJson: true,
          submittedAt: true,
        },
      });
      const reviewByTrip = new Map(
        reviews.map((review) => [review.tmcTripId, review]),
      );
      res.json({
        trips: trips.map((trip) => ({
          ...trip,
          review: parentReviewShape(reviewByTrip.get(trip.id)),
          reviewSubmitted: reviewByTrip.has(trip.id),
        })),
      });
    } catch (err) {
      console.error("[tmc-portal][parent/reviews]", err);
      res.status(500).json({ error: "Failed to load parent reviews" });
    }
  },
);

router.get(
  "/parent/reviews/:tripId",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const trip = await loadParentReviewTrip(req, res);
      if (!trip) return;
      const review = await prisma.travelTripReview.findFirst({
        where: {
          tenantId: Number(req.portal.tenantId),
          tmcTripId: trip.id,
          contactId: Number(req.tmcContact.id),
        },
        select: {
          id: true,
          tmcTripId: true,
          status: true,
          overallRating: true,
          answersJson: true,
          submittedAt: true,
        },
      });
      res.json({
        trip,
        form: buildParentForm(trip.destination),
        review: parentReviewShape(review),
        alreadySubmitted: review?.status === "submitted",
      });
    } catch (err) {
      console.error("[tmc-portal][parent/review-get]", err);
      res.status(500).json({ error: "Failed to load parent review" });
    }
  },
);

router.post(
  "/parent/trips/:tripId/review",
  verifyPortalToken,
  requireTmcTenant,
  requireParent,
  async (req, res) => {
    try {
      const trip = await loadParentReviewTrip(req, res);
      if (!trip) return;
      const { ok, errors, overallRating, clean } = validateParentSubmission(
        req.body && req.body.answers,
      );
      if (!ok)
        return res.status(400).json({
          error: "Please complete your rating and experience",
          code: "INVALID_REVIEW",
          errors,
        });

      const tenantId = Number(req.portal.tenantId);
      const contactId = Number(req.tmcContact.id);
      const existing = await prisma.travelTripReview.findFirst({
        where: { tenantId, tmcTripId: trip.id, contactId },
        select: { id: true, status: true },
      });
      if (existing?.status === "submitted") {
        return res.status(409).json({
          error: "You've already reviewed this trip — thank you!",
          code: "ALREADY_SUBMITTED",
        });
      }

      const data = {
        status: "submitted",
        overallRating,
        answersJson: JSON.stringify(clean),
        submittedAt: new Date(),
      };
      if (existing) {
        await prisma.travelTripReview.update({
          where: { id: existing.id },
          data,
        });
      } else {
        await prisma.travelTripReview.create({
          data: {
            tenantId,
            tmcTripId: trip.id,
            contactId,
            token: crypto.randomBytes(24).toString("base64url"),
            ...data,
          },
        });
      }

      let externalReview = null;
      try {
        externalReview = await buildExternalReviewCta({
          tenantId,
          destination: trip.destination,
          overallRating,
          answers: clean,
        });
      } catch (err) {
        // A sentiment/settings provider outage must not turn a saved review
        // into a failed submission. The parent still gets the in-app thank-you.
        console.warn("[tmc-portal][parent/review-external]", err.message);
      }
      res.status(201).json({ ok: true, overallRating, externalReview });
    } catch (err) {
      console.error("[tmc-portal][parent/review-submit]", err);
      res.status(500).json({ error: "Failed to submit parent review" });
    }
  },
);

module.exports = router;
