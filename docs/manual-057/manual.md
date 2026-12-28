---
title: Transport Desk 0.5.7.8
subtitle: Complete Installation and Operations Manual
---

# 1. What Transport Desk is

Transport Desk (TD) moves SAP transports from one SAP system to the next, for example from development to quality and then to production. A person asks for the move, an approver says yes or no, and TD imports the transport into the next system through SAP's own transport system. Every step is recorded.

## 1.1 SAP words used in this manual

| Word | What it means |
| --- | --- |
| Transport (Transport Request) | A package of changes made in SAP, with a number such as DEVK900101. |
| Released | The developer has finished the transport in SAP. Only released transports can be moved. |
| Import | Copying a transport into another SAP system. |
| Import Queue | The list of transports waiting to be imported into one SAP system. |
| Route | The path from one system to the next, written DEV/100 → QAS/200 (system ID / client). |
| Client | A three-digit number that separates data inside one SAP system, for example 100. |
| STMS / tp | SAP's own transport management and its import program. They decide the final import order. |
| Return code | SAP's result number: 0 = success, 4 = imported with warnings, 8 = errors, 12 or more = the import stopped. |
| RFC user | The technical SAP user TD logs on with. SAP Basis creates it. |
| SAP Basis | The team that runs the SAP systems. |
| Landscape | A group of SAP systems that transports move through together, for example ERP (DEV → QAS → PRD) or BW (BWD → BWQ → BWP). TD can serve several landscapes. |
| Ticket | A change ticket in Jira or ServiceNow, for example PROJ-123 or CHG0012345. A request can name its ticket. |
| Node (SAP BTP) | In SAP Cloud Transport Management, a node is one step of the transport route, for example BTP-TEST. It plays the part of an SAP system and its import queue. |

## 1.2 The four parts

| Part | Who needs it | What it does |
| --- | --- | --- |
| TD Server | Every installation, on an always-on computer | Keeps the settings, requests and history, checks who may do what, reads approval emails and talks to SAP. |
| TD Client | Every installation | Shows the Transport Desk pages to web browsers (computer, iPad, phone) over HTTPS. |
| TD Simulator | Lab only | A pretend SAP landscape with three systems (DEV, QAS, PRD) for practice and testing, plus optional lab parts: a BW landscape, a ticket simulator (Jira, ServiceNow), a Cloud Transport Management simulator (SAP BTP) and a company sign-in service. Never needed with real SAP. |
| TD Owner | Only the person who issues licences | Makes the licence key and the administrator setup key. It is never given to customers. |

## 1.3 One computer or separate computers

