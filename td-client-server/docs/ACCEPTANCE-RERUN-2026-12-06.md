# Acceptance rerun — December 6, 2026 (Toronto)

Recovered release baseline b40324a226b7e085f67fd6dc0a3f4dd3b5bff8a8. Ran nine suites successfully against extracted owner package and matching original source tests on Linux. No native SAP, macOS/Windows service execution or real mailbox was tested. Owner ZIP SHA-256: 1145e27006871a477f93872e422dbb4c7f5ab1e5791a95b1ae28e4804f698235.

```text
PASS activation signature, one-time redemption, owner issuance ledger and first-admin creation
PASS real local users, password hashing, role protection, missing-SSO rejection and server-side setup gates
PASS client forms against actual HTTPS API: local login, wizard, named user creation, login choices and blocked commissioning
PASS actual Chromium desktop/phone layouts, named local-account creation, transport assignment and setup lock.
PASS live TLS SMTP/IMAP setup verification and commissioning
PASS actual browser token override for a signed-in user without approval permission on that route; token cleared after submission.
PASS real mail one-of-many approval/replay/denial reason; named token override; audited forced PRD-to-DEV return; withdrawal; approval-disabled route; failed-import reporting.
PASS signed OIDC/PKCE flow, pending-user verification, bad-signature rejection, SSO/local separation, provider-outage local sign-in and SSO-session revocation.
PASS email-only approval, scheduler/TCP execution, import deduplication and fail-closed real-SAP mode
ALL INTEGRATION CHECKS PASSED. No corporate SAP or real mailbox was contacted.
=== distribution ===
PASS distribution ZIP CRC/readback, Unicode, executable/readable permissions, private-data/key exclusions, output-path guard and service ownership matching.
=== network-setup ===
Please correct this: Choose 1, 2 or 3.
Please correct this: Choose one of the displayed local addresses.
Please correct this: Choose a port from 1 to 65535.
PASS Q&A both/server/client selection, loopback isolation, HTTPS origins, ports, private-address selection and invalid-answer correction.
=== mail-providers ===
PASS Microsoft Graph and Workspace adapter send/read paths, MIME parsing, cursor/seen persistence, sender identity and auto-response rejection using isolated API fixtures. No real tenant or mailbox contacted.
=== sap-connector ===
PASS Java/JCo method-contract fixture, actual child-process bridge, SID/client identity checks, operation matching, force validation, final-result proof and preserved SAP errors. No SAP SDK or SAP RFC wire session was used.
=== simulator ===
PASS shared transport directory, cofiles/data integrity, live route configuration and buffers/logs, standalone DEV/QAS/PRD lifecycle, realistic generation, named-user assignments, target outage, persistent asynchronous imports, deduplication and promotion.
=== transport-area ===
PASS configurable shared transport directory, retained profile settings and preservation of existing unmarked SAP directories and permissions.
=== separate-hosts ===
PASS distinct server/client runtimes and TLS authorities, upstream trust failure, canonical-address mismatch, client without server data, and independent lifecycle.
=== uninstall ===
PASS native service manifest checks; actual worker stop and server removal; audit retention; client process survives independently. Native Windows/macOS registration is not executed in this Linux test.

```

## Additional Java/JCo full-path suite

```text
PASS activation signature, one-time redemption, owner issuance ledger and first-admin creation
PASS real local users, password hashing, role protection, missing-SSO rejection and server-side setup gates
PASS client forms against actual HTTPS API: local login, wizard, named user creation, login choices and blocked commissioning
PASS live TLS SMTP/IMAP setup verification and commissioning
PASS real mail one-of-many approval/replay/denial reason; named token override; audited forced PRD-to-DEV return; withdrawal; approval-disabled route; failed-import reporting.
PASS email-only approval, scheduler/TCP execution, import deduplication and fail-closed real-SAP mode
PASS complete SAP-adapter application path through Java/JCo API fixture to live simulated DEV/QAS/PRD. This is a contract test, not SAP RFC wire validation.
ALL INTEGRATION CHECKS PASSED. No corporate SAP or real mailbox was contacted.

```
