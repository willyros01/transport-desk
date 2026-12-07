# Recovery record — 2026-12-07

The selected original workspace became accessible again. It contains 116 current source files across the application and issuer directories, including changes newer than the uploaded 314,019-byte engineering checkpoint. This commit preserves those files without runtime data or node_modules. Static pattern review found no private-key blocks, GitHub credential tokens, AWS access IDs or Apple app-password patterns in the included source. Fixture credentials in tests are synthetic.

The latest filesystem edits include the network setup wizard, duplicate-start guard, durable atomic flat-file writes, Windows/Unix runtime bootstrap scripts, forced workflows, workflow tests and backend refresh coalescing. These changes must receive fresh regression checks; this recovery commit does not itself certify them.

Outstanding: installer/network separation and service upgrade validation; owner distribution automation; provider mail fixtures; SAP source packaging/instructions; updated illustrated guide; clean package acceptance and release assembly. Native SAP compilation/interoperability and native macOS/Windows service execution remain unverified.
