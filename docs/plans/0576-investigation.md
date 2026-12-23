# Transport Desk 0.5.7.6: investigation of the requirements (no build)

Prepared for Willy (Wilfredo Rosales), 22 Dec 2026, from the actual source code of branch `td-0575-build`, commit
3a9c96b2280573fe17b814ceb157da6566098531, and the Cuberoot site code (main). Nothing has been built or changed. The
requirements themselves are saved beside this file as `0576-requirements.md`.

Each item shows: **What the code does today** (with file and line), **The gap**, **Proposed fix**, and any
**Decision for Willy**.

---

## Summary

| # | Item | Today | Size of work |
|---|------|-------|--------------|
| 1 | Complete backup content | Good base; a few gaps (version lock, OS logs, Owner data not included by design) | Small to medium |
| 2 | Server-side restore | Only on a never-licensed install, and it needs the administrator setup key; otherwise only via TD Client with an admin login | Medium |
| 3 | TD Owner authority backup/restore | None. Linux Owner offers "Create" and would make a NEW authority that TD Server rejects | Medium |
| 4 | Cross-platform licences | Already OS-independent (Ed25519). Risk is only a wrong authority (item 3) | Small (tests + guard) |
| 5 | Restore safety | Mostly there (encryption, validation, journal, rollback, scheduler off) | Small additions |
| 6 | Linux simulator /usr/sap/trans | Asks for admin rights at first Start with pkexec, which fails on XFCE/VNC with no password agent | Small to medium |
| 7 | GDebi installation | Not tested; .deb built by Tauri with no install-time scripts | Medium (testing) |
| 8 | Network / IP handling | F-004 built in 0.5.7.4 (name instead of number, auto-update, no blank window). Needs checks after restore and for SSO | Small to medium |
| 9 | Simulator backup | Included when running; restored into the lab folder | Small (checks) |
| 10 | Screens | Restore hidden after setup (item 2); review rest | Medium |
| 11 | Cuberoot downloads | 32 MB parts, 3 at a time, no retry, one failure restarts all, one download at a time | Small (no format change) |
| 12–13 | Regression and end-to-end tests | Many exist; TEST B/E (Mac to Linux) and J (GDebi) need new jobs | Large (testing) |
| 14–15 | Build and manual | Same process as 0.5.7.5 | As before |
| 16 | Oracle VM | Infrastructure, not TD code | No change without approval |

---

## 1. Complete backup (CRITICAL)

