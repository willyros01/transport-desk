#!/bin/bash
# Put the OLD owner folder back from the Trash (the new unused one is moved aside, not deleted).
D="$HOME/.Trash/TD-reset-2026-12-11-205647"
[ -d "$D/.transportdesk-owner" ] || { echo "Old owner folder not found in $D"; exit 1; }
[ -d "$HOME/.transportdesk-owner" ] && mv "$HOME/.transportdesk-owner" "$HOME/transportdesk-owner-new-unused"
mv "$D/.transportdesk-owner" "$HOME/.transportdesk-owner" && echo "Old owner folder is back. It contains:"
ls "$HOME/.transportdesk-owner"
