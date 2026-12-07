# Transport Desk 0.3.1 engineering review

The current JavaScript client/server, independent SAP landscape simulator, actual Java/JCo gateway path and SAP source delivery are packaged for review. See docs/ACCEPTANCE.md for executed evidence and docs/TD-Deployment-Guide.html for the full procedure.

- No predefined application users, owner authority, passwords or runtime data are distributed.
- Owner initializes the private signing authority locally and issues installation-bound one-use keys.
- Both/split-host Q&A, HTTPS trust, commissioning, email workflow, real user administration, optional verified SSO/MFA, token override, force routes, persistent imports, logs, service and uninstall tooling are present.
- JS dependencies are bundled in downloadable archives, excluded from source control.
- Customer delivery excludes owner issuer tools and all private owner/runtime stores.
- Native SAP compilation/interoperability and supported-release certification are not completed or implied. SAP source ZIP is not a CTS binary export.
- Native macOS/Windows service execution and actual corporate/iCloud provider acceptance remain deployment-host validations.
- Native App Store/APK/desktop wrappers are outside this browser-client review package.

GitHub is the source of truth. Save and verify milestone commits; never rely only on a temporary workspace. This document supersedes the earlier stale checklist in the recovered engineering checkpoint.