**What the code does today.** `TD-Server/server/backup.cjs` makes a password-encrypted archive (AES-256-GCM, key from
scrypt, format `TD-backup-1`). It holds only named TD records, in two modes:
- *Configuration*: activation.json (licence), access.json (users, roles, SSO mappings), local-identities.json
  (password hashes), commissioning.json, landscapes.json (SAP landscapes and routes), mail-settings.json,
  override-token.json, release-settings.json, tickets.json, transport-ownership-exceptions.json, dummy-tms.json (queue
  state, emptied in this mode), schedule*.json, trust/*.pem, approval-mail/admin-alerts/preferences.json.
- *Complete*: all of the above plus requests/*.json (requests and histories), releases.json, queue-changes.json
  (audit of queue changes), ticket-*.json, lock-alerts.json, password-links.json/.key, approval-mail/* (approval
  records, batches, notifications, alerts, commission-verification.json).
- The vault (RFC, mail and SSO secrets) is copied in plain form inside the encrypted archive and re-sealed with the
  destination's own vault key on restore. Good: it does not depend on the Mac Keychain.
- Simulator data is added when TD Simulator is running (item 9).

**The gaps.**
1. `validate()` accepts only `version === '0.5.7.5'` (backup.cjs line 6 and 41). A 0.5.7.6 build would reject every
   0.5.7.5 backup, breaking the upgrade and the Mac-to-Linux migration of the current data.
2. TD Server's own log files (*.log) are not included. Transport logs and return codes are kept (in dummy-tms.json
   and requests), so this is only the program logs; decide whether they are wanted.
3. No automatic check that every file TD writes is in the list. A file added in a future version would silently be
   left out.
4. TD Owner data is not part of it (correct: it must be separate, see item 3).
5. Machine-specific settings (runtime.json: addresses, listening interface, certificates) are rightly not included,
   but the restore does not tell the administrator which destination settings it kept.

**Proposed fix.** Accept backups from 0.5.7.5 and later (with a small converter if a record changes); add a test that
scans every file the server writes in a full lab run and fails if one is not covered or deliberately excluded;
optionally include the last program logs; show a "kept from this computer" list after restore (addresses,
certificates, vault key).

---

## 2. Server-side Full Restore (CRITICAL)

**What the code does today.**
- TD Server's window offers "Restore backup" only on the first-install screen (`desktop/ui/index.html` line 96–107,
  `desktop/ui/app.js` line 465–486).
- `desktop/service.cjs` line 402 refuses as soon as a licence exists: "Installation already has a license. Use Backup
  & Restore in TD Client."
- The first-install restore requires the administrator setup key (`backup.cjs` `authorize()` with `fresh` and
  `setupKey`).
- On an activated install the only way is TD Client → admin sign-in → Backup & Restore
  (`server.cjs` `/api/admin/backup/*`), which needs TD Server running, TD Client running and a working admin login,
  and the same licence.

So none of these cases from the requirements work today: partially configured, activated, fully configured, missing
or broken admin records, admin cannot log in, without setup key.

**Proposed fix.** A "Full Restore" action in TD Server's desktop window, always visible, that:
1. Works with TD Server stopped (the desktop window runs the restore locally through `control.cjs`, as the
   first-install restore already does; no network endpoint).
2. Is authorized by the operating-system account that owns the TD data (the person at the computer running the
   desktop app), plus the backup's own password. No admin password, no setup key, no new activation key.
3. Accepts a backup whose licence is signed by the trusted authority, whatever the current licence state, and shows
   clearly when the backup's licence differs from the installed one before replacing it.
4. Reuses the existing safe apply (staging folder, journal, rollback) and keeps TD Client's admin Backup & Restore.
5. After restore the original administrator passwords work (hashes are restored as they are).

**Decision for Willy.** Confirm that local desktop access + backup password is the authorization (no setup key). This
is what the requirements say; it means anyone who can sign in to that computer's account and knows the backup
password can restore.

---

## 3. TD Owner signing authority (CRITICAL)

**What the code does today.**
- The authority lives in the folder `.transportdesk-owner` in the user's home folder on every OS
  (`desktop/control.cjs` line 53, `TD-Owner/issuer.cjs` line 9): `owner-private.pem` (Ed25519 private key, encrypted
  with the owner passphrase, AES-256-CBC PKCS#8), `owner-public.json` (keyId, public key) and one `<licenceId>.json`
  per issued licence holding the TDL2 licence and the TDA2 administrator key.
- The Owner window can Create, Export public authority and Issue (`desktop/ui/app.js` line 90–91). There is no backup
  and no restore.
- On a new computer the folder is empty, so the window says "No owner authority yet." and shows **Create**. Pressing
  it makes a brand-new key pair. TD Server trusts only the authority built into it
  (`TD-Server/server/license-public.json`, keyId **a97f6f318c47da498d25bc54**), so every licence from that new
  authority would be refused.

**Proposed fix.**
1. "Back up Owner authority" in the Owner window: one file containing the encrypted private key (still encrypted with
   the owner passphrase), owner-public.json and all issued-licence records, all wrapped again with a separate backup
   password. Never part of the Server backup, never in an installer.
2. "Restore Owner authority" offered first on an empty Owner, before Create. It checks the key pair matches, shows the
   keyId, and refuses to overwrite a different existing authority.
3. Guard on Create: the Owner app knows the official keyId (public information) and warns plainly that a new authority
   will not be accepted by the current TD Server builds; Create stays possible only after a clear confirmation.
4. Show the authority keyId and the number of issued licences in the Owner window, so Willy can see it is the right
   one.

**Note for Willy.** Until this is built, the authority can be moved by copying the whole `.transportdesk-owner`
folder from the Mac to the same place on the other computer; the passphrase stays the same. Do not press Create on the
Linux Owner.

---

## 4. Cross-platform licence compatibility (CRITICAL)

**What the code does today.** Licences are Ed25519 signatures checked against the built-in public key
(`TD-Server/server/licensing.cjs` line 5–20). Nothing depends on the operating system, so a licence issued by the
same authority on Mac, Windows or Linux is valid on every TD Server. Expiry and product checks stay as they are.

**The gap.** Only the authority problem in item 3, and no test that issues on one OS and activates on another.

**Proposed fix.** No change to the checks. Add tests: issue on Linux with the restored authority and activate on Mac
and Windows builds (and the reverse); old licences still verify; a tampered or foreign-authority licence is refused.

---

## 5. Backup and restore safety

**Already in place.** Format and size checks, authenticated decryption (a wrong password or damage gives a plain
message and changes nothing), licence signature check, only named records accepted, path checks (no `..`, no Windows
reserved names), simulator must be stopped, staging folder plus journal with rollback on failure or crash, automatic
imports switched off after restore (`schedule*.json` set to disabled) until the administrator checks.

**Gaps.** No list of what will be replaced before the confirmation; no progress display for large archives; the
recovery checkpoint (the `.rollback-*` folder) is deleted at once after success instead of being kept until the
administrator confirms.

**Proposed fix.** Show a before/after summary (organization, licence, users, landscapes, requests, simulator yes/no)
and ask for confirmation; keep the previous data as a dated checkpoint for one restore cycle with a "Undo last
restore" action; show progress.

---

## 6. Linux simulator /usr/sap/trans permission (CRITICAL)

**What the code does today.** `desktop/simulator.cjs` line 175–187: at first Start the simulator tries to create
`/usr/sap/trans`; when it cannot, it runs `pkexec` to create it and give it to the current user. On an XFCE desktop
over TigerVNC there is usually no password agent for pkexec, so it fails with "Administrator permission required to
create /usr/sap/trans."

**Proposed fix.** Create the folder during package installation instead (GDebi already asks for the administrator
password then), through a Debian post-install script added to the TD Simulator package:
- Only if `/usr/sap/trans` does not exist: create it, mark it with `.td-simulator`, owned by the person who installed
  the package (taken from the installer's own environment), mode 700. No 777, no fixed user name "ubuntu".
- If it already exists and has the TD marker: leave it (upgrade, repeatable).
- If it exists without the marker (a real SAP system): never touch it; the simulator then uses its own folder in the
  user's home and says so plainly.
- Keep the current Start-time fallback for installs done without the script.

**Decision for Willy.** The folder will belong to the person who installed it. If several Linux accounts should run
the simulator, say so, and a shared group would be used instead.

---

## 7. Linux GUI installation with GDebi

**What the code does today.** Tauri builds each .deb (`.github/workflows/td-linux.yml` line 69–85) and the workflow
installs it with `apt-get` from the command line. No GDebi test, no install-time scripts, menu entries come from
Tauri's defaults.

**Proposed fix.** Add a test job that installs all four .deb files with GDebi on an Ubuntu 24.04 XFCE desktop (amd64
and arm64), checks dependencies, menu entries, start as a normal user, and an upgrade from the 0.5.7.5 packages with
data kept. GDebi is not added as a dependency. Manual chapter with numbered GDebi steps and screenshots.

**Limitation to state plainly.** The administrator password prompt can only be driven automatically in a test
machine; the final check on your Oracle VM would be done by you, or by me only with your approval.

---

## 8. Network configuration and IP addresses

**What the code does today.** F-004 was built in 0.5.7.4: `TD-Server/shared/network-recovery.cjs` uses the computer's
name (Mac Bonjour name; DNS name elsewhere) when it really points to this computer, otherwise the current number,
follows address changes, renews the certificate from the same local root, and the window shows a plain message
instead of white (`desktop/src-tauri/src/main.rs` line 42–90). Machine settings are not in the backup, so a restore
keeps the destination's own addresses.

**Gaps to check.**
1. After a restore onto another computer, confirm TD Server and TD Client pick up the destination's name and number
   and never the Mac's.
2. SSO: TD builds its sign-in return address from its own address (`auth.cjs` line 13), so it follows automatically;
   but the company sign-in service (and the lab SSO simulator, whose settings come back from the backup) must accept
   the new return address. The screen must say exactly which address to register.
3. Access from another device (iPad, iPhone, Windows browser) to the restored Linux machine, including over Tailscale
   names.

**Proposed fix.** Tests for 1 and 3; for 2, show the return address to register, and update the lab SSO simulator's
allowed addresses automatically after a restore.

---

## 9. Simulator backup and recovery

**What the code does today.** When the simulator is running, the complete backup asks it for a snapshot
(`backup.cjs` `simulatorSnapshot()`, `TD-Simulator/control.py` `/backup`): its state, BW state, lab SSO, tickets,
cTMS and the transport directory files. On restore they go to the lab folder `.td-rfc-lab`, and the simulator then
uses the restored transport folder inside it (`simulator.cjs` line 178). The result screen says whether simulator
data was included.

**Gaps.** No check after restore that DEV, QAS and PRD queues match TD's own records; the backup screen should say
"Simulator not running: simulator data not included" before the backup is made, not only after.

**Proposed fix.** A consistency check after restore (queues, buffers, transports known to TD) with a plain report;
the warning before backup. The startup order (Simulator, SSO setting, Server, Client) stays as it is.

---

## 10. Screens and accessibility

Restore hidden after setup (item 2) is the main issue found. A full review of font and button sizes, labels,
confirmations and error messages on all screens would run in the same iPad/phone/desktop tests as before.

---

## 11. Cuberoot restricted downloads

**What the code does today** (`assets/js/restricted-download.js`, `assets/js/admin.js` line 499–545, publisher
`build/publish-td-0575.py`): installers are split into 32 MB encrypted parts on GitHub; the page fetches 3 parts at a
time from raw.githubusercontent.com, checks each part's SHA-256 and the whole file's, decrypts in the browser, then
saves. Only one download runs at a time (a queue across buttons).

**Why it is slow and fragile.**
1. Any failed or stalled part (30-second silence) aborts the whole download; nothing is retried, so a large installer
   starts again from zero.
2. Parts are fetched with `cache: 'no-store'`, so nothing can be reused.
3. Progress shows a percentage only; no speed or time left.
4. The whole file is held in memory, then copied again for decryption and saving.

**Proposed small fixes (no change to the storage format or encryption):** retry each failed part up to 3 times with
a short wait, keeping finished parts; allow 4–6 parts at a time; show speed and time left; measure real throughput
first with a timing log so the effect can be shown. No new service, repository or public plaintext.

**Decision for Willy.** Bigger changes (smaller parts, streaming to disk) would change the publishing format; I will
not do those without your OK.

---

## 12–13. Regression and end-to-end testing

The existing suite already covers many listed defects (batch approval, schedule, SSO lab, network recovery, backup).
New GitHub jobs are needed for:
- TEST B/C/D: make a complete backup on a macOS runner, restore it on a fresh Ubuntu runner (and Windows), with no
  admin creation and no new activation; then a partial and an existing install.
- TEST E: Owner backup on macOS, restore on Linux and Windows; issue new licences there; check old and new licences on
  every platform; the official keyId must be unchanged.
- TEST F: wrong password, damaged archive, foreign authority, interrupted restore, rollback.
- TEST H: browser on another machine reaching the restored TD.
- TEST I: upgrade 0.5.7.5 → 0.5.7.6 with data, licence and settings kept.
- TEST J: GDebi on XFCE (amd64, arm64).
All results recorded with logs. What can only be proven on your Oracle VM will be listed as such.

## 14–15. Build and manual

Same build, notarization and publishing process as 0.5.7.5, all four apps on all four platforms, versions checked
everywhere. Manual chapters as listed in the requirements, same format and wording.

## 16. Oracle VM

Not TD code. Nothing will be changed on the VM without your approval. The final acceptance (Mac backup restored onto
the Oracle VM and operated) needs your go-ahead to run there.

---

## Decisions needed from Willy before the build

1. Server Full Restore authorized by local computer access plus the backup password, without setup key (item 2).
2. Owner backup as a separate file with its own password; Create guarded by a warning (item 3).
3. Linux simulator folder owned by the installing person, or a shared group (item 6).
4. Cuberoot: only the small download fixes now (item 11).
5. Whether TD Server program logs should be in the complete backup (item 1).
