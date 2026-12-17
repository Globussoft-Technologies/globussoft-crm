/**
 * Unit tests for backend/lib/permissionCatalog.js.
 *
 * The catalog is the source of truth for RBAC permission validation.
 * Two contracts pinned here:
 *   1. UNION catalog (PERMISSION_CATALOG / getCatalog / isValidPermission)
 *      stays the validation surface — accepts any cross-vertical perm so
 *      legacy RolePermission rows (e.g. travel tenant carrying a stale
 *      `patients.read` grant) don't reject at validate time.
 *   2. VERTICAL-FILTERED catalogs (getCatalogForVertical /
 *      getGroupedCatalogForVertical) drive /api/roles/catalog so the
 *      Roles & Permissions matrix on a travel tenant only shows
 *      COMMON + TRAVEL modules and a wellness tenant only shows
 *      COMMON + WELLNESS. Generic tenants see COMMON + GENERIC.
 *
 * Added 2026-06-15 alongside the Phase 1 vertical-aware refactor.
 */

import { describe, it, expect } from 'vitest';
import {
  PERMISSION_CATALOG,
  PERMISSION_DOMAINS,
  COMMON_MODULES,
  GENERIC_MODULES,
  WELLNESS_MODULES,
  TRAVEL_MODULES,
  PERMISSION_CATALOG_GENERIC,
  PERMISSION_CATALOG_WELLNESS,
  PERMISSION_CATALOG_TRAVEL,
  isValidPermission,
  isValidPermissionForVertical,
  validatePermissionForVertical,
  getModules,
  getActions,
  getCatalog,
  getGroupedCatalog,
  getCatalogForVertical,
  getGroupedCatalogForVertical,
} from '../../lib/permissionCatalog.js';

describe('PERMISSION_CATALOG shape', () => {
  it('exposes COMMON, GENERIC, WELLNESS, and TRAVEL module maps', () => {
    expect(typeof COMMON_MODULES).toBe('object');
    expect(typeof GENERIC_MODULES).toBe('object');
    expect(typeof WELLNESS_MODULES).toBe('object');
    expect(typeof TRAVEL_MODULES).toBe('object');
    expect(Object.keys(COMMON_MODULES).length).toBeGreaterThan(0);
    expect(Object.keys(GENERIC_MODULES).length).toBeGreaterThan(0);
    expect(Object.keys(WELLNESS_MODULES).length).toBeGreaterThan(0);
    expect(Object.keys(TRAVEL_MODULES).length).toBeGreaterThan(0);
  });

  it('union catalog is the merge of common + generic + wellness + travel modules', () => {
    const unionKeys = new Set(Object.keys(PERMISSION_CATALOG));
    for (const k of Object.keys(COMMON_MODULES)) expect(unionKeys.has(k)).toBe(true);
    for (const k of Object.keys(GENERIC_MODULES)) expect(unionKeys.has(k)).toBe(true);
    for (const k of Object.keys(WELLNESS_MODULES)) expect(unionKeys.has(k)).toBe(true);
    for (const k of Object.keys(TRAVEL_MODULES)) expect(unionKeys.has(k)).toBe(true);
  });

  it('every module entry maps to an array of action strings', () => {
    for (const [module, actions] of Object.entries(PERMISSION_CATALOG)) {
      expect(typeof module).toBe('string');
      expect(Array.isArray(actions)).toBe(true);
      for (const a of actions) expect(typeof a).toBe('string');
    }
  });

  it('PERMISSION_DOMAINS references only catalog modules', () => {
    for (const { modules } of PERMISSION_DOMAINS) {
      for (const m of modules) {
        expect(
          PERMISSION_CATALOG[m],
          `domain references unknown module ${m}`,
        ).toBeDefined();
      }
    }
  });

  it('catalogs the exact Wellness Holidays and Working Hours route actions', () => {
    const wellness = getCatalogForVertical('wellness');

    expect(wellness.wellness_holidays).toEqual(['read', 'write', 'delete']);
    expect(wellness.wellness_working_hours).toEqual(['read', 'update']);
    expect(isValidPermissionForVertical('wellness_holidays', 'write', 'wellness')).toBe(true);
    expect(isValidPermissionForVertical('wellness_working_hours', 'update', 'wellness')).toBe(true);
    expect(isValidPermissionForVertical('wellness_holidays', 'write', 'generic')).toBe(false);
  });

  it('exposes one independently assignable permission module per Attendance tab', () => {
    const wellness = getCatalogForVertical('wellness');
    expect(wellness.wellness_attendance).toEqual(['read', 'write']);
    expect(wellness.wellness_attendance_dashboard).toEqual(['read']);
    expect(wellness.wellness_attendance_regularization).toEqual(['read', 'manage']);

    const attendance = getGroupedCatalogForVertical('wellness')
      .find((domain) => domain.domain === 'Attendance');
    expect(attendance.modules.map((module) => module.module)).toEqual([
      'wellness_attendance',
      'wellness_attendance_dashboard',
      'wellness_attendance_regularization',
    ]);
  });
});

