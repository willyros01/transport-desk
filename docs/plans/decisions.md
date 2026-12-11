# Transport Desk: product decisions

Settled decisions, recorded so they are not reopened by accident. Newest first.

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
