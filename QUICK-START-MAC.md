# Transport Desk 0.3.0 — Quick start (Mac)

1. Download TD-Owner-Kit.zip. In Finder, copy it to /Users/wrosales and double-click it. Confirm the folder is /Users/wrosales/TD-Owner-Kit.
2. In Terminal run:
   bash /Users/wrosales/TD-Owner-Kit/td-owner-tools/Start-Owner.txt
   Select 1 only for a new owner authority; select 3 if you already have one. Keep the private passphrase and signing store on your Mac.
3. In a separate Terminal run:
   bash /Users/wrosales/TD-Owner-Kit/td-client-server/Start-Desk.txt
   Choose both components (1), loopback for Mac-only or the displayed LAN address for iPad access, and accept ports 8765/8766 if free. Select local test CA for this simulated test. Follow the certificate trust instructions; do not bypass TLS.
4. Copy the TDR1 request from the browser. Run Start-Owner again, choose 2, issue the installation key and paste the TD1 key into the browser. Use the one-use setup key printed by the worker to create your own named administrator.
5. In Installation setup choose Simulation, start DEV/QAS/PRD, discover the landscape, enable the desired routes and retain approval requirements.
6. Create a named requester and a separate email-only approver. Assign a released normal-success transport to the requester.
7. Configure iCloud (or your approved mail provider) on the worker. For iCloud use a new Apple app-specific password; enter it only in TD. Send the setup test message, send the verification reply from your mail application, and check the inbox in TD.
8. Run setup checks and complete commissioning. Sign in as the requester and submit a DEV-to-QAS request. Approve using the received email and send the prepared reply. Verify the automatic import, return code and detailed log.
9. Keep the worker Terminal open. Ctrl+C stops the foreground application. Restart using the same Start-Desk command; saved data remains.

No default accounts, Docker, database, or external OpenSSL executable required. Node 24 can be provisioned by the launcher. Real SAP, native OS services and real mail-provider connectivity remain deployment-host acceptance checks. This is an engineering review, not SAP-certified production software.

For full illustrated instructions, open START-HERE.html or td-client-server/docs/TD-Deployment-Guide.pdf inside the kit.
