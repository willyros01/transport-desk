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

## F-002 Simulator: BW transport directory at the same level as ERP

**What.** Move the simulated BW transport directory from `/usr/local/sap/trans/domain-BW` (nested inside the ERP
one) to its own directory beside it, for example `/usr/local/sap/trans_BW`, as a separate BW transport domain has on a
real setup. Existing BW files move automatically. On a Mac, creating the new folder asks for the administrator
password once. (Willy, 18 Dec 2026: ideal, but not redone in 0.5.7.2 to save build and test cycles.)

## F-003 Simulator: real header for SAP HANA deployment in step logs

**What.** HANA content (HTA) deployment is now logged under the XPRA step (R) header "EXECUTION OF REPORTS AFTER PUT".
A real log posted online shows the header "deployment of SAP HANA(R) repository objects" (message ETP193). Use that
header text; keep the step letter until SAP's letter for it is confirmed. (Willy, 18 Dec 2026: deferred with F-002.)
