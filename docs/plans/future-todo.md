
# Transport Desk: future to-do list

Items Willy has kept for later. Newest first. Updated 24 Dec 2026 (F-009 to F-012 added from the Mac to Oracle VM migration); 23 Dec 2026 (F-005 to F-008 added); 20 Dec 2026 (F-004 added, F-001 widened to the full SAP HANA
implementation). Nothing here is to be built until Willy says so.

---

## F-009 to F-012: found during the Mac to Oracle VM migration (0.5.7.7), for 0.5.7.8

Decided by: Willy (Wilfredo Rosales), 24 Dec 2026: "yes to the proposed fix in addition to current fix list". All four go into 0.5.7.8 with F-008.

### F-009: Linux, the TD window trusts TD's own certificate
- Found: the TD Client window on the VM showed "Unacceptable TLS certificate". setup.cjs adds TD's root to the trusted list only on a Mac
  (security add-trusted-cert); on Linux nothing is added, so WebKitGTK refuses TD's address.
- Worked around on the VM by hand: TD root copied to /usr/local/share/ca-certificates/td-root.crt, update-ca-certificates, then
  chmod 644. The copy first kept the 0600 mode of the source file, so checks run as the user failed (openssl code 21) until chmod 644.
- Fix: TD does this on Linux itself, with the file readable by every account (644), and the TD Client app restarted afterwards
  (it reads the trusted list once, at start). Test: open the TD window on Linux after a fresh install and after a restore.

### F-010: Linux, TD Server trusts the lab sign-in certificate
- Found: "Company sign-in is unavailable" in the browser. TD Server runs with NODE_USE_SYSTEM_CA=1; on the Mac the lab sign-in CA is in the
  keychain, on Linux it was not, so discovery failed with UNABLE_TO_VERIFY_LEAF_SIGNATURE. The GitHub test missed it because it gave TD
  Server the CA directly (sso-config caPem), which a migration does not do.
- Worked around on the VM: lab sign-in root added to the Ubuntu trusted list (644), TD Server restarted.
- Fix: TD makes the lab sign-in CA trusted for TD Server on Linux (its own trust store or the system list), and the test covers a restore
  without caPem.

### F-011: Each person points to the sign-in service record, not to its address (part of F-008)
- Found: after the address change every lab-sign-in account showed "Your company account is not set up in Transport Desk yet". Each
  person in access.json stores ssoIssuer (the issuer URL); 8 people still held https://127.0.0.1:8782 from the Mac.
- Worked around on the VM: ssoIssuer moved to https://100.76.200.116:8782 for the 8 people (copy kept as access.json.before-vm-address).
- Fix: people reference the sign-in service record; an address change updates one place. One-time conversion of access.json at upgrade.
  Safety rule kept: the same login from a different sign-in service never opens the same account.

### F-012: Long status messages no longer squeeze the row
- Found: a long import error (request 102, BTP-TEST, the deliberate lab failure) took the whole row; the transport details were squeezed
  to one letter per line. Cause: rows are a grid "28px 1fr auto"; the status sits in the auto column and grows to its full text, while
  overflow-wrap: anywhere lets the details shrink to one character.
- Fix: cap the status column (for example minmax(0, 36em)) and give the details a minimum width; the message wraps. Test with a long
  message at all text sizes and on a narrow window.

### Script only (no build): td-vm-tailscale.sh gets the steps that were done by hand
- Move people's ssoIssuer from the old lab address to the new one (with a backup copy of access.json).
- On Linux, add TD's root and the lab sign-in root to the trusted list with mode 644, then restart the TD Client app.
- Fix its closing text: when company sign-in is on, say "sign in with your company account", not user ID and password.
- Certified on GitHub before it is handed over.

---

## F-008: One address record kept by TD Server (true client-server for addresses and certificates)

Decided by: Willy (Wilfredo Rosales), 23 Dec 2026, for the build after 0.5.7.7.

**Problem (facts, 0.5.7.7).** The same addresses are kept in up to four separate places, each written by its own window,
and nothing keeps them in step: TD Server runtime.json (browser address, TD Server address, listening address),
TD Client runtime.json (its own copy of the browser address, TD Server's address and TD Server's certificate file),
TD Simulator ~/.td-rfc-lab/sso/config.json (sign-in service address and the TD return address), and the simulator's
SAP addresses (DEV, QAS, PRD) in TD Server's vault. Only two links exist: the 0.5.7.7 sign-in return address follows
TD Server's address, and TD Client must use the same browser address as TD Server.

