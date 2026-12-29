#!/bin/bash
# TD 0.5.7.8 TEST: install Transport Desk on Linux the way a person does, with the "Install Transport Desk" launcher,
# as an ordinary account with administrator rights (sudo group), typing the real password into the terminal window.
# No test shortcut for the installation: no polkit rule, no passwordless sudo, no graphical installer.
#
# Usage (as root): test-linux-install-click.sh <user> <password> <desktop> <screenshot-dir> <file>...
#   <desktop>  xfce   XFCE session, Thunar: double-click the launcher, "Launch Anyway" (like Willy's Oracle VM)
#              kde    Dolphin (KDE's file manager): double-click the launcher, "Continue"
#              gnome  GNOME Files (nautilus): Properties > Executable as Program on the script, then right-click >
#                     Run as a Program (GNOME never runs a downloaded launcher on double-click)
#   <file>     the downloaded files: the launcher, the script and the TD packages. They are put in ~/Downloads the way
#              a browser saves them (mode 644, no executable bit).
# Limits (disclosed): the screen is a virtual X display (Xvfb, like a remote screen); for kde and gnome only the file
# manager and its terminal run, with the XFCE window manager, not a full Plasma or GNOME Shell session.
set -euo pipefail
user=$1; password=$2; desktop=$3; shots=$4; shift 4
mkdir -p "$shots"; chmod 777 "$shots"
display=:77
home=$(getent passwd "$user" | cut -d: -f6)
downloads="$home/Downloads"
as_user() { sudo -u "$user" -H env PATH=/usr/sbin:/usr/bin:/sbin:/bin DISPLAY=$display HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_CACHE_HOME="$home/.cache" XDG_DATA_HOME="$home/.local/share" XDG_RUNTIME_DIR="/tmp/xdg-$user" "$@"; }
shot() { DISPLAY=$display import -window root "$shots/install-$desktop-$1.png" 2>/dev/null || true; }
fail() { echo "FAIL: $*"; shot failure; cat "$home/.cache/transport-desk/install.log" 2>/dev/null || true; exit 1; }
mkdir -p "/tmp/xdg-$user"; chown "$user" "/tmp/xdg-$user"; chmod 700 "/tmp/xdg-$user"

# The account must not be able to use sudo without its password (the password is really typed below).
if sudo -l -U "$user" 2>/dev/null | grep -q NOPASSWD; then fail "$user may use sudo without a password; the test must type it"; fi
sudo -k -u "$user" true 2>/dev/null || true

# Downloaded files, as a browser leaves them.
install -d -o "$user" -g "$user" -m 755 "$downloads"
for f in "$@"; do install -o "$user" -g "$user" -m 644 "$f" "$downloads/"; done
log="$home/.cache/transport-desk/install.log"; rm -f "$log"

if ! pgrep -f "Xvfb $display" >/dev/null; then
  Xvfb $display -screen 0 1440x900x24 >/tmp/td-xvfb.log 2>&1 &
  sleep 2
  if [ "$desktop" = xfce ]; then as_user dbus-run-session -- xfce4-session >/tmp/td-xfce.log 2>&1 &
  else as_user dbus-run-session -- xfwm4 >/tmp/td-xfwm4.log 2>&1 &
  fi
  sleep 8
fi
if [ "$desktop" = xfce ]; then
  for i in $(seq 1 20); do pgrep -u "$user" -x xfwm4 >/dev/null && break; sleep 1; done
  pgrep -u "$user" -x xfwm4 >/dev/null || { as_user xfwm4 --replace >/tmp/td-xfwm4.log 2>&1 & sleep 4; }
fi
window() { as_user xdotool search --onlyvisible --class "$1" 2>/dev/null | tail -n 1 || true; }
wait_window() { local w=""; for i in $(seq 1 "${2:-40}"); do w=$(window "$1"); [ -n "$w" ] && { echo "$w"; return 0; }; sleep 1; done; return 1; }
focus() { as_user xdotool windowactivate --sync "$1" >/dev/null 2>&1 || true; as_user xdotool windowfocus --sync "$1" >/dev/null 2>&1 || true; sleep 1; }
before=$(as_user xdotool search --onlyvisible --name . 2>/dev/null | sort || true)

