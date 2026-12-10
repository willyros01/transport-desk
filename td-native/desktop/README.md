# Transport Desk 0.5.6 desktop guide

## 1. Choose the components

| Install | Where | Purpose |
| --- | --- | --- |
| TD-Server | Always-on company computer | Stores configuration and requests, checks permissions, processes approval mail and moves transports. |
| TD-Client | Computer hosting the user interface | Connects to TD-Server and serves the HTTPS interface to authorized browsers. |
| TD-Simulator | Laboratory only | Runs independent DEV, QAS and PRD listeners and generates sample transports. |
| TD-Owner | Private issuer computer only | Issues the license and administrator setup keys. Keep this installer separate from customer packages. |

On Mac, use the universal disk image for each component. On Windows, use its installer and component-specific shortcut. On Ubuntu 24.04, run `dpkg --print-architecture` to choose amd64 or arm64. Extract the matching artifact. In the directory containing the desired component’s Debian package, run `sudo apt install ./*.deb`. On an upgrade, stop the service first and install the new package under the same account. Preserve the runtime directory and its credential key together.

## 2. Issue and use the two keys

1. On the issuer computer, open TD-Owner. Use the existing authority paired with the server build. For a new product authority, initialize it once and supply its **public** verification key to the release builder.
2. Enter the organization, validity in days and owner passphrase. Use **Generate both keys**. Zero days means no expiry.
3. Give the license key to the installer and the administrator setup key to the designated first administrator. The private signing key stays with the issuer.

## 3. Start the server and client

1. Open TD-Server. Choose the listening address. For a single-computer lab, the default server address is `https://127.0.0.1:8766` and the default browser address is `https://127.0.0.1:8765`.
2. Choose **Confirm configuration**, **Start background service**, then **Check status**. Look for **Running at** followed by the address, port and process.
3. Open TD-Client. Confirm the server address and public CA certificate. A client on a second computer needs the server’s reachable company-network address and a copy of its public CA certificate. The browser address must reach the client host. Configure certificate trust on the device that will open the interface.
4. Start the client service and choose **Open Transport Desk**. Use **A+** in the desktop control panel to enlarge text.
5. Activate with the license key. Create the first administrator with the separate setup key and matching password confirmation. After success, the administrator is signed in.
6. To use Transport Desk from an iPad or phone on the same network, tick **Use from other devices on my network (iPad, phone)** in TD Server and in TD Client, then **Confirm configuration** in each window. TD Client shows the address to open and where its `root.crt` is; install that certificate on each device and trust it. If a window says macOS may be blocking local network access, open **System Settings > Privacy & Security > Local Network** and turn on that app.
7. Each window shows what is really running: the address, port and process. If an older copy is still running with earlier settings, **Start background service** replaces it. If another program uses the port, the window names the port and the program.

## 4. Commission the landscape

### Lab with TD Simulator

1. Open TD-Simulator. Enter a lab-only RFC password and select **Start DEV, QAS and PRD**. Generate sample transports. Open the Transport Organizer at `http://127.0.0.1:8780` on the simulator computer. The window checks DEV, QAS and PRD every 5 seconds. If it says **Not responding**, press **Stop landscape**, then start again; details are in `simulator.log` in the `.td-rfc-lab` folder of your home folder.
2. In the administrator wizard, save the DEV connection, test the RFC connection, and discover the landscape. Confirm the routes and target clients. The standard lab uses DEV/100, QAS/200 and PRD/300.
3. Configure users, permissions and the approval mailbox. Send and verify the test email. Perform the wizard’s authorized test imports in delivery order. Complete commissioning before admitting requesters.
4. As a requester, select a released transport you own and request its move. The designated approver responds by email. A denial requires a reason.
5. In the report, check the recorded decision, import result, date and transport number. Export the report if needed. Confirm the transport reached the expected target system. A simulated move establishes laboratory behavior. Production acceptance requires the actual SAP destinations and authorizations.

### Real SAP deployment

1. Start TD Server and TD Client. Connect TD Server directly to the approved SAP host and client supplied by Basis. Enter the authorized RFC account and required SNC settings, then save and test.
2. Discover the active routes, confirm each route’s client mapping and RFC destinations, and set approvals according to the organization’s change process. Compare the results with STMS.
3. Configure the named users and company mailbox, then run the mail round-trip check. Commission in an authorized SAP test environment using a dedicated transport and verify the actual SAP import record before enabling operations.

## 5. Recover from a credential-save failure

**Mac.** Version 0.5.3 limits each Keychain read or write to 25 seconds. If the timeout message appears while saving SAP settings, open **Keychain Access** under the account running TD-Server, unlock its **login** keychain, and retry the save. The failed operation leaves the settings unsaved. Reopen the settings and run the SAP connection test to confirm recovery.

**Linux.** The worker encrypts saved credentials. By default its 32-byte key is in the service account’s private `vault-key` file inside the server store, with owner-only permissions. Keep that key with the encrypted store during backup and restore. A deployment supplying `TD_VAULT_KEY` must supply the same base64-encoded 32-byte key after restart.

**Windows.** The credential key is protected by Windows DPAPI for the current user. Start the worker under the same Windows account after an upgrade. Version 0.5.3 also fixes the installer’s Finish page overwriting the component’s desktop shortcut.

## Reset a local administrator password

1. On the server computer, open TD Server and stop the service.
2. Open **Reset a local administrator password**. Enter the existing local administrator ID, the matching Administrator Setup Key and your new password twice. Select **Reset password**.
3. Start the server and sign in from **Open Transport Desk** in TD Client. The original license, account and transport history continue to apply. For an already commissioned installation, follow the setup validation prompts after changing credentials.
