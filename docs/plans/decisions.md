# Transport Desk: product decisions

Settled decisions, recorded so they are not reopened by accident. Newest first.

---

## D-002: The current TD 0.5.6.5 is the baseline for every future build

Decided by: Willy (Wilfredo Rosales), 17 Dec 2026

**Decision.** The TD 0.5.6.5 Willy runs today is the official copy, including its owner
key. Every future change, modification and enhancement starts from it. Nothing else counts
as a baseline.

**What the baseline is.**

- Baseline commit: d135ab593c9d3aaf0ed2483a0b3d8ce755571d02 (branch td-baseline-0565).
- It is the 0.5.6.5 published on Cuberoot on 13 Dec 2026 (7521e03, run 49160199564; Mac
  Universal Server batch email fix 7d57d02, run 49178670804) plus the 14 Dec batch
  approval changes Willy runs on his Mac: natural batch reply wording (d14d501) and the
  approval email's Review button that opens one web page to approve or reject a whole batch
  in one submit (19b5d7c, fdb07a1, 7087a9c; Mac Universal Server built in run 49200802958).
  d135ab5 only improves a test; its code is the same as 7087a9c.
- The batch approval web page works flawlessly (Willy, 17 Dec 2026). Do not change it.
- Owner trust anchor: td-native/TD-Server/server/license-public.json as in that commit
  (keyId a97f6f318c47da498d25bc54). Keep it unchanged; never create a new owner authority.

**Not part of the baseline.** Older starting points named in earlier plans (0.5.6 at
d96f6c8, branch td-next-release, owner key a6bf9d1be9cfe61229a296c9, branch
td-057-candidate). Their work comes in only if Willy asks for it.

**Note.** Cuberoot does not have the Review page yet: its Mac Universal Server is still
7d57d02 (run 49178670804) and its other installers are 7521e03. The Review page Mac Server
is only in GitHub run 49200802958 (kept until 22 Dec 2026).

---

## D-001: TD will not create transports or assign objects to them

Decided by: Willy (Wilfredo Rosales), 11 Dec 2026

**Decision.** Transport Desk does not create SAP transport requests and does not attach
objects to them, not from its own screens and not from Jira, ServiceNow or any other
ticket system. SAP's own change recording stays the single source of what goes into a
transport.

**Why (Willy).**

- In SAP, saving a change to a customizing or repository object (an SAP-delivered ABAP
  program, a table entry, …) records the change into a transport at that moment, in a
  client set to record changes automatically. SAP asks for an existing request or a new
  one; nothing is missed.
- That automatic recording is the fail-safe that keeps the instances in the landscape
  (DEV, QAS, PRD) consistent. SAP also locks the changed object to that request until it
  is released, so another request cannot capture it half-finished.
- Creating empty requests and attaching objects by hand is cumbersome and error-prone,
  and it works around that safeguard.

**What was checked.** SAP does provide a remote-enabled BAPI_CTREQUEST_CREATE (and
BAPI_CTREQUEST_CREATE_TASKS) that creates an empty request with tasks. Some vendors use it
to "create transports from a Jira issue or ServiceNow ticket". It only opens a container;
the changes are still made and recorded in SAP. TD will not offer this.

**What TD does instead.**

- TD starts where SAP's recording ends: release (only when "Allow release in TD" is on,
  and only by the transport's owner), request import, approve, import, report.
- Jira / ServiceNow are linked by the ticket number on the TD request (links, status
  notes, approve-from-the-ticket); nothing is created in SAP from the ticket.

**Revisit only if.** A future SAP mechanism makes request creation part of SAP's own
recording safeguard, or a customer requirement cannot be met otherwise. Even then, ask
Willy first.
