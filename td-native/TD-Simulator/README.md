# Native RFC lab 0.4.1
Three independent loopback RFC listeners: DEV 3300 / client 100, QAS 3301 / 200, PRD 3302 / 300. The single launcher coordinates the shared persistent lab state. The TD server has no simulator-specific branch.
Install Python 3.12+; Mac/Linux: bash Start-Simulator.txt; Windows: powershell -File Start-Simulator.ps1. Enter a unique lab-only password; user TDLAB. The bundled offline wheelhouse contains the open-source RFC runtime. Keep the terminal open. Ctrl+C stops the listeners. State defaults to ~/.td-rfc-lab/state.json; optionally supply --state-file with an absolute new path.
The peers implement classic NI/RFC framing, logon, metadata, tables, release and CTS imports with TPALOG. Queue add emulates the optional SAP-delivered /SDF/TMW_MAINTAIN_TR_QUEUE interface; actual availability and operation must be tested on SAP. No SAP SDK, no ABAP gateway, no JSON wire API. The lab's on-disk JSON is only simulator persistence.
Do not expose the simulator on a network or use production credentials. Classic password scrambling is not encryption; SNC is not implemented by this lab. Minimal lab descriptors are not proof of SAP DDIC interoperability; test a real approved nonproduction SAP system before deployment.

## Shared lab transport directory (simulator update)

The simulator automatically initializes the following absolute directory at first startup:
- Linux: /usr/sap/trans
- macOS: /usr/local/sap/trans (macOS protects /usr; do not disable system protection)
- Windows: C:\usr\sap\trans

On Mac/Linux, approve the administrator prompt if the directory cannot be created as your user. On Windows, if access is denied, create the directory using your administrator account and grant your normal account access. Never select or alter a real SAP transport directory. A nonempty directory without the lab marker is rejected.

DEV, QAS and PRD share cofiles, data, log, buffer and bin. Released requests have Kxxxxxx.DEV and Rxxxxxx.DEV files containing lab-only simulated content. Imports require both files. The buffers and logs reflect actual simulated RFC operations. These are not proprietary SAP binary file formats. Existing simulator state is retained in the user's .td-rfc-lab directory; back up both directories before upgrading.
