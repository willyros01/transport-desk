from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader
from reportlab.lib.colors import HexColor
from PIL import Image
import textwrap
root=Path(__file__).resolve().parent.parent
out=root/'td-client-server/docs/TD-Wizard-Guide-0.3.1.pdf'
shots=root/'doc-work/current-screens'
pages=[
("Install the server",["Extract TD-Server-0.3.1.zip on your always-on worker computer.","Using existing owner tools, choose 3 to prepare the extracted TD-Server folder with your existing public authority; choose 1 only for a new authority. Then run bash /absolute/path/TD-Server/Start-Server.txt (Windows: Start-Server.ps1).","Answer the numbered network prompts: choose a trusted listening address, public client address, HTTPS ports and certificate method.","Choose an internal network address if the client resides on another computer. Enter the actual public CLIENT HTTPS address at the last prompt.","Record the server HTTPS URL and public CA certificate path printed by setup. Keep the server running."],None),
("Install the client",["Extract TD-Client-0.3.1.zip on the computer hosting the browser client.","Copy ONLY the public server CA certificate to that computer if using the private CA. Never copy the server private key.","Run bash /absolute/path/TD-Client/Start-Client.txt (Windows: Start-Client.ps1).","Choose listening address, public client DNS/IP and port matching the server's configured client address. Enter the server HTTPS URL and CA path.","Choose client certificate method. Trust the client CA on each device as required by IT. Open the printed client HTTPS URL."],None),
("Activate and create administrator",["Open the client address in a browser. Copy the installation request code.","Open the separate owner tools, select option 2, enter the request code and owner passphrase, and issue a license key. Keep the private authority outside both packages.","Paste the issued key into Activation, then activate.","Enter the first administrator setup key printed in the server terminal. Create a named administrator with a strong password.","Sign in as the administrator. The wizard appears; operational screens are locked."],"local-login"),
("Wizard 1 — Operating mode",["Select Simulation for the independent test SAP hosts. Nothing is imported into real SAP.","Select Real SAP only when your Basis team has installed the gateway and matching SAP JCo SDK.","Press Next step. The selected mode is stored on the server; connection failure never switches to simulation automatically."],"wizard-1"),
("Wizard 2 — Simulation connection",["For Simulation, press Start DEV, QAS and PRD test hosts.","Review the shared landscape. If you change its routes, press Save landscape routes.","Press Discover transport landscape. Confirm the expected systems and routes.","Press Next step. The server must successfully discover and ping the selected backend."],"wizard-2"),
("Wizard 2 — Real SAP connection",["For Real SAP, supply entry SID, host, system number, client and technical RFC user/password.","Enter the worker's absolute paths to sapjco3.jar and matching native library. Set SNC fields if required by Basis.","Press Save protected SAP connection. Press Test genuine SAP RFC connection and review its result.","Press Discover transport landscape, then Next step. If any connection fails, correct it; there is no simulation fallback.","SAP-side gateway installation and authorization are covered in the separate SAP source instructions. Real corporate imports require Basis acceptance."],None),
("Wizard 3 — Routes and approvals",["Check Enable this route for every intended transport route.","Check Require approval before import for routes requiring approval. Leave unchecked only if policy permits.","Press Save setup choices. Press Next step. At least one route must be enabled."],"wizard-3"),
("Wizard 4 — Sign-in",["For testing without SSO, select No company SSO — use local accounts.","For company SSO, choose OIDC or Entra ID, register the displayed redirect URI, and enter the IT-issued settings.","Press Verify and save company sign-in. If PRD MFA is required, enter the assurance value provided by IT.","Press Next step to confirm the saved sign-in choice."],"wizard-4"),
("Wizard 5 — Accounts and permissions",["Press Create users and approvers.","Choose Add approver or account. Enter a named ID, name and email.","Select Local login, Company SSO, or Email-only approver. For local login, enter and confirm a strong password.","Assign request permission to at least one named requester. Assign an independent approver for every required role on each enabled route.","Save each account. Set PRD MFA policy if needed. Press Return to wizard, then Next step."],"create-user"),
("Wizard 6 — Email",["Press Configure service mailbox. Select the provider supported by your organization.","For SMTP/IMAP, enter the service mailbox, outgoing and incoming hosts, ports, TLS and credentials. For Graph use tenant, app, mailbox and required permissions. For gateway use the configured relay and inbound gateway settings.","Save protected email settings. Press Return to wizard.","Press Send setup test email. Press Check for test email until the signed round trip is verified. No reply or approval is required.","Press Next step only after verification succeeds."],"wizard-6"),
("Wizard 7 — Final validation",["Press Run setup checks. Review all ten results.","If a check fails, press Back to its configuration step. Correct and save the settings. Advance again, then rerun checks.","When all ten checks pass, press Complete setup and enable operations.","The operational screen is presented only after successful commissioning."],"wizard-7"),
("Every server startup",["Start the server and then the client with their respective launch scripts.","On restart of a commissioned server, the worker keeps operations locked while it verifies configuration, storage, certificate, accounts, policy, a fresh email round trip, backend queues and adapter interfaces.","The client checks server readiness when opened or signed in. If validation fails, an administrator must repair the settings and complete validation before continuing.","For simulation, ensure test hosts are running. Real SAP connectivity must be restored by Basis if unavailable."],None),
]
c=canvas.Canvas(str(out),pagesize=(612,792))
for i,(title,steps,shot) in enumerate(pages,1):
 c.setFillColor(HexColor('#153678'));c.rect(0,734,612,58,fill=1,stroke=0)
 c.setFillColor(HexColor('#ffffff'));c.setFont('Helvetica-Bold',19);c.drawString(28,756,f'{i:02d}  {title}')
 c.setFillColor(HexColor('#132645'));y=710
 for j,step in enumerate(steps,1):
  lines=textwrap.wrap(step,width=65)
  c.setFont('Helvetica-Bold',16);c.drawString(28,y,f'{j}.')
  c.setFont('Helvetica',15)
  for line in lines:c.drawString(52,y,line);y-=19
  y-=10
 if shot:
  p=shots/(shot+'.png')
  if p.exists():
   im=Image.open(p).convert('RGB')
   # Preserve the header and actionable first fields; entire UI is shown in the browser.
   if shot.startswith('wizard-'):im=im.crop((0,0,im.width,min(im.height,1250)))
   h=min(y-55,315);w=min(556,h*im.width/im.height);h=w*im.height/im.width
   if h>30:c.drawImage(ImageReader(im),28, y-h,w,h);c.setFont('Helvetica',11);c.drawString(28,y-h-14,'Actual test-browser screenshot (sample installation).')
 c.setFont('Helvetica',11);c.drawString(28,23,'Transport Desk 0.3.1  •  Configuration guide  •  '+str(i)+' / '+str(len(pages)));c.showPage()
c.save()
print(out)
