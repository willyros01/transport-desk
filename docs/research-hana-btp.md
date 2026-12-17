# Research: SAP HANA and SAP BTP transports for Transport Desk (TD-057)

Date of research: 2026-12-17. Read-only research. Nothing here was tested on a real SAP system.

## How to read this document

- **CONFIRMED** means the statement is taken from a public source that is linked right next to it.
  SAP's own sources (help.sap.com, SAP's documentation repositories on GitHub, SAP's own open-source code,
  support.sap.com KBA previews) rank highest. Community blogs and third-party sites are labelled as such.
- **NOT CONFIRMED (to be checked on a real system)** means no public source was found. Do not build against it
  without testing on a real system first. Nothing in this document was invented to fill a gap.
- Some SAP pages (help.sap.com PDFs, api.sap.com, community.sap.com) could not be downloaded directly in this
  session. Where that was so, the content was read through a summary tool, and the document says so.

### Main sources

| Short name | What it is | Link |
|---|---|---|
| cTMS OpenAPI | SAP's own copy of the Cloud Transport Management API v2 spec (Swagger 2.0, `info.version` 2.5.0), shipped in SAP's Terraform provider. This is the same API as `TMS_v2` on SAP Business Accelerator Hub. | https://github.com/SAP/terraform-provider-btp-services/blob/main/assets/OpenAPI_cTMS_v2.json |
| Accelerator Hub | Official API page (could not be fetched: robots blocked) | https://api.sap.com/api/TMS_v2/resource |
| cTMS docs | SAP's official cTMS documentation source (same text as help.sap.com) | https://github.com/SAP-docs/btp-cloud-transport-management |
| Piper | SAP Project "Piper" Go client for cTMS | https://github.com/SAP/jenkins-library/blob/master/pkg/tms/tmsClient.go and `tmsUtils.go` |
| cTMS blog | SAP Community blog "TMS: Use Transport Management Service (TMS) API" | https://community.sap.com/t5/technology-blogs-by-sap/tms-use-transport-management-service-tms-api/ba-p/13720506 |

---

## A. SAP Cloud Transport Management (cTMS) REST API v2

### A.1 Service key and base URL — CONFIRMED

A service key for a cTMS service instance looks like this
([Creating a Service Instance and a Service Key](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/10-initial-setup/creating-a-service-instance-and-a-service-key-f449560.md)):

```json
{
  "uaa": {
    "clientid": "sb-xxxxxx",
    "clientsecret": "xxxxxx",
    "url": "https://<subdomain>.authentication.sap.hana.ondemand.com",
    "...": "..."
  },
  "uri": "https://transport-service-app-backend.ts.cfapps.sap.hana.ondemand.com"
}
```