**Principle (Willy).** A true client-server app: TD Server keeps all data, including every address and the browsing
certificate. The client keeps nothing except its connection to TD Server and asks TD Server for everything else; the
certificate for browsing is passed only from TD Server to TD Client, which just uses it. One place to configure.

**Design.**
- TD Server keeps one address record: every TD part (TD Server and every TD Client), on one or several computers, with every address each computer has, labelled (this computer only, home or office network, Tailscale or
  other VPN, cloud private, public), ports, certificate fingerprint, last seen.
- TD Server is the only place where addresses are chosen: one Network page listing every address with a plain
  explanation of who can reach it, a recommendation (for example "your devices reach this VM only through Tailscale")
  and a status light per part. No address fields in TD Client.
- TD Client keeps only "where is TD Server" (automatic on the same computer; on another computer found by network
  discovery or typed once, confirmed with a 6-digit pairing code). It receives the browser address and the browsing
  certificate from TD Server and just uses them.
- TD Server never touches TD Simulator (Willy, 23 Dec 2026): it does not know about the simulator and never writes its
  settings. In the real world TD connects to real SAP systems instead; the simulator only stands in for them. Its SAP
  systems are entered in TD's Setup like any real SAP system.
- The address record is readable by other programs, on the same computer or from another computer. TD Simulator reads
  it by itself (local file, or over the network from TD Server's computer) to learn TD's browser address and keeps its
  own lab sign-in return address in step. Nothing is ever written into the simulator by TD Server.
- Replace the temporary 0.5.7.7 lab fix (Willy chose to keep it in 0.5.7.7, 23 Dec 2026): desktop/service.cjs
  syncLabSignIn, where the TD Server window writes the simulator's ~/.td-rfc-lab/sso/config.json callback. Remove it
  and its test in test-0576-restore.cjs; the simulator reads the record instead.
- Each part uses the first registered address of another part that answers. When an address changes, the part reports
  it and TD Server updates everything that depends on it (TD Client, the browsing certificate); an authenticated address change does not pause operations, the administrator gets a note.
- Company systems are never changed automatically: real SAP systems, company sign-in, company DNS, the mail server.
- Built as a separate module (for example shared/address-registry.cjs) that the rest of TD only asks ("where is TD
  Server", "which browser address and certificate", "tell me when an address changes"); transports, approvals, imports,
  SAP calls, email, backups and licences are not touched. Behind an on/off switch: off = today's behaviour and tests
  unchanged; on by default only after all tests pass both ways.
- Tests: all parts on one computer; parts on three separate machines (containers); Tailscale-style address; address
  change while running; cloud VM with only a private address; pairing refused for a stranger.

## F-007: TD never needs /usr/sap/trans; the simulator keeps its transport folder in its own home folder

Stated by: Willy (Wilfredo Rosales), 23 Dec 2026: TD uses /usr/sap/trans only through RFC calls; on a real SAP system the
<SID>adm user accesses that folder, not TD. The computer where TD is installed is usually not the SAP machine.

**Facts from the code (0.5.7.6).** TD Server and TD Client never read or write /usr/sap/trans. Only TD Simulator, which
stands in for the SAP system, keeps transport files (desktop/simulator.cjs prepareTransportDirectory, start_lab.py,
transport_store.py). It prefers a marked /usr/sap/trans (Mac /usr/local/sap/trans, Windows C:\usr\sap\trans), otherwise
~/.td-rfc-lab/trans. The 0.5.7.6 Linux simulator package creates /usr/sap/trans during installation (decision C).

**Next build.** The simulator always uses ~/.td-rfc-lab/trans on every system. No installer creates /usr/sap/trans or
/usr/local/sap/trans, and no admin rights are needed for it. A real SAP folder is never touched. Existing simulator data in
a marked SAP-path folder is moved into the home folder once, without loss. Tests and manual updated. Decide together with
F-006.

## F-006: Linux GDebi install does nothing when no password window can appear (bug, next build)

Reported by: Willy (Wilfredo Rosales), 23 Dec 2026, on the Oracle VM (Ubuntu 24.04 AMD64, XFCE over TigerVNC).

**What happens.** Double-click the TD .deb, GDebi opens, press Install Package: GDebi closes with no message and
nothing is installed (TD Owner still showed 0.5.7.5). GDebi asks polkit for administrator rights; the remote desktop
session has no password window (polkit agent), so pkexec fails and GDebi exits silently. This affects any Linux (AMD64
and ARM64) desktop without a password window, not only this VM. The 0.5.7.6 tests did not catch it: CI allowed GDebi
without a password through a test-only polkit rule.

**Findings on the VM, 23 Dec 2026 (facts).** Double-click then Install: no dpkg entry and no pkexec entry in the journal,
so the install never started; a later attempt left GDebi hung. GDebi started from an ssh command with DISPLAY=:2 did install
TD-Owner 0.5.7+6 once. GDebi printed "vte_pty_spawn_sync ... runtime check failed ((spawn_flags & forbidden_spawn_flags())
== 0)": its built-in terminal could not start the installer on Ubuntu 24.04. Likely a GDebi fault with the 24.04 terminal
library, to be confirmed. Willy's first 0.5.7.5 install by double-click worked. In the end the 4 packages were installed
with sudo apt-get, and every test change on the VM was removed (polkit rule, xhost, policykit-1-gnome, xarchiver, 7zip).

**How 0.5.7.5 was first installed on the VM (facts, /var/log/apt/history.log).** 22 Dec 2026 02:25:41 UTC:
"apt install -y ./TD-Client... ./TD-Owner... ./TD-Server... ./TD-Simulator..._0.5.7+5_amd64.deb", requested by ubuntu.
The four ~/Desktop/TD-*.desktop shortcuts were copied at 03:51 from the packages' menu entries. Willy wants the next build
to create the desktop shortcuts too.

**Willy's decision, 23 Dec 2026.** Must work on every Linux AMD64 and ARM64, whatever desktop or remote screen.
Wanted: click a TD install script that installs without a graphical installer (like the command used for the first
install) and puts the TD shortcuts on the desktop. Design to check and test: one script per download that opens a terminal,
asks the administrator password there (a terminal can always show it, no password window needed), installs the right
packages for the computer (AMD64 or ARM64) with apt, creates the desktop shortcuts, and prints a plain result or error,
never silence. Known limit to verify per desktop: some file managers do not run a downloaded script on double-click
until it is marked as allowed to run; find the most reliable way and tell Willy before building.

**Investigation, 23 Dec 2026 (approved by Willy for the next build).** Tested in a cloud container on a test screen with
Ubuntu 24.04 packages: Thunar 4.18.8 (XFCE) and GNOME Files (nautilus 46.4).
- XFCE/Thunar: double-click a launcher file "Install-TD.desktop" (Exec=sh -c 'cd "$(dirname "$1")" && sh ./Install-TD.sh' sh %k,
  Terminal=true): Thunar asks once "Untrusted application launcher" -> Launch Anyway; a terminal opens in the right
  folder and the script can ask for the password there. TESTED, works (also without the executable bit).
- XFCE/Thunar: double-click on a .sh script opens it in a text editor; it does not run.
- GNOME Files: double-click on the .sh or the .desktop does not run it (opens as text). Right-click -> "Run as a Program"
  expected to work for an executable script: NOT tested yet.
- KDE and other desktops: not tested yet.
- unzip keeps the executable bit stored in the zip; Python zipfile does not.
- Fact: no Linux desktop runs a downloaded file on double-click without one confirmation.

**Design for the next build (approved).** The Linux download is one zip with "Install Transport Desk" (launcher), the install
script and the 4 packages. The script detects AMD64 or ARM64, installs with apt in a terminal (password asked in the terminal,
no graphical installer, no polkit window), creates the desktop shortcuts, and always prints a clear result or error. One
confirmation the first time is the minimum Linux allows. Test it for real on XFCE, GNOME and KDE, on AMD64 and ARM64,
including a remote screen like the Oracle VM. Manual and Cuberoot download page updated.

**Willy's decisions for 0.5.7.7, 23 Dec 2026.** (A) F-007 applies to all systems: Linux, Mac and Windows. (B) Cuberoot
offers the Linux files one by one (Install Transport Desk launcher, install script, TD packages), no zip, so no unzip tool
is needed. The script installs only the TD files of its own version that are present, ignores everything else, and when
done moves those files into Downloads/TD-0.5.7.7 so Downloads stays clean.

**Workaround tried (later removed).** One-time polkit rule on the VM: /etc/polkit-1/rules.d/49-td-gdebi.rules allows
action com.ubuntu.pkexec.gdebi.gtk for user ubuntu (that user already has sudo without a password).

**Required in the next build.** Willy's rule: double-click the file and it installs, remote screen or not, the same on
AMD64 and ARM64, consistent with Mac and Windows. Never a silent failure: if it cannot install, say so plainly.
Test it the way it really runs: Oracle-like Ubuntu image, XFCE over TigerVNC, no test bypass. Manual updated.
Any security effect (for example allowing installs without a password) is explained to Willy and decided by him first.

## F-005: Backups saved in TD's own folders (not the browser's Downloads)

Kept for later by: Willy (Wilfredo Rosales), 23 Dec 2026. In 0.5.7.6 the TD backup (.tdbak) is a browser download and
the Owner backup (.tdowner) is saved in Downloads; the folder depends on the browser and the operating system.

**What to build.** TD Server saves Export Complete Environment into `<TD Server folder>/backups` (Mac
~/Library/Application Support/TransportDesk-CS/backups, Windows and Linux ~/.transportdesk-cs/backups) and shows the path;
the browser download stays optional (iPad). Full Restore lists the backups in that folder. TD Owner uses
~/.transportdesk-owner/backups the same way. The backups folders are never part of a backup. copy-backup-to-vm.sh copies
from and to these folders. Manual updated. Ask Willy before any further design choice.

## F-004: Network address changes handled automatically (no retyping, no blank window)

Kept for later by: Willy (Wilfredo Rosales), 20 Dec 2026. Willy: "there must be an automated process to detect this
so that it is not needed to entered anymore."

**What happened (20 Dec 2026, TD 0.5.7.3 on his Mac).** The router gave the Mac a new network address. TD Server and
TD Client kept the old one (https://192.168.68.118:8765). TD Client's background service was running (client.log:
"TD client 0.5.7.3 at https://192.168.68.118:8765"), but the Transport Desk window opened by "Open Transport Desk"
stayed completely white with no message, and Safari showed only an error for that address.

**Code facts found.**
1. desktop/service.cjs `applyOtherDevices()` replaces the address only when the saved one is 127.0.0.1. When an old
   network address is saved, ticking "Use from other devices on my network" again keeps the old address; the user
   must untick, save, and tick again.
2. TD-Client/setup.cjs already reads the Mac's own network name (`scutil --get LocalHostName` + ".local") as the
   default host name, but the "other devices" choice uses the number (IP address), which can change.
3. desktop/src-tauri/src/main.rs `open_operations` opens the address in a new window with no check and no error
   page, so any failure to load shows a blank white window.

**What to build.**
1. **Use the computer's network name, not its number.** For other devices (iPad, phone) the browser address becomes
   the computer's own name (Mac: LocalHostName.local; Windows: the computer name, with .local where the network
   supports it; Linux: hostname.local where Avahi runs). This name does not change when the router hands out a new
   number, and iPads and iPhones find it by themselves. The number stays as a fallback for networks where names do
   not work.