launcher=$(ls "$downloads"/Install-Transport-Desk*.desktop | head -n 1)
script=$(ls "$downloads"/install-transport-desk*.sh | head -n 1)
case "$desktop" in
  xfce)
    as_user dbus-launch thunar "$downloads" >/tmp/td-thunar.log 2>&1 &
    w=$(wait_window Thunar) || fail "Thunar did not open"; focus "$w"; sleep 2
    # Thunar lists "Install-Transport-Desk.desktop" first (names sorted without case); double-click = Enter.
    as_user xdotool key Home; sleep 0.5; shot 1-downloads
    as_user xdotool key Return; sleep 3; shot 2-untrusted-launcher
    as_user xdotool key alt+l   # "Launch Anyway"
    ;;
  kde)
    as_user dbus-launch dolphin --select "$launcher" >/tmp/td-dolphin.log 2>&1 &
    w=$(wait_window dolphin 60) || fail "Dolphin did not open"; focus "$w"; sleep 2; shot 1-downloads
    as_user xdotool key Return; sleep 3; shot 2-what-to-do
    as_user xdotool key alt+e; sleep 3; shot 3-warning   # "Execute" (a downloaded launcher is not marked executable)
    as_user xdotool key alt+o   # "Continue" in "This will start the program: Install Transport Desk"
    ;;
  gnome)
    # The person's step in Properties ("Executable as Program"), which GNOME needs before it offers Run as a Program.
    as_user chmod u+x "$script"
    as_user dbus-launch nautilus --select "$script" >/tmp/td-nautilus.log 2>&1 &
    w=$(wait_window nautilus 60) || fail "GNOME Files did not open"; focus "$w"; sleep 3; shot 1-downloads
    read -r x y < <(python3 "$(dirname "$0")/find-selected.py" "$shots/install-$desktop-1-downloads.png") || fail "the selected file was not found on screen"
    as_user xdotool mousemove "$x" "$y" click 3; sleep 2; shot 2-menu
    # The menu: Open With <editor>, Open With..., Run as a Program (third item, below the pointer).
    as_user xdotool mousemove $((x + 75)) $((y + 87)) click 1
    ;;
  *) fail "unknown desktop $desktop" ;;
esac

# The installer's terminal window: type the real password there. The terminal is the new window that is not the file
# manager (its title differs between terminal programs, for example "Terminal" or "tduser@host: ~/Downloads").
term=""
for i in $(seq 1 60); do
  now=$(as_user xdotool search --onlyvisible --name . 2>/dev/null | sort || true)
  for id in $(comm -13 <(echo "$before") <(echo "$now")); do
    class=$(as_user xprop -id "$id" WM_CLASS 2>/dev/null | tr 'A-Z' 'a-z' || true)
    case "$class" in *terminal*|*konsole*|*xterm*) term=$id ;; esac
  done
  [ -n "$term" ] && break
  sleep 1
done
[ -n "$term" ] || fail "no terminal window opened"
# GNOME opens the terminal before the shell is ready, and Xfwm may leave keyboard
# focus on the file manager. Wait, click the terminal content, verify active window,
# and submit option 1 through actual keyboard input. Never send it after sudo starts.
echo "Terminal window $term: $(as_user xdotool getwindowname "$term" 2>/dev/null) / $(as_user xprop -id "$term" WM_CLASS 2>/dev/null)"
sleep 3
for attempt in 1 2 3; do
  grep -q "Administrator permission is required" "$log" 2>/dev/null && break
  focus "$term"
  as_user xdotool mousemove --window "$term" 100 160 click 1
  sleep 1
  active=$(as_user xdotool getactivewindow 2>/dev/null || true)
  echo "Select install attempt $attempt: active window $active (terminal $term)"
  [ "$active" = "$term" ] || continue
  shot "3-menu-$attempt"
  as_user xdotool type --clearmodifiers --delay 80 '1'
  sleep 0.3
  as_user xdotool key --clearmodifiers Return
  for i in $(seq 1 10); do grep -q "Administrator permission is required" "$log" 2>/dev/null && break 2; sleep 1; done
done
grep -q "Administrator permission is required" "$log" || fail "the installer did not ask for the password"
sleep 2
# Type the password into the terminal once it has the keyboard; check that the installer went on, try again if not.
for attempt in 1 2 3; do
  for f in $(seq 1 10); do
    focus "$term"
    eval "$(as_user xdotool getwindowgeometry --shell "$term" 2>/dev/null)" || true
    [ -n "${WIDTH:-}" ] && as_user xdotool mousemove $((X + WIDTH / 2)) $((Y + HEIGHT / 2)) click 1
    [ "$(as_user xdotool getactivewindow 2>/dev/null)" = "$term" ] && break
    sleep 1
  done
  echo "Attempt $attempt: active window $(as_user xdotool getactivewindow 2>/dev/null) (terminal $term)"
  shot "3-password-$attempt"
  as_user xdotool type --delay 60 "$password"; as_user xdotool key Return
  for i in $(seq 1 60); do grep -qE '^=== TD SERVICE INTEGRATION:' "$log" 2>/dev/null && break 2; sleep 1; done
done
for i in $(seq 1 600); do grep -qE '^(PACKAGES INSTALLED|PACKAGE INSTALLATION COMPLETE|SERVICE ADOPTION COMPLETE|MANAGED UPGRADE COMPLETE|REPEAT INSTALL PASSED|ERROR:)' "$log" 2>/dev/null && break; sleep 1; done
sleep 2; shot 4-result
grep -qE '^(PACKAGES INSTALLED|PACKAGE INSTALLATION COMPLETE|SERVICE ADOPTION COMPLETE|MANAGED UPGRADE COMPLETE|REPEAT INSTALL PASSED)' "$log" || fail "the installer did not finish with INSTALLED"
focus "$term"; as_user xdotool key Return; sleep 2
echo "----- installer window text (log) -----"; cat "$log"; echo "---------------------------------------"
echo "PASS ($desktop) the Install Transport Desk launcher installed TD as $user: started from the file manager, password typed in the terminal window"