describe('isValidPermission (union surface)', () => {
  it('keeps shared WhatsApp out of Wellness while retaining its four page permissions', () => {
    const wellness = getCatalogForVertical('wellness');
    expect(getCatalogForVertical('generic').whatsapp).toContain('write');
    expect(wellness.whatsapp).toBeUndefined();
    for (const pageModule of [
      'wellness_whatsapp_chatbox',
      'wellness_whatsapp_campaigns',
      'wellness_whatsapp_templates',
      'wellness_whatsapp_automations',
    ]) {
      expect(wellness[pageModule]).toContain('read');
    }
    expect(wellness.wellness_whatsapp_automations).toContain('write');
    expect(isValidPermissionForVertical('whatsapp', 'read', 'wellness')).toBe(false);
    expect(isValidPermission('whatsapp', 'write')).toBe(true);
  });

  it('exposes payment-link writes to wellness role presets', () => {
    expect(getCatalogForVertical('wellness').payments).toContain('write');
    expect(isValidPermissionForVertical('payments', 'write', 'wellness')).toBe(true);
  });

  it('exposes Wellness report actions so custom roles can receive them', () => {
    expect(getCatalogForVertical('wellness').wellness_reports).toEqual([
      'read', 'write', 'delete', 'export',
    ]);
    expect(getCatalogForVertical('generic').wellness_reports).toBeUndefined();
    expect(isValidPermissionForVertical('wellness_reports', 'read', 'wellness')).toBe(true);
    expect(isValidPermissionForVertical('wellness_reports', 'read', 'generic')).toBe(false);
  });

  it('allows independent Wellness Drug Catalogue writes without prescribing grants', () => {
    expect(getCatalogForVertical('wellness').wellness_drugs).toEqual(['read', 'write']);
    expect(isValidPermissionForVertical('wellness_drugs', 'write', 'wellness')).toBe(true);
    expect(isValidPermissionForVertical('wellness_drugs', 'write', 'generic')).toBe(false);
  });

  it('accepts cross-vertical permissions regardless of tenant', () => {
    // The validation surface is intentionally the union — a wellness perm
    // must remain valid even on a travel tenant so a stale RolePermission
    // row (e.g. legacy migration artifact) doesn't reject at validate
    // time. The UI hides such rows via the vertical-filtered endpoint.
    expect(isValidPermission('patients', 'read')).toBe(true);
    expect(isValidPermission('itineraries', 'read')).toBe(true);
    expect(isValidPermission('contacts', 'read')).toBe(true);
  });

  it('rejects unknown module or action', () => {
    expect(isValidPermission('unknown_module', 'read')).toBe(false);
    expect(isValidPermission('contacts', 'evil')).toBe(false);
    expect(isValidPermission('', '')).toBe(false);
  });
});

describe('getModules / getActions', () => {
  it('getModules returns every union catalog key', () => {
    const modules = getModules();
    expect(modules).toEqual(Object.keys(PERMISSION_CATALOG));
  });

  it('getActions returns the action array for a known module', () => {
    expect(getActions('contacts')).toContain('read');
    expect(getActions('contacts')).toContain('write');
  });

  it('getActions returns [] for unknown module', () => {
    expect(getActions('not-a-module')).toEqual([]);
  });
});

describe('getCatalog (back-compat union)', () => {
  it('returns a deep clone (mutations do not affect source)', () => {
    const c = getCatalog();
    c.contacts.push('hacked');
    expect(PERMISSION_CATALOG.contacts).not.toContain('hacked');
  });
});

