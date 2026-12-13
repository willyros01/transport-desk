# Transport Desk SSO simulator design

## Startup and restart order

1. Manually start **TD Simulator** first. Set its **SSO On/Off** switch. The Simulator saves the setting across restarts.
2. Wait for the Simulator to show **SSO ready** when On or **SSO off** when Off.
3. Manually start **TD Server**, then manually open **TD Client**. TD checks the configured issuer through standard OpenID Connect discovery. When the issuer is available, the login screen offers **Company sign-in**. When the switch is Off, the provider stays stopped and the login screen defaults to **Local sign-in**.

Use this same order after restarting all three components.

## First-time setup

Add an optional **Company sign-in** panel to TD Simulator. Leave it off by default. The panel shows provider status, the licensed organization’s display name, provider type, issuer URL, client ID, registered callback, trust status and lab accounts. Provide a persistent **SSO On/Off** switch and controls to rotate the client secret, end a session, disable a user and enroll a second factor. Show the initial secret once. Keep these controls on the simulator host and outside the public sign-in pages.

1. In the simulator, enter the same public client address TD uses. Register exactly its origin plus /auth/callback. For a single Mac the current default is https://localhost:8765/auth/callback. Use a reachable HTTPS hostname on a shared network.
2. Start a dedicated OpenID Connect provider managed by the simulator. Use a standards-based provider such as Keycloak with a separate lab realm and persistent private data. Bind only to loopback unless an administrator explicitly selects LAN access. Use a dedicated hostname and trusted certificate matching it. Both TD Server and the client browser must trust the issuer. Turn the switch On and wait for SSO ready. Use TD Setup to verify discovery, then verify sign-in from the browser.
3. In TD Setup select the existing generic OpenID Connect option. Enter issuer, client ID and secret. Leave Entra and Graph directory settings empty. Keep a local administrator for recovery.
4. Create the lab user with a verified lab email and enroll the same login under TD People. Keep SAP logon mapping and route permissions in TD. A lab user with no matching TD account receives no permissions.
5. Sign in at the provider once, then open TD in the same browser profile. Test silent login. After TD sign-out, test the separate provider logout control to clear company sign-in as well.

## Provider setup sheet and company identity

TD Simulator behaves as a standalone company identity provider. TD Server uses the same configuration screen, discovery, token validation, account mapping and availability checks for every configured provider. The Simulator's On/Off switch starts or stops its HTTPS identity provider. TD observes ordinary OIDC availability and receives no simulator flag or control API.

Use the organization name from the activated TD Server license (`issuedTo`) as the display name of the simulated company. The server already exposes this verified display field in its license status. For first-time setup, the administrator copies the company name from TD into TD Simulator. This also works when the Simulator must start before the Server. The license name does not determine an email domain, Microsoft tenant, issuer URL or identity proof. The administrator chooses an isolated lab domain and enrolls test users with that domain. Keep the issuer stable if the organization display name changes.

| Setup value | Who supplies it |
|---|---|
| Company name | The activated TD Server license supplies the display name. The administrator copies the name into the Simulator. |
| Provider type | TD Simulator displays OpenID Connect (OIDC). The administrator selects the existing OpenID Connect option in TD. |
| Issuer URL | TD Simulator displays its exact HTTPS issuer URL, including any realm path. Discovery publishes the provider endpoints and signing keys. |
| Application client ID and client secret | TD Simulator registers a confidential client and supplies its ID and secret. The administrator enters them in the standard TD SSO form. |
| Redirect URI | TD displays the exact callback from the TD Client public address. The administrator registers it in TD Simulator. |
| Email domain and test users | The administrator configures an isolated lab domain and test identities at the provider. Users are enrolled under TD People using their verified login email. |
| MFA assurance value | The Simulator displays the OIDC assurance value it can assert after MFA. The administrator enters it only when testing TD's production-route MFA policy. |
| Certificate trust | The Simulator displays the issuer hostname and trust setup for TD Server and the browser. |

Provide individual copy controls for setup values. Keep the client secret masked and separate from any copy-all settings. Keep the signed license key, owner key and company credentials out of the Simulator. The company name is branding. User trust comes from the configured issuer, its verified token and the TD account mapping.

## Automatic sign-in and restart behavior

