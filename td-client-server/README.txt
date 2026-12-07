TRANSPORT DESK 0.3.2 — ENGINEERING REVIEW PACKAGE

START WITH docs/TD-Deployment-Guide.html (large-print, numbered, illustrated).
The PDF contains the same instructions. This replaces the older 0.2 guide.

TONIGHT ON WILLY'S MAC
1. Extract TD-Owner-Kit.zip into /Users/wrosales.
2. Run: bash /Users/wrosales/TD-Owner-Kit/td-owner-tools/Start-Owner.txt
   Choose 1 to create your private signing authority outside the product.
3. Run: bash /Users/wrosales/TD-Owner-Kit/td-client-server/Start-Desk.txt
   Answer the network questions. Leave this Terminal running.
4. Copy the browser's installation request. In another Terminal use the owner
   tool, choose 2, and issue a one-time activation key for that request.
5. Activate in the browser; create your own administrator using the different
   one-use administrator setup key printed by the server.
6. Select Simulation; start DEV/QAS/PRD; discover the shared landscape.
7. Create named requester and independent email-only approver accounts.
8. Configure iCloud or the corporate mail option. iCloud needs the mailbox
   address AND a new app-specific password. Send/receive the setup test reply.
9. Run every commissioning check, then enable operations. Assign a generated
   released transport to the requester and submit it for email approval.
10. Approver clicks Approve or Deny and SENDS the prepared email reply.
    Approval reason optional; denial reason mandatory. One eligible approval
    is sufficient. Watch the automatic import and inspect its detailed log.

Customer installations use the TD-Client-Server folder/ZIP prepared by you.
Never include td-owner-tools or your private owner store in customer deliveries.
Owner tool choice 4 builds a customer ZIP with only your public authority.
The unprepared review package intentionally contains no production authority.

PLATFORMS / PREREQUISITES
The server and client host run as independent Node.js processes on Mac,
Windows or supported Linux. Foreground and native background registration
scripts are supplied. Bundled JS dependencies avoid npm during normal setup.
Launchers can install a checksum-verified private Node.js 24 runtime for
Mac/Linux/Windows x64/arm64. Other Unix platforms need IT-provided prerequisites.
No Docker, SQLite or paid DB. Mail requires reachable approved mail services.
Mobile/desktop browsers use HTTPS; no native App Store/APK/desktop wrappers
are included. iPhone/iPad do not host the always-on worker.

SIMULATOR
bash simulator/startsap DEV DEV
bash simulator/startsap QAS QAS
bash simulator/startsap PRD PRD
bash simulator/statussap
bash simulator/stopsap DEV
The shared tree defaults to /Users/wrosales/.transportdesk-simulator/usr/sap/trans
on Willy's Mac. Its route/profile files, cofiles/data, buffers and logs are
actively used. Never use a real transport share for this simulator.
Simulation uses authenticated TLS/JSON; it is not the SAP RFC wire protocol.

REAL SAP
A real Java/JCo client and SAP Z_TD_API gateway sources are included. Use an
SAP-supported JDK/JCo/OS/CPU combination; SAP SDKs are customer-supplied.
See sap/OBJECT-MANIFEST.md and the illustrated guide. TD-SAP-Source.zip is an
abapGit SOURCE delivery. Genuine CTS exports must be produced inside SAP.
No direct SIDadm shell execution is used by TD's RFC design.
Native SAP compilation, interoperability, authorizations and release-specific
TMS interfaces must be validated by Basis before production use. Offline ABAP
syntax and Java/JCo contract fixtures do not certify real SAP compatibility.

BACKGROUND / UNINSTALL
Use Install-Service after foreground setup. Native OS authorization may be
required. Uninstall-Server retains private audit/configuration/activation by
 default; erasing server data requires an explicit deletion phrase. Client
hosting and shared prerequisites remain. Stop simulator hosts separately.

EVIDENCE / LIMITS
See docs/ACCEPTANCE.md for executed checks and remaining native validations.
No corporate SAP system, iCloud mailbox, M365 tenant or Workspace tenant was
contacted by automated tests. SMTP/IMAP were exercised against a local TLS
mail server, Graph/Workspace against isolated API fixtures, and browser flows
against actual Chromium. Native Mac/Windows service execution remains untested.