describe('getGroupedCatalog (back-compat union grouping)', () => {
  it('returns one entry per domain with non-empty modules', () => {
    const grouped = getGroupedCatalog();
    expect(Array.isArray(grouped)).toBe(true);
    for (const g of grouped) {
      expect(typeof g.domain).toBe('string');
      expect(Array.isArray(g.modules)).toBe(true);
      expect(g.modules.length).toBeGreaterThan(0);
      for (const m of g.modules) {
        expect(typeof m.module).toBe('string');
        expect(Array.isArray(m.actions)).toBe(true);
      }
    }
  });

  it('includes modules from every vertical (union shape)', () => {
    const grouped = getGroupedCatalog();
    const allModules = new Set();
    for (const g of grouped) for (const m of g.modules) allModules.add(m.module);
    expect(allModules.has('contacts')).toBe(true); // common
    expect(allModules.has('patients')).toBe(true); // wellness
    expect(allModules.has('itineraries')).toBe(true); // travel
  });
});

describe('getCatalogForVertical (vertical-aware filtering)', () => {
  it('wellness vertical = COMMON_MODULES + WELLNESS_MODULES', () => {
    const cat = getCatalogForVertical('wellness');
    // Common is in
    expect(cat.contacts).toBeDefined();
    expect(cat.invoices).toBeDefined();
    // Wellness is in
    expect(cat.patients).toBeDefined();
    expect(cat.appointments).toBeDefined();
    expect(cat.appointments).toContain('ai_call');
    expect(cat.appointments).toContain('manual_call');
    expect(cat.prescriptions).toBeDefined();
    expect(cat.wellness_my_packages).toEqual(['read']);
    // Travel is OUT
    expect(cat.itineraries).toBeUndefined();
    expect(cat.suppliers).toBeUndefined();
    expect(cat.tmc_catalogue).toBeUndefined();
  });

  it('travel vertical = COMMON_MODULES + TRAVEL_MODULES', () => {
    const cat = getCatalogForVertical('travel');
    // Common is in
    expect(cat.contacts).toBeDefined();
    expect(cat.invoices).toBeDefined();
    // Travel is in
    expect(cat.itineraries).toBeDefined();
    expect(cat.suppliers).toBeDefined();
    expect(cat.tmc_catalogue).toBeDefined();
    expect(cat.teacher_onboarding).toEqual(['read', 'update']);
    expect(cat.public_links).toEqual(['read']);
    expect(cat.passport).toBeDefined();
    expect(cat.visa).toBeDefined();
    // Wellness is OUT
    expect(cat.patients).toBeUndefined();
    expect(cat.appointments).toBeUndefined();
    expect(cat.prescriptions).toBeUndefined();
    expect(cat.gift_cards).toBeUndefined();
    expect(cat.wellness_my_packages).toBeUndefined();
  });

  it('keeps TMC teacher onboarding permissions exclusive to the Travel catalog', () => {
    expect(getCatalogForVertical('travel').teacher_onboarding).toEqual(['read', 'update']);
    const travelModules = getGroupedCatalogForVertical('travel')
      .flatMap((domain) => domain.modules.map((entry) => entry.module));
    expect(travelModules).toContain('teacher_onboarding');
    expect(getCatalogForVertical('generic').teacher_onboarding).toBeUndefined();
    expect(getCatalogForVertical('wellness').teacher_onboarding).toBeUndefined();
    expect(validatePermissionForVertical('teacher_onboarding', 'read', 'travel')).toEqual({ ok: true });
    expect(validatePermissionForVertical('teacher_onboarding', 'update', 'travel')).toEqual({ ok: true });
    expect(validatePermissionForVertical('teacher_onboarding', 'read', 'generic').code).toBe('INVALID_MODULE');
    expect(validatePermissionForVertical('teacher_onboarding', 'read', 'wellness').code).toBe('INVALID_MODULE');
  });

  it('keeps reusable public links permissions exclusive to the Travel catalog', () => {
    expect(getCatalogForVertical('travel').public_links).toEqual(['read']);
    const travelModules = getGroupedCatalogForVertical('travel')
      .flatMap((domain) => domain.modules.map((entry) => entry.module));
    expect(travelModules).toContain('public_links');
    expect(getCatalogForVertical('generic').public_links).toBeUndefined();
    expect(getCatalogForVertical('wellness').public_links).toBeUndefined();
    expect(validatePermissionForVertical('public_links', 'read', 'travel')).toEqual({ ok: true });
    expect(validatePermissionForVertical('public_links', 'read', 'generic').code).toBe('INVALID_MODULE');
  });

  it('keeps appointment calling permissions wellness-only', () => {
    expect(isValidPermissionForVertical('appointments', 'ai_call', 'wellness')).toBe(true);
    expect(isValidPermissionForVertical('appointments', 'manual_call', 'wellness')).toBe(true);
    expect(isValidPermissionForVertical('appointments', 'ai_call', 'generic')).toBe(false);
    expect(isValidPermissionForVertical('appointments', 'manual_call', 'travel')).toBe(false);
  });

  it('generic / unknown vertical = COMMON_MODULES + GENERIC_MODULES', () => {
    const generic = getCatalogForVertical('generic');
    const unknown = getCatalogForVertical('made-up');
    const nullV = getCatalogForVertical(null);
    for (const cat of [generic, unknown, nullV]) {
      expect(cat.contacts).toBeDefined();
      expect(cat.invoices).toBeDefined();
      expect(cat.web_forms).toBeDefined();
      expect(cat.workflows).toEqual(['read', 'write', 'update', 'delete', 'manage']);
      expect(cat.patients).toBeUndefined();
      expect(cat.wellness_my_packages).toBeUndefined();
      expect(cat.itineraries).toBeUndefined();
    }
    expect(Object.keys(generic).length).toBe(
      Object.keys(COMMON_MODULES).length + Object.keys(GENERIC_MODULES).length,
    );
  });

  it('keeps generic page modules out of other catalogs except shared calendar', () => {
    for (const vertical of ['wellness', 'travel']) {
      const cat = getCatalogForVertical(vertical);
      for (const module of Object.keys(GENERIC_MODULES)) {
        if (vertical === 'wellness' && module === 'calendar') continue;
        if (vertical === 'travel' && module === 'commission_profiles') continue;
        expect(cat[module], `${module} leaked into ${vertical}`).toBeUndefined();
      }
    }
    expect(getCatalogForVertical('wellness').calendar).toEqual(['read', 'write']);
    expect(getCatalogForVertical('wellness').workflows).toBeUndefined();
    expect(getCatalogForVertical('travel').workflows).toBeUndefined();
  });

  it('exposes Lead Trash read and restore permissions only in Generic CRM', () => {
    expect(getCatalogForVertical('generic').lead_trash).toEqual(['read', 'update']);
    expect(getCatalogForVertical('wellness').lead_trash).toBeUndefined();
    expect(getCatalogForVertical('travel').lead_trash).toBeUndefined();
    expect(getGroupedCatalogForVertical('generic').find((group) => group.domain === 'Generic CRM Pages')
      .modules.map((entry) => entry.module)).toContain('lead_trash');
  });

  it('matches the bundled PERMISSION_CATALOG_* constants', () => {
    expect(Object.keys(getCatalogForVertical('wellness')).sort()).toEqual(
      Object.keys(PERMISSION_CATALOG_WELLNESS).sort(),
    );
    expect(Object.keys(getCatalogForVertical('travel')).sort()).toEqual(
      Object.keys(PERMISSION_CATALOG_TRAVEL).sort(),
    );
    expect(Object.keys(getCatalogForVertical('generic')).sort()).toEqual(
      Object.keys(PERMISSION_CATALOG_GENERIC).sort(),
    );
  });

  it('returns a deep clone (mutations do not affect source)', () => {
    const cat = getCatalogForVertical('travel');
    cat.itineraries.push('hacked');
    expect(TRAVEL_MODULES.itineraries).not.toContain('hacked');
    expect(PERMISSION_CATALOG.itineraries).not.toContain('hacked');
  });
});

