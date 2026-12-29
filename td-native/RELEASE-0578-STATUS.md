# TD 0.5.7.8 engineering candidate — not a production release
Base: 0.5.7.7 plus the verified installer revision 2. No production Owner key,
activation, VM settings or user data have been changed.

## Changes and operational instructions
- People → Actions → Edit profile → Approval method for this person's requests.
  Existing route rules are the default. Email, Ticket and In TD restrict each
  approval level to currently authorized approvers of that channel. The Server
  snapshots eligible IDs when a new request is submitted; disabled/revoked
  accounts and channel changes cannot approve the saved workflow. Distinct
  approvers are required. No bypass of production fresh MFA.
- Setup → More settings → Certificates for people's devices: separate verified
  CA downloads and SHA-256 fingerprints. Send certificates previews the active
  recipient, filenames and fingerprints, queues a message without changing
  credentials, and refuses dispatch if the certificates change after confirmation.
  Existing onboarding/reset messages attach the applicable private CA certificates.
- TD Simulator → Device certificates opens the local-only organizer at
  http://127.0.0.1:8780/certificates. This is not a remotely trusted HTTPS endpoint.
  Open it in the VM using remote desktop, download the public CA files, verify
  fingerprints and transfer through a trusted channel. Install ONE profile at a
  time from Settings → General → VPN & Device Management, then enable full trust
  under Settings → General → About → Certificate Trust Settings. Repeat.
- SAP BTP errors are short; setup details expose safe HTTP status/method/host
  rather than arbitrary upstream bodies. Copy details from the expandable panel.
- Large catalogs partition disjoint transport key prefixes instead of relying on
  RFC_READ_TABLE ordering. Request polling caches parsed records, with atomic-write
  invalidation. Release history is no longer silently sliced. Compressed AES-GCM
  backup format 2 reads legacy format 1; bounded 128 MiB uncompressed / 64 MiB
  encrypted payload and 120,000 record limit. This is not a streaming backup or
  unlimited storage, and the overall dashboard, scheduler and import paths still
  require large workload benchmarking.
- Connect to SAP → RFC user provisioning shows a single landscape-level RFC
  account and each saved SID/client. Verify checks each configured destination
  without creating users or changing passwords. Basis must provision the actual
  client users via SU01 or their approved CUA/IdM process. No SAP user-admin
  authorization is introduced. Real SAP interoperability, automated CUA/IdM
  provisioning, and actual release/import authorization are not established by
  a simulator or interface check.
- Linux installer uses per-architecture hashes of the exact CI-built packages.
  Managed upgrade stops registered services, preserves data in a private local
  snapshot, installs matching package versions, restarts in dependency order.
  On partial package replacement or failed readiness, services remain stopped
  with the backup retained. Repeat install and uninstall use the same launcher.

## Validation
Local full backup and restore (fresh, configured, Owner authority and history), ticketing, browser small-item, and focused workflow/certificate/cache/RFC-plan checks passed.
10k/50k/100k synthetic prefix catalog tests passed. AMD64 and ARM64 service
manager fixtures exercised installation/adoption/no-op/managed upgrade/uninstall/reinstall.
They do not prove actual native ARM64 or AMD64 VM installs. Native release,
browser suites, real SAP and device trust tests require further verification.

## Candidate repair — 2026-12-28 18:49 EST
Superseded runs 52398002446 (Linux) and 52398002450 (desktop) did not
pass. Linux package control metadata had a stale 0.5.7.7 preinst marker;
the marker now matches 0.5.7.8 and an actual fixture .deb passes the
same dpkg-deb check. Owner wrong-passphrase handling now reports an
actionable error for every encrypted-key decoding failure without
issuing a license or rewriting the authority. Direct Owner signing and
restore regressions and the strengthened browser regression passed
locally (Chromium; local WebKit lacks GTK dependencies). Native CI
still must pass the required WebKit test, full native acceptance and
package checks before restricted Cuberoot publication.

## Installed acceptance repair — 2026-12-28 19:22 EST
Candidate 3076af2121d8b58b7dcc9118b48fd2616fd30aad: Linux run
52411623494 built both architectures and the Mac lab backup successfully.
The GNOME installed-acceptance job failed before entering sudo; its screenshot
shows the installer at the untouched option 1/2/3 menu. The test now waits
for terminal readiness, clicks the terminal content, verifies the active
window and types the choice with a bounded retry, stopping as soon as the
real sudo prompt is logged. The test user's XDG directories are explicit.
The acceptance matrix no longer cancels other desktop cases on one failure.
Bash syntax and a mocked wrong-focus/expected-focus path passed locally;
the native graphical test still needs CI. No production installer code
changed. Desktop run 52411623666 passed the Linux regression/WebKit gate
and both network-recovery jobs. Its Mac job was cancelled before executing
steps, and Windows was still running at the time of this checkpoint.

19:25 EST update: Windows completed successfully in run 52411623666;
the four installers and manuals are present. Mac job 162131760921 was
cancelled without any step logs. Switch the default native Mac runner
to macos-27 (the successful 0.5.7.7 run 51464371070 used xcode-27-arm64).
No production source is changed by the alternate runner selection.

## 2026-12-28 19:45 EST — XFCE acceptance assertion correction
Candidate 48a58429b34117c54ca5816bd470de15ec812c29: Linux run
52416695917 built both architectures, passed Mac lab backup and complete
GNOME and KDE installed acceptance (fresh installation, restored Mac backup,
remote browser/certificate and private-network tests). XFCE installation and
service adoption succeeded, but its obsolete post-install assertion rejected
ALL running TD processes, including the freshly restarted 0.5.7.8 managed
workers. Replace it with exact original PID + kernel starttime identity checks,
active/enabled MainPID and worker cgroup validation. In the test only, stop
and restart managed services in dependency order after restoring the lab-only
trust anchor, check status rather than launch manual duplicates, and verify
same-password and activation state. Extend native XFCE acceptance to exercise
repeat install (same MainPIDs) and uninstall/reinstall (same runtime and
activation SHA-256, services removed/recreated), then stop services for other
account tests. YAML/Bash syntax, Node syntax and actual proc identity fixture
passed. Native XFCE still requires verification; no application or installer
production code changed. Desktop run 52416695938 gate passed; Mac queued,
Windows still building. Preserve successful artifacts and do not start a
redundant candidate while desktop work remains in flight.

### Native package reuse, 28 Dec 2026 (Toronto)
The candidate 48a58429b34117c54ca5816bd470de15ec812c29 stays immutable while macOS builds. XFCE reacceptance uses the exact already-built Linux packages and Mac lab backup from run 52416695917. The reacceptance branch permits test/workflow/status changes only and explicitly checks successful package jobs and GNOME/KDE acceptance before downloading artifacts. Publication remains gated on native macOS/Windows and corrected XFCE acceptance passing.

### 2026-12-28 22:20 EST — correct macOS runner label
The GitHub job view showed the final queued job requested `macos-27` since 19:40 EST. GitHub's official hosted-runner reference lists `xcode-27` (ARM64), not `macos-27`; the successful 0.5.7.7 runner image was xcode-27-arm64. Cancel only the stalled workflow after verifying its four other jobs succeeded. Launch a Mac-only recovery workflow with `xcode-27`, checking out the exact immutable package source 48a58429b34117c54ca5816bd470de15ec812c29 and verifying the SHA and architecture. All original Mac build, signing, notarization and installed acceptance steps preserved verbatim. No production source or existing artifacts changed. The publisher must accept the original successful Windows/Linux jobs only in conjunction with this independently successful Mac-only build and the corrected XFCE acceptance.
