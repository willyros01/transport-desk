# Transport Desk 0.5.0 — development checkpoint
Not an installer or operational release.

## Architecture
Four separate packages: server, client, RFC simulator and private owner licensing.
Tauri 2 desktop shells share frontend technologies; the existing HTTPS browser UI remains available on mobile. No mobile binaries. Server retains business logic, secrets and authorization. The simulator stays independent and uses the existing RFC listeners; genuine SAP compatibility is not established by simulator tests.

## Implemented
- Activation and administrator submission capture the form before awaiting a network request, disable repeat submission, confirm progress and success, refresh the session and recover already-committed state.
- Owner desktop control IPC invokes only allowlisted licensing operations; passphrases travel via standard input, never command-line arguments. Private keys remain outside the product.
- Tauri source and per-component resource staging skeleton.
- Simulator control panel and authenticated loopback management backend: status, random generation, graceful stop; tested against running lab.
- Existing separate legacy launchers and runtime migration are preserved.
- Unit regression, native owner backend test and legacy local HTTPS smoke test.

## Release gates still open
- Implement the graphical server/client configuration and service management, individual simulator instance management, distributed simulator bindings, local startup certificate trust workflow, graphical setup-key access, customer packaging and upgrade/rollback. Current desktop shell explicitly labels server/client controls as incomplete. Simulator and owner controls require native installation testing.
- Build and test Tauri on macOS Intel and ARM64 (universal wrapper and helper architecture verification); sign/notarize; Windows x64 NSIS; Linux x64 and ARM64 Debian packages and standalone binaries. Bundle suitable runtime dependencies and verify licenses; staging assumes supplied native runtime and does not download one.
- Finish real Chromium onboarding test (Playwright installed here but browser executable absent), full SAP workflow tests and real SAP RFC interoperability validation.
- Validate fresh install, restart, OS service registration, same-host and distributed topology, iOS/Android browser access, owner key upgrade preservation, security and real screenshots.
- Update illustrated installation/operations guide from the tested applications. Do not publish the current checkpoint as 0.5.0.