| Provider state | TD sign-in screen |
|---|---|
| On, ready, and the browser has an active provider session | TD offers company sign-in. The existing company session can complete sign-in without another password prompt. |
| On and ready, with no active provider session | TD offers company sign-in and a local sign-in option if an enabled local account exists. |
| Off, still starting, stopped, or unreachable | TD opens the local sign-in form automatically. If no enabled local account exists, display instructions to contact the administrator. |
| Reachable provider rejects a sign-in or TD denies the account | Show the relevant error. Local sign-in still requires a separate enabled TD account and valid password. |

Persist the switch and provider configuration in the simulator's application data. When TD Simulator starts, automatically start and supervise the provider if the saved setting is On. When it is Off, keep the provider stopped while the SAP simulator runs. An unexpected provider exit should follow bounded retry and keep the saved setting. Preserve the issuer URL, client registration, users, subjects, signing keys and TLS configuration across restarts. An active browser session may still require a fresh sign-in if it expired or the provider restarted.

Today TD uses the presence of saved SSO configuration to decide which sign-in screen to show. Add standard OIDC availability reporting in TD Server for the configured issuer. Use a short, bounded, TLS-validated discovery probe with a short-lived shared result and periodic retries, including after startup. Keep configured and available as distinct states. Let TD Client use the server's availability result on entry to the sign-in screen and refresh it while signed out. If the provider becomes unavailable during an SSO attempt, return to local login when TD detects the failure and retain a visible local sign-in route in case the browser itself cannot reach the issuer. Preserve the intended destination. Determine the default when TD Client opens the sign-in screen, after TD Simulator has started and reached the state selected by the switch.

Local login uses existing TD credentials and permissions. A provider outage alone never creates a local account, grants a role or satisfies a step that requires fresh SSO and MFA. Keep the configured issuer across outages and preserve existing TD sessions according to their normal expiry rules.

## Contract with the current implementation

TD Client already proxies /auth and /api. TD Server owns the confidential client and callback. No simulator flag, custom header, synthetic login, alternate trust check or token parser belongs in either product.

| TD behavior | Provider requirement |
|---|---|
| sso-config.cjs and auth.cjs discovery | HTTPS issuer with matching discovery metadata, authorization and token endpoints, signed ID tokens and published rotating public keys. Configure client authentication compatible with openid-client, including client_secret_post. |
| /auth/silent | Handle prompt=none with an existing provider session or return login_required and unchanged state. Never present an interactive form on this request. |
| /auth/login | Authorization code flow with S256 PKCE, openid profile email, state, nonce and an exact registered callback. Single-use short-lived codes bound to client, callback and challenge. |
| /auth/callback | Return code and state to TD. Provide iss, aud, sub, iat, exp, nonce, name, email, email_verified and auth_time. TD retains its existing five-minute pending flow. |
| access.cjs | The first pending enrollment requires the same issuer and a verified matching email. Subsequent logins use the same issuer and stable, unique subject. Never recycle a deleted subject. |
| Production reauthentication | Honor max_age=0 and the configured acr_values. Require fresh password plus enrolled authenticator before returning the required acr and fresh auth_time. TD checks freshness within 300 seconds. Fail closed when assurance cannot be met. |

## Lab boundaries and acceptance

Use isolated lab identities and a separate certificate and signing key store. Do not import company credentials or reuse SAP passwords. No production issuer impersonation. Use the provider's maintained OIDC implementation and secure cookies. Never log codes, passwords, secrets or tokens. Stopping the provider must leave the SAP simulation running. End provider sessions separately from existing TD sessions. A new issuer requires fresh TD enrollment.

Before shipping, test the same client and server configuration flow against this provider and a second standard issuer. Cover silent success and fallback, explicit login, MFA and cancellation, unverified and mismatched email, unknown and disabled users, deleted and recreated identities, stale assurance, wrong issuer or audience, bad certificate, expired code, replay, server restart and signing-key rotation. Verify that stopping the provider does not grant access or disable local administrator recovery. Restart all components in both On and Off states. Each time, start TD Simulator first, wait for its status, then start TD Server and open TD Client. Confirm that the switch retains its value, that On offers company sign-in, and that Off opens local sign-in by default. Test a single Mac and a second device using the public client address. This design covers generic OIDC. Entra directory lookup is outside the simulator.

References: [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) and [Discovery](https://openid.net/specs/openid-connect-discovery-1_0.html).
