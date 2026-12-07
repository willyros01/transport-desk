# Acceptance evidence — Transport Desk 0.3.0

Executed on Linux with Node.js 24.22.3 and JDK 21. This is an engineering review package. Tests use temporary synthetic users/keys and delete them; no real owner authority is generated.

| Check | Evidence |
|---|---|
| Local identities, setup lock, one-time installation activation | Integration suite passed |
| Signed OIDC, PKCE/nonce/signature rejection, provider outage/local login | Integration SSO fixture passed |
| Actual Chromium desktop/phone UI, account creation and token override | Browser integration passed |
| TLS SMTP/IMAP send + inbox receive | Local GreenMail fixture passed |
| One-of-many email decisions, replay, denial reasons, withdrawal | Workflow integration passed |
| Forced PRD-to-DEV return, named override actor/reason, approval-disabled route, RC8 | Workflow integration passed |
| Shared transport area, cofiles/data integrity, queues/logs/repositories, independent host lifecycle/outages | Simulator and transport-area suites passed |
| Actual Java child process, JCo API method fixture, identity/operation/finished-result validation | Connector suite passed; no native SAP SDK or RFC wire session |
| Full application through Java/JCo fixture to live DEV/QAS/PRD including forced workflow | SAP-path integration passed |
| Local/remote Q&A, invalid input correction | Network-setup suite passed |
| Distinct server/client runtimes and CAs, wrong trust/origin rejection, independent lifecycle | Separate-hosts suite passed |
| Stop/remove worker, retain audit, keep client serving | Uninstall suite passed on Linux; native service registration not executed |
| Graph and Workspace send/read, MIME and cursor persistence | Isolated provider API fixtures passed; no real tenant contacted |
| Freshly extracted owner kit with bundled dependencies | Full browser/SSO/email/workflow regression passed on extracted application |
| ZIP CRC, readable/executable permissions, exclusions and service ownership checks | Distribution suite passed |
| ABAP source syntax target 702 | abaplint 2.120.136: 0 issues, 23 files; not native SAP compilation |

Before production, Basis must validate actual SAP interfaces/authorizations, supported release combinations and native imports/logs. Native macOS/Windows unattended services and real corporate/iCloud email connections need deployment-host acceptance. App Store/APK/native desktop wrappers are not included.
