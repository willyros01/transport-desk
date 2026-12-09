# SAP Transport Desk

For the native **0.5.3** applications, follow the [desktop installation and operations guide](td-client-server/docs/Desktop-0.5.3.md). [Download the large-print PDF](td-client-server/docs/TD-Desktop-0.5.3.pdf). It covers Owner licensing, server and client setup, laboratory commissioning, reports and credential recovery.

## Archived 0.3.0 engineering package

Engineering review package: JavaScript client/server transport management with email approvals, configurable authentication, flat-file persistence, a real Java/JCo gateway path, SAP source delivery and independent DEV/QAS/PRD acceptance hosts.

## Start

Use the TD-Owner-Kit ZIP for the owner's first local test. Extract it into your home folder and open START-HERE.html. Initialize your private authority with td-owner-tools/Start-Owner.txt, then launch td-client-server/Start-Desk.txt. On Windows use the matching .ps1 scripts.

Follow [the illustrated guide](td-client-server/docs/TD-Deployment-Guide.html). It has 34 numbered chapters, screenshots and field/process illustrations. No users or private signing authority are pre-created. Customer distributions exclude owner tools and all private/runtime stores.

## Source layout

- td-client-server/: application, configuration, SAP gateway sources, simulators and regression tests.
- td-owner-tools/: owner activation issuer and customer archive builder. Private signing keys are never stored here or in Git.
- tools/: reproducible release/guide builders; JS dependencies are installed locally and bundled only in release archives.

See [acceptance evidence](td-client-server/docs/ACCEPTANCE.md) and [SAP installation manifest](td-client-server/sap/OBJECT-MANIFEST.md).

The extracted owner ZIP passed the browser/local-user/SSO-fixture/TLS-email/workflow regression. Simulator and Java/JCo contract tests also passed. Native SAP interoperability, release certification and native Mac/Windows service execution remain unverified. This package must not be represented as production-certified for all SAP releases. Browser clients are included; native App Store/APK/desktop wrappers are not.

Read AGENTS.md and App-Design-Guideline.txt before development. Commit and verify remote pushes at every milestone. GitHub is the source of truth.
