# SAP Transport Desk

JavaScript client/server transport management with email approvals, configurable authentication, flat-file persistence, SAP JCo gateway source, and independent DEV/QAS/PRD acceptance hosts.

Engineering build 0.3.0: not yet a completed production distribution. Native SAP interoperability and release compatibility remain unverified. Simulator acceptance does not establish native SAP RFC wire compatibility.

## Source layout

- `td-client-server/`: application, configuration, SAP gateway sources, simulators and regression tests.
- `td-owner-tools/`: installation-key issuer source. Customer distributions must exclude this folder. Private signing keys are never stored in Git.

## Development rules

Read AGENTS.md and App-Design-Guideline.txt before changing code. Preserve work with commits and verified pushes at every milestone. Exclude credentials, runtime data, dependencies and private signing keys. Record test evidence without claiming unexecuted checks passed.

## Recovery

The current workspace contains source changes newer than the uploaded 314,019-byte engineering checkpoint. Both the checkpoint baseline and these later changes have been inspected; this recovery commit preserves the later available workspace source. See RECOVERY.md for scope and remaining work.
