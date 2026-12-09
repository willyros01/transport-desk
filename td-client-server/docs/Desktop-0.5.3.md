# Transport Desk 0.5.3 desktop guide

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
2. Choose **Confirm configuration**, **Start background service**, then **Check status**. Look for **Running — HTTPS health check passed**.
3. Open TD-Client. Confirm the server address and public CA certificate. A client on a second computer needs the server’s reachable company-network address and a copy of its public CA certificate. The browser address must reach the client host. Configure certificate trust on the device that will open the interface.
4. Start the client service and choose **Open Transport Desk**. Use **A+** in the desktop control panel to enlarge text.
5. Activate with the license key. Create the first administrator with the separate setup key and matching password confirmation. After success, the administrator is signed in.

## 4. Commission a laboratory and try a move

1. Open TD-Simulator. Enter a lab-only RFC password and select **Start DEV, QAS and PRD**. Choose **Generate transports** to add 1–500 requests. Open the Transport Organizer at `http://127.0.0.1:8780` on the simulator computer.
2. In the administrator wizard, save the DEV connection, test the RFC connection, and discover the landscape. Confirm the routes and target clients. The standard lab uses DEV/100, QAS/200 and PRD/300.
3. Configure users, permissions and the approval mailbox. Send and verify the test email. Perform the wizard’s authorized test imports in delivery order. Complete commissioning before admitting requesters.
4. As a requester, select a released transport you own and request its move. The designated approver responds by email. A denial requires a reason.
5. In the report, check the recorded decision, import result, date and transport number. Export the report if needed. Confirm the transport reached the expected target system. A simulated move establishes laboratory behavior. Production acceptance requires the actual SAP destinations and authorizations.

### Check the simulator files

The shared lab transport area is `/usr/sap/trans` on Linux, `/usr/local/sap/trans` on Mac and `C:\usr\sap\trans` on Windows. Use a dedicated lab machine or directory. The simulator rejects a nonempty directory without its lab marker. For a released DEV request, look in **cofiles** for its K file and **data** for its R file. Both are required for a lab import. Back up this directory and the simulator account’s `.td-rfc-lab` directory together.

### Find a request or export the register

1. Open **Reports**. Enter a UTC date range, requester, approver or transport number. Select **Pending** to review outstanding work, or **Errors** to investigate unsuccessful moves.
2. Choose **Apply filters**. Inspect the request and its recorded decision before acting on a failed or uncertain import.
3. Choose **Download Excel (.xlsx)** or **Download CSV (.csv)**. The export contains all matching rows across pages.

## 5. Recover from a credential-save failure

**Mac.** Version 0.5.3 limits each Keychain read or write to 25 seconds. If the timeout message appears while saving SAP settings, open **Keychain Access** under the account running TD-Server, unlock its **login** keychain, and retry the save. The failed operation leaves the settings unsaved. Reopen the settings and run the SAP connection test to confirm recovery.

**Linux.** The worker encrypts saved credentials. By default its 32-byte key is in the service account’s private `vault-key` file inside the server store, with owner-only permissions. Keep that key with the encrypted store during backup and restore. A deployment supplying `TD_VAULT_KEY` must supply the same base64-encoded 32-byte key after restart.

**Windows.** The credential key is protected by Windows DPAPI for the current user. Start the worker under the same Windows account after an upgrade. Version 0.5.3 also fixes the installer’s Finish page overwriting the component’s desktop shortcut.
