#!/bin/bash
# Transport Desk @VERSION@ installer for Linux (Ubuntu and other Debian-based systems, AMD64 and ARM64).
#
# Start it with the "Install Transport Desk" launcher next to it (double-click), or with right-click > Run as a Program.
# It works the same on every desktop and on remote screens: everything happens in a terminal window, which asks for
# the administrator password itself (no graphical installer, no password window needed).
#
# What it does:
#   1. Finds the TD @VERSION@ packages for this computer (AMD64 or ARM64) in this folder: TD Server, TD Client,
#      TD Simulator and TD Owner, whichever were downloaded. Other files are ignored.
#   2. Installs or upgrades them with apt (Ubuntu's own installer). A running TD app is stopped first by the package.
#   3. Puts a shortcut for each installed TD app on the desktop.
#   4. Moves the TD files it used into the folder TD-@VERSION@ next to them, so Downloads stays clean.
# It always ends with a plain result or a plain error, and waits for Enter so the window does not just disappear.
set -uo pipefail

VERSION='@VERSION@'            # shown to people, for example 0.5.7.7
PACKAGE_VERSION='@PACKAGE_VERSION@'   # inside the packages, for example 0.5.7+7
APPS=(Server Client Simulator Owner)

# Started without a terminal (for example Run as a Program): open one, so the password can be typed and the result read.
if [ ! -t 0 ] || [ ! -t 1 ]; then
  self=$(readlink -f "$0")
  for t in x-terminal-emulator gnome-terminal konsole xfce4-terminal mate-terminal lxterminal xterm; do
    command -v "$t" >/dev/null 2>&1 || continue
    case "$t" in
      gnome-terminal) exec "$t" -- bash "$self" ;;
      xfce4-terminal|mate-terminal) exec "$t" -x bash "$self" ;;
      *) exec "$t" -e bash "$self" ;;
    esac
  done
  command -v notify-send >/dev/null && notify-send "Transport Desk" "No terminal window program was found. Open a terminal and run: bash '$self'"
  exit 1
fi

# Everything shown here is also kept in a log, for support: ~/.cache/transport-desk/install.log
log="${XDG_CACHE_HOME:-$HOME/.cache}/transport-desk/install.log"
mkdir -p "$(dirname "$log")" 2>/dev/null && exec > >(tee -a "$log") 2>&1
printf '\n== %s ==\n' "$(date '+%Y-%m-%d %H:%M:%S')"

say() { printf '%s\n' "$*"; }
finish() { say ""; read -r -p "Press Enter to close this window. " _ || true; exit "${1:-0}"; }
fail() { say ""; say "NOT INSTALLED: $*"; say "Nothing else was changed."; finish 1; }

here=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
cd "$here" || fail "The folder $here cannot be opened."

say "Transport Desk $VERSION installer"
say "=================================="
say ""

command -v dpkg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1 \
  || fail "This computer does not use Debian packages (apt). This installer is for Ubuntu and other Debian-based Linux."
arch=$(dpkg --print-architecture)
case "$arch" in
  amd64) other=arm64; kind="AMD64 (Intel or AMD processor)" ;;
  arm64) other=amd64; kind="ARM64 (ARM processor)" ;;
  *) fail "This computer is $arch. Transport Desk is made for AMD64 and ARM64 computers." ;;
esac

# The newest download of each app for this computer (browsers name a second download "... (1).deb").
found=()
for app in "${APPS[@]}"; do
  f=$(ls -t -- TD-"$app"_"$PACKAGE_VERSION"_"$arch"*.deb 2>/dev/null | head -n 1 || true)
  [ -n "$f" ] && found+=("$f")
done
if [ "${#found[@]}" -eq 0 ]; then
  if ls -- TD-*_"$PACKAGE_VERSION"_"$other"*.deb >/dev/null 2>&1; then
    fail "The TD files in $here are for $other computers, but this computer is $kind. Download the Linux $( [ "$arch" = amd64 ] && echo AMD64 || echo ARM64 ) files."
  fi
  fail "No Transport Desk $VERSION files for this computer were found in $here. Download them (for example TD-Server_${PACKAGE_VERSION}_${arch}.deb) into this folder, then start the installer again."
fi

say "This computer: $kind"
say "Found in $here:"
for f in "${found[@]}"; do say "  $f"; done
say ""

# Administrator rights: the password is typed here, in this window.
if [ "$(id -u)" -ne 0 ]; then
  say "Installing needs administrator rights. Type the password of $(id -un) and press Enter."
  say "(Nothing is shown while you type the password.)"
  sudo -v || fail "The administrator password was not accepted, or the account $(id -un) may not install software. Ask the administrator of this computer to add $(id -un) to the 'sudo' group, or to run this installer."
  SUDO=sudo
else
  SUDO=
fi

say ""
say "Installing (a running TD app is stopped first; start it again afterwards)..."
paths=(); for f in "${found[@]}"; do paths+=("./$f"); done
if ! $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y "${paths[@]}" </dev/null; then
  fail "apt could not install the packages (see the messages above). If another installation is running, wait for it to finish and start the installer again."
fi

# Check what is installed now.
installed=()
for f in "${found[@]}"; do
  pkg=$(dpkg-deb -f "$f" Package 2>/dev/null)
  v=$(dpkg-query -W -f='${Version} ${db:Status-Status}' "$pkg" 2>/dev/null || true)
  [ "$v" = "$PACKAGE_VERSION installed" ] || fail "$pkg is not installed as $PACKAGE_VERSION (it shows: ${v:-nothing})."
  installed+=("$pkg")
done

# A desktop shortcut for each installed app (a copy of its menu entry), marked as trusted where the desktop supports it.
desktop=$(xdg-user-dir DESKTOP 2>/dev/null || true); [ -n "$desktop" ] && [ "$desktop" != "$HOME" ] || desktop="$HOME/Desktop"
mkdir -p "$desktop"
shortcuts=()
for pkg in "${installed[@]}"; do
  entry=$(dpkg -L "$pkg" 2>/dev/null | grep '^/usr/share/applications/.*\.desktop$' | head -n 1 || true)
  [ -n "$entry" ] || continue
  target="$desktop/$(basename "$entry")"
  cp -f "$entry" "$target" && chmod 755 "$target" || continue
  if command -v gio >/dev/null 2>&1; then
    gio set "$target" metadata::trusted true 2>/dev/null || true                                   # GNOME desktop icons
    gio set -t string "$target" metadata::xfce-exe-checksum "$(sha256sum "$target" | cut -d' ' -f1)" 2>/dev/null || true   # XFCE
  fi
  shortcuts+=("$(basename "$entry" .desktop)")
done

# Tidy up: the TD files used here go into TD-<version> next to them (the launcher and this script too).
tidy="$here/TD-$VERSION"
mkdir -p "$tidy"
for f in TD-*_"$PACKAGE_VERSION"_*.deb; do [ -e "$f" ] && mv -f -- "$f" "$tidy/" 2>/dev/null || true; done   # also older downloads of the same files
for f in Install-Transport-Desk*.desktop install-transport-desk*.sh; do [ -e "$f" ] && mv -f -- "$f" "$tidy/" 2>/dev/null || true; done

say ""
say "INSTALLED: Transport Desk $VERSION"
for pkg in "${installed[@]}"; do say "  $pkg $PACKAGE_VERSION"; done
[ "${#shortcuts[@]}" -gt 0 ] && say "Desktop shortcuts: ${shortcuts[*]} (in $desktop)"
say "The installation files were moved to $tidy"
say ""
say "Start the TD apps from the desktop shortcuts or the applications menu."
finish 0
