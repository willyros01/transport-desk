#!/bin/bash
# Transport Desk 0.5.7.7: copy the TD backup files from this Mac to the Oracle VM over Tailscale (SSH).
#
# What it copies (the newest of each, unless files are named on the command line):
#   TD-complete-<date>.tdbak            complete TD backup: TD Server's backups folder
#                                       (~/Library/Application Support/TransportDesk-CS/backups), or Downloads (0.5.7.6 and older)
#   TD-Owner-authority-<...>.tdowner    Owner backup: TD Owner's backups folder (~/.transportdesk-owner/backups), or Downloads
# Where to on the VM: the same TD folders, so Full Restore and Restore Owner authority list them:
#   TD backup -> ~/.transportdesk-cs/backups      Owner backup -> ~/.transportdesk-owner/backups
#   (folders private to the VM user, files mode 600).
# Both files stay encrypted with their backup passwords; no password is asked for or shown by this script.
# It checks each copy with a SHA-256 checksum on both sides. It changes nothing else on the VM.
# It connects with the Oracle SSH key already on this Mac (~/Downloads/ssh-key-2026-12-21.key), over Tailscale.
#
# Run on the Mac:   bash copy-backup-to-vm.sh
# Named files:      bash copy-backup-to-vm.sh ~/Desktop/TD-complete-2026-12-23.tdbak ~/Desktop/TD-Owner-authority-x.tdowner
set -euo pipefail

VM_USER="${VM_USER:-ubuntu}"
VM_ADDRESS="${VM_ADDRESS:-100.76.200.116}"  # the VM's Tailscale number
KEY="${KEY:-$HOME/Downloads/ssh-key-2026-12-21.key}"   # the Oracle SSH key already on this Mac
VM_PORT="${VM_PORT:-22}"
SERVER_BACKUPS="$HOME/Library/Application Support/TransportDesk-CS/backups"
OWNER_BACKUPS="$HOME/.transportdesk-owner/backups"
DOWNLOADS="$HOME/Downloads"
VM="$VM_USER@$VM_ADDRESS"
SSH_OPTIONS=(-o ConnectTimeout=15 -o ServerAliveInterval=15 -o Port="$VM_PORT")

say() { printf '%s\n' "$*"; }
stop() { say ""; say "STOPPED: $*"; say "Nothing more was copied."; exit 1; }
target_of() { case "$1" in *.tdbak) echo ".transportdesk-cs/backups" ;; *) echo ".transportdesk-owner/backups" ;; esac; }

# 1. SSH to the VM with Willy's existing Oracle key (the same command he uses:
#    ssh -i ~/Downloads/ssh-key-2026-12-21.key -o IdentitiesOnly=yes ubuntu@100.76.200.116).
[ -f "$KEY" ] || stop "The SSH key $KEY was not found. Put it back there, or run: KEY=/path/to/key bash copy-backup-to-vm.sh"
chmod 600 "$KEY"   # ssh refuses a private key that others can read
SSH_OPTIONS+=(-i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new)
errors=$(mktemp); trap 'rm -f "$errors"' EXIT
if ! ssh "${SSH_OPTIONS[@]}" -o BatchMode=yes "$VM" true 2>"$errors"; then
  say "$(cat "$errors")"
  stop "The VM did not accept SSH at $VM with $KEY. Check that Tailscale is connected on this Mac and the VM is running."
fi

say "Connected to $VM over Tailscale with $(basename "$KEY")."
say ""

# 2. The files to copy: the newest of each kind, from TD's backups folders or Downloads.
files=()
if [ "$#" -gt 0 ]; then
  for f in "$@"; do [ -f "$f" ] || stop "File not found: $f"; files+=("$f"); done
else
  backup=$(ls -t "$SERVER_BACKUPS"/TD-complete-*.tdbak "$DOWNLOADS"/TD-complete-*.tdbak 2>/dev/null | head -n 1 || true)
  owner=$(ls -t "$OWNER_BACKUPS"/TD-Owner-authority-*.tdowner "$DOWNLOADS"/TD-Owner-authority-*.tdowner 2>/dev/null | head -n 1 || true)
  [ -n "$backup" ] || stop "No TD backup (TD-complete-....tdbak) found. Make it first: Transport Desk > Backup & Restore > Export Complete Environment."
  files+=("$backup")
  if [ -n "$owner" ]; then files+=("$owner")
  else say "Note: no Owner backup (TD-Owner-authority-....tdowner) found. Only the TD backup is copied."; fi
fi
for f in "${files[@]}"; do
  case "$f" in *.tdbak|*.tdowner) ;; *) stop "Not a TD backup file: $f" ;; esac
done

say "Copying to $VM:"
for f in "${files[@]}"; do say "  $(basename "$f")  ($(du -h "$f" | cut -f1), made $(date -r "$f" '+%d %b %Y %H:%M'))  ->  ~/$(target_of "$f")"; done
say ""

# 3. TD's private folders on the VM, then the copies, each checked.
for f in "${files[@]}"; do
  name=$(basename "$f"); target=$(target_of "$f")
  ssh "${SSH_OPTIONS[@]}" "$VM" "mkdir -p ~/$target && chmod 700 ~/$(dirname "$target") ~/$target" || stop "Could not make ~/$target on the VM."
  say "Copying $name ..."
  scp "${SSH_OPTIONS[@]}" -p "$f" "$VM:$target/$name" || stop "Copy of $name failed."
  ssh "${SSH_OPTIONS[@]}" "$VM" "chmod 600 ~/$target/'$name'" || stop "Could not protect $name on the VM."
  here=$(shasum -a 256 "$f" | cut -d' ' -f1)
  there=$(ssh "${SSH_OPTIONS[@]}" "$VM" "sha256sum ~/$target/'$name'" | cut -d' ' -f1)
  [ "$here" = "$there" ] || stop "$name arrived damaged (checksums differ). Run the script again."
  say "  OK, checked: SHA-256 $here"
done

say ""
say "DONE. On the VM:"
ssh "${SSH_OPTIONS[@]}" "$VM" "ls -l ~/.transportdesk-cs/backups ~/.transportdesk-owner/backups 2>/dev/null" || true
say ""
say "Next on the VM: TD Owner > Restore Owner authority, then TD Server > Full Restore. Both list the copied backups."
