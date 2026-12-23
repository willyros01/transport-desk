#!/bin/bash
# Transport Desk 0.5.7.6: copy the TD backup files from this Mac to the Oracle VM over Tailscale (SSH).
#
# What it copies (the newest of each, from the Downloads folder, unless files are named on the command line):
#   TD-complete-<date>.tdbak             complete TD backup made in Transport Desk > Backup & Restore
#   TD-Owner-authority-<...>.tdowner     Owner backup made in TD Owner 0.5.7.6 > Back up Owner authority
# Where to: ~/Downloads/TD-migration on the VM (folder private to the VM user, files mode 600).
# Both files stay encrypted with their backup passwords; no password is asked for or shown by this script.
# It checks each copy with a SHA-256 checksum on both sides. It changes nothing else on the VM.
# The first time, it sets up SSH to the VM without a password: you paste ONE command in Oracle Cloud Shell, once.
#
# Run on the Mac:   bash copy-backup-to-vm.sh
# Named files:      bash copy-backup-to-vm.sh ~/Desktop/TD-complete-2026-12-23.tdbak ~/Desktop/TD-Owner-authority-x.tdowner
set -euo pipefail

VM_USER="${VM_USER:-ubuntu}"
VM_HOST="${VM_HOST:-td-cloud-24}"          # name used for the VM on this Mac
VM_ADDRESS="${VM_ADDRESS:-100.76.200.116}"  # the VM's Tailscale number
VM_PUBLIC="${VM_PUBLIC:-40.233.90.51}"      # the VM's public address (only Cloud Shell may use it)
VM_PORT="${VM_PORT:-22}"
SOURCE="${SOURCE:-$HOME/Downloads}"
TARGET="Downloads/TD-migration"
VM="$VM_HOST"
SSH_OPTIONS=(-o ConnectTimeout=15 -o ServerAliveInterval=15 -o Port="$VM_PORT")

say() { printf '%s\n' "$*"; }
stop() { say ""; say "STOPPED: $*"; say "Nothing more was copied."; exit 1; }

# 1. The files to copy.
files=()
if [ "$#" -gt 0 ]; then
  for f in "$@"; do [ -f "$f" ] || stop "File not found: $f"; files+=("$f"); done
else
  backup=$(ls -t "$SOURCE"/TD-complete-*.tdbak 2>/dev/null | head -n 1 || true)
  owner=$(ls -t "$SOURCE"/TD-Owner-authority-*.tdowner 2>/dev/null | head -n 1 || true)
  [ -n "$backup" ] || stop "No TD backup (TD-complete-....tdbak) in $SOURCE. Make it first: Transport Desk > Backup & Restore > Export Complete Environment."
  files+=("$backup")
  if [ -n "$owner" ]; then files+=("$owner")
  else say "Note: no Owner backup (TD-Owner-authority-....tdowner) in $SOURCE. Only the TD backup is copied."; fi
fi
for f in "${files[@]}"; do
  case "$f" in *.tdbak|*.tdowner) ;; *) stop "Not a TD backup file: $f" ;; esac
done

say "Copying to $VM (~/$TARGET):"
for f in "${files[@]}"; do say "  $(basename "$f")  ($(du -h "$f" | cut -f1), made $(date -r "$f" '+%d %b %Y %H:%M'))"; done
say ""

# 2. SSH to the VM without a password, with the key this Mac ALREADY has for the VM (made earlier, e.g. with
#    ChatGPT's script). The script tries what is already set up first, then every private key in ~/.ssh, and uses
#    the one the VM accepts. Only when none is accepted does it ask for one paste in Oracle Cloud Shell.
CONFIG="$HOME/.ssh/config"; mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; touch "$CONFIG"; chmod 600 "$CONFIG"
try() { ssh -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new -p "$VM_PORT" "$@" true 2>/dev/null; }
KEY=""
if grep -q "^Host $VM_HOST\$" "$CONFIG" && try "$VM_HOST"; then
  say "Using the existing SSH setup \"$VM_HOST\" in $CONFIG."
