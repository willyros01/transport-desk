# Transport Desk: product decisions

Settled decisions, recorded so they are not reopened by accident. Newest first.

---

## D-002: The published TD 0.5.6.5 is the baseline for every future build

Decided by: Willy (Wilfredo Rosales), 17 Dec 2026

**Decision.** The TD 0.5.6.5 release published on Cuberoot Restricted Downloads on
13 Dec 2026 is the official copy, including its owner key. Every future change,
modification and enhancement starts from it. Nothing else counts as a baseline.

**What the baseline is.**

- Baseline commit: 7d57d0228c3c82d9c6b4668ff86cdabe5d3f87b9 (branch td-baseline-0565,
  tag td-0.5.6.5-baseline). It is the published code: 15 installers were built from
  7521e03b7109830ee10674536ec212d073d17fc0 (run 49160199564), and the Mac Universal Server
  was replaced from 7d57d02 (run 49178670804, batch approval email fix), which adds one
  commit on top of 7521e03.
- Owner trust anchor: td-native/TD-Server/server/license-public.json as in that commit
  (keyId a97f6f318c47da498d25bc54). Keep it unchanged; never create a new owner authority.

**Not part of the baseline.** Older starting points named in earlier plans (0.5.6 at
d96f6c8, branch td-next-release, owner key a6bf9d1be9cfe61229a296c9, branch
td-057-candidate) and the unpublished 14 Dec Mac Server branches (td-0565-batch-reply-fix,
td-0565-batch-review). Any of their work is brought in only if Willy asks for it.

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
