from pathlib import Path
import html,json,base64,shutil
from reportlab.platypus import SimpleDocTemplate,Paragraph,Spacer,Image,PageBreak,KeepTogether
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib import colors
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.utils import ImageReader
ROOT=Path.cwd(); OUT=ROOT/'td-client-server/docs'; OUT.mkdir(exist_ok=True)
C=[]
def add(title,steps,expected,fields,img=None):C.append(dict(title=title,steps=steps,expected=expected,fields=fields,img=img))
add('Choose tonight\'s test path',[
'This is the 0.3.0 engineering review package. Use the standalone simulated DEV, QAS and PRD hosts for tonight\'s acceptance. Real SAP mode is implemented but native SAP interoperability has not been validated.',
'The server starts first and listens for HTTPS requests. The web page does not start the server. The worker owns approvals, email, persistence and scheduling. Browsers on phones and tablets connect to the client host.',
'No database, Docker, predefined users or external OpenSSL executable is required by the application. A reachable service mailbox is required to complete commissioning.'],
'You understand which backend you will use and which machine stays running.', ['Mac/Windows/Linux worker','Separate HTTPS client host or same machine','Browser clients: iPhone/iPad/Android/desktop'])
add('Extract the owner test kit into your home folder',[
'Download TD-Owner-Kit.zip. In Finder choose Go > Go to Folder and enter /Users/wrosales. Copy the ZIP there, then double-click it.',
'Expected folder: /Users/wrosales/TD-Owner-Kit. It contains td-client-server, td-owner-tools and START-HERE.html. If Finder appends a duplicate suffix, use that actual folder name. Keep all three items together.',
'For Windows, extract into a folder owned by your Windows account. For Linux, extract into a folder owned by your worker account. The archive uses readable file permissions and executable script permissions. Do not apply recursive chmod to your home directory.'],
'You can read and copy the extracted files. No administrator privileges are needed for extraction.', ['/Users/wrosales/TD-Owner-Kit/td-client-server','/Users/wrosales/TD-Owner-Kit/td-owner-tools','/Users/wrosales/TD-Owner-Kit/START-HERE.html'])
add('Prepare your private owner authority once',[
'Open Terminal. Run: bash /Users/wrosales/TD-Owner-Kit/td-owner-tools/Start-Owner.txt. On Windows run Start-Owner.ps1 from PowerShell.',
'Choose 1. Press Enter to accept the private key-store path and product folder. Choose a private passphrase of at least 16 characters and confirm it. Input is hidden. Keep the passphrase yourself; do not send it in chat.',
'The generator creates an encrypted signing key outside the product folder and installs only its public verification key into td-client-server/server/license-public.json. Back up the private store securely. Never distribute it.',
'If an authority already exists, choose 3 to prepare another product with its existing public key. Do not create a replacement authority to solve an ordinary installation error.'],
'Your private authority exists only on your computer; the product trusts its public key.', ['Owner-only store: /Users/wrosales/.transportdesk-owner','Public verification key: product/server/license-public.json','Private passphrase: hidden; never packaged'])
add('Start and answer the network questions',[
'Run: bash /Users/wrosales/TD-Owner-Kit/td-client-server/Start-Desk.txt. On Windows run Start-Desk.ps1. The launcher reuses Node.js 24 or newer if present, otherwise downloads and verifies a private Node.js 24 runtime on supported Mac/Linux/Windows 64-bit platforms.',
'For tonight, select 1 = server and client here. Select the loopback listening address for Mac-only testing; select the displayed trusted LAN address if your iPad will connect. Enter the Mac DNS name or LAN IPv4 address that clients will actually use.',
'Accept client port 8765 and server port 8766 unless occupied. Select 1 = create a private local CA for tonight, or 2 = use IT-supplied PEM key, certificate chain and CA files.',
'Leave this Terminal open. The scripts use bundled JavaScript dependencies; an npm download is only needed if those folders were removed. First-time Node acquisition needs internet access or an IT-provided Node runtime.'],
'Terminal prints the client HTTPS address, runtime path and one-use administrator setup key.', ['Components: both','Client: https://Mac-name-or-IP:8765','Worker: https://127.0.0.1:8766','No globally installed Node is overwritten'])
add('Trust HTTPS on the Mac',[
'The Mac setup attempts to trust the local test CA in your login Keychain. Allow the legitimate macOS prompt if shown.',
'If automatic trust fails, open Keychain Access. Import the public root.crt from the printed TLS directory into your login keychain. Open that certificate, expand Trust and set SSL trust according to your company policy.',
'Reopen the exact printed client URL. If Safari reports a certificate error, correct hostname and trust configuration. Do not disable TLS validation. For managed corporate deployment use an IT-issued certificate trusted by company devices.'],
'The printed HTTPS address opens without a certificate warning.', ['Mac runtime: /Users/wrosales/Library/Application Support/TransportDesk-CS','Public CA: tls/root.crt','Private keys remain on their host'])
add('Activate this installation with your owner-issued key',[
'In the browser activation screen, copy the installation request code beginning TDR1. Keep the running worker Terminal open.',
'Open a second Terminal and run the same Start-Owner.txt command. Choose 2, accept the same private store, enter your private passphrase, paste the request code, enter your organization and choose validity days (0 means no expiry).',
'The tool prints a private key-file path. Open that file locally, copy its TD1 activation text, paste it into the browser and select Activate installation.',
'Activation is bound to this machine and installation request. It is consumed once; saved activation is reused on restart. The offline mechanism does not provide a central anti-cloning service or tamper-proof DRM.'],
'The browser advances to first-administrator creation.', ['Browser: copy TDR1 request','Owner generator: issue TD1 key','Browser: Activate installation'])
add('Create your real first administrator',[
'Use the one-use administrator setup key printed by the running server. This is different from the installation activation key.',
'Enter your own user ID, full name and email address. Choose a password of 12-256 characters that does not contain your user ID, and confirm it. No default admin or sample users exist.',
'Create the account and sign in. Keep this named local administrator available while testing without SSO. Its password is salted and hashed on the worker.'],
'The setup page opens while transport operations remain locked.', ['Installation activation key: owner issued','Administrator setup key: printed in worker console','Your account: chosen by you'], 'local-login')
add('Start the simulated SAP landscape',[
'In Installation setup choose Simulation and select Start DEV, QAS and PRD test hosts, then Discover transport landscape. The three hosts are independent processes.',
'Alternatively, from td-client-server run: bash simulator/startsap DEV DEV ; bash simulator/startsap QAS QAS ; bash simulator/startsap PRD PRD. Run each command separately. startsap DEV alone also chooses DEV role.',
'DEV startup generates realistic randomized transports: workbench/customizing, tasks, objects, release states and dependency examples. They are simulation payloads, not genuine R3trans binary exports.'],
'TD discovers DEV, QAS and PRD and the standard development-to-quality and quality-to-production routes.', ['startsap DEV [DEV]','startsap QAS QAS','startsap PRD PRD','stopsap SID'], 'shared-landscape')
add('Inspect and configure the shared transport area',[
'The default simulator root is your home directory\'s .transportdesk-simulator folder. Its usr/sap/trans tree is shared by all simulated instances. It contains bin, buffer, cofiles, data, log and tmp.',
'The setup screen shows the exact directory. Its domain route JSON and TP_DOMAIN_TD_SIMULATION.PFL are actively read. Saving routes changes forwarding; profile timing/concurrency changes affect imports. Use the TD landscape form to edit simulator policy.',
'An alternative absolute TD_SIM_TRANS_DIR may be supplied by IT before first startup. Never point the simulator at a real transport share. It refuses an unmarked, non-empty directory rather than replacing it.'],
'Exported K and R files exist, queue buffers change during imports, and target repositories are updated by simulated payloads.', ['cofiles/Knnnnnn.SID','data/Rnnnnnn.SID','buffer/target','bin/route configuration + TP profile','log/import execution'], 'shared-landscape')
add('Enable the routes and choose approval policy',[
'Select the discovered routes you will use. Leave approval required on for the first test. Save setup choices.',
'Set a production flag for any production route, even if its ID is not qa-prd. Force-only routes must also explicitly allow force and are excluded from automatic forward routing.',
'Complete the route configuration before assigning people. Changes to routes, credentials, permissions or mail settings invalidate commissioning and lock operations until checks are repeated.'],
'Only explicitly enabled, validated routes become operational.', ['dev-qa: DEV -> QAS','qa-prd: QAS -> PRD, production','Optional force-only return: PRD -> DEV'], 'setup-mode')
add('Create named requesters and email-only approvers',[
'Select Create users and approvers or Configure access. Enter a unique user ID, name and email for each person.',
'For a requester, choose Local password when SSO is absent, set and confirm the password and grant Request permission on the intended routes. Select administrator only for designated TD administrators.',
'For an approver who must never log in, choose Email only. Grant the route\'s named approval role, such as Transport Approver. Do not create an app password for an email-only account.',
'You may create multiple eligible approvers. One valid independent approval is sufficient. Configure at least one approver other than the requester; self-approval is rejected.'],
'The route has a real requester and at least one independent approver with a reachable email address.', ['Requester: Local or verified SSO + Request','Approver: Email only + route approval role','Multiple eligible approvers: first valid approval wins'], 'create-user')
add('Assign generated transports to actual users',[
'Open Transport management. Select a generated transport and inspect its description, release status, tasks, objects and dependency list.',
'Choose the Creator and Requester from the named accounts you created, then save assignments. Accounts are selected from current permissions; no demonstration users are inserted.',
'Release an eligible modifiable transport after setup is complete. For the first operation choose an already released transport with the normal-success scenario.'],
'The released transport appears in the requester\'s allowed selection.', ['Creator: named account','Requester: account with route Request permission','Status: released before movement'], 'transport-assignment')
add('Choose the service mailbox',[
'TD uses one centrally configured service mailbox for outbound requests and inbound approval replies. The worker needs permission to send and receive for that mailbox.',
'Requester and approver addresses belong on their TD account records; they are not extra service-mailbox logins. Approvers receive a message in their usual mailbox and send a reply with their own mail application.',
'A configured Apple Mail or Outlook application does not give TD transparent access to its private credentials or inbox. Configure the worker\'s approved provider connection instead. Only the worker stores that connection.'],
'You have chosen iCloud, custom SMTP/IMAP, Microsoft Graph, Google Workspace, or SMTP plus inbound gateway.', ['Service mailbox: td@company.test (example)','Requester: their own email','Approver(s): their own email'])
add('Configure iCloud for tonight\'s test',[
'Open https://account.apple.com in your own browser. Sign in, select Sign-In and Security > App-Specific Passwords > Generate an app-specific password. Two-factor authentication must be enabled on the Apple account. Label it Transport Desk worker.',
'In TD Email setup select iCloud. Enter your primary iCloud Mail address and the newly generated app-specific password. Leave the optional IMAP username blank initially; TD uses the short part before @. If Apple requires the full address, enter it in that field.',
'Save. TD fills SMTP smtp.mail.me.com:587 with STARTTLS and IMAP imap.mail.me.com:993 with TLS automatically. The same app-specific password is used for sending and reading.',
'This is a reusable app-specific password until revoked, not a one-time login code. Configure it on the worker only; iPad/iPhone clients do not each need a mailbox password. Never reuse a password already exposed in chat.'],
'The provider is saved, but setup is not complete until a round-trip test succeeds.', ['Provider: iCloud','Address: your primary iCloud address','App-specific password: entered only in TD','Optional IMAP username override'], 'icloud')
add('Prove sending and receiving before operations',[
'Return to Installation setup. Enter a reachable test recipient and select Send setup test email.',
'Open that message in your normal mail app. Use its verification reply action and actually send the prepared message back to the TD service mailbox.',
'Select Check for test email. Wait for the next inbox poll if necessary. A successful SMTP send alone is not enough: TD must receive and validate the reply.',
'If sending fails, inspect provider credentials, host, TLS and firewall. If reading fails, check the mailbox address, IMAP user, provider API permissions or gateway delivery. Keep the original error text; do not loosen TLS checks.'],
'Both sending and receiving are verified in the setup screen.', ['TD sends verification email','Recipient sends verification reply','Worker reads and verifies reply','Setup: sending and receiving verified'])
add('Complete commissioning',[
'Finish user/route coverage, service mailbox proof, HTTPS and backend discovery. Select Run setup checks.',
'Read every failed check and correct that specific item. The Complete setup and enable operations button remains disabled until required checks pass.',
'Select Complete setup and enable operations. If you later change guarded settings, repeat the checks; the operational lock is enforced on the server, not just hidden buttons.'],
'Request and import controls become available only after validated commissioning.', ['License','Private storage + HTTPS','Named users + route permissions','Mailbox round trip','Backend capabilities + queues'])
add('Request movement and approve entirely by email',[
'Sign in as your requester. Select a released transport, enabled route and reason; submit it. TD emails eligible approvers automatically.',
'The approver opens that email and selects Approve or Deny. The action prepares an email reply in their usual mail app. They must send it: clicking alone does not deliver a decision.',
'Approval reason is optional. For denial, enter text after Reason: at the top of the reply; denial without a reason is rejected and a reminder is sent. Keep the generated TD-REPLY subject unchanged.',
'TD matches the sender and signed recipient-specific decision token. Tokens expire after 48 hours; repeated replies do not cause another import. Once one eligible independent approval is recorded, the request joins the automatic queue.'],
'The request changes from waiting for approval to approved/queued, or denied with its recorded reason.', ['Email Approve -> prepared reply -> Send','Email Deny -> Reason: mandatory text -> Send','No TD login for ordinary email-only approval'])
add('Watch the queue, target changes and logs',[
'Open Transport management and the request history. The always-on worker polls approved due requests. Keep the Mac awake and connected during the test.',
'Open the high-level result and detailed log. Success RC 0 and warning RC 4 complete the simulated import; RC 8 is a failed import and retains its target queue entry. Failed results do not silently become approvals or successful forwards.',
'Inspect shared cofiles/data, target buffer and physical log files. An import with RC 0/4 applies payload objects to the target simulated repository and forwards only along the configured normal route. QAS-to-PRD movement still needs its own TD request/approval when policy requires it.'],
'The displayed result agrees with the physical log and target repository state.', ['Queue entry','Persistent operation ID','Target import job','RC + high-level result','Detailed log + changed target objects'], 'transport-details')
add('Use manual queue addition and forced return',[
'As an administrator, open Add transport to queue. Enter the released transport, selected route and mandatory reason. Choose Force only for a route that explicitly allows it.',
'For a PRD-to-DEV return, first define a force-only route with explicit force permission. Submit a forced request and keep the reason. Merely adding a transport to the buffer is not an approval.',
'TD records the logged-in actor and reason, and passes them to the host import. Force does not enable generic ignore-CVERS or ignore-repair options. Real SAP capability checks may reject a force option unsupported by that system\'s interface.'],
'The audit shows who added/forced the transport and why; normal workflow remains applicable.', ['Manual queue addition: administrator','Force-only route: explicit configuration','Force reason: mandatory','Queue presence is separate from approval'])
add('Use the shared override token',[
'A designated administrator configures a token of at least 16 characters in Configure access. Share it only with intended holders.',
'Any signed-in holder may use the Override approval form, including a user without normal approval permission on that route. Enter the request reference, token and mandatory reason.',
'TD records the authenticated UID, SSO identity when present, and reason. The token field is cleared after use. Canceled requests cannot be revived by an override. Transport import and target validation still apply.'],
'The request audit shows the named actor and override reason, without storing the token in plain text.', ['Request reference','Shared token (masked)','Mandatory reason','Authenticated UID / SSO identity'], 'override-token')
add('Test outages, replay, denial and restart',[
'Stop QAS with bash simulator/stopsap QAS while a request is queued. Confirm TD reports the outage without claiming the import finished. Restart it with bash simulator/startsap QAS QAS.',
'Restart the worker and check retained requests/logs. Persistent operation IDs prevent blind redispatch of an uncertain import. A Running or Unknown operation is reconciled before any retry.',
'Resend an old approval reply and confirm there is no second import. Test Deny with no reason, then with a reason. Test two eligible approvers: the first valid decision must settle the approval stage.',
'Test RC 8 and a forced return on disposable simulated transports. Use the requester withdrawal action with a mandatory reason before an import attempt; withdrawal after dispatch is not a rollback.'],
'No duplicated target change; every terminal state and outage is visible.', ['Host down -> pending/unknown','Host restart -> same operation ID','Reply replay -> no new import','Denial -> reason enforced'])
add('Run the worker in the background',[
'After foreground setup and commissioning, stop the foreground launch with Ctrl+C. Run bash /Users/wrosales/TD-Owner-Kit/td-client-server/Install-Service.txt, or Install-Service.ps1 on Windows.',
'Choose server, client or both as independent background components. Review the selected action and type INSTALL. macOS uses a launch daemon under the named worker user; systemd Linux uses a service; Windows uses an unattended scheduled task.',
'The OS may require administrator approval to register the service. Windows also requests the worker account credential for unattended execution; Windows Task Scheduler stores it, not TD.',
'The host must remain powered on and awake. Native macOS/Windows service execution was not exercised on this Linux build host; manifests and ownership guards were checked. Confirm native startup/reboot behavior on your machine.'],
'Each selected background component reports running and the client URL remains reachable.', ['Foreground: Start-Desk / Start-Server / Start-Client','Background: Install-Service','Status: node service-manager.cjs status server','Private worker logs remain under runtime'])
add('Connect an iPhone, iPad or Android browser',[
'Use the same trusted company/LAN network as the client host. Configure the client to listen on its LAN address, not 127.0.0.1, and use a DNS name/IP reachable from the device.',
'For a local test CA, transfer only tls/root.crt to the device. Install the certificate profile. On iPhone/iPad, review the downloaded profile in Settings > General > VPN & Device Management, then enable that CA under General > About > Certificate Trust Settings. Company-managed devices should use IT-managed trust.',
'Open the exact printed HTTPS client address in Safari/Chrome. Sign in with your named local or configured SSO account. You may add the web client to the Home Screen.',
'This package supplies the responsive browser client. It does not include App Store, APK, native Mac Universal or Windows installer wrappers. No mailbox credentials or SAP SDK belong on mobile devices.'],
'The phone/tablet displays the same centrally enforced requests, permissions and logs.', ['Mobile browser -> HTTPS client host','Client host -> HTTPS worker','Worker -> mail + SAP/simulator'], 'phone-setup')
add('Install server and client on separate computers',[
'On the worker machine run Start-Desk and choose 2 = server only. Choose a trusted LAN listening address and its server port. Enter the intended separate client\'s public HTTPS address when asked.',
'On the client-host machine run Start-Desk and choose 3 = client only. Enter its public client DNS/IP and port, the running worker\'s HTTPS address, and the worker CA certificate file if the worker uses a private CA.',
'The client installer probes the worker using HTTPS certificate validation and checks the canonical client address. Mismatched address or untrusted worker certificates block setup. Only the public CA is copied; never transfer the worker\'s private TLS key.',
'Use stable internal DNS, approved firewall rules and company-issued certificates for corporate operation. Many browser devices may use the one client-host origin configured by this installation.'],
'Distinct host runtimes communicate over validated HTTPS; the client has no request database or mailbox/SAP secrets.', ['Worker: https://td-worker.company.internal:8766','Client: https://td-client.company.internal:8765','Browser users all use client URL'])
add('Configure Microsoft 365 with Microsoft Graph',[
'Ask your Microsoft 365 administrator for a dedicated service mailbox and an Entra application registration suitable for unattended client-credentials access. This setup is performed once for the worker, not once per requester.',
'In TD Email setup choose Microsoft 365 / Graph. Enter mailbox SMTP address, Directory (tenant) ID, Application (client) ID and client secret value (not the secret identifier). Save.',
'TD needs read-mail and send-mail application access. Have Exchange administrators scope effective access to the TD mailbox using the supported mailbox-scoping method, and verify it. Avoid unintended organization-wide Entra grants alongside scoped RBAC; permissions can be additive.',
'Run the actual sending/receiving proof. TD uses Graph token acquisition, sendMail and inbox delta reads; no IMAP setting is needed in this mode. Secret expiry/rotation is an operational responsibility.'],
'TD can send as the service mailbox and read only the intended effective mailbox scope.', ['Mailbox: td@company.test','Tenant ID: tenant GUID','Client ID: application GUID','Client secret: value from administrator'], 'graph')
add('Configure SMTP relay plus IMAP, or an inbound gateway',[
'For custom SMTP/IMAP enter SMTP host, port, TLS mode, From address and optional SMTP UID/password; enter IMAP host, port 993, UID, password and mailbox (usually INBOX). Outbound STARTTLS is required when implicit TLS is not selected. This mode uses provider-approved password authentication; SMTP OAuth is not implemented here.',
'Example relay: smtp-relay.company.internal:587, From td@company.test, authentication only if IT requires it. Relay alone handles outbound messages; a receiver is still required.',
'For Gateway mode, configure the same outbound SMTP fields, the inbound reply address and a random URL-safe gateway bearer token of at least 43 characters. The company mail gateway must POST the original raw MIME email to https://td-worker.company.internal:8766/api/mail/incoming.',
'Gateway request headers: Content-Type: message/rfc822 and Authorization: Bearer followed by the configured token. Body is the original email bytes, maximum 1 MiB. Trust HTTPS, restrict gateway network access and preserve original sender/subject. The gateway is an integration supplied by IT; TD does not deploy a corporate mail router.'],
'Round-trip setup verification succeeds through the actual selected inbound path.', ['SMTP relay: outbound','IMAP or raw-MIME gateway: inbound','POST /api/mail/incoming','Content-Type: message/rfc822','Authorization: Bearer <configured token>'], 'gateway')
add('Configure Google Workspace or company SSO',[
'For Workspace mail, have the Workspace administrator enable Gmail API access, create a service account with domain-wide delegation and authorize the Gmail readonly and send scopes for the designated service mailbox.',
'In TD Email setup choose Workspace, then enter the mailbox, service-account email and RSA private key. Store it only in TD\'s encrypted worker vault. Run the mail round trip. The adapter uses delegated API access, not the device\'s Gmail app.',
'For company sign-in select generic OIDC or Entra in Optional company sign-in. Enter issuer, client ID/secret and the callback URL https://your-client-origin/auth/callback in the provider registration. Entra directory lookup may also require separate administrator-approved directory credentials.',
'Create accounts as SSO identities. TD checks directory binding where configured, otherwise leaves them pending until a signed provider login verifies them. No SSO exists in tonight\'s test environment, so use Local password accounts. SSO does not become available simply because the device joined a company domain.'],
'Local testing works without SSO; corporate identities activate only after provider-backed verification.', ['Generic OIDC / Entra: configured provider','PKCE + state + nonce + signature verification','Local account remains a separate fallback','No SSO -> choose Local'], 'sso-options')
add('Configure optional production MFA',[
'Leave Fresh PRD MFA off when ordinary email-only approvals are required. The manager approves by email with no TD login.',
'If company policy requires it, configure the SSO provider\'s supported assurance (ACR) value and verified eligible SSO approvers, then enable Fresh PRD MFA.',
'With this option on, production email is a notification directing the approver to authenticate. An email reply cannot prove fresh MFA and is not accepted as the production decision. Commissioning detects incompatible email-only/MFA assignments.'],
'The selected policy matches the intended approver experience.', ['MFA off: approve entirely through email','MFA on: fresh provider assurance required','Production classification: explicit route flag'])
add('Prepare a real SAP connection',[
'The TD worker is an RFC client, not a registered SAP RFC server. One technical login to the chosen TMS entry system/client may orchestrate its domain, subject to actual TMS destinations, trust and authorizations. It is not an automatic guarantee of domain-wide access.',
'Install a JDK supporting Java source-file launching and a mutually supported SAP JCo 3.1 runtime for the worker OS/CPU. This bridge was exercised with JDK 21 API fixtures. Basis must verify the installed JDK/JCo/OS combination against SAP\'s current matrix and SAP Note 2786882; native libraries must match the JVM architecture.',
'Obtain sapjco3.jar and the matching native library through authorized SAP channels. On Windows satisfy the native runtime prerequisite stated by SAP. If using SNC, supply its library and partner/local names. SDKs and SAP cryptographic libraries are not redistributed in this package.',
'In Installation setup select SAP mode. Enter SID, host, two-digit system number, three-digit client, technical user/password, JAR path and native-library directory. Save and discover. Missing SDKs, incorrect SID/client and unrecognized gateway capabilities fail closed.'],
'Actual RFC PING and the installed TD gateway capability/queue probes succeed before operations can unlock.', ['SID DEV; host dev.company.internal','System number 00; client 100','Technical user TD_RFC','JAR + native library; optional SNC'])
add('Install SAP objects and transport configuration',[
'Basis/development first reviews sap/OBJECT-MANIFEST.md and the supplied TD-SAP-Source.zip. It is an abapGit source delivery, not a fabricated CTS binary export. Create a transportable customer package in authorized DEV and assign a normal Workbench request.',
'Use approved abapGit offline import to load the source into that package. Activate DDIC objects, authorization definitions, classes, function group and reports; run native syntax and authorization checks. Resolve release-specific interfaces before proceeding. Record all transportable objects in the approved request.',
'Run ZTD_SETUP in the entry client. Preview a route with P_ID, P_FROM/P_FCLI, P_TO/P_TCLI, P_ROLE and the enabled/production/force flags. To save, supply your own modifiable transport task in P_TASK and select P_SAVE. The exact ZTD_ROUTE table key is appended to that task.',
'Release/export code and configuration with normal CTS, import into QAS, validate, then PRD under your change policy. Local users, passwords, SNC files, SM59 secrets and network setup are provisioned separately. TD\'s policy rows do not replace native STMS transport-route configuration.'],
'Native SAP owns the genuine CTS export, configuration recording and target imports; no direct editing of live cofiles/data is required.', ['DDIC: ZTD_ROUTE + ZTD_STORE','Gateway: Z_TD_API in ZTD_API function group','Classes: ZCL_TD_GATEWAY / ZCL_TD_JSON','Reports: ZTD_SETUP / ZTD_IMPORT','Transportable config: exact ZTD_ROUTE key'])
add('Provision the SAP and OS identities',[
'Create one normal OS worker account, for example tdworker. It needs read/execute on application/Node/JDK/JCo and write on its private runtime and logs. It does not need SIDadm or direct write access to a real /usr/sap/trans for the RFC design.',
'Create a technical SAP RFC user, for example TD_RFC, in the entry SAP client. Build a restricted PFCG role; do not use SAP_ALL or extend the standard TMSADM profile as a shortcut. S_RFC needs ACTVT 16 for the required TD gateway and bridge calls such as system identity/ping metadata; determine the exact names by trace.',
'The supplied Z_TD_ACT object restricts target ZTD_SID and actions: display 03, execute 16, release 43 and change/force 02. TD policy checks supplement, rather than replace, SAP\'s CTS and background-job authorization checks.',
'Basis must derive supplemental S_TRANSPRT, applicable S_CTS_ADMI and background-job/destination permissions from the actual interfaces and SU53/STAUTHTRACE on the supported release. S_BTCH_NAM is needed only if scheduling as another user. Transport role definitions as appropriate; provision user assignments and credentials per client.',
'On QAS/PRD, existing TMS target services and destinations must permit the controller\'s actual import/log calls. Additional direct TD_RFC accounts are only needed where the chosen topology requires them; a DEV login alone does not bypass target checks.'],
'The actual execution path passes least-privilege authorization traces and negative permission tests.', ['OS: tdworker, private runtime access','SAP entry: TD_RFC in chosen client','Role: S_RFC + Z_TD_ACT + traced CTS/job permissions','SIDadm: not a TD worker requirement'])
add('Validate real SAP capability and acceptance',[
'Run native SAP activation, PING, LANDSCAPE, CATALOG, DETAIL and queue/log reads in non-production. Commissioning calls CAPABILITIES at the entry and every configured target.',
'The gateway requires the interfaces and completion fields it probes. In particular status-reader TPSTAT binding must expose the expected request, timestamp, state and return-code semantics. An unsupported interface must remain locked; do not substitute guessed success or delete SAP control tables/locks.',
'Test release, manual queue addition, one approved asynchronous import, real target objects/logs, RC warnings/failures, authorization rejection, target outage and worker restart reconciliation on a disposable transport. Compare with STMS and Basis job logs.',
'SAP\'s supported-release list and TD\'s validated-release list are separate. The source passed offline ABAP 702 checks, which is not native compilation or a compatibility certification. No SAP release is declared TD production-validated by this engineering package.'],
'Only explicitly tested native interfaces and releases are approved by your Basis team for deployment.', ['Offline syntax: checked','JCo API contract: checked with fixture','Native JCo/SAP wire: unverified','Production release matrix: not certified'])
add('Uninstall safely and retain audit records',[
'Run bash /Users/wrosales/TD-Owner-Kit/td-client-server/Uninstall-Server.txt or Uninstall-Server.ps1. Select the printed runtime path and review the plan.',
'Type UNINSTALL only when you intend to remove the server. Press Enter/YES to keep private data and activation. Erasing requires the exact DELETE ALL TD DATA phrase; it removes server requests, secrets, audit and activation.',
'The separately installed client and shared prerequisites remain. Shared TLS/runtime files are retained for the client. Simulator hosts have their own lifetime; stop them with stopsap SID if no longer needed. Deleting activation requires a new owner-issued key for a genuinely new installation.'],
'The worker stops; retained records remain available for an approved reinstall.', ['Default: keep audit + settings + activation','Explicit deletion: irreversible server-data erase','Independent client retained','Simulator hosts: stop separately'])
add('Troubleshoot without changing unrelated files',[
'For file copying errors, confirm you extracted into your own home folder. In Finder use Get Info > Sharing & Permissions to inspect that specific folder. Keep the exact OS error; do not chmod 777, run TD as root or alter your whole home directory.',
'For Address already in use or Already running, use the existing instance or stop the matching foreground/service component before retrying. Duplicate startup is rejected without replacing the original PID record.',
'For setup locked, rerun the checklist after changed credentials/routes/accounts. For no email decision, confirm the approver actually sent the prepared reply, kept its subject and used the configured sender; inspect inbox status and denial reason.',
'For RFC errors, inspect the category in TD logs and verify actual SDK/JDK architecture, client/SID, credentials and target capability. Unknown import status requires reconciliation of its original operation; do not resubmit a new import blindly.'],
'Each error is corrected at its source without weakening authentication, TLS or shared-system permissions.', ['Runtime launcher.log / server.log','Installation setup: individual failed checks','Transport history: operation ID + logs','Real SAP: Basis trace / STMS comparison'])
# Standalone HTML with screenshots from tested synthetic accounts, no real credentials.
css='body{font:28px/1.6 Arial,sans-serif;max-width:1080px;margin:auto;padding:28px;color:#172d40;background:#f6f8fb}h1{font-size:48px}h2{font-size:38px}li{margin:20px 0}section{background:white;padding:28px;margin:30px 0;border:1px solid #ccd7e2;border-radius:12px}img{max-width:100%;height:auto;border:1px solid #ccd7e2}.fields{padding:20px;background:#eaf1f7;border-radius:10px}.field{background:white;padding:12px;margin:10px 0;overflow-wrap:anywhere}a{color:#145b9a;overflow-wrap:anywhere}code{overflow-wrap:anywhere}nav li{margin:8px 0}@media print{body{font-size:18pt;background:white}section{break-before:page;border:0}h2{font-size:26pt}img,.fields{break-inside:avoid}}'
parts=['<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Transport Desk 0.3.0 setup and deployment guide</title><style>'+css+'</style><h1>Transport Desk 0.3.0</h1><p>Installation, configuration, operation and SAP deployment guide<br>Large-print engineering review edition - December 6, 2026</p><p><strong>For tonight: use the standalone simulated SAP hosts. Native SAP interoperability is not yet verified.</strong></p><nav><h2>Contents</h2><ol>']
for n,c in enumerate(C,1):parts.append(f'<li><a href="#step{n}">{html.escape(c["title"])}</a></li>')
parts.append('</ol></nav>')
for n,c in enumerate(C,1):
 parts.append(f'<section id="step{n}"><h2>{n}. {html.escape(c["title"])}</h2><div class="fields" role="img" aria-label="Step {n} field and process illustration">')
 for f in c['fields']:parts.append('<div class="field">'+html.escape(f)+'</div>')
 parts.append('</div><ol>')
 for s in c['steps']:parts.append('<li>'+html.escape(s)+'</li>')
 parts.append('</ol><p><strong>Expected result:</strong> '+html.escape(c['expected'])+'</p>')
 if c['img']:
  p=ROOT/'td-client-server/docs/screens'/f'{c["img"]}.png'
  if p.exists():parts.append('<p>Actual tested interface using synthetic test identities:</p><img alt="'+html.escape(c['title'])+'" src="data:image/png;base64,'+base64.b64encode(p.read_bytes()).decode()+'">')
 parts.append('<p><a href="#">Back to contents</a></p></section>')