else
  for target in "$VM_USER@$VM_HOST" "$VM_USER@$VM_ADDRESS"; do
    if try "$target"; then KEY="(existing setup)"; VM="$target"; say "Using the existing SSH setup for $target."; break; fi
  done
  if [ -z "$KEY" ]; then
    for candidate in "$HOME"/.ssh/*; do
      [ -f "$candidate" ] && [ -f "$candidate.pub" ] || continue          # private keys have a matching .pub file
      if try -o IdentitiesOnly=yes -i "$candidate" "$VM_USER@$VM_ADDRESS"; then KEY="$candidate"; break; fi
    done
    if [ -n "$KEY" ]; then
      say "Found the key the VM accepts: $KEY"
      if ! grep -q "^Host $VM_HOST\$" "$CONFIG"; then
        printf '\n# Transport Desk: Oracle VM over Tailscale (key found by copy-backup-to-vm.sh)\nHost %s\n  HostName %s\n  User %s\n  IdentityFile %s\n  IdentitiesOnly yes\n  StrictHostKeyChecking accept-new\n  ServerAliveInterval 15\n  Port %s\n' \
          "$VM_HOST" "$VM_ADDRESS" "$VM_USER" "$KEY" "$VM_PORT" >> "$CONFIG"
        say "Saved it as \"$VM_HOST\" in $CONFIG, so next time it is used directly."
      fi
      VM="$VM_HOST"
    fi
  fi
  if [ -z "$KEY" ]; then
    # No existing key is accepted by the VM: one key for the VM, authorized once through Oracle Cloud Shell.
    say "None of the keys in ~/.ssh is accepted by the VM yet:"; ls -1 "$HOME"/.ssh/*.pub 2>/dev/null | sed 's/^/  /' || true
    KEY="$HOME/.ssh/id_ed25519_td_vm"
    [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C "td-mac-to-$VM_HOST" -f "$KEY"
    grep -q "^Host $VM_HOST\$" "$CONFIG" || printf '\n# Transport Desk: Oracle VM over Tailscale\nHost %s\n  HostName %s\n  User %s\n  IdentityFile %s\n  IdentitiesOnly yes\n  StrictHostKeyChecking accept-new\n  ServerAliveInterval 15\n  Port %s\n' \
      "$VM_HOST" "$VM_ADDRESS" "$VM_USER" "$KEY" "$VM_PORT" >> "$CONFIG"
    public=$(cat "$KEY.pub")
    authorize="mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF '$public' ~/.ssh/authorized_keys || echo '$public' >> ~/.ssh/authorized_keys) && echo 'TD: Mac key authorized'"
    paste="ssh $VM_USER@$VM_PUBLIC \"$authorize\""
    if command -v pbcopy >/dev/null; then printf '%s' "$paste" | pbcopy; else say "$paste"; fi
    say "ONE TIME: a command is now on your clipboard."
    say "  1. Open Oracle Cloud Shell in your browser."
    say "  2. Paste (Command+V) and press Return. It must end with: TD: Mac key authorized"
    say "  3. Come back here and press Return."
    { read -r _ </dev/tty; } 2>/dev/null || read -r _ || true
    VM="$VM_HOST"
    try "$VM" || stop "The VM still does not accept this Mac. Paste the command in Cloud Shell again, then run this script again."
  fi
fi
say "Connected to $VM over Tailscale."

# 3. A private folder on the VM, then the copies.
ssh "${SSH_OPTIONS[@]}" "$VM" "mkdir -p ~/$TARGET && chmod 700 ~/$TARGET" || stop "Could not make ~/$TARGET on the VM."
for f in "${files[@]}"; do
  name=$(basename "$f")
  say "Copying $name ..."
  scp "${SSH_OPTIONS[@]}" -p "$f" "$VM:$TARGET/$name" || stop "Copy of $name failed."
  ssh "${SSH_OPTIONS[@]}" "$VM" "chmod 600 ~/$TARGET/'$name'" || stop "Could not protect $name on the VM."
  here=$(shasum -a 256 "$f" | cut -d' ' -f1)
  there=$(ssh "${SSH_OPTIONS[@]}" "$VM" "sha256sum ~/$TARGET/'$name'" | cut -d' ' -f1)
  [ "$here" = "$there" ] || stop "$name arrived damaged (checksums differ). Run the script again."
  say "  OK, checked: SHA-256 $here"
done

say ""
say "DONE. On the VM the files are in /home/$VM_USER/$TARGET:"
ssh "${SSH_OPTIONS[@]}" "$VM" "ls -l ~/$TARGET"
say ""
say "Next on the VM: TD Owner > Restore Owner authority (the .tdowner file), then TD Server > Full Restore (the .tdbak file)."
