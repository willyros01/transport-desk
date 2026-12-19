# Quick start: Approver

**You decide whether a transport may be imported.**

**By email (most approvers; no TD account needed)**

1. Open the email "Approve DEVK… into QAS?" on your phone or computer.
2. Read who asks and why, the transport, the route, the number of objects, the ticket and when it imports. Read any yellow warning.
3. To approve: tap **Approve**, or reply with the word **APPROVE**.
4. To reject: tap **Reject**, or reply **REJECT** and your reason, for example "REJECT not tested yet".
5. Reply from the address the email came to. Any mail app works.
6. You get a confirmation email, and later the import result.

**In Transport Desk (approvers set to "In TD")**

1. Sign in. **My Approvals** shows each transport waiting for you. You get no approval emails.
2. Tap **Approve**, or tap **Reject**, type why, and tap **Reject** again.

**In the ticket (approvers set to "Ticket")**

1. Approve or reject in the Jira or ServiceNow ticket that the request names (ServiceNow: the change's approval; Jira: move it to the agreed status, for example Approved).
2. You get no approval emails and no buttons in TD. TD reads your decision from the ticket within a minute.

**The yellow warning** means the transport changes the same objects as an older transport still waiting, or a newer one already imported. Check with the developer before approving.
