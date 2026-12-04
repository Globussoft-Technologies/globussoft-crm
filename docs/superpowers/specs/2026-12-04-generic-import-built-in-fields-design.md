# Generic CRM import built-in fields

## Intent

Generic CRM's import mapper currently exposes built-in lead columns such as UTM
tracking fields, Campaign, Web Form, Last Updated, and Billing State Code, but
the importer does not recognise all of those targets as native. Unknown targets
fall into custom-field creation, producing duplicate columns and shadowing the
built-in fields.

## Goals

- Make every built-in field shown by the Generic CRM lead-field picker map to its
  existing storage path during CSV/XLSX import.
- Prevent the Generic CRM importer from creating custom definitions for those
  built-in targets.
- Preserve existing update/deduplication behavior.
- Leave Wellness and Travel import behavior unchanged.

## Non-goals

- No schema migration.
- No redesign of the field picker or custom-field system.
- No changes to non-Generic import routes.

## Approaches

1. Add the screenshot fields to the Generic CRM native-target registry and write
   them through existing Contact, Touchpoint, and WebFormSubmission storage.
   This is the recommended, smallest-scope fix.
2. Add new Contact columns for every tracking field. This would duplicate the
   existing attribution model and require a migration, so it is rejected.
3. Hide the fields from import mapping. This avoids duplicate definitions but
   does not satisfy the requirement to import their values, so it is rejected.

## Design

The Generic CRM branch will classify all built-in screenshot keys as native
targets. Direct Contact values will be included in the existing create/update
payload. UTM and tracking values will be written to the existing attribution
records used by the Leads grid; Campaign will use the existing Callified
campaign ID field, and Web Form will reuse an existing tenant web form when the
imported name matches one. No custom definition is created for any built-in
target. If a Web Form name cannot be resolved, its tracking name remains in the
attribution payload without creating a custom field.

Regression tests will cover the native-target classification, no-definition
creation, direct-field updates, and attribution persistence for Generic CRM,
plus a guard that non-Generic behavior remains on the legacy path.