- **One computer (simplest, and Willy's lab):** TD Server, TD Client and, for the lab, TD Simulator all run on the same Mac or PC. TD Client finds TD Server by itself.
- **Separate computers:** TD Server runs on a company server; TD Client runs on another computer. TD Client then needs, under **More settings**, the TD Server address and a copy of TD Server's certificate file (see section 4.6).

People never install anything. They open Transport Desk in a web browser, on a computer, an iPad or a phone.

# 2. Installing

Each part has its own installer. Install TD Server and TD Client on every installation; install TD Simulator only for a lab. TD Owner stays with the licence issuer.

## 2.1 Mac

There is one disk image per part, for both Apple silicon and Intel Macs ("universal"): **TD-Server-universal.dmg**, **TD-Client-universal.dmg**, **TD-Simulator-universal.dmg** (and **TD-Owner-universal.dmg** for the licence issuer).

1. Double-click the disk image, for example **TD-Server-universal.dmg**.
2. Drag the app into the **Applications** folder.
3. Close the disk image window and eject it.
4. Open the app from **Applications** (or Launchpad).
5. Repeat for TD Client, and for TD Simulator if this is a lab.

> **Note:** If macOS asks "TD Client would like to find and connect to devices on your local network", choose **Allow**. You can change this later in **System Settings > Privacy & Security > Local Network**.

## 2.2 Windows

There is one installer (.exe) per part: TD-Server, TD-Client, TD-Simulator. Each installs for the signed-in Windows user.

1. Double-click the installer, for example the TD-Server installer.
2. Follow the pages and press **Install**, then **Finish**.
3. The installer puts a shortcut on the desktop (**TD-Server**, **TD-Client**, **TD-Simulator**) and an entry in the Start menu with the same name.
4. Open the part from its desktop shortcut or the Start menu.

## 2.3 Ubuntu and other Debian-based Linux (Install Transport Desk)

There is one Debian package (.deb) per part: **TD-Server**, **TD-Client**, **TD-Simulator** and **TD-Owner**, each for **amd64** (Intel or AMD, also the Oracle VM.Standard.E5.Flex) or **arm64** computers, plus the installer: **Install-Transport-Desk.desktop** and **install-transport-desk.sh**. The installer works the same on every desktop (XFCE, GNOME, KDE and others) and on remote screens: it opens a terminal window and asks for your password there. No other installer program is needed.

1. In Cuberoot Restricted Downloads, under **Linux AMD64** or **Linux ARM64**, download **Installer (Install Transport Desk)** and the parts you need. Your browser puts them all in your **Downloads** folder. Nothing needs to be unpacked.
2. Open **Downloads** in the file manager and start the installer:
   - **XFCE** (for example the Oracle VM): double-click **Install-Transport-Desk.desktop**, then press **Launch Anyway**.
   - **KDE**: double-click **Install-Transport-Desk.desktop**, press **Execute**, then **Continue**.
   - **GNOME** (standard Ubuntu): right-click **install-transport-desk.sh**, choose **Properties**, switch on **Executable as Program**, close the window, then right-click the file again and choose **Run as a Program**.
3. A terminal window opens and lists the TD files it found for this computer. Type **your own password** and press **Enter** (nothing is shown while you type). Your account must be allowed to administer the computer.
4. Wait for **INSTALLED: Transport Desk 0.5.7.8**, then press **Enter** to close the window.
5. Open each part from its **desktop shortcut** (TD-Server, TD-Client, TD-Simulator, TD-Owner) or from the **Applications** menu (type **TD** in its search). TD runs as your ordinary account; it never needs to run as root.

![XFCE: double-click Install Transport Desk, then Launch Anyway.](images/linux-install-launch.png)

![The installer's terminal window after the password: INSTALLED, the four parts, the desktop shortcuts and where the files went.](images/linux-install-result.png)

What the installer does:

- It installs or upgrades only the Transport Desk 0.5.7.8 files for this computer (AMD64 or ARM64) that are in the folder, with **apt**, Ubuntu's own installer. Other files are ignored.
- A running TD app is stopped before its files are replaced. Start it again afterwards.
- It puts a shortcut for each installed part on the desktop.
- It moves the TD files it used into the folder **Downloads/TD-0.5.7.8**, so Downloads stays clean.
- It always ends with **INSTALLED** or **NOT INSTALLED** and the reason (for example: files for the other kind of computer, a wrong password, or an account that may not install software). A copy of everything it showed is kept in **~/.cache/transport-desk/install.log**.
- It creates nothing outside the TD folders. TD never needs **/usr/sap/trans** (section 6.7).

> **Note:** If the installer says the account may not install software, ask the computer's administrator to add your account to the **sudo** group, or to run the installer. Terminal alternative for administrators: in Downloads, `bash install-transport-desk.sh`.

## 2.4 Upgrading to 0.5.7.8

Do this right after downloading the new installers. Your settings, people and history are kept, and operations do **not** pause after an upgrade from 0.5.6 or 0.5.7.

1. Open the TD Server window and press **Stop**. Do the same in the TD Client window (and press **Stop** in TD Simulator in a lab). On Ubuntu this is done for you: each TD package stops its running TD app before replacing its files; start it again afterwards.
2. Install the new version over the old one, in the same way as above, under the **same** user account. On Ubuntu, start **Install Transport Desk** as in section 2.3: the old version is replaced, no uninstall is needed, and the package names stay the same.
3. Do **not** delete the runtime folders. They hold the settings, history and certificates:

| Part | Runtime folder |
| --- | --- |
| TD Server on Mac | ~/Library/Application Support/TransportDesk-CS |
| TD Server on Windows and Ubuntu | .transportdesk-cs in your home folder |
| TD Client (all systems) | .transportdesk-client in your home folder |
| TD Simulator (all systems) | .td-rfc-lab in your home folder |

4. Keep the **credential key** with TD Server's data. Saved passwords are encrypted with it:
   - Mac: in your login Keychain (keep the same Mac user account).
   - Windows: the file `vault-key` in TD Server's `data` folder, locked to your Windows user. Start TD Server under the same Windows account.
   - Ubuntu: the file `vault-key` in TD Server's `data` folder. Back it up together with the data folder.
5. In a lab, start TD Simulator first. Open TD Server and press **Start**, then TD Client and press **Start**.

**What 0.5.7.8 adds:**

- **Linux installer for every desktop**: Install Transport Desk installs or upgrades with your password typed in a terminal window, also on remote screens; Linux packages download one by one, nothing to unpack (section 2.3).
- **Backups in TD's own folders**: TD Server keeps complete backups in its **backups** folder and Full Restore lists them; TD Owner does the same for Owner backups (chapter 19).
- **TD Simulator keeps its transport folder in your home folder** (~/.td-rfc-lab/trans) on every system; TD never needs /usr/sap/trans. Simulator data from an older version is copied over once (section 6.7).
- **Company sign-in follows TD's address**: when the browser address changes (for example **Use from other devices**), the lab sign-in service accepts TD at the new address.
- Backups made with 0.5.7.5 and 0.5.7.6 restore in 0.5.7.8.

**What 0.5.7.6 added:**

- **Full Restore** in the TD Server window: bring back a complete backup on any installation, also when nobody can sign in, with only the backup file and its password (chapter 19).
- **Undo last restore**: the data a restore replaced is kept until the next restore.
- **TD Owner authority backup and restore**, so the signing authority and every issued licence move to a new computer (section 19.6).
- On Ubuntu, upgrades stop the running app first. Backups made with 0.5.7.5 restore in 0.5.7.6.

**What 0.5.7.4 and 0.5.7.5 added:** TD Server and TD Client automatically follow a changing local network address, without replacing the existing trusted root certificate (section 5). 0.5.7.5 added encrypted backups.

**What 0.5.7 adds to an upgraded installation:**

- Your SAP systems become the first landscape, named **ERP**, of type "ERP (R/3 / S/4HANA)". Every person keeps their roles, SAP user and approval channel in that landscape.
- Your import schedule becomes the **default schedule** for every landscape (section 8.8).
- New settings start switched off: **Allow release in TD** is off and **Ticket system** is None (section 7.6).
- TD Simulator rewrites the files in its transport directory in SAP's own layout the first time it starts (section 6.7). Nothing is lost.

# 3. Licence and first start

## 3.1 The two keys from TD Owner

TD Owner runs only on the licence issuer's own computer. It makes two keys for each installation:

- the **licence key** (it starts with TDL2), and
- the **administrator setup key** (it starts with TDA2). It is also needed later to reset a local administrator password, so keep it safe.

1. Open TD Owner. The first time only, type an owner passphrase (16 or more characters) twice, tick the confirmation and press **Initialize authority**. Do this only for a brand-new owner: current TD Server builds accept only the official authority (key ID **a97f6f318c47da498d25bc54**). On a new computer, restore your existing authority instead (section 19.6). TD Owner shows the key ID and the number of issued licences of the authority on this computer.
2. Under **Generate license and administrator keys**, type the organization name, the validity in days (0 = no expiry) and the owner passphrase.
3. Press **Generate both keys**.
4. Press **Copy Licence Key** and **Copy Administrator Key** and give both keys to the person who installs TD.

![TD Owner, first use: create the owner authority with a passphrase typed twice.](images/owner-init.png){w=70}

![TD Owner: generate the licence key and the administrator setup key.](images/owner-issue.png){w=70}

![TD Owner: the two keys with their Copy buttons (key text hidden in this picture).](images/owner-keys.png){w=70}

## 3.2 First start: one screen

When TD Server and TD Client are running (chapter 4), press **Open Transport Desk** in the TD Client window. The first time, Transport Desk shows one screen.

1. Paste the **Licence key**.
2. Paste the **Administrator setup key**.
3. Type **Your SAP login name**, for example WROSALES. It becomes your user ID in TD (up to 12 letters, digits, _ or -).
4. Type your **Email**.
5. Type one **Password** (12 or more characters, not containing your user ID). Tap the eye to see what you typed.
6. Press **Activate and create administrator**.

TD checks both keys before it saves anything. You are signed in and taken to Setup step 1 (chapter 7). TD has no pre-created accounts: this first administrator is the only one until you add people.

![First start: both keys, your SAP login name, email and one password on one screen.](images/first-start.png)

## 3.3 Signing in later

The organization name of the licence (for example "Cuberoot Systems Architects Ltd") is shown next to the Transport Desk logo on every screen. It comes from the licence key; nobody types it. A long name is shortened with "…" so it fits an iPad and a phone.


- **Without company sign-in:** type your SAP login name and password and press **Sign in**.
- **With company sign-in (SSO):** press the one big button. Its name comes from your company's sign-in provider: "Sign in with Microsoft", "Sign in with Okta", "Sign in with Google", "Sign in with OneLogin", "Sign in with Ping", or otherwise "Sign in with your company account". Below it, **Sign in with SAP user and password instead** shows the password form.
- **Forgot your password?** Ask an administrator. On the People page they press **Send password reset link** on your line; TD emails you a link to choose a new password (section 3.4). Your old password keeps working until you use the link. An administrator who cannot sign in at all resets their own password in the TD Server window (section 4.8).

![Sign in without company sign-in: SAP login name and password.](images/sign-in.png){w=70}

![Sign in with company sign-in: one button named after the provider; the password form on request.](images/sign-in-sso.png){w=70}

## 3.4 New people set their own password

When an administrator adds a person with a local password, TD emails them "Transport Desk: set your password". A password reset link from the People page arrives as "Transport Desk: reset your password" and works the same way. The email names their user ID (their SAP login name). The link works once and expires after 7 days.

1. Open the link in the email.
2. Type a new password (12 or more characters).
3. Press **Set password and sign in**.

![A new person sets their own password from the emailed one-time link.](images/set-password.png){w=70}

**The certificate in the first email.** The first email to each person who signs in to TD (the "set your password" email, a password reset email, or for company sign-in a short welcome email with TD's address) carries the file **TD-root-certificate.crt**: the public certificate that lets the person's iPhone, iPad or computer trust Transport Desk. The email says how to install it:

1. iPhone or iPad: open the attachment, then **Settings > General > VPN & Device Management**, tap the profile and tap **Install**.
2. Then **Settings > General > About > Certificate Trust Settings** and turn on full trust for it.
3. Mac or Windows: open the file and choose to trust it (on one computer with TD Client this is already done).

Approvers who only approve by email or in the ticket get no certificate: they never open Transport Desk. TD takes the file from TD Client on the same computer; if TD Client runs elsewhere, an administrator uploads it once under **Setup > More settings > Certificate for people's devices**. The file is a public certificate only, never a private key.

# 4. The TD Server and TD Client windows

TD Server and TD Client each have a small window. It starts and stops the background service and shows its state. Closing the window does not stop the service.

![The TD Server window: green light, Running, address and process; "Use from other devices" ticked. The address in the picture is an example. Use the name and current fallback shown on your own computer.](images/server-window.png)

![The TD Client window: Running, listening on all networks, connected to TD Server; Open Transport Desk; Show certificate file (root.crt). The address in the picture is an example. Use the name and current fallback shown on your own computer.](images/client-window.png)

## 4.1 The status light

| Light | Word | Meaning |
| --- | --- | --- |
| Green | Running | The service answers. The line below shows the address, where it listens and the process number. |
| Red | Stopped | The service is not running. A reason is shown if TD knows one. |
| Orange | Not responding | A TD process is there but does not answer. The window says what to do, usually "Press Stop, then Start." |

The window checks the state again every 5 seconds, also when you press nothing.

## 4.2 Start, Stop and Open Transport Desk

1. Open TD Server and press **Start**. Wait for the green light.
2. Open TD Client and press **Start**. On one computer it finds TD Server by itself.
3. In TD Client, press **Open Transport Desk**. TD checks the configured HTTPS address before opening the Transport Desk window. If it is unreachable, the control window explains what to check.
4. To stop a service, press **Stop** in its window.

Start TD Server before TD Client. If TD Server is not running, TD Client says: "TD Server is not running or not answering at … Start TD Server first, then start TD Client."

## 4.3 Use from other devices on my network (iPad, phone)

One tick box does the network settings for you. Tick it in **both** windows. Each window saves the choice at once and restarts its service if it is running.

- In TD Server, the window shows "Address for iPad and phone: …".
- In TD Client, the window shows "On the iPad open …. First install this certificate on the iPad:" and the button **Show certificate file (root.crt)**. The button shows the file in Finder (Mac) or File Explorer (Windows), with its full path.

Chapter 5 gives the exact steps for an iPad.

## 4.4 Plain failure reasons

When **Start** fails, the window says why in plain words next to the buttons, for example:

- "Port 8765 is already in use by … Close that program or choose another port."
- "The certificate does not cover … Press Confirm configuration to renew it."
- "TD Server is not running or not answering at …"
- "TD Server expects the browser address …, but TD Client uses …. Use the same browser address in both windows and press Confirm configuration."
- "This computer could not reach its own network address …: macOS may be blocking local network access. Open System Settings > Privacy & Security > Local Network and turn on TD Client."
- "Part of the installation is missing. Reinstall TD Client."

A service that does not answer within 20 seconds is stopped again, so no half-started copy is left behind. The full details stay in the file desktop-launch.log in the runtime folder.

## 4.5 Leftover copies and old messages

- **Leftover copies:** if an older TD copy is still running with earlier settings, the window says so ("… is still running with older settings … Press Start to restart it with the new settings."). **Start** stops the old copy and starts the new one. A TD copy that runs without this window can also be stopped with **Stop**.
- **Another program on the port:** the window names the port and the program.
- **Old messages are cleared:** every new action or save starts clean, so an old red message never stays on screen after a later success.

## 4.6 More settings

Open **More settings** only when the tick box is not enough.

| Field | Meaning |
| --- | --- |
| Browser HTTPS address | The address people open in the browser (TD Client's address). |
| Listening address | Where the service listens: this computer only (127.0.0.1), one network, or all networks (0.0.0.0). |
| TD Server HTTPS address | Where TD Client finds TD Server (TD Server's own address in the TD Server window). |
| Server public CA certificate file | TD Client only: TD Server's certificate file root.crt, so TD Client can trust TD Server. |

Press **Confirm configuration** to save. If the service is running, it restarts with the new settings.

**TD Client on a separate computer:** in TD Server, set the Listening address to the network the client computer can reach, and copy TD Server's root.crt (in the tls folder of TD Server's runtime folder) to the client computer. In TD Client, enter TD Server's address and that root.crt file, and press **Confirm configuration**.

## 4.7 Certificates

TD makes its own HTTPS certificates the first time a service is set up, signed by a local certificate authority (the file root.crt in the tls folder of each runtime folder). On a Mac, TD Client adds its root.crt to your login keychain as trusted, so the Mac's browser trusts Transport Desk. Other devices must install TD Client's root.crt once (chapter 5). Renewal is automatic (section 9.4).

## 4.8 Reset a local administrator password

Use this when the administrator cannot sign in. You need the administrator setup key from the licence (TDA2…).

1. On the TD Server computer, open TD Server and press **Stop**.
2. Open **More settings**, then **Reset a local administrator password**.
3. Type the administrator's user ID, paste the administrator setup key, and type the new password twice.
4. Press **Reset password**. The window says "Password reset for … Start TD Server, then sign in."
5. Press **Start**, then sign in with the new password.

![TD Server, More settings: Reset a local administrator password.](images/server-recovery.png){w=70}

## 4.9 Full Restore and Undo last restore

The TD Server window always has a **Full Restore** button beside Start and Stop. It brings back a complete backup on this computer in any state, also when nobody can sign in, with only the backup file and its password (chapter 19). After a restore, **Undo last restore** appears beside it until the next restore.

# 5. Use Transport Desk from an iPad

These steps use the computer’s network name rather than a router-assigned number. The example **willy-mac.local** is illustrative; use the name shown by your TD windows.

## 5.1 The simplest way

1. Open **TD Server** and tick **Use from other devices on my network (iPad, phone)**.
2. Open **TD Client** and tick the same box.
3. Check the values under **More settings**. They should be:

| Window | Setting | Value |
| --- | --- | --- |
| TD Server | Listening address | This computer only (127.0.0.1) |
| TD Server | Browser HTTPS address | https://willy-mac.local:8765 |
| TD Server | TD Server HTTPS address | https://127.0.0.1:8766 |
| TD Client | Listening address | All networks on this computer (0.0.0.0) |
| TD Client | Browser HTTPS address | https://willy-mac.local:8765 |
| TD Client | TD Server HTTPS address | https://127.0.0.1:8766 |
| TD Client | Server public CA certificate file | TD Server's root.crt (filled in by itself) |

4. Both windows should show the green light and **Running**. TD Client shows "listening on all networks · connected to TD Server".

> **Note:** If macOS asks "TD Client would like to find and connect to devices on your local network", choose **Allow**. If you said no earlier, open **System Settings > Privacy & Security > Local Network** and turn **TD Client** on.

## 5.2 Install the certificate on the iPad (once)

1. In TD Client, press **Show certificate file (root.crt)**. Finder opens with the file selected.
2. Send the file to the iPad: AirDrop it, or email it to yourself and open the attachment on the iPad.
3. On the iPad, open **Settings > General > VPN & Device Management**, tap the downloaded profile and tap **Install**.
4. Then open **Settings > General > About > Certificate Trust Settings** and turn on full trust for the Transport Desk certificate.

The iPad screens for these steps cannot be captured by the tests, so they are described in words only.

## 5.3 Open Transport Desk on the iPad

1. On the iPad, open **Safari** or **Chrome**.
2. Type **https://willy-mac.local:8765** and open it.
3. Sign in. Add it to the Home Screen if you like.

## 5.4 Keep the address the same

TD checks its network address at startup and every 15 seconds while running. On a network that resolves the computer’s name, a router address change does not change the browser link. The local root certificate remains the same, and TD updates its HTTPS certificate for current addresses. If the name cannot be resolved, use the current numeric address shown by TD Client. A fixed router reservation is normally unnecessary.

If the computer name itself changes, open the new address shown in TD Client. Company-managed DNS and certificate settings are never automatically replaced. For company sign-in, the identity provider must allow the canonical HTTPS callback address (the lab sign-in service in TD Simulator follows TD's address by itself, from 0.5.7.8); a renamed computer or an old callback containing an IP address may require the identity-provider administrator to update the registration. Existing emails with the former IP address may need to be reissued.

## 5.5 Over a private network (Tailscale) or a computer in the cloud

**Use from other devices** chooses the computer's Wi-Fi or Ethernet address. A computer in the cloud (for example an Oracle VM) has a private cloud address that your Mac, iPad and iPhone cannot reach; they reach it through a private network such as Tailscale. Then set the Tailscale address by hand, once:

1. In the TD Server window, untick **Use from other devices** and open **More settings**.
2. Type the Tailscale address in **Browser HTTPS address**, for example **https://td-cloud-24:8765** (the computer's Tailscale name) or **https://100.76.200.116:8765** (its Tailscale number). Leave **TD Server HTTPS address** as **https://127.0.0.1:8766**. Press **Confirm configuration**.
3. In the TD Client window, untick **Use from other devices**, open **More settings**, type the **same** Browser HTTPS address, choose **All networks on this computer (0.0.0.0)** as the listening address and press **Confirm configuration**.
4. Press **Start** in TD Server, then in TD Client. Install TD Client's root.crt on each device (section 5.2) and open the address there.

A manually entered address is kept as typed (it is not replaced when the network changes). Company sign-in must have the callback **<address>/auth/callback** registered.

> **Note:** The browser address is part of the confirmed setup. Changed later, it pauses operations until an administrator opens **Setup**, checks the change and presses **Confirm changes and resume** (chapter 9). After a Full Restore, set the address **before** the first Start: then TD accepts it by itself.

# 6. TD Simulator (lab only)

TD Simulator pretends to be three SAP systems on your computer, so you can learn and test TD without real SAP. It is never used with real SAP. Further lab parts can be switched on under **More lab parts** (section 6.5).

| System | Client | Port |
| --- | --- | --- |
| DEV (development) | 100 | 3300 |
| QAS (quality) | 200 | 3301 |
| PRD (production) | 300 | 3302 |

## 6.1 Start and stop

1. Open TD Simulator and press **Start**. Nothing needs to be typed.
2. Wait for the green light and **Running**. Each system has its own light: green "answering", orange "not responding", red "stopped".
3. To stop all three systems, press **Stop**.

The window checks the three systems and its control service every 5 seconds.

![TD Simulator stopped: red lights and Start. The password is not set yet; TD setup sets it at its first logon.](images/simulator-stopped.png)

![TD Simulator running: one green light per system, with Stop, Add 20 test transports and Open Transport Organizer.](images/simulator-running.png)

## 6.2 Not responding or ended unexpectedly

If the window shows orange **Not responding**, or says "The simulator ended unexpectedly" or "stopped unexpectedly":

1. Press **Stop**. Stop works even when the simulator hangs.
2. Press **Start**.
3. If it happens again, the reason is in the file **simulator.log** in the folder **.td-rfc-lab** in your home folder (on a Mac: ~/.td-rfc-lab).

![TD Simulator not responding: orange lights and what to do (Press Stop, then Start).](images/simulator-not-responding.png)

## 6.3 The TDLAB password

The RFC user of the lab is **TDLAB**. TD Simulator has no password field, just like a real SAP system where SAP Basis sets a user's password in transaction SU01:

- The first time TD logs on as TDLAB (when you press **Save and test** in TD setup, section 7.2), the password you typed there becomes TDLAB's password.
- The simulator keeps only a scrambled (hashed) copy, never the password itself. It is not asked again, not at simulator start and not at TD restart.
- A later logon with a different password is refused: "Logon failed for user TDLAB on DEV/100: wrong password or user locked."

**To change the TDLAB password:**

1. In the TD Simulator window, press **Reset TDLAB password**, then **Reset password**.
2. In TD, open **Setup > Connect to SAP**, press **Change**, type the new password and press **Save and test**. That logon sets the new password.

## 6.4 Test transports and the Transport Organizer

- **Add 20 test transports** creates 20 sample transports owned by the lab developers. About two in three are released and wait in the QAS import queue; the others are still open and can be released in the Transport Organizer.
- **Open Transport Organizer** opens **http://127.0.0.1:8780** in your browser on this computer. It is a pretend SAP Transport Organizer where a developer creates and releases transports.
- The developer logins are **ALICE, BOB, CAROL, DAN** and **ELENA**. Their passwords are printed once, the first time the simulator starts, in **simulator.log** in **~/.td-rfc-lab** (lines "Organizer login …").
- These are SAP-side identities. In TD they are the **SAP user IDs** you give to requesters (for example the requester ALICE). They are not TD accounts. TD has no pre-created accounts.
- The simulator checks the TDLAB password, but it does **not** check SAP authorizations.

![The lab Transport Organizer sign-in (SAP user ID and password from simulator.log).](images/organizer-login.png){w=65}

![The lab Transport Organizer: a developer releases their tasks and the transport.](images/organizer-release.png){w=65}

## 6.5 More lab parts: BW, tickets and SAP BTP

Under **More lab parts** in the TD Simulator window, three more lab parts can be switched on and off. The line next to it sums them up, for example "BW off · Tickets off · BTP off". Each choice is remembered when the simulator restarts. A part that is off has its ports closed, exactly like a system that is down, so you can also test what TD does during an outage.

**BW landscape.** A second SAP landscape with its own transport domain, so ERP and BW never mix:

| System | Client | Port |
| --- | --- | --- |
| BWD (BW development) | 100 | 3303 |
| BWQ (BW quality) | 200 | 3304 |
| BWP (BW production) | 300 | 3305 |

It uses the same TDLAB user and password as DEV, QAS and PRD (section 6.3). Its lab transports carry BW objects (InfoProviders, transformations, DTPs, process chains). One of them fails in BWQ in the BW after-import step (missing source system mapping, return code 8), and one imports with warnings (return code 4), so both messages can be seen in TD (chapter 10).

**Ticket simulator (Jira, ServiceNow).** A pretend Jira at **https://127.0.0.1:8791** and a pretend ServiceNow at **https://127.0.0.1:8792**, with the lab tickets **LAB-101** to **LAB-105** (Jira) and **CHG0030001** to **CHG0030005** (ServiceNow). The window shows the **API account for TD** with copy buttons: **Jira account email** and **Jira API token**, **ServiceNow user** and **ServiceNow password**. To work on the lab tickets, open **Ticket simulator (Jira, ServiceNow)** and press **Open lab Jira** or **Open lab ServiceNow**: your browser shows the list of lab tickets with their status, as in the real apps. Tap a ticket to open it. Press **Add 5 lab tickets** at the bottom of the list whenever you need more (Jira: LAB-106, LAB-107, …; ServiceNow: CHG0030006, …). The people in the lab tickets are your TD people: the simulator reads them from TD Server on this computer (company sign-in people by their sign-in email, local people by their TD email), so people you add in TD appear by themselves. Choose **Assigned to** when you add lab tickets. On a ticket page, **Act as** lists the TD people; choose the approver and approve, and TD matches it with nothing to set up in People. For its own calls, TD uses the simulator's one **API account for TD**, shown in the window with copy buttons. Each ticket page shows its title, status, approvals and the notes TD posted, and has lab buttons to act as a TD person: **Approve** / **Reject** (ServiceNow) and **Move to status …** (Jira), so approving in the ticket can be tested (section 8.5).

**No "not secure" warning on a Mac.** Each lab part has its own lab certificate, like a real server. On a Mac, the first time you switch on the ticket simulator, the SAP BTP simulator or the company sign-in, TD Simulator adds that lab certificate to your login keychain as trusted, the same way TD Client does for Transport Desk. macOS asks for your password once per lab part. If you decline, it does not ask again, and the browser shows a warning for that lab page that you can accept. On Windows and Ubuntu, accept the browser's warning for the lab page once.

**SAP BTP transports (Cloud Transport Management).** A pretend SAP Cloud Transport Management service at port **8793** with three nodes: **BTP-DEV → BTP-TEST → BTP-PROD**. The window gives two service keys: **Service key (imports allowed)** and **Export-only service key (imports refused)**, the second for testing what TD says when a key may not import. **Open the node queues page** shows the queues in the browser. **Upload a lab app** puts a new lab app into the first queue the way a CI/CD pipeline does. One lab request fails in BTP-TEST, so a failed import can be seen.

## 6.6 Company sign-in in the lab (SSO and MFA)

The **Company sign-in (SSO)** section of the TD Simulator window is a pretend sign-in service for the lab (start the simulator first and wait for "SSO ready" before you start TD Server and TD Client). Press **Turn SSO on**, create a **Lab account** with an email and password, and enter the values shown under **Show setup secrets** in TD (section 7.3).

To test MFA, tick **Require an authenticator code for this account**. Under **Show setup secrets** you then see the **Authenticator manual setup key** and a QR code: open the authenticator app on your phone (for example Google or Microsoft Authenticator), choose to add an account and **scan with the authenticator app**. From then on, the lab sign-in asks for the six-digit code. The key and the QR code stay hidden until you open **Show setup secrets**.

## 6.7 The lab transport directory (~/.td-rfc-lab/trans)

Like a real SAP system, the simulator keeps its transport files (cofiles, data, buffers, logs) in a transport directory. From 0.5.7.8 this folder is always in your own home folder, on every system:

| Computer | Folder |
| --- | --- |
| Mac | /Users/<you>/.td-rfc-lab/trans |
| Windows | C:\Users\<you>\.td-rfc-lab\trans |
| Ubuntu | /home/<you>/.td-rfc-lab/trans |

TD never needs **/usr/sap/trans**: on a real SAP system only the SAP system itself (the <SID>adm user) uses that folder, and TD reaches SAP by RFC. So the simulator needs no administrator password and creates nothing outside your home folder. A real SAP transport directory is never read or changed.

After an upgrade from 0.5.7.6 or older, the simulator copies its data once from the folder it used before (Mac /usr/local/sap/trans, Windows C:\usr\sap\trans, Ubuntu /usr/sap/trans, only when that folder carries the TD Simulator mark **.td-simulator**). The old folder is left as it is; you may delete it. After a restore that included the simulator, the restored data is in **~/.td-rfc-lab/trans**.

## 7.1 Before you start

| You need | Company | Lab |
| --- | --- | --- |
| SAP connection values | From SAP Basis: system ID, client, system number, host, RFC user and password | DEV, 100, 00, 127.0.0.1, TDLAB, a password you choose |
| People | Each person's SAP login name (or company login) and email | ALICE as requester; an approver email you can read on your phone |
| A mailbox for TD | A mailbox for TD, with its password or app password | Any mailbox you own, for example a Gmail or iCloud address with an app password |
| A released transport | One that may be test-imported along every route | Released lab transport DEVK900101 (owner ALICE) |

## 7.2 Step 1: Connect to SAP

**SAP landscapes.** TD can serve several SAP landscapes, each with its own systems, routes, import queues, connection and people. A new installation starts with one landscape, **ERP**. To add another, open **SAP landscapes (n)** at the top of this step, type a **Name** (for example BW), choose its **Type** and press **Add landscape**. TD says "Added. Enter its connection below. Operations pause until you confirm the setup again." Then enter that landscape's connection in the same way as the first one.

| Type | Moved through |
| --- | --- |
| ERP (R/3 / S/4HANA), BW / BW/4HANA, CRM, SRM, GRC, Solution Manager, Other ABAP | SAP's own transport system (TMS), with an RFC user, exactly as described below. |
| SAP BTP (Cloud Transport Management) | SAP Cloud Transport Management in SAP BTP, with a service key (see below). |

Each landscape keeps its own connection test and route review. Adding or removing a landscape, or changing its systems or connection, is a setup decision: operations pause once until an administrator confirms (section 7.6), and the pause message names the landscape. With one landscape, the screens look exactly as before; with several, every queue, email, status and report names its landscape, for example "BW · BWQ".

For each ABAP landscape:

1. Type **System ID**, **Client** and **System number** of the system TD logs on to first (normally development).
2. Type the **Host**.
3. Type the **RFC user** and its **Password** (tap the eye to check it).
4. Only if SAP Basis gave you a special port or SNC encryption, open **More settings (port, SNC)**. The port is needed only if it is not 33 plus the system number.
5. Press **Save and test**. TD logs on, then finds your systems and routes.

![Step 1 Connect to SAP: the RFC user's values from SAP Basis; port and SNC folded under More settings.](images/connect.png)

**Lab values:** System ID DEV, Client 100, System number 00, Host 127.0.0.1, RFC user TDLAB, Password: the one you want TDLAB to have (see section 6.3).

If something is wrong, the message appears next to the button in plain words, and everything you typed stays (chapter 13 lists the messages).

![A wrong password says so plainly next to the button; everything typed stays.](images/connect-wrong-password.png)

**The route review.** After a successful test the connection shrinks to one line ("✓ Connected to …") with a **Change** link, and the systems and routes found are listed:

1. Check the line "✓ … answer": these systems answered by themselves.
2. If a system could not be reached or SAP does not tell its client, TD asks only for what is missing. In the lab, type **300** in **Client of PRD**.
3. Each route is ticked. Untick a route TD should not use.
4. Each route shows "Approval needed". **Production protection** is ticked only on routes into the last system of the chain (production) and on forced-return routes. Tap the small arrow under a route to change these.
5. Return routes (forced returns, for example PRD → QAS) are under **More settings (return routes)**. They are off unless you tick them. A forced return always needs approval.
6. Press **Confirm routes**. TD checks every system again and saves the routes. You confirm each route here.

![After Save and test: the connection folds to one line; every route ticked; production protection only into production. In the lab, type 300 as the client of PRD.](images/routes.png)

**One RFC account setting per ABAP landscape (0.5.7.8).** In **Connect to SAP**, expand **RFC user provisioning** after confirming the routes. TD lists the configured SID/client destinations using the landscape RFC user. SAP Basis must provision that dedicated account in every listed client, with the necessary least-privilege roles, using SU01 or approved central user administration/identity management. The same user name and credential can be used across the landscape only if each client is provisioned to accept it. TD does not use TMSADM/TMSSUP or create users. Verify each destination; a successful read/interface check is not proof of release/import permission. Finish the authorized test imports before operations.

**An SAP BTP landscape (Cloud Transport Management).** There is no RFC user. Instead:

1. In the SAP BTP cockpit, create a service key for your Cloud Transport Management instance (plan **standard**, or the **transport_operator** role; an export-only key cannot import).
2. Paste the whole key into **Service key of SAP Cloud Transport Management (paste it whole)**.
3. Only if your company uses its own certificate authority, add **Certificate (CA file)**.
4. Press **Test connection**. TD says "Connected to SAP Cloud Transport Management: …" and lists the nodes and routes it found, in delivery order (for example BTP-DEV → BTP-TEST → BTP-PROD).
5. Press **Save nodes**.

In SAP BTP, transport requests reach a node by upload or forwarding (for example from a CI/CD pipeline), not from TD. TD shows the queues, asks for approval and imports. Each import is made in the name of the person's **SAP user in that landscape** (their BTP user), so SAP BTP's own log shows who imported. In the lab, paste the **Service key (imports allowed)** from the TD Simulator window (section 6.5).

## 7.3 Step 2: People

At the top, choose how people sign in:

- **Local password** (the default): each person signs in with their SAP login name and their own password. The administrator never types anyone's password; TD emails each new person a link to set it (section 3.4).
- **Company sign-in (SSO):** people sign in with their company account. Choose the provider (Microsoft Entra ID, or OpenID Connect for Okta, Google, OneLogin, Ping and others), and type the values from your identity provider: Tenant ID or Issuer address, Application (client) ID, Client secret, and optionally the Production MFA value. Register the sign-in return address shown below the form with your provider. Press **Save and test**. When it works, the line shows the provider and the button name people will see, for example "People see the button "Sign in with Microsoft"".

![Company sign-in form for Microsoft Entra ID.](images/sso-entra.png){w=80}

![Company sign-in form for OpenID Connect providers (Okta, Google, OneLogin, Ping, other).](images/sso-oidc.png){w=80}

If your sign-in service uses a certificate from your company's own certificate authority, add it under **Sign-in service certificate (CA file, optional)** (a .crt, .pem or .cer file, or paste it). TD trusts that certificate for the sign-in service only.

**Roles.** Each person gets one role per line you add; add the same person again with another role to give two roles.

| Role | What the person does | Needs |
| --- | --- | --- |
| Requester | Asks to import their own released transports | An SAP user (their transports are found by it) |
| Approver · email only | Approves by replying to emails | Only an email address; no TD account |
| Approver · ticket | Approves in the Jira or ServiceNow ticket of each request (section 8.5) | Only an email address and a ticket login; no TD account. Offered only when a ticket system with an API account is set up (section 7.7). |
| Approver · email + TD | Approves by email or in TD (one switch; starts on Email) | A TD sign-in |
| Mover | Imports approved transports (Import All) | A TD sign-in; SAP user optional |
| Administrator | Sets up TD, People, Reports, Setup | A TD sign-in |

**Roles per landscape.** With one landscape, roles apply to every route that is switched on. With several landscapes, each person's roles are set per landscape: open **Actions > Edit profile** on their line, and under **Roles per landscape** tick their roles in each landscape (Requester, Approver, Mover, or nothing). There you can also set **SAP user in <landscape>** (when their SAP user differs in that landscape; it is their main SAP user by default) and **Approves by in <landscape>** (Email, In TD or Ticket). The People list shows the roles as short tags, for example "ERP: Requester · BW: Approver (email) · BW: Mover".

People only see and do what their roles allow, and TD Server checks this on every action, not only on screen: requesters see and request transports only in their landscapes, approvers get approvals only for their landscapes, movers see only their landscapes' queues. Administrators see everything.

**Add a person (local password):**

1. Choose the **Role**.
2. Type the **SAP login name** (it becomes the user ID, for example ALICE) and the **Email**. For "Approver · email only", type only the email address.
3. Press **Add person**. TD says "Added ALICE. TD emails a link to set the password."

**Add a person (company sign-in):** type the **Company login** (their company email) and the **SAP user** (required for requesters, optional for others), choose the role and press **Add person**. They appear as "waits for the first company sign-in" until they sign in once.

![Step 2 People with local password: the user ID is the SAP login name; the approver needs only an email.](images/people-local.png)

![People with company sign-in: company login to SAP user; an approver with a TD account has one switch, Email or In TD.](images/people-sso.png)

**Approver kinds and the Email | In TD switch.** An approver with a TD account has one switch:

- **Email:** TD sends them approval emails; nothing waits for them in TD.
- **In TD:** TD sends them **no** approval emails at all; their approvals wait under **My Approvals** in TD. If they reply to an old email anyway, TD answers "You approve in Transport Desk" and does not use the reply.

Never both at once. Switching moves the waiting requests to the new channel. When a ticket system is set up, the switch has a third choice, **Ticket**: TD then sends that approver no approval emails and shows them no Approve or Reject buttons; the decision is read from the ticket (section 8.5).

**Requester-specific approvals (0.5.7.8).** In People > **Actions > Edit profile**, set **Approval method for this person's requests** to Existing route rules, Email, Ticket, or In TD. The route still needs all its approval levels and distinct authorized approvers. Example: ALICE uses Email while BOB uses Ticket on the same DEV-to-QAS route. Assign approvers of both types at each required level. This applies to new requests; the eligible approvers are recorded when the request is submitted. Revoked approvers cannot act and the production MFA rule is not bypassed.

**Changing a person's email.** In **Actions > Edit profile**, **Email (TD sends all mail here)** can be changed for any person at any time, also an email that came from the company sign-in, and set back. TD never overwrites an email set here with the one the sign-in service sends. Changing it does not pause operations.

**Other links on a person's line (local password):** **Send link again** (a new set-password link, while the person has not set a password yet), or **Send password reset link** (once they have a password: TD emails a link to choose a new one; the old password works until the link is used). **Remove** (tap twice: Remove, then Confirm remove) switches the person off.

**Continue.** You need at least one requester and one approver who is not that requester. Each person needs their own email address: TD does not send approval emails to an address that two enabled people share. Press **Continue**.

**Lab example:** add ALICE as Requester with an email you can read, and an "Approver · email only" with another email you can read on your phone.

## 7.4 Step 3: Email

TD needs its own mailbox. It sends approval emails from it and reads the approvers' replies in it. Any mailbox works: a company mailbox, or for a lab a personal one.

1. Type the **TD mailbox address**. TD recognises the provider from the address and shows only the fields that provider needs.
2. Fill in what is asked (see the table).
3. Press **Save and send test email**. TD sends a test email to the mailbox and watches for it: "Test email sent. Waiting for it to arrive… 0:05", then "✓ Test email sent and received (0:14)". It waits up to 3 minutes.
4. When the test email arrived, TD goes on to step 4 by itself.

| Address | What TD asks | Where to make the password |
| --- | --- | --- |
| @gmail.com, @googlemail.com | Gmail app password | https://myaccount.google.com/apppasswords |
| @icloud.com, @me.com, @mac.com | iCloud app-specific password | https://support.apple.com/102654 |
| @outlook.com, @hotmail.com, @live.com, @msn.com | Outlook.com app password | Microsoft's "How to get and use app passwords" page (link on screen) |
| @yahoo.com, @ymail.com, @rocketmail.com | Yahoo app password | https://help.yahoo.com/kb/SLN15241.html |
| Company address, Microsoft 365 | Choose **Microsoft 365**, press **Sign in with Microsoft** | No password: you sign in once |
| Company address, Google Workspace | Choose **Google Workspace**, Google app password | https://myaccount.google.com/apppasswords |
| Company address, other mail server | Choose **Other mail server** and type the server details | From your mail administrator |

An app password is a special password made on the provider's website for one program. It is not your normal password. Each screen has a **How to create one** link.

**Microsoft 365:** after **Sign in with Microsoft**, TD shows a code. Press **Open Microsoft sign-in**, sign in as the mailbox and enter the code, then press **I have signed in**. TD then sends the test email.

**Other mail server:** Sending server (SMTP) and Port, "TLS from the start" if the server needs it, User name and Password if needed, and how replies arrive: **Reading the mailbox (IMAP)** (Mailbox server, user and password) or **A mail gateway that forwards them to TD** (Gateway token).

If the test email does not arrive in 3 minutes, TD says so and offers **Send again** and **Check again**.

![Email: a Gmail address asks only for an app password, with a link to where it is made.](images/email-gmail.png)

![Email: an iCloud address asks for an iCloud app-specific password.](images/email-icloud.png){w=80}

![Email: a company mailbox on Microsoft 365 uses one Sign in with Microsoft.](images/email-microsoft.png)

![Email: a company address with Other mail server shows only the mail server fields.](images/email-server.png)

## 7.5 Step 4: Finish

When Finish opens, TD runs its ten setup checks by itself:

| No. | Check | What it means |
| --- | --- | --- |
| 1 | Installation license activated | The licence key was accepted. |
| 2 | Discovered routes | The routes you confirmed exist in SAP. |
| 3 | Private server storage | TD Server's data folder is private to its user account. |
| 4 | HTTPS certificate matches the server address | The certificate is valid and covers TD Server's address. |
| 5 | Named administrator exists | A real administrator account exists. |
| 6 | Requesters and approvers assigned | Each route has a requester and an independent approver. |
| 7 | Approval channel and MFA are compatible | The production approval rule fits the sign-in method. |
| 8 | Sending and receiving verified | The test email was sent and received. |
| 9 | Backend connection | Every SAP system answered and its import queue could be read. |
| 10 | Selected backend interfaces verified | SAP has the functions TD needs, and every route was proven by a test import. |

- Failed checks are listed first, each with a plain fix and a **Go to …** button to the step that fixes it. **Check again** runs them again.
- When all pass, they fold into one line: "✓ All 10 setup checks passed" (tap **show** to see them).
- Before the test import, check 10 waits: "✓ 9 of 10 setup checks passed. The test import below proves the routes."

**The test import.** TD proposes one released transport waiting in the first import queue, your own transports first. Tap **change** to pick another. The routes are listed in delivery order.

1. Read the authorization sentence, for example "I authorize this test import of DEVK900101 into QAS/200 and PRD/300."
2. Tick it. TD imports the transport along each route in delivery order: first DEV/100 → QAS/200, then QAS/200 → PRD/300. Each route shows Waiting, Importing…, then "✓ Imported · Return code 0". Keep the page open.
3. If a route fails, the routes after it are not run. Each route and transport is tried only once: to try again, pick a different released transport.
4. When every check passed, press **Start using Transport Desk**. The top menu appears.

**Lab example:** the proposed transport is DEVK900101 (owner ALICE). It is imported into QAS/200 and then PRD/300.

![Step 4 Finish: the checks ran by themselves; one tick authorizes the test import along both routes in delivery order.](images/finish-authorize.png)

![Step 4 Finish: all ten checks passed, both routes imported with return code 0; one button starts.](images/finish-ready.png)

![Finish: a failed check comes first, in plain words, with a button to the step that fixes it.](images/finish-failed.png)

## 7.6 Setup later (the Setup menu)

Administrators open setup again from **Setup** in the top menu. The four steps show as done.

- **Looking never pauses anything.** Opening the steps and reading the settings changes nothing.
- **Saving a real setup decision pauses operations** (imports and approvals) until an administrator confirms it. Real decisions are: the SAP connection (system, host, client, port, RFC user, SNC), the routes and their approval settings, the approval rules, people who approve, import or administer (added, removed, role, approval channel, email, SAP user), the mailbox identity, the company sign-in identity and the TD address.
- **These never pause anything:** adding a requester, anyone changing a password, a new SAP password for the RFC user, Microsoft's automatic token refresh, the import schedule, the ticket settings, **Allow release in TD**, the certificate for people's devices, and a person's notification email.
- After a pause, a yellow line at the top says what changed, with **Review and confirm**. Finish shows "What changed: …", runs the checks again (no new test import unless a route or the SAP connection changed), and offers **Confirm changes and resume**. When nothing is paused the button reads **Back to Transports**.

![After a saved change: People shows that operations are paused and why, with Review and confirm. ALICE, who has a password, has Send password reset link; CAROL and ELENA, who have not set one yet, have Send link again.](images/people-switch.png)

![Finish names what changed, runs the checks again and asks for one confirmation: Confirm changes and resume.](images/confirm-change.png)

**Setup > Finish > More settings** (after the first setup) has rarely used tools:

- the production rule "Production approvals need a fresh company sign-in (MFA) and are decided in TD";
- **Ticket system** (section 7.7);
- **Certificates for people's devices**: TD Client's public root CA and, when configured, the distinct company/lab sign-in CA are offered as separate downloads and included in applicable onboarding emails. If the Client is on a different host, upload its verified public root CA. Select an active device user under **Send certificates**, review the recipient and SHA-256 fingerprints, confirm, then send. No password change is triggered. Never send a private key. On iPhone/iPad open one downloaded certificate, immediately install its profile under Settings > General > VPN & Device Management, then turn on full trust under Settings > General > About > Certificate Trust Settings. Repeat for the second CA if required. A lab administrator can also open **Device certificates** from the running TD Simulator on its own computer and transfer the downloaded public files securely;
- **Allow release in TD**: requesters release their own transports in TD, tasks first, then the request (section 8.2). Off by default. It applies to ABAP landscapes only;
- the **Override token (16 or more characters) for Emergency import on the transports screen**. The token is set here; the Emergency import itself is on the transports screen (section 8.7);
- an **Ownership exception** (let a requester request a transport they do not own);
- **Add a released transport to an import queue** (chapter 11 says when it is needed);
- **Emails sent by TD** with **Refresh** and **Check inbox now**.

![Setup > More settings: production rule, ticket system, certificate for people's devices, release in TD, override token, ownership exception, add to an import queue, and the emails TD sent.](images/setup-more.png){w=80}

## 7.7 Ticket system (Jira, ServiceNow)

Requests can name their change ticket. Set this up under **Setup > More settings > Ticket system**. It never pauses operations.

1. Choose the **Ticket system**: None (the default), Jira, ServiceNow or Other.
2. Type the **Link address ({ticket} is the ticket number)**, with **{ticket}** where the ticket number goes, for example https://yourcompany.atlassian.net/browse/{ticket} (Jira) or https://yourcompany.service-now.com/nav_to.do?uri=change_request.do?sysparm_query=number={ticket} (ServiceNow). HTTPS only.
3. Tick **Ticket required on every request** if every request must name a ticket.
4. Press **Save ticket settings**. TD says "Ticket settings saved. Operations continue."

With only these, the ticket is a link: TD shows it on every screen, in every email and in Reports, and makes no calls to the ticket system ("Links only: the ticket shows as a link. TD makes no calls to the ticket system.").

**With an API account** (under **API account** and **API token**: a Jira account email and API token, or a ServiceNow user and password), TD can also:

- **post status notes** to the ticket (tick **Post status to the ticket**): approved, imported into a system, import failed, emergency import, released;
- **read approvals from the ticket** for approvers set to **Ticket** (section 8.5). For Jira, choose the **Jira status meaning approved** and the **Jira status meaning rejected**.

Press **Test connection** to check the account. The passwords are kept encrypted, like the mailbox password, and never shown or logged. If your ticket system uses your company's own certificate authority, add it under **Ticket service certificate (CA file, optional)**.

**When the ticket system is down.** TD checks the ticket system every minute. If it does not answer for longer than **Email administrators when the ticket system is down for (minutes)** (30 by default), every administrator gets one email saying which system, since when, the last error and what waits. Administrators also see a line in TD. When it answers again, they get one "back up" email, and the waiting notes are posted. Status notes and ticket approvals wait meanwhile; nothing is approved by itself, and imports and other approvals go on. A short outage sends nothing. **Retry refused notes** sends notes again that the ticket system refused.

**In the lab:** switch on the ticket simulator (section 6.5) and use its addresses and lab credentials.

# 8. Everyday work

## 8.1 For everyone

- **Text size:** the **A** button at the top right switches between A, A+ and A++. Your choice is remembered on that device.
- **The eye:** every password field has an eye. Tap it to see what you typed; tap again to hide it.
- **Your menu:** tap your initials at the top right for **Change password** (local accounts) and **Sign out**.
- **Change password:** type your current password and the new one (12 or more characters), press **Change password**, then sign in again with the new password.
- Pages update by themselves. Updates never move what you are touching or clear what you typed.
- **Landscapes:** with more than one landscape, small chips under the title (for example **ERP**, **BW**) show only the landscapes you belong to. Tap one to see only that landscape; the chips fit an iPad and a phone.
- **Tickets:** a ticket number is a link. Tap it to open the ticket in Jira or ServiceNow in a new tab.

![Every password field has an eye: tap to see what you typed, tap again to hide it.](images/password-eye.png){w=75}

![Change password on a phone: the current and the new password, each with an eye.](images/change-password.png){w=55}

## 8.2 Requester

You see **only transports you created in SAP** (your SAP user is their owner) that are released and waiting in the next import queue.

1. Open **My released transports**. Each line shows the transport number, its description, when it was released and the next route, for example "next: DEV/100 → QAS/200".
2. Tick the transports you want moved.
3. Type a **Reason**. The approver reads it.
4. If your company uses tickets, type the **Ticket** number, for example PROJ-123 or CHG0012345 (up to 40 letters, digits, - _ or .). It is required when your administrator made it so, or when an approver of the route approves in the ticket; TD then says why it needs it. You can change it until the request is approved.
5. Optional: choose a date and time in **Not before (optional)** if the transport must not be imported earlier. Leave it empty to import at the next automatic import after approval.
6. Press **Request Import (n)** (n = how many you ticked).
7. Follow your requests under **My requests**.

After a transport has been imported into QAS, it appears again when it waits for the next move, for example "next: QAS/200 → PRD/300". The approver sees the "Not before" time in the email ("Imports: at … once approved").

**Withdraw:** while a request waits for approval or for its import, tap **Withdraw**, then **Confirm withdraw**.

**Release in TD.** If an administrator turned on **Allow release in TD** (section 7.6), your transports that are not released yet are listed, folded, under **Not released yet (n)**. Tap **Release** on one: TD first releases your own open tasks of that transport, then the transport itself, in SAP. If a task belongs to someone else, TD stops, names the task and its owner, and releases nothing; that person releases their task first. The result shows next to the button, and the transport then appears in your released list, ready for **Request Import**. Only the transport's owner (your SAP user) may release it. Every release is recorded ("Released in TD by …") and shown in Reports.

**Statuses in SAP words:**

| Status | Meaning |
| --- | --- |
| Waiting for (approver's name) | The approver has not decided yet. |
| Approved · imports 14:30 | Approved; it imports at that time. |
| Importing… | SAP is importing it now. |
| Imported · Return code 0 | Success. |
| Imported · Return code 4 | Imported with warnings. |
| Failed · Return code 8 (or more) | SAP reported errors. Ask SAP Basis to check the import log. TD does not repeat a failed import by itself. |
| Rejected: (reason) | The approver said no. Nothing was imported. |
| Withdrawn | You took the request back. |
| Result uncertain | TD could not confirm the result. Check the import log in SAP. TD will not import it again by itself. |
| Not in the QAS/200 import queue | Approved, but SAP no longer has the transport in the import queue of that system, and SAP's import log shows no import of it. TD will not import it (chapter 11). |
| Emergency · (status) | It was imported with an Emergency import, without the normal approvals (section 8.7). |

![Requester: only transports she created in SAP; tick, one reason, an optional Not before date and time, Request Import (3).](images/requester-ask.png)

![Requester: My requests in SAP words: Imported · Return code 0, Rejected with the reason, Withdrawn.](images/requester-status.png)

TD also emails the requester when the request was received, approved, rejected or withdrawn, and the import result.

## 8.3 Approver by email

Email is the main way to approve. No TD account is needed, and it works from any mail app (iPhone Mail, Gmail, Outlook, Yahoo).

The approval email's subject reads like "Approve DEVK810799 into QAS?" (with "(Production)" for production). It says who asks and why, the transport, the route, the SAP owner, the number of objects, and when it will import. A yellow warning appears when the transport overlaps with another one (section 8.6).

1. Read the email on your phone or computer.
2. To approve: tap **Approve**, or simply reply with the word **APPROVE**.
3. To reject: tap **Reject**, or reply with **REJECT** and your reason, for example "REJECT not tested yet". A reason is required.
4. Send the reply from the same address the email came to.

The email also shows the ticket as a link when the request names one, the landscape when there are several, and "HANA content: package …" when the transport carries SAP HANA content (chapter 10).

The Approve and Reject buttons open a ready-made reply in your mail app; just press Send (add the reason after "Reason:" when rejecting). TD reads the mailbox every 30 seconds. If it cannot read your decision, it emails you a reminder. Afterwards you get a confirmation ("Transport Desk: you approved …") and later the import result.

![The approval email on a phone: what, where, who, why and when; Approve / Reject; or just reply APPROVE or REJECT and a reason.](images/approval-email.png)

## 8.4 Approver in TD (My Approvals)

Approvers set to **In TD** get no approval emails. They sign in and see **My Approvals**: one card per transport with Route, Requested by, Reason, Contents and Imports.

1. Tap **Approve**, or
2. To reject: tap **Reject**, type why (the requester reads it), and tap **Reject** again.

If the production rule requires it, a production card first asks you to **Sign in again with MFA**.

![My Approvals on a phone, for approvers set to In TD: Reject asks for a reason first.](images/my-approvals.png){w=55}

## 8.5 Approver in the ticket

Approvers set to **Ticket** approve in the Jira or ServiceNow ticket that each request names. They need no TD account and get no approval emails, and TD shows them no Approve or Reject buttons. If they reply to an email or press a button in TD anyway, TD answers "You approve in the ticket" and does not use it.

- **ServiceNow:** approve or reject the change's approval record in ServiceNow.
- **Jira:** move the ticket to the status your administrator chose as "approved" (for example Approved) or "rejected".

TD checks the linked tickets every minute. A decision counts only when it was made by the approver's own ticket login: by default their company sign-in email (or, without company sign-in, their TD email), the way Jira and ServiceNow know people who sign in with the company account. Only if the ticket system knows them differently, type their **Ticket login** (ServiceNow user name or Jira account email) under **Edit profile**. ServiceNow decisions match by user name or by email and **after** the request was made in TD. Decisions by other people are ignored and shown plainly. A rejection in the ticket rejects the request in TD, and the requester is told. TD records "approved in ticket … by … at …" in the history and Reports.

When production approvals need a fresh company sign-in with MFA, a ticket cannot prove that sign-in. Setup then does not allow the Ticket channel for routes into production unless an administrator turns that rule off. When the ticket system is down, ticket approvals wait; nothing is approved by itself (section 7.7).

## 8.6 The overlap warning

TD warns the approver (never blocks) when the transport changes objects that are also in:

- an **older** transport still waiting in the same import queue: if that one is imported later, it will overwrite these changes; or
- a **newer** transport already imported into the target: importing this older one would overwrite the newer version.

The warning names the other transport and the objects. Decide with the developer before approving.

## 8.7 Mover

Movers (and administrators) see **Approved transports**: one queue per target system and client, for example "QAS client 200 · quality" and "PRD client 300" with an orange **Production** tag. The count says "3 approved" or "None approved".

- Only approved transports appear, in the order they were approved, with the time and the approver.
- All are selected ("All selected"). Untick only a transport that must wait.
- A transport scheduled for later shows "imports not before …" and cannot be ticked yet.
- Each queue says when its next import run is, for example "Next import run: 19 Dec 00:05" (section 8.8).
- With several landscapes, each queue names its landscape, for example "BW · BWQ", and has its own **Import All**.

![Two landscapes: chips All · ERP · BW, and one queue per landscape and system.](images/landscape-queues.png){w=80}

1. Open the queue.
2. Press **Import All** (it reads **Import Selected (n)** when some are unticked).
3. Watch each transport: Waiting → Importing… (with a bar) → "Imported · Return code 0" or "Failed · (plain reason)".
4. A line under the queue sums up, for example "Imported 2 transports into QAS/200."

The selected transports go to SAP together in one import call, in the order they were approved; SAP's transport system (STMS/tp) decides the final import order (chapter 12). Only movers and administrators may import: TD checks this before anything is looked up or sent. The importing progress cannot be captured in a still picture; the pictures show the queue before and after.

![Mover: one queue per system; only approved transports, in approval order, all selected; Import All.](images/mover.png)

![Mover after Import All: each transport shows its result in SAP words.](images/mover-imported.png)

**When something needs attention.** Movers and administrators see it on this page:

- A red line under the title when the last import run did not import everything: "The last import run (…) did not import everything: …". The administrators and movers also get an email.
- A transport shown in red, "Not in the QAS/200 import queue", that cannot be ticked: SAP no longer has it in the queue (chapter 11).

**Processed transports.** Below the queues, **Processed transports (n)** lists what was imported, grouped by landscape, system and month, each with a heading such as "ERP · QAS · December 2026 (12)". Tap a heading to open or close it. The newest month of each system is open; older months start closed. TD remembers what you opened or closed while the page updates. Tap a transport to see its import steps and return codes.

![Processed transports grouped by landscape, system and month, newest first.](images/processed.png){w=80}

**Emergency import.** Administrators, and movers when an override token is set (section 7.6), see a small **Emergency import** action next to a request that waits for approval. Use it only when a transport must go in now without the normal approvals:

1. Under **Waiting for approval**, tap the small **⋯** menu on the request, then **Emergency import**. A panel opens with a plain warning naming the transport, the target and, if so, Production.
2. Type the **Override token** (tap the eye to check it) and a **Reason (everyone is told)**.
3. Press **Import now without approval**. TD imports it at once, the same way as Import All, and shows the result next to it.

Every emergency import is emailed to all administrators and the requester, and it is marked "Emergency" in statuses, history and Reports, with who, when and why. Requesters and approvers never see this action.

![Emergency import on a phone: a plain warning, the override token with its eye, a reason everyone is told, and one red button.](images/emergency.png){w=55}
## 8.8 Automatic import

Movers do not have to press anything: TD imports approved transports automatically, at the runs of the import schedule. The line under the title says when it runs next ("Next automatic import at 19 Dec 00:05"), and each queue shows its own "Next import run". A run works like Import All: all approved, due transports for one target go to SAP together. Import All is for when you want it now.

**The import schedule.** Movers and administrators open **Schedule** in the top menu (**Import schedule**):

- **Default server cycle**: the automatic import runs every 10 seconds, as in 0.5.6;
- **Every N minutes**;
- **Specific times** (press **+ Add time** for each time), with **Run on** chosen **Days of the week** or a **Specific date**.

Untick **Automatic imports** and save to suspend every scheduled import; Import All and imports already sent to SAP go on. Press **Save schedule**. TD says "Schedule saved." The schedule never pauses operations. With several landscapes there is one default schedule, **Default (all landscapes)**, and each landscape can have its own, or **Use the default schedule**. A transport imports at the first run of its own landscape after it is approved and after its "Not before" time.

![Import schedule: the landscape choice, specific times on chosen days, Save schedule.](images/schedule.png){w=75}

**Missed runs are made up.** A scheduled run is never skipped. If TD Server was stopped or the computer was asleep at a scheduled time, TD imports the approved transports that are overdue as soon as it is back, within about 5 minutes. Such an import is recorded as "Scheduled (missed run made up)".

Administrators land on the same page after sign-in, with the top menu **Transports · People · Reports · Setup**.

![Administrator: the top menu Transports · People · Reports · Setup, and the approved transports.](images/admin-transports.png)

## 8.9 Reports

Administrators open **Reports**: every request and its result, one line per request, 8 lines per page with **Previous** and **Next**. Released transports never requested are listed as "Not requested".

1. Optionally type a **Search** (transport, person, system or ticket), choose a **Status**, or pick **Requested from** (a date).
2. Press **Show**.
3. Press **Download Excel** or **Download CSV**. The file (TD-Transport-Register) includes every matching row, with all details (landscape, ticket, approvers, times, channel, reasons, results, emergency imports and releases in TD).

![Reports: search and status, Excel and CSV one tap each; one line per request.](images/reports.png)

# 9. When operations pause

## 9.1 What causes a pause

TD stops imports and approvals ("operations are paused") only when:

- a real setup decision was saved and not yet confirmed (section 7.6), for example a landscape was added or removed;
- TD was restarted and is checking SAP and email again (section 9.3);
- the HTTPS certificate has expired or no longer covers the server address;
- the licence is not active.

Password changes, adding requesters and Microsoft's token refresh never pause anything.

## 9.2 What you see and how to resume

1. Every enabled administrator gets **one email per pause** ("Transport Desk is locked") with the reason and what to do: open Setup and press Confirm changes and resume.
2. In Transport Desk, a yellow line at the top says why. Other people see "Transport Desk is paused until an administrator confirms the setup."
3. An administrator taps **Review and confirm** (or opens **Setup > Finish**), reads "What changed", and presses **Confirm changes and resume**. Nothing is imported while TD is paused.

## 9.3 After a restart

After TD Server starts, the yellow line says "TD is checking SAP and email after a restart. Imports and approvals wait until it finishes." TD checks every SAP system, sends a test email to its mailbox and waits up to 3 minutes for it, and runs the setup checks.

- If something fails, TD tries again by itself: every 5 minutes, and every 15 minutes after the first hour. The yellow line says when it tries next.
- If TD is still paused after 30 minutes, the administrators get an email ("Transport Desk is still locked after a restart").

## 9.4 Automatic certificate renewal

- TD's own certificates are valid for one year. At every start and once a day, TD renews a certificate that has fewer than 30 days left, signed by the **same** local certificate authority (root.crt). iPads and other devices keep working; nothing has to be installed again. A renewal never pauses operations.
- A certificate your company supplied is never replaced. Administrators get an email 30 days before it expires ("Transport Desk: the company HTTPS certificate expires soon").

# 10. SAP BW, SAP HANA content and SAP BTP

Every landscape type works the same way in TD: the same screens, approvals, schedule, emergency import, tickets and reports. A few things are particular to each type.

**SAP BW.** BW transports run an after-import step (method RS_AFTER_IMPORT) in the target system, which needs the source system mapping there. When an import ends with return code 8 or more because of that step, TD says so plainly, for example "BW after-import step failed in BWQ — ask SAP Basis to check the source system mapping and the import log.", and shows the lines of SAP's import log that matter. Return code 4 is "Imported with warnings".

**SAP HANA content in ABAP transports.** On SAP systems that keep SAP HANA objects in normal ABAP transports (HTA, HTA for HDI), the HANA content moves with the transport through the normal import. TD shows it: "HANA content: package …" on the request, in the approval email and in My Approvals. If the HANA deployment fails during the import, TD says "HANA deployment step failed in QAS — ask SAP Basis to check the HANA deployment log." with the import-log lines. Native SAP HANA transports through CTS+ are not part of TD 0.5.7.

**SAP BTP (Cloud Transport Management).** Each node of the transport route plays the part of a system with its import queue. TD reads the queues, asks for approval and imports through Cloud Transport Management, and follows each import until it is finished. Requests reach the first node by upload or forwarding in SAP BTP, not from TD. Messages come in plain words, for example "SAP BTP refused the service key (client ID or secret). Create a new service key for Cloud Transport Management and paste it again." A failed import says "Import failed in <node> — Cloud Transport Management says: …". **Allow release in TD** does not apply to SAP BTP.

# 11. When an approved transport leaves the import queue

Normally a transport stays in SAP's import queue until TD imports it. If it disappears from the queue in another way, TD notices it within about a minute, also when nobody has Transport Desk open, and never stays silent:

- **Found in SAP's import log:** the transport was imported after all (TD did not get the result back). TD records SAP's result and return code, marked "Found imported in SAP import log". Nothing more is needed.
- **Not in the import log:** TD shows "Not in the <system> import queue" in red, leaves the transport out of every import, and emails the administrators and movers once ("Transport Desk: … is no longer in the … import queue").

**How to fix a transport that is "Not in the … import queue":**

1. Ask SAP Basis to check the transport in STMS of that system, or check the lab's log files (section 6.7).
2. If it must be imported, an administrator puts it back in the queue: **Setup > More settings > Add a released transport to an import queue**, with the transport number, the route (for example QAS/200 → PRD/300) and a reason. TD records who did it and why.
3. Within about a minute, TD sees it back in the queue and shows it as approved again. It imports at the next run, or press **Import All**.

> **Note:** Do not add a transport back that was already imported into that system: TD refuses an import when SAP's import log already shows one ("The transport already has import history in …").

# 12. Batched imports

When several approved transports for the same target system are due, TD sends them to SAP **together, in one call** of the SAP function CTS_API_IMPORT_CHANGE_REQUEST. This happens both in the automatic import and when a mover presses Import All.

- TD sends them **in approval order, exactly as approved**. TD does not re-sort them; SAP's transport program (tp) decides the import sequence.
- Before the call, TD reads the target's import queue again and checks that every transport is in it and has no earlier import history there. A queue entry without a client (SAP systems without extended transport control) counts as in the queue of the target.
- Before any import, TD checks who is asking: Import All is only for movers and administrators, and only for targets they may import into. Requests themselves are made only by requesters, for their own transports.
- After the call, TD reads SAP's import log (table TPALOG) for **each** transport and records its return code.
- If the result of a transport cannot be confirmed, TD marks it "Result uncertain" and **never sends it again by itself**.

> **SAP Basis must confirm** on the real SAP system that one CTS_API_IMPORT_CHANGE_REQUEST call with several transports keeps them as **one tp import run**, and in which order tp then imports them (TD sends them in approval order).

**SAP import queue quirk (for Basis).** In standard STMS the import queue keeps its own order, and tp may treat transports imported on their own differently from an "Import All" (depending on the import options, a transport imported alone can stay in the queue and be imported again by a later STMS Import All). The queue reading function TMW_GET_LOCAL_TP_BUFFER also needs SAP note 996613 so that stop marks in the queue are reported correctly. During commissioning, compare TD's queues with STMS (chapter 16).

# 13. SAP error messages and what to do

TD names the system and address in every SAP message. It never shows passwords.

| Message (start) | What it means | What to do |
| --- | --- | --- |
| Cannot reach SAP system DEV at 127.0.0.1:3300 (nothing is answering) | Nothing answers at that address. | Check that the SAP system (in the lab: TD Simulator) is running, and the host and port. |
| Cannot reach … (no network route to that address) | The network blocks the way. | Check the network connection, VPN or firewall. |
| Cannot find the SAP host … | The host name is unknown. | Check the host name. |
| Logon failed for user TDLAB on DEV/100: wrong password or user locked | Wrong password, or the user is locked. | Company: ask SAP Basis to check the user. Lab: enter the TDLAB password set at the first logon, or press Reset TDLAB password in TD Simulator (section 6.3). |
| Wrong system or client: TD expected DEV/100 at … | Another system or client answered. | Check the system number, port and client. |
| Function module … not found or not authorized on … | SAP lacks the function, or the RFC user may not use it. | Ask SAP Basis to check the RFC authorizations (chapter 15). |
| SAP system … timed out (it did not answer in time) | No answer in time. | Try again; if it keeps happening, check the SAP system and network. |
| The connection to SAP system … was interrupted | The connection broke. | Try again. |
| The transport already has import history in … | It was imported there before. | Check the import log in SAP first. |
| The import result in … could not be confirmed | TD cannot prove the result. | Check the import log in SAP; TD will not import it again by itself. |
| Not in the … import queue | SAP no longer has the transport in that queue, and its import log shows no import. | Chapter 11. |
| BW after-import step failed in … | The BW after-import step (RS_AFTER_IMPORT) failed. | Ask SAP Basis to check the source system mapping and the import log. |
| HANA deployment step failed in … | The SAP HANA deployment in the import failed. | Ask SAP Basis to check the HANA deployment log. |
| SAP BTP refused the service key … | The service key's client ID or secret is wrong. | Create a new service key for Cloud Transport Management and paste it again. |
| The service key may not do this in Cloud Transport Management … | The key's plan does not allow imports (for example an export-only key). | Use a key of plan standard or with the transport_operator role. |
| TD cannot reach SAP Cloud Transport Management at … | No answer from SAP BTP. | Check the network and the service key's address. |

These messages appear wherever SAP is tested: Connect to SAP, the setup checks (naming the failed system), the test import and the everyday screens.

# 14. The SAP RFC technical account

TD logs on to each SAP system with one technical RFC user.

- **Recommended: user type System (B).** Its password never expires and never becomes "initial" (must-change), and only a user administrator can change it.
- **Communication (C) is acceptable,** but its password follows the password rules. When it expires, logon fails ("Logon failed … wrong password or user locked"). Exempt it from expiry, or renew it in time and update TD (Setup > Connect to SAP > Change > Save and test). Changing this password does not pause operations.
- **Use one service account for all systems** (DEV, QAS, PRD), with the same name, as SAP's own transport system does with TMSADM.
- The password is stored encrypted on the TD Server computer (Mac Keychain key, Windows-protected key file, or the vault-key file on Ubuntu). It is never sent to a browser or written to a log.

# 15. Authorization matrix

For every ABAP landscape, the RFC user needs the authorizations below. SAP BTP landscapes use a service key instead (section 7.2). This list comes from TD's code (rfc-runtime.py, rfc_catalog.py, rfc_import.py and the SAP library it uses). Items marked "Confirm by trace" must be confirmed by SAP Basis with an authorization trace (transaction STAUTHTRACE) while TD runs its setup checks, a test import and an Import All. The TD Simulator checks the password but no authorizations, so the lab proves none of this.

Columns: D = Discovery (setup and checks), O = Operational (everyday). "All" = DEV, QAS and PRD. For every S_RFC row the fields are RFC_TYPE = FUNC, RFC_NAME = the function shown, and ACTVT = 16 (Execute); the "FUGR alternative" allows the whole function group instead (RFC_TYPE = FUGR).

<div class="landscape">

| Authorization object | Field | Value(s) | Activity | Function module or table | What TD uses it for | Needed on | D / O | Required | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S_RFC | RFC_NAME | TMW_CFG_READ_CONFIGURATION | 16 Execute | TMW_CFG_READ_CONFIGURATION | Lists the systems of the transport domain | All | D, O | Required | ST-PI add-on. Function group: look up in SE37. |
| S_RFC | RFC_NAME | RFC_READ_TABLE | 16 Execute | RFC_READ_TABLE | Reads the tables in the S_TABU_NAM rows | All | D, O | Required | FUGR alternative: SDTX. |
| S_RFC | RFC_NAME | RFC_GET_FUNCTION_INTERFACE, RFC_GET_STRUCTURE_DEFINITION | 16 Execute | Metadata functions of the RFC library | Checks that the import, release and queue functions exist with the right parameters | All | D, O | Required | FUGR alternative: RFC1. Confirm by trace (the library may call related metadata functions). |
| S_RFC | RFC_NAME | TMW_GET_LOCAL_TP_BUFFER | 16 Execute | TMW_GET_LOCAL_TP_BUFFER | Reads each import queue | All | D, O | Required | Needs SAP note 996613 (stop marks). |
| S_RFC | RFC_NAME | CTS_API_IMPORT_CHANGE_REQUEST | 16 Execute | CTS_API_IMPORT_CHANGE_REQUEST | Imports transports (test import, Import All, automatic import) | QAS, PRD (each import target) | O | Required | FUGR alternative: its function group (SE37). |
| S_RFC | RFC_NAME | /SDF/TMW_MAINTAIN_TR_QUEUE | 16 Execute | /SDF/TMW_MAINTAIN_TR_QUEUE | Adds a released transport to an import queue (Setup > More settings) and forced-return tests | Targets used that way | O | Optional | Its existence is checked on all systems (setup check 10). |
| S_RFC | RFC_NAME | BAPI_CTREQUEST_RELEASE | 16 Execute | BAPI_CTREQUEST_RELEASE | Releases transports when **Allow release in TD** is on | DEV (each landscape's development system) | O | Optional | Needed only with Allow release in TD. Otherwise only its existence is checked. |
| S_RFC | RFC_NAME | RFC_PING | 16 Execute | RFC_PING | Connection test at every logon | All | D, O | Required | Function group SRFC is normally exempt from S_RFC. Confirm by trace. |
| S_TABU_NAM | ACTVT, TABLE | TCEVERS, TCERELE, TCEDELI, TCETARG | 03 Display | RFC_READ_TABLE | Finds the routes (transport layers, delivery routes, target groups) | DEV (logon system) | D | Required | Read only. |
| S_TABU_NAM | ACTVT, TABLE | E070, E07T | 03 Display | RFC_READ_TABLE | Transport headers, owners, status and descriptions | All | D, O | Required | Requester's own transports come from E070 owner. |
| S_TABU_NAM | ACTVT, TABLE | E071 | 03 Display | RFC_READ_TABLE | Object list: object count and overlap warning | DEV (logon system) | O | Required | Read only. |
| S_TABU_NAM | ACTVT, TABLE | TPALOG | 03 Display | RFC_READ_TABLE | Import log: proof and return code of each import | All | D, O | Required | Read before and after each import. |
| S_TABU_DIS | ACTVT, DICBERCLS | Authorization groups of the tables above | 03 Display | RFC_READ_TABLE | Alternative to S_TABU_NAM | As above | D, O | Alternative | Groups from table TDDAT. Broader than S_TABU_NAM. Confirm by trace. |
| S_CTS_ADMI | CTS_ADMFCT | IMPS (import single requests); IMPA is broader (import all) | none | CTS_API_IMPORT_CHANGE_REQUEST | Import of the chosen transports | QAS, PRD | O | Required | Which value SAP checks: confirm by trace. |
| S_CTS_ADMI | CTS_ADMFCT | TADD (add to import queue) | none | /SDF/TMW_MAINTAIN_TR_QUEUE | Adding a transport to a queue | Targets used that way | O | Optional | Only with the optional queue function. |
| S_CTS_SADM | CTS_ADMFCT, DOMAIN, DESTSYS | Same functions as S_CTS_ADMI, for the transport domain and the target system | none | CTS_API_IMPORT_CHANGE_REQUEST | System-specific import permission | QAS, PRD | O | Where applicable | Only on SAP releases that check S_CTS_SADM. Confirm by trace. |
| S_TRANSPRT | ACTVT, TTYPE | ACTVT 43 | 43 Release | BAPI_CTREQUEST_RELEASE | Releasing transports (tasks first, then the request) | DEV (each landscape's development system) | O | Optional | Needed only with Allow release in TD. TD lets only the transport's owner release it. Confirm by trace. |

</div>

# 16. SAP checklist

Give this list to SAP Basis.

1. Create one RFC user with the same name in every system, user type System (B) (chapter 14).
2. Give it the authorizations of chapter 15, as narrow as possible (S_RFC with FUNC names, S_TABU_NAM with table names).
3. Make sure the ST-PI add-on is installed (TMW_CFG_READ_CONFIGURATION, TMW_GET_LOCAL_TP_BUFFER, /SDF/TMW_MAINTAIN_TR_QUEUE).
4. Confirm SAP note **996613** (TMW_GET_LOCAL_TP_BUFFER stop-mark fix) is in place in every system.
5. Give TD the connection values: system ID, client, system number, host (and port or SNC if used) of the first system.
6. Run an authorization trace (STAUTHTRACE) during TD's setup checks, the test import and an Import All, and adjust the roles.
7. Confirm that several transports in one CTS_API_IMPORT_CHANGE_REQUEST call run as one tp import, and which order tp uses (TD sends approval order; chapter 12).
8. **Compare TD's queue with STMS during commissioning:** the transports TD shows must match the STMS import queue of each system.
9. Use a dedicated test transport for the test import in an authorized test landscape before production use, and check its import log in STMS.
10. Only if **Allow release in TD** will be turned on: give the RFC user BAPI_CTREQUEST_RELEASE and S_TRANSPRT ACTVT 43 in the development system.
11. For each additional landscape (for example BW): the same RFC user and authorizations in its systems; for BW, check the source system mappings in each target system.
12. For an SAP BTP landscape: a service key of the Cloud Transport Management instance (plan standard, or the transport_operator role), and the BTP users of the people who import.

# 17. Troubleshooting and recovery

## 17.1 A service does not start

Read the message next to the buttons (section 4.4). Common causes:

| Message | What to do |
| --- | --- |
| Port … is already in use by … | Close that program, or press Stop/Start if it is an older TD copy. |
| TD Server is not running or not answering at … | Start TD Server first, then TD Client. |
| TD Server expects the browser address … | Tick or untick "Use from other devices" in both windows the same way, or make the Browser HTTPS address the same in both and press Confirm configuration. |
| The certificate does not cover … | Press Confirm configuration under More settings. |
| This computer no longer has the address … | The network changed: choose the listening address again and press Confirm configuration. |
| macOS may be blocking local network access | System Settings > Privacy & Security > Local Network > turn on TD Client. |
| Part of the installation is missing | Reinstall that part. |

## 17.2 Other problems

| Problem | What to do |
| --- | --- |
| TD Simulator Not responding | Press Stop, then Start. Details in simulator.log in ~/.td-rfc-lab (section 6.2). |
| Operations paused | Read the yellow line; an administrator confirms under Setup > Finish (chapter 9). |
| Logon failed … wrong password | Company: SAP Basis checks the RFC user. Lab: section 6.3. |
| A restore failed | Nothing was changed; read the message in the Full Restore panel (section 19.5). |
| Wrong owner authority on a new computer | Do not press Initialize; restore the Owner backup (section 19.6). |
| Test email does not arrive | Check the mailbox address and the app password (not the normal password); press Send again. For Gmail, iCloud, Outlook.com and Yahoo an app password is required. |
| A person cannot sign in | On the People page: Send link again (no password yet) or Send password reset link (forgotten password). Administrator who cannot sign in: reset the password in TD Server (section 4.8). |
| A requester sees no transports | Their account needs the SAP user that owns the transports; the transports must be released and waiting in the next import queue. |
| An approver gets no emails | Check that their approval switch is Email (not In TD or Ticket), and that no other enabled person uses the same email address. |
| A transport shows "Not in the … import queue" | Chapter 11. |
| A red line says the last import run did not import everything | Read the reason in the line and the email; fix it, then press Import All or wait for the next run. |
| A requester sees no transports in a landscape | Under Edit profile > Roles per landscape, check that they are a Requester there, with the right SAP user in that landscape. |
| The ticket system is down | Ticket approvals and status notes wait; everything else goes on (section 7.7). |

## 17.3 Saved passwords (credential store)

- **Mac:** TD Server keeps its encryption key in the login Keychain. If saving the SAP settings says the Keychain did not answer within 25 seconds, open **Keychain Access**, unlock the **login** keychain, and save again. Nothing was saved by the failed attempt.
- **Windows:** the key file is protected by Windows for the current user. After an upgrade, start TD Server under the same Windows account.
- **Ubuntu:** the key is the file vault-key in TD Server's data folder, readable only by its owner. Back it up and restore it together with the data folder.

## 17.4 Uninstalling

Stop each service in its window first (**Stop**).

- **Mac:** quit the app and drag it from **Applications** to the Trash.
- **Windows:** open **Settings > Apps**, choose **TD-Server** (or TD-Client, TD-Simulator) and **Uninstall**.
- **Ubuntu:** find the package name with `dpkg -l | grep -i td-` and remove it with `sudo apt remove <package>`.

Uninstalling keeps the runtime folders (section 2.4). Delete them only if you want to remove all settings and history for good.

# 18. What SAP Basis must still confirm

These points cannot be proven with the TD Simulator. They must be confirmed on the real SAP systems:

1. **Authorizations, by trace:** run STAUTHTRACE during setup checks, a test import and an Import All, and confirm the matrix in chapter 15 (especially the S_RFC metadata functions, S_CTS_ADMI IMPS or IMPA, and S_CTS_SADM).
2. **Batch import as one tp batch:** several transports in one CTS_API_IMPORT_CHANGE_REQUEST call (sent in approval order) run as one tp import, and the order tp uses.
3. **SAP note 996613** is in place in every system.
4. **Queue comparison:** TD's import queues match STMS during commissioning, for every landscape.
5. **Release in TD** (if used): BAPI_CTREQUEST_RELEASE releases the tasks and the request as expected, with S_TRANSPRT ACTVT 43, confirmed by trace.
6. **SAP BTP:** the service key's plan allows imports, and each importing person's BTP user appears in Cloud Transport Management's log.

# 19. Backup, restore and moving to another computer

A TD backup is one password-encrypted file (**.tdbak**). It works on every computer: a backup made on a Mac restores on Ubuntu or Windows, and the reverse.

## 19.1 What a complete backup holds

| Kept in the backup | Not in the backup (stays with each computer) |
| --- | --- |
| Licence and activation | TD Server's and TD Client's network addresses and listening address |
| People, their roles, local passwords (as hashes), company sign-in mapping | This computer's certificates (root.crt and the server certificate) |
| Company sign-in (SSO) settings and secret | This computer's key for saved passwords (vault-key or Keychain); the saved passwords themselves are in the backup and are locked again with the new computer's key |
| SAP landscapes, connections and routes, with their passwords | TD program logs (server.log, client.log, desktop-launch.log). Transport logs and return codes are kept in the transport records, which are in the backup |
| Transport requests and their full history, approvals, approval emails and batches | Sign-in sessions (people sign in again) |
| Email settings, schedules, tickets, queue changes and audit records | TD Owner's signing authority (it has its own backup, section 19.6) |
| TD Simulator data (DEV, QAS, PRD, BW, queues, transport files, lab sign-in), only when TD Simulator is running | A real SAP system's files: TD never copies them |

**Export Configuration** holds the settings and people without the transport history. **Export Complete Environment** holds everything in the left column.

## 19.2 Make a complete backup (TD Client)

1. In a lab, start **TD Simulator** first if its data should be in the backup.
2. Sign in to Transport Desk as an administrator and open **Backup & Restore** (beside Reports). The page says whether TD Simulator is running and its data will be included.
3. Type a backup password (12–256 characters) twice.
4. Press **Export Complete Environment**. If TD Simulator is not running, TD asks first whether to make the backup without simulator data.
5. TD Server keeps the file **TD-complete-<date>-<time>.tdbak** in its **backups** folder on the TD Server computer, and the page shows where (section 19.8). **Download a copy to this device** is optional (for example on an iPad). Keep a copy of the file and its password in two different safe places, off this computer.

## 19.3 Full Restore in the TD Server window (disaster recovery)

Full Restore is always in the TD Server window, whatever state TD is in: new, half configured, activated, fully configured, with damaged administrator records, or when no administrator can sign in. It needs **only the backup file and its password**: no administrator password, no administrator setup key, no new licence and no new installation. TD Client does not need to run. Only a person signed in to this computer's account (the account that owns the TD data) can use it.

1. Open the **TD Server** window and press **Full Restore**.
2. Choose the backup under **Backup saved by TD Server** (newest first), or a file elsewhere under **Or choose another backup file**, and type its password. A backup copied from another computer can be put in TD Server's **backups** folder too (section 19.8).
3. Press **Check backup**. A wrong password or a damaged file is reported here, and nothing is changed.
4. Read **Check before restoring**: the organization, licence, date, number of people, administrators, landscapes and transport requests in the backup, beside what is on this computer now, and what is kept from this computer. A different licence is pointed out.
5. Stop **TD Simulator** if the backup includes simulator data.
6. Tick the box and press **Restore now**. TD Server is stopped for the restore. The window shows each step and then **Restore completed** with what came back.
7. In a lab: start **TD Simulator**, set **Company sign-in** on or off, then press **Start** in TD Server, then **Start** in TD Client.
8. Sign in with the **same user IDs and passwords as before**. The licence is active; no new activation is needed.
9. Automatic imports are paused after every restore. Check **Schedule** and switch them on again.

![TD Server, Full Restore: the backup checked, what will change, and Restore now.](images/full-restore.png)

What TD does to keep you safe: it checks the file format, the password (the file is authenticated, so any change is detected), every record and the licence signature before anything is replaced; it keeps the current data as a checkpoint; it replaces everything in one step, and if anything fails or the computer stops halfway, the previous data comes back by itself at the next start.

## 19.4 Restore onto an existing, configured TD

Use the same **Full Restore** (section 19.3), or, while you can sign in, **Backup & Restore > Restore Backup** in TD Client (same licence only; it is applied when TD Server is stopped). The restored data replaces all TD data on this computer. This computer keeps its own network addresses and certificates, so the browser address, iPads and phones keep working. TD Server shows the company sign-in return address to register (**<browser address>/auth/callback**); in the lab the simulator's sign-in service is updated by itself.

## 19.5 Undo last restore, and when a restore fails

- **Undo last restore** (TD Server window, and in the Full Restore panel): puts back the data from before the last restore. What the restore brought in is removed. It can be used once, until the next restore.
- **Wrong password, damaged file, a backup from an unknown TD version, or a licence not signed by the TD Owner authority:** the restore stops at **Check backup** with a plain message. Nothing was changed.
- **TD Simulator still running:** stop it and press **Restore now** again.
- **Power cut or crash during a restore:** the next start of TD Server (or the next Full Restore) puts the previous data back by itself.

## 19.6 TD Owner: back up and restore the signing authority

The signing authority is the TD Owner's private key. Every licence and administrator setup key is signed with it, and TD Server accepts only licences from the official authority (key ID **a97f6f318c47da498d25bc54**). It must be kept, never replaced. It is never in a TD backup and never in an installer.

To make an Owner backup (on the computer that has the authority):

1. Open **TD Owner**. Check the key ID and the number of issued licences under **Signing authority on this computer**.
2. Under **Back up Owner authority**, type a new Owner backup password (12 or more characters) twice and press **Save Owner backup**.
3. The file **TD-Owner-authority-<key ID>-<date>.tdowner** is saved in TD Owner's **backups** folder, **~/.transportdesk-owner/backups** (the window shows where). It holds the private key (still locked with your owner passphrase), the public key and every issued licence and administrator setup key, all locked again with the backup password.
4. Copy the file to a safe place off this computer. Keep the backup password and the owner passphrase separately.

To restore it on a new computer (Mac, Windows or Ubuntu):

1. Install and open **TD Owner**. It shows "No owner authority yet" and **Restore Owner authority** first. Do **not** press Initialize authority.
2. Choose the Owner backup under **Owner backup saved by TD Owner** (an Owner backup copied into ~/.transportdesk-owner/backups is listed there), or another .tdowner file, type the Owner backup password and press **Restore Owner authority**.
3. Check that the key ID is the same as before and the number of issued licences is right. The owner passphrase is the same as before.
4. Issue licences as before (section 3.1). They are valid on every TD Server, whichever system they were made on; the existing licences stay valid.

![TD Owner on a new computer: Restore Owner authority comes first; a new authority only after a plain warning.](images/owner-restore.png){w=80}

![TD Owner after the restore: the key ID, official authority, and the number of issued licences.](images/owner-authority.png){w=80}

## 19.7 Moving TD from a Mac to Linux (or between any systems)

1. On the Mac: start TD Simulator (lab only), then make a complete backup (section 19.2).
2. On the Mac: make an Owner backup if the TD Owner is on this Mac (section 19.6).
3. On the Mac: press **Stop** in TD Client, TD Server and TD Simulator, so the old installation does not import anything any more.
4. Copy the .tdbak (and .tdowner) file to the new computer, into TD Server's backups folder (and TD Owner's backups folder), so Full Restore and Restore Owner authority list them.
5. On the new computer: install TD Server, TD Client and TD Simulator (Ubuntu: section 2.3, Install Transport Desk).
6. Open **TD Server**, press **Full Restore**, and follow section 19.3. Nothing has to be configured or activated first.
7. Before pressing Start: tick **Use from other devices** in both windows, or set the Tailscale address (section 5.5). Set the address before the first Start: changing it later pauses operations until an administrator confirms the change. The lab sign-in service follows the address by itself. Then start TD Simulator (lab), TD Server, then TD Client.
8. Install the new TD Client root.crt on the iPad and other devices (section 5.2) and open the new browser address.
9. Sign in with the same user ID and password as on the Mac. Check Schedule and switch automatic imports on again.
10. If the TD Owner moves too: restore the Owner backup on the new computer (section 19.6).

## 19.8 Where TD keeps its files

| What | Mac | Windows | Ubuntu |
| --- | --- | --- | --- |
| TD Server data | /Users/<you>/Library/Application Support/TransportDesk-CS/data | C:\Users\<you>\.transportdesk-cs\data | /home/<you>/.transportdesk-cs/data |
| TD Server settings and certificates | /Users/<you>/Library/Application Support/TransportDesk-CS (runtime.json, tls) | C:\Users\<you>\.transportdesk-cs | /home/<you>/.transportdesk-cs |
| TD Server backups | /Users/<you>/Library/Application Support/TransportDesk-CS/backups | C:\Users\<you>\.transportdesk-cs\backups | /home/<you>/.transportdesk-cs/backups |
| Checkpoint of the last restore | the data folder's neighbour data.rollback-… (listed in td-restore.checkpoint.json) | same | same |
| TD Client settings and root.crt | /Users/<you>/.transportdesk-client | C:\Users\<you>\.transportdesk-client | /home/<you>/.transportdesk-client |
| TD Simulator | /Users/<you>/.td-rfc-lab | C:\Users\<you>\.td-rfc-lab | /home/<you>/.td-rfc-lab |
| Simulator transport directory | /Users/<you>/.td-rfc-lab/trans | C:\Users\<you>\.td-rfc-lab\trans | /home/<you>/.td-rfc-lab/trans (section 6.7) |
| TD Owner authority | /Users/<you>/.transportdesk-owner | C:\Users\<you>\.transportdesk-owner | /home/<you>/.transportdesk-owner |
| TD Owner backups | /Users/<you>/.transportdesk-owner/backups | C:\Users\<you>\.transportdesk-owner\backups | /home/<you>/.transportdesk-owner/backups |
| Installed program (Ubuntu) | | | /usr/lib/TD-Server, /usr/lib/TD-Client, /usr/lib/TD-Simulator, /usr/lib/TD-Owner |

The backup file format is the same on every system and accepts archives up to about 86 MB. Large environments should also keep their usual system backups.