2. **Watch the address.** At every service start and once a minute while running, TD Server and TD Client check the
   computer's current network address. If it changed: renew the server certificate from the same local root
   certificate (so the iPad and other devices keep trusting it, nothing to reinstall), cover the name, every current
   address, 127.0.0.1 and localhost, update TD Server and TD Client together so their addresses always match,
   restart cleanly, and show the new address in both windows. Nothing to type.
3. **Fix the re-tick bug** (code fact 1): ticking "Use from other devices on my network" always takes the current
   name/address.
4. **No blank window.** Before opening the Transport Desk window, check that the address answers over HTTPS. If it
   does not, the window (or the control window) says plainly what is wrong and what to do: address not reachable
   (and the current one), certificate not trusted, TD Client or TD Server not running. If a page stops loading later,
   show the same plain message instead of white.
5. **Tests** (GitHub only, added to the existing proven suite): change the test machine's network address and name in
   the middle of a run and check that TD Server and TD Client follow by themselves within a minute, the certificate
   covers the new address and is signed by the same root, an iPad-style browser reaches TD at the name and the new
   address, and the window shows a plain message (never white) when the address cannot be reached. On Mac, Windows
   and Linux.
6. **Manual:** the "Use Transport Desk from an iPad" section uses the computer's name; reserving the Mac's address in
   the router is no longer needed. Same format and wording as the current manual.

