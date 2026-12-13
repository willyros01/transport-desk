# Transport Desk lab sign-in

Use a dedicated test email and password. The Simulator runs its own HTTPS OpenID Connect provider and stores its configuration and users on the Simulator host.

## Set up the Simulator

1. Open TD Simulator and expand **Company sign-in (SSO)**. Copy the company name from the registered TD license.
2. Copy the callback shown in **TD Client → People → Sign-in settings**. For a single Mac, use the public TD Client address you actually open, followed by `/auth/callback`. Use the HTTPS issuer address shown in the Simulator. On one computer, the default issuer is `https://127.0.0.1:8782`. On a shared lab network, use a reachable IP or hostname and set the listener IP to the Simulator’s LAN address.
3. Enter the email address to use as the Simulator login and a separate lab password of at least 12 characters. Use a mailbox you control, or an address under `.test` for sign-in-only testing. Addresses from different domains can coexist in the Simulator. For production-route MFA testing, enable the authenticator option. The setup sheet shows the chosen account’s manual setup key for a six-digit TOTP authenticator.
4. Save the setup and register the public CA file shown in the sheet with the OS trust store on the TD Server and with the browser or device trust store where you sign in. Use the public `root.crt` only. Trust it only on lab devices.
5. Select **Turn SSO on**. Start the Simulator manually and wait for **SSO ready**. Start TD Server manually and open TD Client.
6. As a local TD administrator, select **OpenID Connect** under **People → Sign-in settings → Company sign-in**. Enter the issuer, client ID and client secret from the setup sheet. Register the optional production MFA value if needed. Press **Save and test**.
7. In **People**, expand **Link existing TD user to company sign-in** for existing accounts such as BOB, ELENA, DAN, CAROL or the local administrator. Choose the SAP login and enter that person’s matching Simulator address. Each person signs in once to verify the link. The linked account keeps its SAP mapping, roles, history, local password and existing notification email. For a new account, use **Add person**. TD sends notifications to the company login address unless you expand **Different notification email** and supply a mailbox.
8. Open the TD login screen and choose **Company sign-in**. To use a local account during testing, select **Sign in with SAP user and password instead**.

## Restart and fallback

TD Simulator remembers On or Off, accounts, keys, and registration. Start Simulator first, followed by Server, then Client. With the provider off or unavailable, the next TD login opens the local form. Linked users can use their existing SAP login and TD password. People shows the local or company list according to discovery, with email-only approvers available in both. Company account enrollment and production MFA checks still apply. When the provider restarts, sign in again if the provider session has expired. Ending provider sessions does not also sign out active TD sessions.

## Transport tests

In the Simulator Transport Organizer, choose **Normal**, **Warning (RC 4)**, or **XPRA failure (RC 8)** as the simulated QAS outcome. RC 4 continues to PRD, while RC 8 stops at XPRA and leaves the request in QAS. The Simulator writes a combined plain-text history and phase-specific files into the transport `log` directory. On a default Mac setup the directory is `/usr/local/sap/trans/log`.
