# Transport history findings

TD reads TPALOG through RFC. For new imports the history panel prefers the saved difference between the before and after rows for that operation. When that evidence is absent, label the broader target history. Show the original step, description for known codes, SAP timestamp, system, client and RC, alongside initiator, dispatch time, SAP batch position, result and message. Never infer an unreported phase from a successful result.

The old simulator wrote only I and a JSON history under log/Knnnnnn.SID. Keep that format for compatibility. For new imports model the command file and main import plus phases selected from E071 objects. Add log/<request>.txt containing object list, target, client, UTC, phase and RC. Older imports retain their recorded detail. The lab performs no real R3trans, Dictionary activation or XPRA execution.

## Real SAP follow-up

A raw tp trace is separate from TPALOG. Request-specific files use source SID, action, six digits and target SID. For DEVK900101 into QAS, DEVI900101.QAS is the main import log. SAP also writes system-wide files by date. These cannot be assigned to one transport just because their timestamps overlap.

For raw access, first confirm which read-only SAP log APIs are supported and authorized on the installed releases. Alternatively map the approved transport log directory on the server read-only. Resolve request and target from authorized history, never a path from the browser. Check containment, prohibit symlink escapes, limit size, respect file encoding, redact sensitive material and label file source and scope. Keep missing, rotated, denied and truncated logs distinct. Do not change import results based on file access.

[SAP file naming conventions](https://help.sap.com/saphelp_em92/helpdata/en/3d/ad5c444ebc11d182bf0000e829fbfe/content.htm)
