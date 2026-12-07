TRANSPORT DESK CLIENT / SERVER 0.2.0
First networked build with SAP simulation

WHAT IS IN THIS PACKAGE
client/ is a separate HTTPS program serving the browser interface.
It forwards authenticated requests over verified HTTPS to server/.
server/ is the only owner of transport data, credentials, approvals,
mail workers, the automatic scheduler, and the RFC simulation.
The processes can be restarted independently. Client programs and
browser devices share one authoritative server.

MAC QUICK START
1. Extract this new ZIP into your home directory. It creates a
   TD-Client-Server folder. This is a separate product folder.
2. With Node.js 24 installed, open Terminal and run:
   bash /Users/wrosales/TD-Client-Server/Start-Desk.txt
3. Allow the Mac certificate and Keychain prompts if shown.
   Setup generates a local test CA and HTTPS certificates.
   The client opens in your browser when the server is ready.
4. Copy the admin login password printed in Terminal.
   Sign in as admin, open Email setup, choose iCloud Mail,
   and enter the full address and an Apple app-specific password.
   Click Save and connect and Check inbox now.
   The worker restores the mailbox after restart.
5. Under Configure access, select qa and set its Approval email
   to an address you control, such as Gmail. Save.
6. Sign out and sign in as requester with the password printed
   in Terminal. Submit DEVK900101 for DEV to QA. Read the email
   in the approver inbox, click Approve, and send the prefilled
   reply. You can leave Reason: empty for approval.
7. The server reads replies every 30 seconds. The scheduler runs
   every 10 seconds and imports approved requests when due.
   Refresh the browser to see status or wait for its refresh.
   Inspect Import history and View detailed log.

Node.js and OpenSSL must be available on the worker computer.
The Mac launcher keeps the machine awake while it runs.
No Docker or Keycloak installation is needed for local demo login.
Demo passwords are unique for this installation and persist across
restarts. Company deployment uses OIDC SSO instead.

KEEP THE MAC WORKER RUNNING AFTER TERMINAL CLOSES
Complete the initial setup and stop the foreground launcher using
Control+C. In the product folder run:
  bash Install-Service.txt
This installs a per-user Mac login service and copies the programs
under Application Support. It restarts at user login and keeps the
Mac awake while this user is signed in. It does not run after logout.
View its log at:
  /Users/wrosales/Library/Application Support/TransportDesk-CS/service.log
To stop and remove the login service, run:
  launchctl bootout gui/$(id -u)/com.cuberoot.transportdesk
  rm /Users/wrosales/Library/LaunchAgents/com.cuberoot.transportdesk.plist

LOCAL FILES AND SAVED CREDENTIALS
Runtime files are under:
  /Users/wrosales/Library/Application Support/TransportDesk-CS
All data is private flat files on the worker machine. The program
enforces one server writer per data directory. Mail credentials
are encrypted using AES-256-GCM. On Mac the encryption key is in
the login Keychain. On Windows its key uses the current user's
DPAPI. Unix uses a service-owned 0600 key file, or TD_VAULT_KEY from
a secret manager. The app never returns saved secrets to clients.
Blank password fields keep existing credentials when other mailbox
settings are unchanged. Changing the mailbox needs its password.
Keep a protected backup of the whole runtime folder and arrange
Keychain recovery for the same Mac account.
The old demo data is in its own folder. This build starts fresh.

TOKEN OVERRIDE
The administrator sets a shared token under Configure access.
Use 16 to 256 characters. Every logged-in user holding the token
may approve a request by opening Approve with override token.
A reason is mandatory. The request records the authenticated user
ID, SSO subject if present, timestamp, skipped roles, and reason.
The server stores only a salted hash of the override token.
The token bypasses approval steps and can override a denial.
It preserves previous decisions for audit. It does not move the
scheduled time earlier. An already attempted import is not reopened.
Imports still use the worker's SAP credentials and authorizations.

TWO PROGRAMS ON SEPARATE COMPUTERS
The initial launcher runs both programs on your Mac. You can also
run them independently with Node.js:
  server/server.cjs
  client/client.cjs
The client service must have a reachable public HTTPS address.
Browser clients open that address on the company network.
The client itself contains no mailbox or SAP secrets.
For a client service on another host, give it its own TLS cert
and set TD_SERVER_URL to the server's internal HTTPS origin.
Provide TD_CA_CERT when the server uses a company or local CA.
The server must use the same TD_PUBLIC_ORIGIN as the client.
Set TD_SERVER_ORIGIN on the server to the HTTPS origin used by
TD_SERVER_URL on the remote client service.
Only the client service port needs to be available to users.
The server binds loopback by default. Set TD_SERVER_BIND to its
private network interface for a remote client service.
There is no requirement for a client process on each browser
device. The browser downloads and runs the client interface.

