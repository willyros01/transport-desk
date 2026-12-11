# Quick start: Mover

**You import approved transports into the next SAP system.**

1. Sign in. **Approved transports** shows one queue per system, for example "QAS client 200 · quality" and "PRD client 300" with an orange Production tag.
2. Open a queue that says "n approved". Only approved transports are listed, in the order they were approved.
3. All are selected. Untick only a transport that must wait.
4. Press **Import All** (or **Import Selected (n)**).
5. Watch each line: Waiting → Importing… → "Imported · Return code 0" or "Failed · reason".

**Good to know**

- You do not have to press anything: the automatic import runs every 10 seconds and imports approved transports by itself. The top line says when it runs next.
- The selected transports go to SAP together in one call, in the order they were approved; SAP's transport system (STMS/tp) decides the final order. Only movers and administrators may import.
- Return code 0 = success, 4 = warnings, 8 or more = failed: ask SAP Basis to check the import log. TD never repeats a failed or uncertain import by itself.
- If a yellow line says operations are paused, wait for an administrator to confirm the setup.
