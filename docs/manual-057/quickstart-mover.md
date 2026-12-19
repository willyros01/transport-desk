# Quick start: Mover

**You import approved transports into the next SAP system.**

1. Sign in. **Approved transports** shows one queue per system (with several landscapes: "ERP · QAS", "BW · BWQ"), for example "QAS client 200 · quality" and "PRD client 300" with an orange Production tag.
2. Open a queue that says "n approved". Only approved transports are listed, in the order they were approved.
3. All are selected. Untick only a transport that must wait.
4. Press **Import All** (or **Import Selected (n)**).
5. Watch each line: Waiting → Importing… → "Imported · Return code 0" or "Failed · reason".

**Good to know**

- You do not have to press anything: the automatic import imports approved transports at the runs of the import schedule (**Schedule** in the top menu). Each queue shows its "Next import run". A run missed while TD was off is made up as soon as TD is back.
- The selected transports go to SAP together in one call, in the order they were approved; SAP's transport system (STMS/tp) decides the final order. Only movers and administrators may import.
- Return code 0 = success, 4 = warnings, 8 or more = failed: ask SAP Basis to check the import log. TD never repeats a failed or uncertain import by itself.
- If a yellow line says operations are paused, wait for an administrator to confirm the setup.
- A red line means the last import run did not import everything; it says why. A transport marked "Not in the … import queue" in red has left SAP's queue: an administrator puts it back (manual, chapter 11).
- **Emergency import** (administrators, and movers when an override token is set): next to a request waiting for approval; type the override token and a reason, then **Import now without approval**. Everyone is told.
- **Processed transports** are grouped by landscape, system and month; tap a heading to open it.
