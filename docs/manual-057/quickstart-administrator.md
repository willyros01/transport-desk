# Quick start: Administrator

**You install, set up and look after Transport Desk.**

1. Install TD Server and TD Client (plus TD Simulator for a lab; on Linux with **Install Transport Desk**, manual section 2.3). Press **Start** in TD Server, then in TD Client, then **Open Transport Desk**.
2. First start: paste the licence key and the administrator setup key, type your SAP login name, email and a password, and press **Activate and create administrator**.
3. **Connect to SAP:** type the RFC user's values from SAP Basis and press **Save and test**. Check the routes and press **Confirm routes**. More landscapes (BW, SAP BTP, …): **SAP landscapes > Add landscape**.
4. **People:** add at least one Requester (SAP login name + email) and one Approver (email only is enough). Press **Continue**.
5. **Email:** type TD's mailbox address and its app password (or sign in with Microsoft). Press **Save and send test email** and wait for "received".
6. **Finish:** tick the test-import authorization, wait for "Return code 0" on every route, and press **Start using Transport Desk**.

**Later**

- Top menu: **Transports · Schedule · People · Reports · Setup**. Reports download as Excel or CSV.
- Roles per landscape, a person's email and **Approval method for this person's requests**: People > **Actions > Edit profile**. Make sure every approval level has an eligible approver for that method.
- RFC: **Connect to SAP > RFC user provisioning** lists the SID/client targets. Basis provisions the account in each client; verify each destination, then complete the authorized test imports.
- Setup > More settings: **Ticket system** (Jira, ServiceNow), **Certificates for people's devices**, **Allow release in TD**, the **override token** for Emergency import, and **Add a released transport to an import queue**.
- A saved setup change pauses operations: open **Review and confirm**, then **Confirm changes and resume**. You get one email per pause.
- iPad: tick **Use from other devices on my network (iPad, phone)** in both windows, download the verified public CA files or use **Send certificates** in Setup. For each CA, open the file, install its profile in Settings > General > VPN & Device Management, then enable full trust in Settings > General > About > Certificate Trust Settings. Open the TD address shown.
- A person forgot their password: People > **Send password reset link**.
- Forgot your own password: TD Server window > Stop > More settings > **Reset a local administrator password** (needs the administrator setup key).
- **Backup:** Backup & Restore > **Export Complete Environment** (start TD Simulator first in a lab). TD Server keeps the .tdbak file in its **backups** folder; keep a copy and its password apart, off the computer.
- **Disaster recovery or a new computer:** TD Server window > **Full Restore** > choose the backup (listed from TD Server's backups folder) or another .tdbak file, type its password, **Check backup**, tick, **Restore now**. No administrator password, setup key or new licence needed. **Undo last restore** puts the previous data back.
- **TD Owner on a new computer:** **Restore Owner authority** from the .tdowner file. Never press Initialize authority for an existing owner.