**Until it is built (manual workaround).** In TD Server's window untick "Use from other devices on my network", wait
for "Saved", tick it again; then do the same in TD Client's control window; then press "Open Transport Desk".

---

## F-001: SAP HANA, full implementation (was 0.5.7 item 16; widened to the full scope on 20 Dec 2026)

Kept for later by: Willy (Wilfredo Rosales), 18 Dec 2026; on 20 Dec 2026 he asked for the full HANA implementation
to be on this list.

**Goal.** Transport Desk moves every kind of SAP HANA change the way companies move them today, with the same
request, approval, import and evidence flow as ABAP transports, and the TD Simulator has a lab for each kind.

**Where TD stands in 0.5.7.3.**
- HANA content carried inside ABAP transports (HTA and HTA for HDI) is handled: TD imports the ABAP transport and,
  when the HANA deployment step (logged under step R) fails, says so plainly ("HANA deployment step failed in ... ask
  SAP Basis to check the HANA deployment log"). The simulator has HANA lab transports.
- SAP BTP Cloud Transport Management (cTMS) landscapes are supported (0.5.7.1): MTA files through nodes in delivery
  order.
- Not done: native SAP HANA through CTS+ (no ABAP carrier), and HANA-specific handling in cTMS.

**What the full implementation covers.**
1. **Native SAP HANA through CTS+.** A landscape type "SAP HANA (CTS+)": HANA content attached as files to non-ABAP
   transport requests on an ABAP CTS system, imported into non-ABAP HANA systems (TMS application type HDBLM) from
   that CTS system. Kinds to cover, each confirmed against a real system first:
   a. SAP HANA XS classic delivery units (HANA repository content).
   b. SAP HANA XS advanced / HDI content delivered as MTA archives (MTAR) through CTS+.
2. **SAP HANA through SAP BTP Cloud Transport Management.** HANA Cloud HDI containers and XS advanced apps deployed
   as MTAs through cTMS nodes, using the existing cTMS connector, with HANA deployment results shown plainly.
3. **HANA content inside ABAP transports (HTA).** Keep what works; add plain evidence of the HANA deployment step on
   the transport (object list, deployment result) and confirm the step letter and log header on a real system (see
   F-003).
4. **Requests, approval and evidence.** HANA requests appear for requesters, approvers (email, In TD, ticket) and the
   mover exactly like ABAP ones; import history, reports (Excel and CSV) and return-code meanings cover HANA
   deployments, including "RC 4 can mean nothing was deployed".
5. **Authorizations.** Add rows to the technical user's authorization matrix for CTS+ and non-ABAP queues and imports
   on the CTS system, and for cTMS service keys; mark what SAP Basis must confirm by trace (STAUTHTRACE).
6. **TD Simulator lab.** A lab CTS system with pretend HANA systems (XS classic and XS advanced/HDI), non-ABAP queues,
   attached files, realistic transport directory files and step logs in SAP's real format (with F-003's header), and
   HANA in the lab cTMS. Simulator-only setup stays on the Simulator screen, never in TD itself.
