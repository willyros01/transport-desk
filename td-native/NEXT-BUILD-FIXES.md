# Transport Desk next-build fixes

## Mac single-computer setup

| Item | What happened | Next-build acceptance check | Status |
| --- | --- | --- | --- |
| 1. TD-Server Listening address text | On the Network configuration screen, the selected address appears unusually small compared with the HTTPS fields. | In the installed Mac app, verify the dropdown text matches the adjacent input fields at A, A+, and A++. Confirm the dropdown still opens and selects the listening address. | Source fix in `dfe09a6`. Verify in the next build. |
| 2. Confirm configuration feedback | After clicking **Confirm configuration**, the save succeeded and the confirmation appeared in the banner at the top of the window, outside the visible area while focused on the form. | Show **Saving configuration…** beside the button while the request runs. Show **Configuration saved** only after the save succeeds, or show the error and how to retry when it fails. Keep the result visible near the button without scrolling or moving focus, announce it to assistive technology, and test both outcomes in the installed Mac app with the top banner offscreen. | Open. |
| 3. Consistent action feedback throughout Transport Desk | Use the same feedback pattern in TD-Owner, TD-Server, TD-Client, TD-Simulator, the browser setup wizard, and the operational screens. | Show large, readable feedback beside the action. Show progress immediately for actions that take time, confirm success after the action completes, and explain failures with a next step. Keep the result visible until the next action and announce it to assistive technology. Use inline feedback for ordinary actions. Verify success and failure on each surface, including when scrolled and at the largest text setting. | Open. |