refs=[('SAP JCo and prerequisite matrix','https://support.sap.com/en/product/connectors/jco.html'),('SAP release/maintenance and PAM','https://support.sap.com/en/release-upgrade-maintenance.html'),('Apple iCloud Mail settings','https://support.apple.com/en-ca/102525'),('Apple app-specific passwords','https://support.apple.com/en-ca/102654'),('Microsoft Graph permission reference','https://learn.microsoft.com/en-us/graph/permissions-reference'),('Exchange application RBAC and additive grants','https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac'),('Google service-account domain-wide delegation','https://developers.google.com/identity/protocols/oauth2/service-account#delegatingauthority')]
parts.append('<section><h2>Official provider references</h2><ul>'+''.join('<li><a href="'+u+'">'+html.escape(t)+'</a></li>' for t,u in refs)+'</ul></section></html>')
(OUT/'TD-Deployment-Guide.html').write_text(''.join(parts))
# Large-print PDF, same numbered content and interface illustrations.
font='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';bold='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
pdfmetrics.registerFont(TTFont('TD',font));pdfmetrics.registerFont(TTFont('TDB',bold))
body=ParagraphStyle('body',fontName='TD',fontSize=18,leading=27,spaceAfter=14);heading=ParagraphStyle('heading',fontName='TDB',fontSize=26,leading=34,spaceAfter=20);small=ParagraphStyle('small',parent=body,fontSize=14,leading=21)
story=[Paragraph('Transport Desk 0.3.0',heading),Paragraph('Installation, configuration, operation and SAP deployment guide',body),Paragraph('Large-print engineering review edition - December 6, 2026',body),Paragraph('Use the standalone simulated SAP hosts for tonight\'s test. Native SAP interoperability remains unverified.',body),PageBreak(),Paragraph('Contents',heading)]
for n,c in enumerate(C,1):story.append(Paragraph(str(n)+'. '+html.escape(c['title']),body))
for n,c in enumerate(C,1):
 story.extend([PageBreak(),Paragraph(str(n)+'. '+html.escape(c['title']),heading)])
 for f in c['fields']:story.append(Paragraph(html.escape(f),ParagraphStyle('field',parent=small,backColor=colors.HexColor('#edf3fa'),borderPadding=10,spaceBefore=7,spaceAfter=12)))
 for i,s in enumerate(c['steps'],1):story.append(Paragraph(str(n)+'.'+str(i)+'  '+html.escape(s),body))
 story.append(Paragraph('<b>Expected result:</b> '+html.escape(c['expected']),body))
 if c['img']:
  p=ROOT/'td-client-server/docs/screens'/f'{c["img"]}.png'
  if p.exists():
   w,h=ImageReader(str(p)).getSize();scale=min(490/w,500/h);story.extend([Paragraph('Tested interface with synthetic identities',small),Image(str(p),width=w*scale,height=h*scale)])
story.extend([PageBreak(),Paragraph('Official provider references',heading)])
for t,u in refs:story.append(Paragraph(html.escape(t)+'<br/><link href="'+u+'">'+html.escape(u)+'</link>',small))
def footer(canvas,doc):canvas.setFont('TD',10);canvas.drawString(40,24,'Transport Desk 0.3.0 - Engineering review');canvas.drawRightString(555,24,str(doc.page))
SimpleDocTemplate(str(OUT/'TD-Deployment-Guide.pdf'),pagesize=(595.28,841.89),leftMargin=42,rightMargin=42,topMargin=42,bottomMargin=42,title='Transport Desk 0.3.0 Setup and Deployment').build(story,onFirstPage=footer,onLaterPages=footer)
(OUT/'guide-steps.json').write_text(json.dumps(C,indent=2))
print('Wrote',len(C),'numbered chapters with field/process illustrations and actual tested interface screenshots.')
