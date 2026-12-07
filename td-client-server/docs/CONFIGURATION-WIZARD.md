# 0.3.1 mandatory setup and startup checks

The worker stores the selected operating mode and wizard step. Steps: mode, connection, routes, SSO, people, mail, validation. Back locks operations. The final commissioning endpoint requires all ten checks and a current configuration fingerprint. On each worker restart, previously commissioned installations stay locked until fresh mail verification and validation pass. Client startup queries the worker status. The separate client carries no server logic or credentials.

Install server first with Start-Server, then client with Start-Client. Each split package fixes its component via COMPONENT; client uses its own runtime. Prepare the server public license authority using owner tools option 3 (existing key) or 1 (new key). See the illustrated TD-Wizard-Guide-0.3.1.pdf.

Test results: simulated hosts + local users + HTTPS API, Chromium desktop/phone wizard progression, signed mail, approval/denial/replay, forced return, no-approval route, duplicate imports, restart check and separate extracted ZIPs passed. Real SAP and native Mac/Windows installations still require environment acceptance.
