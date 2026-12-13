# Transport Desk SSO simulator design

## What the user sees

Add an optional **Company sign-in** panel to TD Simulator. Leave it off by default. The panel shows provider status, issuer URL, client ID, registered callback, trust status and lab accounts. Provide controls to start or stop, rotate the client secret, end a session, disable a user and enroll a second factor. Show the initial secret once. Keep these controls on the simulator host and outside the public sign-in pages.

1. In the simulator, enter the same public client address TD uses. Register exactly its origin plus /auth/callback. For a single Mac the current default is https://localhost:8765/auth/callback. Use a reachable HTTPS hostname on a shared network.
2. Start a dedicated OpenID Connect provider managed by the simulator. Use a standards-based provider such as Keycloak with a separate lab realm and persistent private data. Bind only to loopback unless an administrator explicitly selects LAN access. Use a dedicated hostname and trusted certificate matching it. Both TD Server and the client browser must trust the issuer. Verify discovery from the server and sign-in from the browser before enabling SSO.
3. In TD Setup select the existing generic OpenID Connect option. Enter issuer, client ID and secret. Leave Entra and Graph directory settings empty. Keep a local administrator for recovery.
4. Create the lab user with a verified lab email and enroll the same login under TD People. Keep SAP logon mapping and route permissions in TD. A lab user with no matching TD account receives no permissions.
5. Sign in at the provider once, then open TD in the same browser profile. Test silent login. After TD sign-out, test the separate provider logout control to clear company sign-in as well.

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

Before shipping, test the unchanged client and server against this provider and a second standard issuer. Cover silent success and fallback, explicit login, MFA and cancellation, unverified and mismatched email, unknown and disabled users, deleted and recreated identities, stale assurance, wrong issuer or audience, bad certificate, expired code, replay, server restart and signing-key rotation. Verify that stopping the provider does not grant access or disable local administrator recovery. Test a single Mac and a second device using the public client address. This design covers generic OIDC. Entra directory lookup is outside the simulator.

References: [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) and [Discovery](https://openid.net/specs/openid-connect-discovery-1_0.html).
