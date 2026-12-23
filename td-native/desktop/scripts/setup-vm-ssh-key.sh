#!/bin/bash
# Transport Desk 0.5.7.6: set up SSH from this Mac to the Oracle VM over Tailscale, once, so copy-backup-to-vm.sh works.
#
# On the Mac it:
#   1. makes a key only for the VM (~/.ssh/id_ed25519_td_vm), without a passphrase prompt, if it does not exist yet;
#   2. adds a "td-cloud-24" entry to ~/.ssh/config (Tailscale number 100.76.200.116, user ubuntu, that key);
#   3. puts ONE ready command on the clipboard that authorizes this key on the VM (you paste it once on the VM);
#   4. when run again after that, checks the connection.
# It changes nothing on the VM by itself. Safe to run again.
#
# Run on the Mac:   bash setup-vm-ssh-key.sh
set -euo pipefail

VM_ALIAS="${VM_ALIAS:-td-cloud-24}"
VM_ADDRESS="${VM_ADDRESS:-100.76.200.116}"   # the VM's Tailscale number
VM_USER="${VM_USER:-ubuntu}"
KEY="$HOME/.ssh/id_ed25519_td_vm"
CONFIG="$HOME/.ssh/config"
say() { printf '%s\n' "$*"; }

# 1. The key (only for the VM).
mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"
if [ ! -f "$KEY" ]; then
  ssh-keygen -q -t ed25519 -N '' -C "td-mac-to-$VM_ALIAS" -f "$KEY"
  say "Made the key $KEY (only for the VM)."
else
  say "The key $KEY already exists; it is used as it is."
fi
chmod 600 "$KEY"

# 2. The ~/.ssh/config entry.
touch "$CONFIG"; chmod 600 "$CONFIG"
if ! grep -q "^Host $VM_ALIAS\$" "$CONFIG"; then
  {
    printf '\n# Transport Desk: Oracle VM over Tailscale (added by setup-vm-ssh-key.sh)\n'
    printf 'Host %s\n  HostName %s\n  User %s\n  IdentityFile %s\n  IdentitiesOnly yes\n  StrictHostKeyChecking accept-new\n  ServerAliveInterval 15\n' \
      "$VM_ALIAS" "$VM_ADDRESS" "$VM_USER" "$KEY"
  } >> "$CONFIG"
  say "Added \"$VM_ALIAS\" to $CONFIG."
else
  say "\"$VM_ALIAS\" is already in $CONFIG."
fi

# 3. Already working?
if ssh -o BatchMode=yes -o ConnectTimeout=15 "$VM_ALIAS" true 2>/dev/null; then
  say ""
  say "DONE: this Mac reaches $VM_USER@$VM_ALIAS over SSH without a password."
  say "Now run: bash ~/Downloads/copy-backup-to-vm.sh"
  exit 0
fi

# 4. Not yet: the one command to paste on the VM.
public=$(cat "$KEY.pub")
command="mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF '$public' ~/.ssh/authorized_keys || echo '$public' >> ~/.ssh/authorized_keys) && echo 'TD: Mac key authorized for '\$(whoami)"
if command -v pbcopy >/dev/null; then printf '%s' "$command" | pbcopy; copied="It is on your clipboard now."; else copied="Copy it from below."; fi
say ""
say "ONE STEP ON THE VM (once). $copied"
say "  1. Open a terminal ON THE VM as user $VM_USER. Most reliable for pasting: Oracle Cloud Shell in your browser, then type"
say "       ssh $VM_USER@40.233.90.51"
say "     (or a Terminal Emulator in the VM's remote desktop window, if pasting works there)."
say "  2. Paste the command and press Return. It must print: TD: Mac key authorized for $VM_USER"
say "  3. Run this script again on the Mac to check: bash ~/Downloads/setup-vm-ssh-key.sh"
say ""
say "The command (it only adds this Mac's public key; nothing else changes):"
say "$command"
