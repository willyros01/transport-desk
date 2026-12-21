# Transport Desk development

Read App-Design-Guideline.txt in full before every coding task.

Use large, readable user-facing fonts. Keep client screens thin; enforce business rules, authorization and secrets on the worker. Flat-file storage; no paid database or Docker dependency. Do not pre-create user accounts.

GitHub is the source of truth. Commit and push recoverable milestones, including unfinished engineering work clearly labelled as such. Verify the resulting remote commit; do not claim preservation before verification. Never commit runtime records, credentials or private signing keys.

Run relevant tests before releases. Clearly distinguish simulator acceptance, Java/JCo API-contract fixtures, offline ABAP checks and native SAP interoperability. Do not call unexecuted tests successful. Keep documentation and installation scripts aligned with the code.

Preserve Owner-Tools separately from customer distributions. The issuer source is not a private signing key; never generate the owner's production private authority in an assistant workspace.

