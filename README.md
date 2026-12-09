# JSA & Permit to Work: mobile API

Node.js / Express API for the Rane JSA mobile app. It connects to the **same PostgreSQL database** as the web portal and does not change the schema. The web backend keeps serving the web portal unchanged.

## What it does

| Area | Endpoints (`/api/v1`) | Who |
|---|---|---|
| Sign in | `POST /auth/login`, `GET /auth/me` | Everyone with an active, non notify-only role |
| My JSAs | `GET /jsas`, `GET /jsas/:id` | JSA initiator (details: anyone allowed to view) |
| My Work Permit | `GET /permits`, `GET /permits/:id`, `POST /permits/:id/close`, `GET /permits/:id/extension-options`, `POST /permits/:id/extension` | JSA initiator |
| Approvals | `GET /approvals/summary`, `GET /approvals/{jsa,ptw,ext,live}`, `POST /approvals/{jsa,ptw,ext}/:id`, `POST /approvals/live/:id/{hold,release}` | L1/L2/L3, Plant Head, HR (extensions), Location Admin |
| Dashboard | `GET /dashboard`, `GET /dashboard/filters` | System, Company and Location Admin |
| Photos | `GET /files/:name` | Anyone allowed to view the permit the photo belongs to |
| Health | `GET /health` | Monitoring |

Every response uses one envelope:

```json
{ "success": true,  "message": "JSA #12 approved.", "data": { } }
{ "success": false, "message": "Notes are mandatory for Hold or Reject.", "error": "VALIDATION_FAILED" }
```

Creating JSAs and permits, user management and the guide stay on the web portal.

## Differences from the web backend (read before go-live)

1. **Token authentication.** The web API trusts `approver_id` / `initiator_id` sent by the browser. The mobile API takes identity only from a signed JWT, and re-reads the user's rows on every request, so a user deactivated in the web portal loses mobile access at once.
2. **Document access checks (IDOR).** `GET /jsas/:id`, `GET /permits/:id` and photos return 404 unless the user is an admin of that scope, assigned to that plant, the initiator, or on the approval route.
3. **One person, several roles.** Pending lists and decisions use all active rows that share the GenID, for JSAs, permits and extensions. (The web permit and extension queues only look at the primary row.)
4. **Extension Hold (new).** Extension decisions accept `Hold` as well as Approve / Reject. Hold sets `ptw_document.extension_status = 'On Hold'` and `ptw_extension_approval.status = 'Hold'`, stops the route and emails the initiator and requester. The initiator can then send a new request, which replaces the route. The web portal shows this status as text. **Assumption:** there is no CHECK constraint on `extension_status`. If there is one, add `'On Hold'` to it or remove Hold for extensions in `src/routes/approval.routes.js`.
5. **Extension route checks.** The server checks that each approver is active, belongs to the permit's plant and holds the role of their level, that Level 1 and Level 2 are different people, and that the Plant Head is included for High Risk work.
6. **Photos.** Type is checked from the file's bytes (JPG / PNG / WEBP), names are generated on the server, and photos are served only to signed-in users who may view the permit.

## Requirements

- Node.js 20.11 or later (22 LTS recommended)
- Network access to PostgreSQL, Active Directory (LDAPS 636) and the Rane MasterApi mail API
- Write access to the web backend's `uploads` folder

## Setup

```powershell
cd jsa-mobile-backend
npm ci
copy .env.example .env     # then fill in every value
npm start
```

Check it: `curl http://localhost:8090/health` should return `{"success":true,...,"data":{"db":"up"}}`.

### Environment

See `.env.example`. The values that matter most:

| Variable | Why |
|---|---|
| `JWT_SECRET` | 32+ random characters. Changing it signs every phone out. |
| `UPLOAD_DIR` | **Absolute path of the web backend's `uploads` folder.** Both apps store `uploads/<file>` in the database; if this points elsewhere, photos taken on mobile will not open on the web. |
| `TZ` | `Asia/Kolkata`. "Today" and "overdue" use server local time, like the web backend. |
| `LDAP_URL` | `ldaps://...:636` in UAT and production. `ldap://` sends passwords in clear text. |
| `LOGIN_MAX_FAILURES` | The web pauses after 5 wrong passwords and the mobile API counts separately. 3 keeps the total at 8; check Rane's AD lockout threshold. |
| `TRUST_PROXY` | `1` behind IIS / nginx. |

## Deployment (Windows Server, behind IIS)

```text
Phone ──HTTPS──> IIS (URL Rewrite + ARR, TLS certificate) ──HTTP──> Node :8090 ──> PostgreSQL
                                                                          ├──> AD (LDAPS)
                                                                          └──> MasterApi mail
```

