TD 0.4.2 simulator revision 1 — randomized transport generation
Fresh state: 50 generated requests plus two legacy requests (and task records).
Existing state: unchanged on normal restart; use --generate 20 to add 20.
Optional --seed 12345 reproduces generation against identical initial state.
Mac/Linux: bash Start-Simulator.txt --generate 20
Windows: & .\Start-Simulator.ps1 --generate 20
Stop the currently running simulator before starting again. Never run two
launchers against one state file. State remains lab-only and loopback.
Counts 1–500 per invocation; unique IDs, released and modifiable requests,
tasks and objects. Released requests enter QAS; modifiable requests can be
released using TD. Do not use a real SAP system or production credentials.