- API base URL = service key `uri` + `/v2`. The OpenAPI file gives the production server as
  `https://transport-service-app-backend.ts.cfapps.{region}.hana.ondemand.com/v2` (`x-servers` in the
  [cTMS OpenAPI](https://github.com/SAP/terraform-provider-btp-services/blob/main/assets/OpenAPI_cTMS_v2.json)).
- Piper reads exactly these service key fields: `uaa.url`, `uaa.clientid`, `uaa.clientsecret`, `uri`
  (and optionally `endpoints.Api` for a Cloud ALM variant) ([Piper tmsUtils.go](https://github.com/SAP/jenkins-library/blob/master/pkg/tms/tmsUtils.go)).
- There is also a version endpoint `GET <uri>/versions` that returns `supportedVersions` with entries for
  `v1` and `v2` ([cTMS blog](https://community.sap.com/t5/technology-blogs-by-sap/tms-use-transport-management-service-tms-api/ba-p/13720506);
  SAP calls it the "Cloud Transport Management Version Endpoint API",
  [Extended Integration Scenarios](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/70-integrations/extended-integration-scenarios-7e966f7.md)).
  The exact JSON shape beyond `supportedVersions` is NOT CONFIRMED.

### A.2 Authentication — CONFIRMED

- OAuth 2.0 client credentials. Token URL: `<uaa.url>/oauth/token`, `grant_type=client_credentials`
  (OpenAPI `securityDefinitions.OAuth2`: `"flow": "application"`,
  `"tokenUrl": "https://{subdomain}.authentication.{region}.hana.ondemand.com/oauth/token"`).
- Then send `Authorization: Bearer <access_token>` on every API call ([cTMS blog](https://community.sap.com/t5/technology-blogs-by-sap/tms-use-transport-management-service-tms-api/ba-p/13720506)).
- How Piper does it (for a simulator to accept): `POST <uaa.url>/oauth/token/?grant_type=client_credentials&response_type=token`,
  header `Authorization: Basic base64(clientid:clientsecret)`, `Content-Type: application/x-www-form-urlencoded`,
  expects HTTP 200, reads `token_type` and `access_token` from the JSON
  ([Piper tmsClient.go](https://github.com/SAP/jenkins-library/blob/master/pkg/tms/tmsClient.go), `getOAuthToken`).
  Note: Piper also sends form fields `username`, `password`, `grant_type=password` in the body; the query string
  says `client_credentials`. TD should send a clean `grant_type=client_credentials` body. Which of the two the
  XSUAA server uses when both are present is NOT CONFIRMED.

### A.3 Instance plans (what the API key is allowed to do) — CONFIRMED

From [Security](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/60-security/security-51939a4.md):

| Instance plan | API rights |
|---|---|
| `standard` | Full access to the Cloud Transport Management API. |
| `export` | Export actions only: file upload, node upload/export. |
| `transport_operator` | Import, reset, forward and delete actions. |

API access rights come from the instance plan, not from user role collections: "access is enabled using service
instances, and the role assignment implicitly happens through the selected instance plan"
([Setting Up Role Collections](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/10-initial-setup/setting-up-role-collections-eb134e0.md)).
So for TD the right plan is `transport_operator` (import/reset/forward/remove) or `standard` (if TD must also
upload or read routes/nodes with write). Whether `transport_operator` can read `GET /nodes` and `GET /routes` is
NOT CONFIRMED (very likely, but test it).

### A.4 Role templates and role collections (UI users) — CONFIRMED

From [Security](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/60-security/security-51939a4.md).
Role templates of app `alm-ts`: `Administrator`, `LandscapeOperator`, `TransportOperator`, `ImportSelectedOperator`,
`ImportOperator`, `ExportOperator`, `Viewer`.

- `ImportOperator`: start import of **all** requests in a queue ("Import All"). It does **not** allow import of
  selected requests, reset, forward or remove.
- `ImportSelectedOperator`: import **selected** requests.
- `TransportOperator`: remove, forward, reset, MTA extension descriptors, scheduling, disable/enable import,
  plus ImportOperator and ImportSelectedOperator rights. No export rights.
- `ExportOperator`: add files to queues, create modifiable requests.
- `Administrator`: everything, including reset and manual forward.
- `Viewer`: display only.
- Delivered role collections: only `TMS_LandscapeOperator_RC` and `TMS_Viewer_RC`. All others (for example
  "TMS Import Operator", "TMS Admin") are **customer-created names**, not SAP names
  ([Setting Up Role Collections](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/10-initial-setup/setting-up-role-collections-eb134e0.md)).
  So TD must not hard-code role collection names.
- Node restriction attributes: `TmsNodesTransportOperator`, `TmsNodesImport`, `TmsNodesExport`, `TmsNodesImportSelected`.

### A.5 Endpoints (all paths relative to `<uri>/v2`) — CONFIRMED from the cTMS OpenAPI

Read endpoints:

| Method + path | operationId | Success | Errors in spec |
|---|---|---|---|
| `GET /nodes` | NODES_GET_V2 | 200 `{ "nodes": [Node] }` | 401, 403, 404 |
| `GET /nodes/{nodeId}` | NODE_GET_V2 | 200 Node | 401, 403, 404 |
| `GET /routes` | ROUTES_GET_V2 | 200 `{ "routes": [Route] }` | 401, 403, 404 |
| `GET /routes/{routeId}` | ROUTE_GET_V2 | 200 Route | 401, 403, 404 |
| `GET /nodes/{nodeId}/transportRequests?status=…` | NODE_TRS_GET_V2 | 200 `{ "transportRequests": [TR] }` | 401, 403, 404 |
| `GET /nodes/{nodeId}/transportRequests/{transportRequestId}` | NODE_TR_GET_V2 | 200 TR with `entries[].objectsMetadata` | 401, 403, 404 |
| `GET /actions/{actionId}` | TRANSPORT_ACTION_GET_V2 | 200 Action | 401, 403, 404 |
| `GET /actions/{actionId}/logs` | TRANSPORT_ACTION_LOGS_GET_V2 | 200 `{ "logs": [...] }` | 401, 403, 404 |
| `GET /nodes/{nodeId}/transportRequests/{transportRequestId}/logs` | NODE_TR_LOG_GET | 200 `{ "logs": [...] }` | 401, 403, 404 |
| `GET /transportRequests/{transportRequestId}/tracking` | TR_TRACKING_GET_V2 | 200 `{ "nodes": [...] }` | 401, 403, 404 |
| `GET /destinations`, `GET /destinations/{destinationName}` | DESTINATIONS_GET_V2 / DESTINATION_GET_V2 | 200 | 401, 403, 404 |
| `GET /storage` | STORAGE_GET_V2 | 200 `{spaceUsed, spaceQuota, maxFileSize}` | 401, 403 |
| `GET /tmsUiUrl/transportRequestLogs?transportRequestId=…&nodeId=…` | TR_LOGS_UI_URL_GET_V2 | 200 `{ "tmsUiLogUrl": "…" }` | 401, 403, 404 |

Action endpoints (queue operations):

| Method + path | operationId | Body | Success | Errors in spec |
|---|---|---|---|---|
| `POST /nodes/{nodeId}/transportRequests/import` | NODE_IMPORT_SELECTED_V2 | `{"namedUser": "...", "transportRequests": [155, 166]}` | **200** `{"actionId": 171, "monitoringURL": "/v2/actions/171"}` | 401, 403, 404, **423** (queue locked: another import is running) |
| `POST /nodes/{nodeId}/transportRequests/importAll` | NODE_IMPORT_ALL_V2 | `{"namedUser": "..."}` (no id list) | **200** same as above | 401, 403, 404, **423** |
| `POST /nodes/{nodeId}/transportRequests/reset` | NODE_RESET_V2 | `{"namedUser": "...", "transportRequests": [ids]}` | **204** no body | 401, 403, 404 |
| `POST /nodes/{nodeId}/transportRequests/forward` | NODE_FORWARD_V2 | same | **204** | 401, 403, 404 |
| `POST /nodes/{nodeId}/transportRequests/remove` | NODE_TRS_REMOVE_V2 | same | **204** | 401, 403, 404 |

- In the body, `transportRequests` is **required** and is an array of integers (int64). `namedUser` is optional.
- The spec says for import/reset/forward/remove: "If one of the IDs is invalid, the operation will fail".
  The HTTP code and body of that failure are NOT CONFIRMED (the spec lists only 401/403/404/423 for import).
- Limit: fewer than 100 requests per import call. KBA 3543924 reports the message "Only less than 100 content
  references can be imported with one import request." ([KBA 3543924 preview](https://userapps.support.sap.com/sap/support/knowledge/en/3543924)).
  Whether the limit counts requests or content entries, and the HTTP code, are NOT CONFIRMED.
- Note on reset/forward/remove: the overview text says every queue operation "produces a transport action"
  ([Extended Integration Scenarios](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/70-integrations/extended-integration-scenarios-7e966f7.md)),
  but the spec answers 204 with no body, so no `actionId` comes back for them. TD should re-read the queue after these calls.

Export/upload endpoints (for completeness; TD needs them only if it uploads content):

| Method + path | Body | Success |
|---|---|---|
| `POST /files/upload` | multipart: `file` (required), `namedUser` (optional) | **201** `{"fileId": 573, "fileName": "example.mtar"}` |
| `POST /nodes/upload` and `POST /nodes/export` | JSON `NodeExportBodyEntityName` (below) | **200** `{"transportRequestId": 352, "transportRequestDescription": "...", "queueEntries": [{"nodeId": 226, "nodeName": "PROD", "queueId": 354}]}` |
| `POST /nodes/{nodeId}/mtaExtDescriptors` | multipart: `file`, `mtaVersion`, `description`; header `tms-named-user` | 201 |
| `GET /nodes/{nodeId}/mtaExtDescriptors?mtaId=&mtaVersion=` | – | 200 `{"mtaExtDescriptors":[{id, description, mtaId, mtaExtId, mtaVersion, lastChangedAt}]}` |

Node upload/export body (all fields except `namedUser` required):

```json
{"nodeName": "DEV", "contentType": "MTA", "storageType": "FILE",
 "entries": [{"uri": "627"}, {"uri": "628"}],
 "description": "export/upload of 2 MTAs", "namedUser": "UserName"}
```

For `storageType: FILE`, `entries[].uri` is the `fileId` from `/files/upload` as a string.

### A.6 Query parameters for `GET /nodes/{nodeId}/transportRequests` — CONFIRMED

- `status` (**required** in the spec), one of: `in` Initial, `ru` Running, `re` Repeatable, `su` Succeeded,
  `sk` Skipped, `wa` Warning, `er` Error, `fa` Fatal, `de` Deleted.
  Whether several values can be sent at once (for example `status=in,re,fa`) is NOT CONFIRMED.
- Optional: `createdAtFrom`, `createdAtTo`, `queuedAtFrom`, `queuedAtTo` (format `yyyy-MM-dd'T'HH:mm:ss.SSS'Z'`), `owner`.

### A.7 Response fields — CONFIRMED (from the cTMS OpenAPI definitions)

**Node** (`NodeResponseTarget`): `id` (int64), `name`, `description`, `uploadAllowed` (bool), `forwardMode`
(`AUTO` = pre-import, `POST_IMPORT`, `ON_SUCCESS`, `MANUAL`), `controlledBy` (`CHARM`), `jobId`,
`notificationEnabled`, `importDisabled`, `importDisabledReason`, `virtual`, `autoImport`,
`targets[]` = `{contentType, destinationName, importOptions: {strategy: "default" | "blue-green"}}`.
Example from the spec:

```json
{"nodes": [{"id": 6, "name": "TARGET_NODE_350", "description": "Target node", "uploadAllowed": true,
  "forwardMode": "AUTO", "jobId": 123, "controlledBy": "CHARM", "notificationEnabled": false,
  "importDisabled": false, "importDisabledReason": "", "virtual": false, "autoImport": false,
  "targets": [{"contentType": "MTA", "destinationName": "CF_TARGET_DESTINATION",
               "importOptions": {"strategy": "blue-green"}}]}]}
```

`contentType` values: `MTA`, `XSCDU` (SAP HANA XS classic delivery unit), `APP` (generic application content),
`BTP_ABAP`. `storageType`: `FILE`, `REFERENCE`.

**Route**: `id`, `name`, `description`, `sourceNodeId`, `targetNodeId`.

**Transport request** (`TransportRequestResponse2`): `id`, `status`, `archived`, `isTest`, `position`, `createdBy`
(technical user id), `createdByNamedUser`, `createdAt`, `queuedAt`, `description`, `origin` (source node name),
`entries[] = {id, storageType, contentType, uri}`. There is **no** field named `owner` in the response (the
`owner` exists only as a query filter). Example:

```json
{"transportRequests": [{"id": 30, "status": "succeeded", "archived": false, "isTest": false, "position": 1,
  "createdAt": "2019-07-25T08:31:10.464Z", "queuedAt": "2019-07-25T09:10:00.123Z",
  "createdBy": "d7ad0010-09a7-4916-be8d-1166c653e0c7", "createdByNamedUser": "d012345",
  "description": "TR3501", "origin": "SRC_NODE_350",
  "entries": [{"id": 31, "storageType": "FILE", "contentType": "APP", "uri": "10"}]}]}
```

Request `status` in responses is a **long word**, not the 2-letter code. Spec enum `TRStatus`: `succeeded`,
`warning`, `error`, `fatal`, `running`, `repeat`, `initial`, `deleted`, `unknown`. The blog example shows
`"status": "initial"` ([cTMS blog](https://community.sap.com/t5/technology-blogs-by-sap/tms-use-transport-management-service-tms-api/ba-p/13720506)).
Gaps: the spec enum has no `skipped` and no `transient`, though the docs describe both statuses
([Statuses of Transport Requests](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/40-using-request-overview/statuses-of-transport-requests-3a8259e.md)).
The exact response strings for Skipped and Transient are NOT CONFIRMED. TD should treat any unknown string as
"unknown" and never as success.

**Action** (`GET /actions/{id}`):

```json
{"id": 43, "type": "I", "status": "succeeded",
 "startedAt": "2019-05-07T06:40:48.0725+0000", "endedAt": "2019-05-07T06:40:54.0971+0000",
 "triggeredBy": "d7ad0010-09a7-4916-be8d-1166c653e0c7", "triggeredByNamedUser": "d012345",
 "nodeName": "SRC_NODE_350",
 "transportRequests": [{"id": 30, "status": "succeeded",
   "entities": [{"id": 32, "fileName": "file1.zip", "uri": "15", "status": "succeeded"}]}]}
```

- Action `type`: `FU` file upload, `NE` node export, `NU` node upload, `I` import, `DQ` delete queue entry,
  `RQ` reset queue entry, `CQ` cleanup queue entry, `FQ` forward queue entry, `AQ` add queue entry.
- Action `status`: `succeeded`, `warning`, `error`, `fatal`, `running`, `initial`, `unknown`.
- Poll `GET /actions/{id}` while `status` is `running`. This is SAP's advice ([cTMS OpenAPI](https://github.com/SAP/terraform-provider-btp-services/blob/main/assets/OpenAPI_cTMS_v2.json) `info.description`).
  Note that the timestamp format in the example (`+0000`) is not the same as in the queue (`Z`). Parse both.

**Logs** (`GET /actions/{id}/logs`): `{"logs": [{transportRequestId, status, messages[], entities[]}]}`.
Message = `{id, messageId, severity, message, createdAt}`. Severity: `F`, `E`, `W`, `I`. Entity =
`{id, uri, fileName, status, messages[]}`. Example message ids: `TRANSPORTREQUEST_START`,
`TRANSPORTREQUEST_END`, `DEPLOYMENT_STARTED`; `messageId` can be a single space.

**Request logs** (`GET /nodes/{nodeId}/transportRequests/{id}/logs`): `{"logs": [{actionId, actionType,
status, actionStartedAt, actionTriggeredBy, actionTriggeredByNamedUser, messages[], entities[]}]}`.

**Tracking** (`GET /transportRequests/{id}/tracking`): `{"nodes": [{"id", "name", "transportRequestInfo":
{"position", "queuedAt", "status", "archived", "test"}}]}`.

### A.8 Error shapes — CONFIRMED from the spec, real bodies NOT CONFIRMED

- 401/403 schema `NotAuthorizedException`: `{"error": "unauthorized", "error_description": "Full authentication is required to access this resource"}`.
- 404/423/422 schema `TmsExceptionObject`: `{"errorType": "...", "message": "..."}`.
- 400/422/500 on upload: `ExceptionObject` `{"errorType": "TsInternalServerErrorException", "message": "The application has encountered an unexpected error."}`.
- The real body for a **missing role/plan** (403) is NOT CONFIRMED; the spec only says the schema is
  `NotAuthorizedException`. Build TD to show the HTTP status plus whatever `error`/`message` text comes back.

### A.9 Which requests can be imported, and failed requests — CONFIRMED

From [Import Transport Requests](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/30-using-import-queue/import-transport-requests-d2005d5.md),
[Statuses](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/40-using-request-overview/statuses-of-transport-requests-3a8259e.md),
[Reset](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/30-using-import-queue/reset-transport-requests-e56b4a2.md),
[Forward](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/30-using-import-queue/forward-transport-requests-630fae7.md):

- Importable: **Initial**, **Fatal**, **Repeatable**.
- **Fatal** = nothing was imported (for example wrong destination or failed authentication). It can be imported
  again directly and is included in Import All.
- **Error** = partially imported. It is **not** in Import All. To import again you must first **reset** it
  (`POST .../reset`), which sets it to **Repeatable**. Reset works on Error, Skipped and Succeeded.
  Reset needs Administrator or TransportOperator (API: plan `standard` or `transport_operator`).
- Import Selected imports in queue order, not in the order given, and does no dependency check.
  "Import Selected" is **not available** for content type `BTP_ABAP` (that uses "Import Upto"; its API is NOT CONFIRMED).
- Virtual nodes: the import gives **Skipped** and forwards the request.
- Forward is only for nodes with forward mode Manual and only for Error, Skipped, Succeeded or Warning requests.
  A forwarded request that is already in the target queue moves to the end and becomes Repeatable (Initial stays Initial).

### A.10 Simulator checklist for cTMS (derived from the above)

1. Token endpoint `POST /oauth/token` that accepts Basic auth + `grant_type=client_credentials`, returns
   `{"access_token": "...", "token_type": "bearer", "expires_in": ...}`. (`expires_in` is standard OAuth; its
   presence in XSUAA answers is NOT CONFIRMED by a source read here.)
2. `GET /v2/nodes`, `GET /v2/routes`, `GET /v2/nodes/{id}/transportRequests?status=xx` with the field names above.
3. `POST .../import` and `.../importAll` return 200 with `actionId` and `monitoringURL`; 423 while another
   import runs on the node; statuses move `initial` → `running` → `succeeded` | `warning` | `error` | `fatal`.
4. `GET /v2/actions/{id}` and `/logs`.
5. `POST .../reset` returns 204 and moves error/succeeded to `repeat`.
6. Bearer missing → 401 `{"error","error_description"}`; plan without the right → 403.

---

## B. HANA case 1 — HTA and HTA for HDI (HANA objects inside normal ABAP transport requests)

### B.1 What it is — CONFIRMED

- SAP HANA Transport for ABAP (HTA): transaction **`SCTS_HTA`** synchronises SAP HANA repository packages and
  objects into the HTA repository in ABAP and adds them to a normal ABAP transport request. The ABAP system must
  run on SAP HANA. HTA replaced HANA Transport Container (HTC), which was used up to SAP NetWeaver 7.4 SPS 10
  ([help.sap.com NW 7.4](https://help.sap.com/doc/saphelp_nw74/7.4.16/en-US/ff/7652bd542849b18b218efe8d2f2373/content.htm)).
- Moving from CTS+ to HTA needs NW 7.40 SP11 or higher (SAP blog "CTS+ or HTA?", [blogs.sap.com](https://blogs.sap.com/2015/06/11/cts-or-hta/)).
- HTA for HDI is the successor of HTA and supports HDI objects from SAP NetWeaver 7.5 EhP2 (7.52) SP02
  ([SAP Support Portal: SAP HANA / HALM](https://support.sap.com/en/tools/software-logistics-tools/hana-halm.html);
  [KBA 2748634 preview](https://userapps.support.sap.com/sap/support/knowledge/en/2748634): "Enhancement Package 2, Support Package Stack 02 of SAP NetWeaver 7.5 and higher").
- ABAP-managed HDI containers are created with transaction **`SCTS_AMHC`**, from ABAP Platform 1909 FPS02
  ([What's New, ABAP Platform](https://help.sap.com/doc/34796706f38646f68d51a0fa0d4636e4/100/en-US/c91246015922487b8a14b631d535c040.html)).

### B.2 Object types — CONFIRMED (KBA previews)

- HTA (HANA repository / XS classic): `R3TR HOTA` (package), `LIMU HOTO` (object), `LIMU HOTP` (package
  metadata), and language entries `LANG HOTA`, `LANG HOTO`, `LANG HOTP`
  ([KBA 2498245 preview](https://userapps.support.sap.com/sap/support/knowledge/en/2498245)).
- HTA for HDI: `R3TR HOTA`, `LIMU HOTO`, plus `R3TR AMHC` (ABAP-managed HDI container)
  ([KBA 2748634 preview](https://userapps.support.sap.com/sap/support/knowledge/en/2748634)).
- Exact meaning of HOTP (package metadata vs. package) is NOT CONFIRMED from a primary source.

### B.3 Deployment during import — partly CONFIRMED

- Packages and objects are normally deployed automatically after import; if not, they can be deployed by hand
  ([help.sap.com NW 7.4](https://help.sap.com/doc/saphelp_nw74/7.4.16/en-US/ff/7652bd542849b18b218efe8d2f2373/content.htm)).
  Manual deployment: transaction **`SCTS_HTA_DEPLOY`** (HTA) and **`SCTS_HDI_DEPLOY`** (HDI). For `SCTS_HTA_DEPLOY`
  the user needs `S_DEVELOP` with ACTVT 07 and OBJTYPE HOTA, and `S_DATASET` with ACTVT 33, 34 and PROGRAM SAPLSLOG;
  logs are in the transport log directory (for example `/usr/sap/trans/log`)
  ([help.sap.com NW 7.5](https://help.sap.com/doc/saphelp_nw75/7.5.5/en-US/1a/63b656853844698cdff4d908808906/content.htm?no_cache=true)).
- Deploy mode per HANA package: **A** (default) deploy directly during import; **P** deploy during import only if
  prework is done, otherwise "entered in the import log with a warning"
  ([help.sap.com NW 7.5 deploy mode](https://help.sap.com/doc/saphelp_nw75/7.5.5/en-US/4a/833585fcb34f2cbdf08afc12d259fd/content.htm)).
  So mode P without prework gives a warning (normally RC 4), not an error.
- Third-party source (not SAP): message `SCTS_HOT621` says deployment is triggered by the import step
  "SAP HANA Deployment", and failed objects are redeployed by a job `REDEPLOY_FAILED_HANA_OBJECTS` whose log is in
  a step "Redeployment of HANA objects with errors"
  ([michaelmanagement.com, SCTS_HOT621](https://www.michaelmanagement.com/sap-error-messages/en/scts_hot/scts_hot621?locale=de)).
  Status: NOT CONFIRMED from SAP itself.
- The tp step letter / TPALOG `TRSTEP` value used for the HANA deployment step, and the method name (the brief
  mentioned "SCTS_HTA_DEPLOY…" as a method) are NOT CONFIRMED.
- Return codes: standard tp meanings apply to the whole import (0 ok, 4 warning, 8 error, 12+ abort). How a single
  failed HANA object maps to RC 8 in the HTA step is NOT CONFIRMED; KBA 2498245 shows a state
  "N - Status set by synchronization. Cannot be deployed." in SCTS_HTA.

### B.4 What this means for TD — inference, to be checked

Because HTA objects travel in **normal ABAP transport requests** to an **ABAP** target, TD's current ABAP connector
(queue via `TMW_GET_LOCAL_TP_BUFFER`, import via `CTS_API_IMPORT_CHANGE_REQUEST`, result from `TPALOG`) should
work unchanged. The only extra is to show the HANA deployment step in the log. Simulator: add `R3TR HOTA` /
`LIMU HOTO` objects to E071 rows and a TPALOG row for a HANA deployment step whose step code is NOT CONFIRMED.

---

## C. HANA case 2 — CTS+ for the SAP HANA repository (XS classic)

### C.1 What it is — CONFIRMED

- CTS+ suits stand-alone SAP HANA systems; HANA content is attached as files to non-ABAP transport requests on
  an ABAP CTS system; HALM change recording lets developers use their own changelists
  ([blogs.sap.com "CTS+ or HTA?"](https://blogs.sap.com/2015/06/11/cts-or-hta/)).
- SAP's configuration guide is "How To... Configure SAP HANA for CTS (for SAP HANA Repository)"
  ([help.sap.com PDF](https://help.sap.com/doc/how-to-configure-sap-hana-for-cts-for-sap-hana-repository/1.0/en-US/Configuration_Guide.pdf);
  it could not be read in this session: robots blocked). The Support Portal lists it for HANA 1.0 SPS09–12 and 2.0
  ([SAP Support Portal: Enhanced Change and Transport System](https://support.sap.com/en/tools/software-logistics-tools/enhanced-change-and-transport-system.html)).
- The HANA target is a **non-ABAP system in TMS** with **application type `HDBLM`**
  ([KBA 2245593 preview](https://userapps.support.sap.com/sap/support/knowledge/en/2245593):
  "Application Type HDBLM, meaning it is a non-ABAP SAP HANA system";
  [KBA 3601661 preview](https://userapps.support.sap.com/sap/support/knowledge/en/3601661): "Deployment of HDBLM skipped due to missing configuration").
  The TMS "deploy method" name to choose for HANA is NOT CONFIRMED (the guide that has it could not be read).
- Files are attached with the Transport Organizer Web UI (`CTS_ORGANIZER`, or `CTS_BROWSER` without CTS plug-in)
  or SE09 "Include Objects → Non-ABAP Object"; large files go through the server directory set by parameter
  `NON_ABAP_WBO_INBOX`
  ([help.sap.com: attaching non-ABAP objects](https://help.sap.com/saphelp_sm71_sp13/helpdata/en/f5/6a5c15357b4db19fb07f5ee1a97472/content.htm);
  [NW 7.3 variant](https://help.sap.com/saphelp_nw73/helpdata/en/8c/b147a22aa54b32a9adc913fc1d7ce9/content.htm)).
- Imports are done in STMS on the CTS system; the transport log has a **"Deployment"** phase. Examples:
  RC 8 with "Error during deployment", error code 40101 "Wrong owner used in inactive session"
  ([KBA 2245593](https://userapps.support.sap.com/sap/support/knowledge/en/2245593));
  RC 4 when the HDBLM deployment is skipped because configuration is missing, and the content does **not** arrive
  in the target ([KBA 3601661](https://userapps.support.sap.com/sap/support/knowledge/en/3601661)).
  **So for CTS+ HANA, RC 4 can mean "nothing deployed". TD must not treat RC 4 as success for HDBLM targets
  without reading the deployment log text.**
- CTS+ deployment uses the CTS Deploy Web Service: SM59 HTTP connection `CTSDEPLOY`, logical port `CTSDEPLOY`
  (LPCONFIG, proxy class `CO_TFLDEPLOY_PROXY_VI_DOCUMENT`), TMS parameter `DEPLOY_WEB_SERVICE`
  ([help.sap.com NW 7.3](https://help.sap.com/saphelp_nw73/helpdata/en/2b/326d6274134cea8b217f24889d19c1/content.htm)).
  Whether HANA (HDBLM) deploys through this web service or another route is NOT CONFIRMED.
- CTS+ roles: `SAP_CTS_PLUS` (export side: create, change, release requests, upload files), per SAP Note 1003674
  ([help.sap.com CTS+ security](https://help.sap.com/SAPhelp_nw73/helpdata/en/66/a77ac24d41471c96ea923d6de40a50/content.htm)).

### C.2 The attached-file object type

- The E071 PGMID/OBJECT for an attached CTS+ file (brief suggested `R3TR XFILE`; another common guess is
  `R3TR FILE`): **NOT CONFIRMED**. The SAP pages read only say "Non-ABAP Object". Check on a real system with
  `RFC_READ_TABLE` on E071 for a CTS+ request.

### C.3 RFC function modules an external tool may use for non-ABAP queues

| Function module | What public sources say | Status |
|---|---|---|
| `TMS_MGR_READ_TRANSPORT_QUEUE` | Exists in function group TMSM. Third-party listing shows parameters `IV_SYSTEM`, `IV_DOMAIN`, `IV_UPDATE_CACHE`, `IV_MONITOR`, `IV_COLLECT_DATA`, `IV_COUNT_ONLY`, …, tables `TT_BUFFER` (TMSBUFFER) etc., and processing type "Normal Function Module" (i.e. **not** RFC-enabled) ([se80.co.uk](https://www.se80.co.uk/sapfms/t/tms_/tms_mgr_read_transport_queue.htm), not SAP) | RFC use NOT CONFIRMED (listing suggests not remote-enabled) |
| `TMS_MGR_IMPORT_TR_REQUEST` | Exists and imports via TMS; appears in KBA 2052402 together with `TMS_TP_IMPORT` ([KBA 2052402](https://userapps.support.sap.com/sap/support/knowledge/en/2052402)); a community user reports surprising results ([SAP Community](https://community.sap.com/t5/technology-q-a/e070-and-import-history-by-tms-mgr-import-tr-request-fm/qaq-p/14119524)) | Parameters, RFC-enabled, non-ABAP SID support: NOT CONFIRMED |
| `TMS_MGR_FORWARD_TR_REQUEST` | No public source found | NOT CONFIRMED |
| `TMS_MGR_READ_TRANS_LOG` | No public source found | NOT CONFIRMED |
| `CTS_API_IMPORT_CHANGE_REQUEST` | Message class CTS_API exists ("Request &1 imported into system &2 client &3", [michaelmanagement.com](https://www.michaelmanagement.com/sap-error-messages/en/cts_api/cts_api010), not SAP). A community user says it only works when data/cofiles are already in the target transport directory ([SAP Community](https://community.sap.com/t5/technology-q-a/e070-and-import-history-by-tms-mgr-import-tr-request-fm/qaq-p/14119524)) | Non-ABAP support NOT CONFIRMED; the message text names a **client**, which suggests ABAP targets |
| `TMW_GET_LOCAL_TP_BUFFER`, `/SDF/TMW_MAINTAIN_TR_QUEUE` | ST-PI / Solution Manager interfaces; no public SAP documentation found | Non-ABAP support NOT CONFIRMED |

**Bottom line: there is no public SAP documentation of a released RFC interface for reading or importing a
non-ABAP (HDBLM) import queue.** TD must test on a real CTS+ system before building this.

### C.4 Authorizations — CONFIRMED (values), mapping to non-ABAP NOT CONFIRMED

From [help.sap.com: Authorizations in the CTS](https://help.sap.com/saphelp_sm71_sp13/helpdata/en/52/0e5ed7c03311d2851c0000e8a57770/content.htm):

- `S_CTS_ADMI`, field `CTS_ADMFCT`: `IMPA` import all requests in a queue, `IMPS` import single requests
  (marked obsolete), `TADD` add to queue, `TDEL` delete from queue, `TABL` (no description on the page), `INIT`,
  `SYSC`, `PROJ`, `INBX`, `IMPT` (obsolete), `EPS1`, `EPSW`, `EPS2`, `QTEA`, `TQAS`, `TADM`, `WHIT`.
- `S_TRANSPRT`: ACTVT `01` add, `02` change, `03` display, `43` release, `60` transport, `75` release others'
  requests, etc.; request types `DTRA`, `CUST`, `TRAN`, `CLCP`, `MOVE`, `PATC`, `PIEC`, `TASK`.
- `S_CTS_SADM` (system-specific variant) is not described on that page: NOT CONFIRMED.
- `S_RFC` function groups needed for the modules above: NOT CONFIRMED (they depend on which modules are used).
- Whether the same `S_CTS_ADMI` values cover imports into non-ABAP targets: NOT CONFIRMED.

### C.5 What TD does today and whether it works for non-ABAP targets

TD's RFC code (`td-native/TD-Server/server/rfc_catalog.py`, `rfc_import.py`, `rfc-runtime.py`) calls:

| Call | Where | Non-ABAP (HDBLM) target? |
|---|---|---|
| `RFC_READ_TABLE` on E070, E07T, E071, TCEVERS, TCERELE, TCEDELI, TCETARG, TPALOG | catalog, routes, import evidence | Reading these tables on the **CTS system** should still work, because CTS+ requests are ordinary E070 requests there. NOT CONFIRMED whether TPALOG rows for a non-ABAP target carry a client (`TRCLI`) or the deployment step. |
| `BAPI_CTREQUEST_RELEASE` | release | Likely works (the request lives on the ABAP CTS system). NOT CONFIRMED. |
| `TMW_CFG_READ_CONFIGURATION` | discover systems | Probably lists the HANA SID (it is a TMS system). NOT CONFIRMED. |
| `TMW_GET_LOCAL_TP_BUFFER` (`IV_SYSTEM`) | read queue | TD then keeps only rows whose `CLIENT` equals the target client. Non-ABAP systems have no client, so with a target like `HDB/000` rows would be filtered out. **Inference from TD code; needs a real test.** |
| `CTS_API_IMPORT_CHANGE_REQUEST` (`SYSTEM`, `CLIENT`, `REQUESTS`) | import | Requires a client; support for non-ABAP targets NOT CONFIRMED. |
| `/SDF/TMW_MAINTAIN_TR_QUEUE` (`IV_COMMAND=ADDTOBUFFER`, `IV_TARCLI`) | add to queue | Client-based; non-ABAP support NOT CONFIRMED. |

Also: TD treats a TPALOG return code below 8 as success. For CTS+ HANA, RC 4 can mean the deployment was skipped
and nothing arrived (KBA 3601661). A HANA connector must treat RC 4 as "needs review".

---

## D. Not supported by TD (and why)

1. **HANA content moved only with HALM native transport (no CTS)** — HALM transports run inside the HANA system
   ([SAP Support Portal: SAP HANA / HALM](https://support.sap.com/en/tools/software-logistics-tools/hana-halm.html));
   there is no CTS request or TMS queue for TD to read or drive.
2. **HANA content moved only with gCTS** — gCTS uses Git repositories, not TMS import queues; TD's CTS/TMS model
   does not apply. (No HANA-specific gCTS source was read; this is a scope decision, not a confirmed SAP limitation.)
3. **SAP S/4HANA Cloud Public Edition** — transports run through SAP-operated apps (Export Customizing Transports,
   Export Software Collection, Import Collection) on an SAP-managed CTS
   ([SAP Learning](https://learning.sap.com/courses/administrating-sap-s-4hana-cloud-public-edition/processing-transports-in-sap-s-4hana-cloud-public-edition_cb8abf97-aab1-4c3f-b5dc-b12bd8b2ad67));
   customers get no RFC access to TMS there.
4. **AS Java / NWDI** — deployed through CTS+ with Java-side deployers (CTS Deploy Web Service, NWDI CM Services)
   ([help.sap.com](https://help.sap.com/saphelp_nw73/helpdata/en/2b/326d6274134cea8b217f24889d19c1/content.htm));
   a different deploy chain that TD does not cover.
5. **HANA XS classic delivery units via cTMS (`XSCDU`)** — only for HANA instances in the **Neo** environment
   ([Supported Content Types](https://github.com/SAP-docs/btp-cloud-transport-management/blob/main/docs/supported-content-types-8961dcb.md));
   TD's cTMS connector can show these queues, but this document has no Neo test basis.
   HDI content on Cloud Foundry travels as `MTA` in cTMS (same page), so the cTMS connector covers it.

---

## Summary of open points to check on a real system

1. E071 object type of a CTS+ attached file.
2. TMS deploy method name for an HDBLM system, and whether it uses `CTSDEPLOY`.
3. Which RFC-enabled modules can read/import a non-ABAP queue (and their parameters and `S_RFC` groups).
4. TPALOG rows for a non-ABAP target: `TRCLI` value and the deployment step code.
5. tp step code / method for the HTA "SAP HANA Deployment" step.
6. cTMS: real 403 body for missing plan, error body for an invalid id in import, the 100-entry limit code,
   multi-value `status` filter, and response strings for Skipped and Transient.
