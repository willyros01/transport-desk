#!/bin/bash
# Transport Desk: complete reset on a Mac (green field), and owner public key helper.
#
#   bash td-reset-mac.sh reset        Quit all TD apps and move every TD app, data folder,
#                                     owner key, browser cache and TD certificate out of the way.
#   bash td-reset-mac.sh public-key   After creating a NEW owner authority in TD Owner:
#                                     show its key ID and copy its PUBLIC key to the clipboard.
#
# Nothing is deleted: everything is moved into one dated folder in your Trash, so it can be
# put back until you empty the Trash. The TD certificates are removed from your login keychain.
# Add DRY_RUN=1 in front to only show what would happen.

set -u
STAMP=$(date +%Y-%m-%d-%H%M%S)
DEST="$HOME/.Trash/TD-reset-$STAMP"
RUN() { if [ "${DRY_RUN:-0}" = 1 ]; then echo "  would run: $*"; else "$@"; fi; }
say() { printf '%s\n' "$*"; }

reset_all() {
  say ""
  say "TRANSPORT DESK COMPLETE RESET"
  say "This quits TD Server, TD Client, TD Simulator and TD Owner and moves ALL of their"
  say "apps, settings, data, your OWNER KEY and the TD certificates out of the way."
  say "After you empty the Trash, the old owner key and every licence made with it are gone."
  say ""
  printf 'Type RESET (capital letters) to continue, anything else to stop: '
  read -r answer
  [ "$answer" = "RESET" ] || { say "Stopped. Nothing was changed."; exit 1; }

  say ""; say "1. Quitting TD apps ..."
  for app in TD-Server TD-Client TD-Simulator TD-Owner; do
    RUN osascript -e "tell application \"$app\" to quit" >/dev/null 2>&1
  done
  sleep 3
  # Programs started from inside the TD apps (server, client, simulator helpers).
  RUN pkill -f '/Applications/TD-(Server|Client|Simulator|Owner)\.app/' >/dev/null 2>&1
  sleep 2

  say "2. Moving TD apps and data to: $DEST"
  RUN mkdir -p "$DEST"
  moved=0
  for item in \
    "/Applications/TD-Server.app" "/Applications/TD-Client.app" \
    "/Applications/TD-Simulator.app" "/Applications/TD-Owner.app" \
    "$HOME/Applications/TD-Server.app" "$HOME/Applications/TD-Client.app" \
    "$HOME/Applications/TD-Simulator.app" "$HOME/Applications/TD-Owner.app" \
    "$HOME/.transportdesk-owner" "$HOME/.transportdesk-client" "$HOME/.transportdesk-cs" \
    "$HOME/.td-rfc-lab" "$HOME/Library/Application Support/TransportDesk-CS" \
    "$HOME"/Library/WebKit/com.cuberoot.transportdesk* \
    "$HOME"/Library/Caches/com.cuberoot.transportdesk* \
    "$HOME"/Library/HTTPStorages/com.cuberoot.transportdesk* \
    "$HOME"/Library/Preferences/com.cuberoot.transportdesk* \
    "$HOME/Library/Application Support"/com.cuberoot.transportdesk* \
    "$HOME/Library/Saved Application State"/com.cuberoot.transportdesk* ; do
    if [ -e "$item" ]; then
      target="$DEST/$(echo "${item#$HOME/}" | tr '/' '_')"
      RUN mv "$item" "$target" && say "   moved: $item" && moved=$((moved+1))
    fi
  done
  [ "$moved" -gt 0 ] || say "   (no TD apps or data found)"

  say "3. Removing TD certificates from your login keychain ..."
  KC="$HOME/Library/Keychains/login.keychain-db"
  hashes=$(security find-certificate -a -c "Transport Desk" -Z "$KC" 2>/dev/null | awk '/SHA-1 hash:/{print $NF}')
  if [ -z "$hashes" ]; then say "   (no TD certificates found)"; fi
  for h in $hashes; do RUN security delete-certificate -Z "$h" "$KC" >/dev/null 2>&1 && say "   removed certificate $h"; done

  say ""
  say "DONE. Your Mac is clear of Transport Desk."
  say "Saved in the Trash folder: TD-reset-$STAMP (empty the Trash when you are sure)."
  say ""
  say "Still to do by hand (Apple does not allow scripts here):"
  say "  iPad / iPhone: Settings > General > VPN & Device Management > remove the TD profile."
  say ""
  say "Next:"
  say "  1. Install TD Owner and press Create owner authority. Choose a NEW passphrase"
  say "     (16+ characters) and save it in your password manager first."
  say "  2. Run:  bash td-reset-mac.sh public-key"
  say "     and paste the result into the chat with Claude."
}

public_key() {
  f="$HOME/.transportdesk-owner/owner-public.json"
  [ -f "$f" ] || { say "No owner authority yet. Install TD Owner, press Create owner authority, then run this again."; exit 1; }
  keyid=$(/usr/bin/python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["keyId"])' "$f" 2>/dev/null || grep -o '"keyId": *"[0-9a-f]*"' "$f" | grep -o '[0-9a-f]\{24\}')
  # Only the PUBLIC file is read. The private key file is never opened.
  pbcopy < "$f"
  say ""
  say "New owner key ID: $keyid"
  say "The PUBLIC owner key is now on your clipboard."
  say "Paste it into the chat with Claude (Cmd+V). It is safe to share."
  say "Never share your passphrase or the file owner-private.pem."
}

case "${1:-}" in
  reset) reset_all ;;
  public-key) public_key ;;
  *) say "Use:  bash td-reset-mac.sh reset      (complete reset)"
     say "  or: bash td-reset-mac.sh public-key (after creating the new owner authority)"; exit 1 ;;
esac