ENVIRONMENT SETTINGS
  TD_PUBLIC_ORIGIN    https://td.company.example:8765
  TD_TLS_KEY         TLS private key file for this program
  TD_TLS_CERT        TLS certificate file for this program
  TD_CA_CERT         CA certificate trusted for server proxy calls
  TD_SERVER_URL      https://server.company.example:8766
  TD_SERVER_ORIGIN   https://server.company.example:8766
  TD_SERVER_PORT     8766
  TD_CLIENT_PORT     8765
  TD_SERVER_BIND     127.0.0.1 by default
  TD_CLIENT_BIND     0.0.0.0 by default
  TRANSPORT_DESK_REQUEST_DIR  Private data directory
  TD_SCHEDULER_MS    10000 by default, minimum 1000

USING IPHONE OR IPAD AS A BROWSER CLIENT
The default Mac hostname is printed at startup, for example:
  https://Nunavut-1338.local:8765
Use that same address from Safari on the same trusted network.
Allow incoming connections for Node.js through the Mac firewall.
For company deployment use a certificate trusted by company devices.
For the local test CA, transfer only tls/root.crt to the iPad.
Install the certificate profile, then turn on trust at:
  Settings > General > About > Certificate Trust Settings
Apple requires this explicit approval for a manually installed CA.
The setup printout gives the exact certificate location.
Do not transfer root.key, server.key, the vault, or the runtime data.
Native iPhone/iPad app packaging is the next stage after this build.

COMPANY SSO
Set TD_AUTH_MODE=oidc and the following service environment values:
  TD_OIDC_ISSUER           Your HTTPS OIDC issuer
  TD_OIDC_CLIENT_ID        Registered client ID
  TD_OIDC_CLIENT_SECRET    Registered client secret
  TD_OIDC_ADMIN_SUB        SSO subject of the initial administrator
Register TD_PUBLIC_ORIGIN/auth/callback as a redirect URI.
Company mode does not fall back to demo login.
Enroll additional users under Configure access with their exact
SSO subjects. User identity in actions and overrides comes from
the server-validated SSO session.
Fresh production MFA is configurable in Configure access. When
enabled, set TD_OIDC_PRD_ACR to the provider's MFA assurance value.
Email decisions for production need fresh PRD MFA turned off.
Use a separate data directory for company and demo identities.
A Microsoft 365 email connection is independent of app SSO.

EMAIL WORKFLOW
Approvers remain in their usual email client. Approve and Deny
open a prefilled email addressed to the configured approval inbox.
They keep the subject unchanged, type after Reason:, and Send.
Approval reason is optional. Denial reason is mandatory.
A blank denial leaves the step pending and triggers a reminder.
Only one valid reply completes each approval step. Replies are
matched to the assigned sender, pending request, role, and a
decision-specific signed token with a 48-hour expiry.
Production systems must apply normal sender validation at the
company mail boundary. The TD message token and sender comparison
complement that policy. A displayed From header alone is not proof
of identity. Approvers should keep approval messages private.
Mailbox contents are not deleted, moved, or marked read by TD.

EMAIL OPTIONS IN THE ADMIN EMAIL SETUP PAGE
iCloud Mail is the local test preset. Enter the full iCloud email
address and reusable app-specific password once. Server settings
are prefilled. The saved connection is restored when TD restarts.
Microsoft 365 via Microsoft Graph uses mailbox, tenant ID, client
ID and secret with IT-authorized mail read and send access.
Google Workspace uses a delegated service account and Gmail API.
Custom SMTP plus IMAP uses your approved server settings over TLS.
SMTP relay plus inbound gateway receives raw MIME by HTTPS at:
  /api/mail/incoming
The gateway supplies Content-Type: message/rfc822 and an
Authorization: Bearer token matching the configured gateway token.
Restrict that inbound endpoint to the mail gateway at the company
network boundary.
Graph and Workspace use app/service credentials in this build.
The proposed Connect Microsoft 365 account consent flow is not
part of this version.

SAP LAB SCOPE
This build exercises a TCP RFC simulator with DEV, QAS and PRD,
demo login and email, approvals, scheduling, and return-code logs.
It includes the previous optional JCo/ABAP lab bridge. Production
TMS import operations and additional landscape administration
require development and verification on a non-production SAP system.
The three test transports return 0, 4 and 8 when moved to QA.
Test with simulated SAP before configuring a real corporate system.

VALIDATION
Separate HTTPS client and server processes, verified certificate
trust, secure cookies, permissions, token override with mandatory
reason, denied-request override, automatic scheduler and RFC
simulation, client-independent processing, persistence after
server restart, and duplicate-writer protection are tested on Linux. Live TLS
SMTP/IMAP reply handling and gateway delivery were tested using
an actual local mail server. An OIDC fixture verified signed SSO
tokens and PKCE through the client to the server. Client form and
navigation tests used a DOM runtime against the actual HTTPS API.
Mac Keychain trust prompts, Mac login service installation, Windows
DPAPI, native app packages, real iCloud credentials, and corporate
tenant permissions require validation on the target systems.