describe('getGroupedCatalogForVertical (vertical-aware grouping)', () => {
  it('wellness grouping omits Travel-* domains', () => {
    const grouped = getGroupedCatalogForVertical('wellness');
    const domains = grouped.map((g) => g.domain);
    expect(domains).toContain('Wellness Clinical');
    expect(domains).toContain('Catalog');
    expect(domains).toContain('Wellness Inventory');
    expect(domains).toContain('Admin & Platform');
    const catalogModules = grouped.find((group) => group.domain === 'Catalog').modules
      .map((module) => module.module);
    expect(catalogModules).toEqual(expect.arrayContaining(['wellness_packages', 'wellness_my_packages']));
    for (const d of domains) {
      expect(d.startsWith('Travel '), `wellness leaked travel domain: ${d}`).toBe(false);
    }
  });

  it('travel grouping omits Wellness-* domains', () => {
    const grouped = getGroupedCatalogForVertical('travel');
    const domains = grouped.map((g) => g.domain);
    expect(domains).toContain('Travel Sales');
    expect(domains).toContain('Travel Itineraries & Trips');
    expect(domains).toContain('Travel Suppliers');
    expect(domains).toContain('Admin & Platform');
    for (const d of domains) {
      expect(d.startsWith('Wellness '), `travel leaked wellness domain: ${d}`).toBe(false);
    }
  });

  it('generic grouping includes generic pages but no wellness or travel domains', () => {
    const grouped = getGroupedCatalogForVertical('generic');
    const domains = grouped.map((g) => g.domain);
    expect(domains).toContain('CRM Core');
    expect(domains).toContain('Admin & Platform');
    expect(domains).toContain('Generic CRM Pages');
    for (const d of domains) {
      expect(d.startsWith('Travel '), `generic leaked travel domain: ${d}`).toBe(false);
      expect(d.startsWith('Wellness '), `generic leaked wellness domain: ${d}`).toBe(false);
    }
  });

  it('every grouped module references a module in the per-vertical catalog', () => {
    for (const vertical of ['wellness', 'travel', 'generic']) {
      const grouped = getGroupedCatalogForVertical(vertical);
      const catalog = getCatalogForVertical(vertical);
      for (const g of grouped) {
        for (const m of g.modules) {
          expect(
            catalog[m.module],
            `${vertical} grouping references unknown module ${m.module}`,
          ).toBeDefined();
        }
      }
    }
  });
});

