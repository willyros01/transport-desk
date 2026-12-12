# Transport Desk 0.5.6 repair branch

These changes require the updated TD Server and TD Client together. Keep the existing store and installation keys.

## People and Setup

1. In People, sort by a role to bring its members to the top. Select People above the matrix to collapse or reopen the list. Add person stays available. Open Actions on a row to resend a password link or remove an account.
2. If a new route was enabled after accounts were created, review the rows offering to apply existing requester or approver roles to all routes. Confirm only for people authorized for every enabled route, including forced returns. Independent approval is still required. A requester cannot approve their own request.
3. A change to an approver, mover, or administrator may pause operations. Use Review and confirm in Setup. Resolve failed checks and select Confirm changes and resume. Do not sign out to apply a role change.
4. Under People, open My administrator emails, choose setup alerts, certificate expiry, other service alerts and the daily summary, and save. Each administrator has separate choices. The summary covers the previous calendar day in TD Server local time. A person with both administrator and mover roles gets one summary, subject to their administrator setting.

## Transports and email

- Requesters get automatic updates while Transports is open. Refreshing preserves typed text. Returning to the page refreshes it again.
- Approvers using TD see Waiting for approval and My approval history. Movers see Processed transports below the approved queues. Open a transport to see the request, decisions, times, import and SAP return codes when available.
- Email approvers reply from the enrolled address with APPROVE or REJECT followed by a reason for rejection. Keep the original subject. Production routes requiring fresh MFA must be approved in TD. A reply received while paused is checked again when service resumes. Expired, already decided or no longer authorized replies cannot decide a request. Mail skipped by an older version may need to be sent again for still-pending requests.
- Requesters and participating email approvers receive status updates. Movers receive immediate notices only for failures on assigned routes, plus the daily summary. Daily counts summarize TD mail, excluding summaries themselves.

## Verification

Run node test-056-repairs.cjs from td-native with the server dependencies installed. The test uses a temporary store, a fake mail transport and simulated IMAP responses. The iPad and end-to-end tests use the TD lab. External provider delivery and production SAP interoperability require separate verification.
