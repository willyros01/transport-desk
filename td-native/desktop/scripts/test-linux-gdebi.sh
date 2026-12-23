#!/bin/bash
# TD 0.5.7.6 TEST J: install Debian packages the way a person does on Ubuntu with XFCE: double-click opens GDebi
# Package Installer, "Install Package" is pressed, the administrator password is typed when asked (pkexec).
# Runs as an ordinary (non-root) account inside its own X display with an XFCE session.
#
# Usage (as root): test-linux-gdebi.sh <user> <password> <screenshot-dir> <package.deb>...
# GDebi asks for the administrator password through pkexec. A CI machine has no logged-in graphical seat for the
# graphical password window, so pkexec asks on its terminal instead, and the test types the password there.
# Everything else (GDebi window and button, pkexec, dpkg, maintainer scripts) is the real thing.
set -euo pipefail
user=$1; password=$2; shots=$3; shift 3
mkdir -p "$shots"; chmod 777 "$shots"
display=:77
home=$(getent passwd "$user" | cut -d: -f6)
as_user() { sudo -u "$user" -H env PATH=/usr/sbin:/usr/bin:/sbin:/bin DISPLAY=$display HOME="$home" XDG_RUNTIME_DIR="/tmp/xdg-$user" "$@"; }
mkdir -p "/tmp/xdg-$user"; chown "$user" "/tmp/xdg-$user"; chmod 700 "/tmp/xdg-$user"
if ! pgrep -f "Xvfb $display" >/dev/null; then
  Xvfb $display -screen 0 1440x900x24 >/tmp/td-xvfb.log 2>&1 &
  sleep 2
  as_user dbus-run-session -- xfce4-session >/tmp/td-xfce.log 2>&1 &
  sleep 8
fi
# The XFCE window manager must run (it gives the GDebi window the keyboard focus, as on a real desktop).
for i in $(seq 1 20); do pgrep -u "$user" -x xfwm4 >/dev/null && break; sleep 1; done
if ! pgrep -u "$user" -x xfwm4 >/dev/null; then
  echo "xfwm4 was not started by the session; starting it"; as_user xfwm4 --replace >/tmp/td-xfwm4.log 2>&1 &
  sleep 4
fi
pgrep -u "$user" -a -x xfwm4 || { echo "No XFCE window manager"; cat /tmp/td-xfce.log; exit 1; }
shot() { DISPLAY=$display import -window root "$shots/$1.png" 2>/dev/null || true; }
for deb in "$@"; do
  name=$(dpkg-deb -f "$deb" Package); version=$(dpkg-deb -f "$deb" Version)
  echo "== GDebi: $name $version as $user"
  copy="/tmp/gdebi-$(basename "$deb")"; cp "$deb" "$copy"; chmod 644 "$copy"
  cat > /tmp/td-gdebi.exp <<EOF
set timeout 600
spawn gdebi-gtk "$copy"
set choice 1
expect {
  -re {([0-9]+)\.\s+$user\s} { set choice \$expect_out(1,string); exp_continue }
  -re "Choose identity to authenticate as" { send -- "\$choice\r"; exp_continue }
  -re "(?i)password.*:" { send -- "$password\r"; exp_continue }
  -re "AUTHENTICATION FAILED|Error executing command" { exit 3 }
  eof
}
EOF
  as_user expect /tmp/td-gdebi.exp > "/tmp/td-gdebi-$name.log" 2>&1 &
  runner=$!
  # The Package Installer window opens; its "Install Package" button (Alt+I) is pressed like a person would.
  for i in $(seq 1 90); do win=$(as_user xdotool search --name "Package Installer" 2>/dev/null | head -n 1 || true); [ -n "$win" ] && break; sleep 1; done
  test -n "$win" || { echo "GDebi window did not open"; cat "/tmp/td-gdebi-$name.log"; exit 1; }
  sleep 4; shot "gdebi-$name-1-window"
  as_user xdotool windowactivate --sync "$win" || as_user xdotool windowfocus --sync "$win" || true
  sleep 1; as_user xdotool key --clearmodifiers alt+i
  # Root's GDebi (after pkexec) installs and shows "Installation finished" / close button; wait for dpkg to record it.
  for i in $(seq 1 300); do
    if [ "$(dpkg-query -W -f='${Version} ${db:Status-Status}' "$name" 2>/dev/null)" = "$version installed" ]; then break; fi
    sleep 1
  done
  sleep 3; shot "gdebi-$name-2-finished"
  test "$(dpkg-query -W -f='${Version} ${db:Status-Status}' "$name")" = "$version installed" || { echo "GDebi did not install $name $version"; cat "/tmp/td-gdebi-$name.log"; exit 1; }
  grep -qi "password" "/tmp/td-gdebi-$name.log" && echo "PASS administrator password was asked (pkexec) and accepted for $name"
  # Close GDebi.
  for w in $(as_user xdotool search --name "Package Installer" 2>/dev/null || true); do as_user xdotool windowclose "$w" 2>/dev/null || true; done
  pkill -f "gdebi-gtk --non-interactive $copy" 2>/dev/null || true
  # The installation is done: end the password helper too (it would otherwise wait up to 10 minutes for GDebi to quit).
  kill $runner 2>/dev/null || true; pkill -u "$user" -f td-gdebi.exp 2>/dev/null || true; pkill -f "gdebi-gtk" 2>/dev/null || true
  wait $runner 2>/dev/null || true
  echo "PASS GDebi installed $name $version for $user"
done
