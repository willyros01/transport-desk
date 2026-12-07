TRANSPORT DESK 0.4.0 - ENGINEERING / LAB ACCEPTANCE
Read TD-Installation-Guide-0.4.0.pdf for all numbered setup steps.
Server, client, independent RFC simulator and owner tool are distributed separately.
The server uses the same standard RFC calls against configured destinations.
Never use production credentials with the lab simulator.
The lab workflow passed over TCP, including an authorized commissioning test import, email approvals and restart validation. Real SAP interoperability, SNC, exact ST-PI interface availability and real system authorizations have not been tested.
Mac/Linux: bash Start-Server.txt or bash Start-Client.txt in the extracted component.
Windows: powershell -File Start-Server.ps1 or Start-Client.ps1.
Python 3.12+ is required on the server and simulator; the offline RFC runtime wheelhouse is bundled. Node 24 is bootstrapped for server/client.
Use the owner tool to install the public authority into the server directory before startup. Never distribute the private owner key.