// Bug 4 — per-vertical strict validation. The route layer wires this
// in behind RBAC_STRICT_VERTICAL_VALIDATION; once enabled, foreign
// perms are rejected at write time. These tests pin the exact error
// shape so frontend toasts + e2e assertions can rely on it.

describe('validatePermissionForVertical (Bug 4)', () => {
  it('accepts common modules on every vertical', () => {
    for (const v of ['generic', 'wellness', 'travel']) {
      expect(validatePermissionForVertical('contacts', 'read', v).ok).toBe(true);
      expect(validatePermissionForVertical('deals', 'write', v).ok).toBe(true);
    }
  });

  it('accepts wellness modules only on wellness vertical', () => {
    expect(validatePermissionForVertical('patients', 'read', 'wellness').ok).toBe(true);
    expect(validatePermissionForVertical('patients', 'read', 'travel').ok).toBe(false);
    expect(validatePermissionForVertical('patients', 'read', 'generic').ok).toBe(false);
  });

  it('accepts travel modules only on travel vertical', () => {
    expect(validatePermissionForVertical('itineraries', 'read', 'travel').ok).toBe(true);
    expect(validatePermissionForVertical('itineraries', 'read', 'wellness').ok).toBe(false);
    expect(validatePermissionForVertical('itineraries', 'read', 'generic').ok).toBe(false);
  });

  it('returns INVALID_MODULE with the spec-pinned error string', () => {
    const r = validatePermissionForVertical('patients', 'read', 'travel');
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INVALID_MODULE');
    expect(r.error).toBe("Module 'patients' is not valid for this tenant");
  });

  it('returns INVALID_ACTION when module ok but action not in catalog', () => {
    const r = validatePermissionForVertical('contacts', 'evil', 'generic');
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INVALID_ACTION');
    expect(r.error).toBe("Action 'evil' is not valid for module 'contacts'");
  });

  it('isValidPermissionForVertical short-circuits to boolean', () => {
    expect(isValidPermissionForVertical('contacts', 'read', 'travel')).toBe(true);
    expect(isValidPermissionForVertical('patients', 'read', 'travel')).toBe(false);
  });

  it('unknown vertical falls through to generic catalog', () => {
    // contacts is in COMMON → valid under generic
    expect(isValidPermissionForVertical('contacts', 'read', 'mars')).toBe(true);
    // patients is wellness-only → invalid under generic
    expect(isValidPermissionForVertical('patients', 'read', 'mars')).toBe(false);
  });
});
