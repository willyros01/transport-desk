# Transport Desk: future to-do list

Items Willy has kept for later. Newest first.

---

## F-001: SAP HANA through CTS+ (was 0.5.7 item 16)

Kept for later by: Willy (Wilfredo Rosales), 18 Dec 2026

**What.** A landscape type "SAP HANA (CTS+)": HANA content attached as files to non-ABAP transport requests on an
ABAP CTS system, imported into non-ABAP HANA systems (TMS application type HDBLM) from that CTS system; plus a lab
CTS system with pretend HANA systems in TD Simulator.

**Why it is not built yet.** The research for 0.5.7 (docs/research-hana-btp.md on branch td057-research, part C)
found no public SAP documentation of an RFC interface an outside program may use to read or import a non-ABAP
(HDBLM) import queue. Building it now would mean guessing SAP functions, which TD never does.

**Before building, investigate how it is done today** on a real CTS+ system:
1. Which RFC-enabled function modules read and import a non-ABAP queue (and their parameters and S_RFC groups).
2. The E071 object type of a CTS+ attached file.
3. The TMS deploy method of an HDBLM system, and whether it uses CTSDEPLOY.
4. TPALOG rows for a non-ABAP target (TRCLI value, deployment step code); RC 4 can mean "nothing deployed".
5. The authorizations the CTS system's technical user needs for non-ABAP queues and imports.
