# SAP source delivery and native installation

This is source for an engineering review. It is not a native SAP-exported CTS cofile/data pair. The product's shared simulator exports are simulation payloads and must never be imported into real SAP.

| Object | Purpose |
|---|---|
| ZTD_ROUTE (TABL) | Client-specific transportable TD routing/approval/production/force policy, delivery class C |
| ZTD_STORE (TABL) | Private SAP operation ledger, delivery class A; runtime contents are not deployment customizing |
| ZTD_SID (DTEL and authorization field) | Target SID restriction |
| ZTD (authorization class), Z_TD_ACT (authorization object) | TD display/execute/release/change authority |
| ZCX_TD_ERROR (CLAS) | Explicit gateway errors |
| ZCL_TD_JSON (CLAS) | JSON serialization without /UI2 dependency |
| ZCL_TD_GATEWAY (CLAS) | Capability checks, queues, catalog/detail, release, manual queue add, asynchronous import/status/log |
| ZTD_API (FUGR), Z_TD_API (RFC-enabled FUNC) | Restricted remote entry point |
| ZTD_IMPORT (PROG) | Background import dispatch |
| ZTD_SETUP (PROG) | Preview/save TD route policy with exact table-key CTS recording |

## Installation order

1. Basis verifies the existing STMS domain, controller, member destinations and transport routes; TD does not replace them.
2. Create a transportable customer package and approved Workbench request in DEV. Use the approved abapGit offline-import process on TD-SAP-Source.zip. Review every object before activation.
3. Activate DDIC/authorization objects, exception/serializer/gateway classes, function group and reports. Native compilation may expose release-specific API differences that offline checks cannot validate. Resolve those in DEV; do not disable capability checks.
4. Record all repository objects in the Workbench request. Release/export only after native checks pass. Use normal CTS to distribute code to QAS and PRD as the approved design requires.
5. In the selected entry client, preview each TD policy route using ZTD_SETUP. P_ID identifies the TD route; P_FROM/P_FCLI identify source SID/client; P_TO/P_TCLI target SID/client; P_ROLE is the named approval role. P_PROD marks production. P_FONLY requires P_FORCE and is never an ordinary forward route.
6. To save, provide P_TASK as your own modifiable task and select P_SAVE. The report records the exact ZTD_ROUTE table key through TR_APPEND_TO_COMM_OBJS_KEYS. Import the customizing request into the appropriate clients under normal CTS rules. Client mapping and table-content transport behavior must be reviewed by Basis.
7. Provision the technical user, restricted PFCG role, target TMS services/destinations, credentials and SNC/network access. These local secrets and user masters are not supplied as normal transport payloads. Do not extend TMSADM with broad permissions.
8. Install the licensed JCo SDK and supported JDK on the worker, configure the real SAP endpoint and run gateway capability checks on entry and targets. The worker calls Z_TD_API with operation/request/target/operation-ID/force/reason/actor fields; the gateway returns EV_JSON.
9. Run native read-only checks, a disposable non-production import, failures/permission checks, detailed-log comparison and outage/restart reconciliation. Preserve the acceptance evidence and actual SAP_BASIS/SDK/JDK/OS versions.

## Authorization starting point (not a universal tested profile)

- S_RFC ACTVT 16 for the gateway and actually required identity/ping/metadata paths; derive exact names through trace.
- Z_TD_ACT: ACTVT 03 display, 16 execute, 43 release, 02 change/force; ZTD_SID restricts authorized targets.
- Standard CTS, job and destination permissions remain necessary where the called SAP interfaces enforce them. Basis derives S_TRANSPRT, applicable S_CTS_ADMI and S_BTCH_* values from SU53/STAUTHTRACE and its release's official documentation. No SAP_ALL.
- The OS worker account needs application/runtime access, not SIDadm or write access to the real transport share.

## Compatibility boundary

Offline ABAP 702 syntax checks passed on 23 files using test dependency definitions. Actual SAP compilation and RFC/TMS wire interoperability have not been run. The gateway rejects unfamiliar interface shapes/completion semantics rather than reporting guessed success. There is no certified oldest-to-newest SAP release matrix in this package.
