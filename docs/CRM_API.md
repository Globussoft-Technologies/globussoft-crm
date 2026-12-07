# Globussoft CRM API

Use the [HTTP endpoint catalog](CRM_API_ENDPOINTS.md) to find methods, full paths, request field names, and implementation links across the generic, wellness, travel, and partner APIs. Use the [OpenAPI file](../backend/swagger.yaml) for the authored request and response schemas. A running backend serves Swagger UI at `/api-docs` and a JSON export at `/api-docs/swagger.json` for Postman and other OpenAPI clients.

## Connect to a CRM instance

| Environment | Example origin | API prefix |
| --- | --- | --- |
| Native local backend | `http://localhost:5000` | `/api` |
| Default Docker Compose backend | `http://localhost:3000` | `/api` |
| Hosted CRM | Your deployment's HTTPS origin | `/api` |

The examples use a local backend and shell-style variables. Catalog paths already include `/api`. OpenAPI paths are relative to the selected server URL, which includes that prefix.

```bash
CRM_ORIGIN=http://localhost:5000
curl -sS "$CRM_ORIGIN/api/health"
```

The health response includes `status` and an ISO 8601 `timestamp`. Check the body for `healthy` or `degraded`. The public status feed is available through `GET /api/status`, with incident history and RSS/Atom links in the catalog. [Health handler](../backend/server.js#L2185) · [Status routes](../backend/routes/status.js)

## Authentication and tenant scope

| API surface | Credentials and entry point |
| --- | --- |
| CRM staff | `POST /api/auth/login` issues a session JWT. Send `Authorization: Bearer <token>`. |
| Customer portal | `POST /api/portal/login` issues a portal token for protected customer routes. |
| TMC portal | Teacher and parent routes under `/api/portal/tmc` use portal identity and role checks. Registration and invitation routes have their own inputs. |
| Wellness patient portal | Use phone and OTP through `/api/wellness/portal/login` or the request/verify OTP routes. Send the resulting patient token to protected patient operations. |
| External partners | Send the issued `X-API-Key` to protected `/api/v1/external` endpoints. The partner health operation is public. |
| Voyagr | `POST /api/v1/voyagr/leads` uses a Voyagr-issued `X-API-Key`. |
| Flight plugin | `POST /api/v1/flight-plugin/quotes` uses a scoped partner key. Staff-facing extraction and agent quote operations require a travel staff JWT. |
| SCIM | Send the configured SCIM token as a bearer credential to `/api/scim/v2`. |
| Super admin | `POST /api/super-admin/auth/login` issues a separate bearer token for protected super-admin endpoints. |
| Public pages and callbacks | Follow the route's contract. Access may be anonymous, use a share token, or require the provider's signature or OAuth state. |

The staff session carries tenant and user identity. Tenant scope, vertical, sub-brand access, resource permissions, and subscription eligibility depend on the endpoint. Use the appropriate account for the target organization. Request-body fields such as `tenantId` and `userId` are stripped by global middleware. Routes that support selecting a target use their documented field names. [Server routing and middleware](../backend/server.js) · [API namespacing](API_NAMESPACING.md)

## Sign in and make a request

```bash
curl -sS -X POST "$CRM_ORIGIN/api/auth/login" \
  -H 'Content-Type: application/json' \
  --data '{"email":"operator@example.com","password":"replace-with-password"}'
```

- A successful staff login returns `token` and `user`.
- If the response includes `requires2FA: true`, send `{ "tempToken": "...", "code": "..." }` to `POST /api/auth/2fa/verify` and use the session token from that response.
- If login returns `409` with `TENANT_SELECTION_REQUIRED`, select an organization from the response and resubmit login with its ID in `loginTenantId`.

[Login handler](../backend/routes/auth.js#L1783) · [Two-factor routes](../backend/routes/auth_2fa.js)

```bash
CRM_TOKEN='<token from login>'
curl -sS "$CRM_ORIGIN/api/me" \
  -H "Authorization: Bearer $CRM_TOKEN"

curl -sS "$CRM_ORIGIN/api/contacts?page=1&limit=25" \
  -H "Authorization: Bearer $CRM_TOKEN"
```

For contacts, sending `page` requests an object containing `data`, `total`, `page`, `limit`, `offset`, and `totalPages`. The legacy list call without `page` returns an array in its standard list mode. Other resources have their own pagination and response conventions. Use the resource's aggregate or stats endpoint when you need totals across all pages. [Contacts list handler](../backend/routes/contacts.js#L1637)

## Request and response conventions

- Send JSON writes with `Content-Type: application/json`. The backend applies a content-type guard and has specific exceptions for uploads, webhooks, and other media types.
- For multipart uploads, use the field names specified by the route and let the client set the multipart boundary. File size limits, MIME types, and download permissions vary by endpoint.
- CSV, XLSX, PDF, XML, event streams, and redirects are available on specific routes. Check the response headers before decoding a body. A successful operation may return `204 No Content`.
- Error bodies commonly include `error` and may include a machine-readable `code` or validation details. Handle the HTTP status before parsing the body. Typical statuses include `400` for invalid input, `401` for missing or invalid credentials, `403` for denied access, `404` for missing resources, `409` for conflicts, `415` for unsupported request media, `422` for certain state or validation failures, and `429` for rate limiting.
- Rate limits vary by route and deployment. On `429`, honor `Retry-After` when present. For create and payment calls, check whether the operation already succeeded before retrying after a timeout.

## Files and realtime

- **Files.** Upload and download endpoints appear in the catalog alongside their owning resources. The server also serves stored files and brochure assets through mounted paths with resource-specific access checks. Use the URL returned by the API. [File upload routes](../backend/routes/file-uploads.js) · [File serving middleware](../backend/server.js#L2094)
- **Socket.IO.** CRM connections can pass the staff token through handshake auth as `{ token }`. The backend uses the authenticated session for private notifications and applicable presence events. [Socket.IO setup](../backend/server.js#L647)
- **WebSockets and event streams.** The Callified agent and Tally connector use separate WebSocket upgrade endpoints. Travel brochure jobs expose server-sent progress events. Use each integration's transport and credentials. [WebSocket entry points](../backend/server.js#L566) · [Brochure stream handler](../backend/routes/travel_brochures.js#L559)

## Integration references

| Integration | Reference |
| --- | --- |
| External partners and wellness integrations | [External Partner API](wellness-client/EXTERNAL_API.md) |
| Callified campaign and dialing workflow | [Callified API flow](../API_FLOW.md) |
| Wellness mobile prescription renewals | [Prescription renewal API](MOBILE_PRESCRIPTION_RENEWAL_API.md) |
| TMC teacher and parent meeting forms | [Meeting forms API](TMC_MEETING_FORMS_API.md) |
| Travel website lead intake | [Travel contact form API](TRAVEL_CONTACT_FORM_LEAD_API.md) |

## Keeping this reference current

The endpoint catalog reflects Express route registrations in this checkout, including aliases, nested routers, and generated wellness report routes. Use the namespace index to locate an operation and follow its source link for the applicable validators, access rules, and response branches. Update the catalog and the authored OpenAPI contract when an endpoint or payload changes.