7. **Manual and quick starts.** A HANA chapter for the lab and for real SAP, in the same format and wording as the
   current manual.
8. **Tests** (GitHub only, added to the existing proven suite) for each kind above: request, approve, import, failed
   deployment with a plain message, evidence and reports.

**Why it is not built yet.** The research for 0.5.7 (docs/research-hana-btp.md on branch td057-research, part C)
found no public SAP documentation of an RFC interface an outside program may use to read or import a non-ABAP
(HDBLM) import queue. Building it now would mean guessing SAP functions, which TD never does.

**Before building, investigate how it is done today** on a real CTS+ system (and for each kind above):
1. Which RFC-enabled function modules read and import a non-ABAP queue (and their parameters and S_RFC groups).
2. The E071 object type of a CTS+ attached file (delivery unit, MTAR).
3. The TMS deploy method of an HDBLM system (and of an XS advanced system), and whether it uses CTSDEPLOY.
4. TPALOG rows for a non-ABAP target (TRCLI value, deployment step code); RC 4 can mean "nothing deployed".
5. The authorizations the CTS system's technical user needs for non-ABAP queues and imports.
6. How HANA Cloud HDI deployments report their result through cTMS (status values, logs).

---

## F-002 Simulator: BW transport directory at the same level as ERP

**What.** Move the simulated BW transport directory from `/usr/local/sap/trans/domain-BW` (nested inside the ERP
one) to its own directory beside it, for example `/usr/local/sap/trans_BW`, as a separate BW transport domain has on a
real setup. Existing BW files move automatically. On a Mac, creating the new folder asks for the administrator
password once. (Willy, 18 Dec 2026: ideal, but not redone in 0.5.7.2 to save build and test cycles.)

## F-003 Simulator: real header for SAP HANA deployment in step logs

**What.** HANA content (HTA) deployment is now logged under the XPRA step (R) header "EXECUTION OF REPORTS AFTER PUT".
A real log posted online shows the header "deployment of SAP HANA(R) repository objects" (message ETP193). Use that
header text; keep the step letter until SAP's letter for it is confirmed. (Willy, 18 Dec 2026: deferred with F-002.
Part of F-001 item 3 when the full HANA implementation is built.)
