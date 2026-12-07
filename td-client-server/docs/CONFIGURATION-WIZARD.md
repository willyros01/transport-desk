# 0.3.2 mandatory setup and startup checks

The worker stores the selected operating mode and wizard step. Steps: mode, connection, routes, SSO, people, mail, validation. Back locks operations. The final commissioning endpoint requires all ten checks and a current configuration fingerprint. On each worker restart, previously commissioned installations stay locked until fresh mail verification and validation pass. Client startup queries the worker status. The separate client carries no server logic or credentials.

Install server first with Start-Server, then client with Start-Client. Each split package fixes its component via COMPONENT; client uses its own runtime. Prepare the server public license authority using owner tools option 3 (existing key) or 1 (new key). See the illustrated TD-Complete-Installation-Guide-0.3.2.pdf.

Test results: simulated hosts + local users + HTTPS API, Chromium desktop/phone wizard progression, signed mail, approval/denial/replay, forced return, no-approval route, duplicate imports, restart check and separate extracted ZIPs passed. Real SAP and native Mac/Windows installations still require environment acceptance.

## 0.3.2 gateway transport deployment

The simulator now releases actual simulation-format Workbench and dependent configuration transport records from DEV, with ABAP source content, ZTD_ROUTE policy and simulated role metadata, and uses the ordinary simulated queue/import/log path to QAS and PRD. Every host must report the matching code/policy before commissioning. Changes create a new configuration transport; no manual per-host installation. No SAP-native CTS binary is fabricated. A real SAP DEV system must create real cofiles/data by releasing its native Workbench and customizing/role requests; secrets and system-local trust remain separate.

The standalone simulator speaks TLS/JSON, not RFC. Licensed SAP JCo cannot call those hosts directly. Genuine connector wire testing requires a reachable SAP RFC endpoint (e.g. a test SAP system). The Java/JCo fixture is not genuine SAP JCo. Do not represent a native SAP transport or RFC test as completed.
