# Transport Desk next-build fixes

## Mac single-computer setup

| Item | What happened | Next-build acceptance check | Status |
| --- | --- | --- | --- |
| 1. TD-Server Listening address text | On the Network configuration screen, the selected address appears unusually small compared with the HTTPS fields. | In the installed Mac app, verify the dropdown text matches the adjacent input fields at A, A+, and A++. Confirm the dropdown still opens and selects the listening address. | Source fix in `dfe09a6`. Verify in the next build. |