1. Install Node.js LTS. Copy the folder to `D:\apps\jsa-mobile-backend` and run `npm ci --omit=dev`.
2. Create `.env` (readable only by the service account).
3. Run it as a Windows service with NSSM, **one instance only** (the sign-in throttle is in memory):
   ```powershell
   nssm install JsaMobileApi "C:\Program Files\nodejs\node.exe" "D:\apps\jsa-mobile-backend\src\server.js"
   nssm set JsaMobileApi AppDirectory D:\apps\jsa-mobile-backend
   nssm set JsaMobileApi AppStdout D:\apps\jsa-mobile-backend\logs\out.log
   nssm set JsaMobileApi AppStderr D:\apps\jsa-mobile-backend\logs\err.log
   nssm start JsaMobileApi
   ```
4. IIS: create a site with the HTTPS binding (internal CA or public certificate the phones trust) and a URL Rewrite reverse-proxy rule to `http://localhost:8090/{R:1}`. Set the request limit to at least 10 MB for photo uploads. Block port 8090 on the firewall from everything except localhost.
5. Phones reach the API over the plant Wi-Fi or VPN. `localhost` and `10.x` addresses are not reachable from the internet; if staff must use mobile data, publish the API through Rane's reverse proxy / VPN, never by opening the port directly.

Linux: the same with a systemd unit (`Environment=TZ=Asia/Kolkata`) and nginx in front.

### Database account (recommended)

Use a separate PostgreSQL login with only the access the mobile API needs (sequence names assume the default `SERIAL` naming; check them in pgAdmin):

```sql
CREATE ROLE jsa_mobile LOGIN PASSWORD '<strong password>';
GRANT USAGE ON SCHEMA <schema> TO jsa_mobile;
GRANT SELECT ON jsa_company, jsa_plant, jsa_user, jsa_document, jsa_approval,
               ptw_document, ptw_approval, ptw_extension_approval, ptw_hold_log TO jsa_mobile;
GRANT UPDATE ON jsa_document, jsa_approval, ptw_document, ptw_approval, ptw_extension_approval TO jsa_mobile;
GRANT INSERT ON ptw_extension_approval, ptw_hold_log TO jsa_mobile;
GRANT DELETE ON ptw_extension_approval TO jsa_mobile;
GRANT USAGE ON SEQUENCE ptw_extension_approval_id_seq, ptw_hold_log_id_seq TO jsa_mobile;
```

### Rollback

The API adds no tables or columns. To roll back, stop the service; the web portal is unaffected. Records written from mobile use the same columns and values as the web, except the extension `On Hold` status above.

## Testing

### Automated (real PostgreSQL, throw-away)

```bash
npm i --no-save embedded-postgres@19.0.0-beta.20
npm test
```

`test/api.e2e.test.js` starts a temporary PostgreSQL, creates the tables from `test/fixtures/schema.sql` (a test copy rebuilt from the columns both backends use, **never run it on the real database**), stubs Active Directory inside the test only and checks 8 scenarios: sign-in rules and role tabs, plant scoping and IDOR, the JSA route with notes / wrong step / multi-role person, the Location Admin site photo (including a fake image), the extension route with Hold and re-request, hold / release / close, dashboard scope per admin level, and deactivation ending the session.

### Manual (PowerShell)

```powershell
$api = "https://jsa-mobile-api.example.rane.co.in/api/v1"
$login = Invoke-RestMethod "$api/auth/login" -Method Post -ContentType "application/json" -Body '{"genid":"12345","password":"<windows password>"}'
$h = @{ Authorization = "Bearer $($login.data.token)" }
Invoke-RestMethod "$api/approvals/summary" -Headers $h
Invoke-RestMethod "$api/approvals/jsa/42" -Method Post -Headers $h -ContentType "application/json" -Body '{"action":"Hold","notes":"Add gas test step"}'
```

curl, site photo with an approval:

```bash
curl -H "Authorization: Bearer $TOKEN" -F action=Approve -F notes="Site checked" -F site_photo=@site.jpg $API/approvals/ptw/17
```

Security checks worth repeating in UAT: no token → 401; another plant's `/jsas/:id` → 404; approving a step that is not yours → 403; `Hold` without notes → 422; a `.txt` renamed to `.jpg` → 422; a user set inactive in the web portal → 401 on the next request.

## Project layout

```text
src/
  server.js          start + graceful stop
  app.js             middleware, routes, error envelope
  config.js          environment checks (refuses to start when unsafe)
  db.js              pool + transactions
  auth/              AD bind, JWT, sign-in throttle, person (all rows of a GenID)
  routes/            auth, jsa, ptw, approval, dashboard, files
  services/          access rules, response shaping, email outbox, email templates (copied from web)
  lib/               validation, roles, uploads, permit time rules, FR-HSE-07 checklist
test/                end-to-end tests + test-only schema
```
