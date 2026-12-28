#!/bin/bash
# Transport Desk @VERSION@ Linux installer and uninstaller (service integration revision 2).
# Launch using the existing Install Transport Desk desktop file. Matching .deb files are optional for already-installed components.
# No credentials, keys, host addresses or customer data are embedded.
# Default: --plan. Use --install to install, upgrade, or adopt.
# --uninstall-plan previews removal; --uninstall --confirm-remove removes packages and services.
# --undo removes service integration only. All user data is retained.
# Run via sudo as the intended TD account, or pass --user ACCOUNT.
# --packages DIR selects the local directory containing the verified packages.
set -Eeuo pipefail
umask 077
VERSION='@VERSION@'
PACKAGE_VERSION='@PACKAGE_VERSION@'
if [[ "$PACKAGE_VERSION" != '0.5.7+8' ]]; then echo "Release package hashes must be updated before using this installer."; exit 1; fi
# Existing launcher starts this script with no arguments. Never require shell commands.
if [[ $# == 0 ]]; then
 self=$(readlink -f "$0")
 here=$(dirname "$self")
 if [[ ! -t 0 || ! -t 1 ]]; then
  for t in x-terminal-emulator gnome-terminal konsole xfce4-terminal mate-terminal lxterminal xterm; do
   command -v "$t" >/dev/null 2>&1 || continue
   case "$t" in
    gnome-terminal) exec "$t" -- bash "$self";;
    xfce4-terminal|mate-terminal) exec "$t" -x bash "$self";;
    *) exec "$t" -e bash "$self";;
   esac
  done
  command -v notify-send >/dev/null && notify-send "Transport Desk" "No terminal application found."
  exit 1
 fi
 finish(){ local rc=$1; printf '\nPress Enter to close this window. '; read -r _ || true; exit "$rc"; }
 printf '\nTRANSPORT DESK %s\n=======================\n\n' "$VERSION"
 printf '1. Install / Upgrade TD\n2. Uninstall TD (keep all data and licensing)\n3. Cancel\n\n'
 read -r -p 'Select 1, 2 or 3: ' choice || finish 0
 case "$choice" in 1) action=--install;; 2) action=--uninstall-plan;; 3|'') finish 0;; *) echo "Invalid selection. No changes made."; finish 1;; esac
 account=$(id -un)
 [[ $account != root ]] || { echo "Open this installer as your normal desktop user, not root."; finish 1; }
 logdir="${XDG_CACHE_HOME:-$HOME/.cache}/transport-desk"
 mkdir -p "$logdir"; log="$logdir/install.log"
 printf '\n=== %s ===\n' "$(date)" | tee -a "$log"
 echo "Administrator permission is required. Enter your Linux password if requested." | tee -a "$log"
 sudo -v || finish 1
 if [[ $action == --uninstall-plan ]]; then
  sudo bash "$self" --uninstall-plan --user "$account" --packages "$here" 2>&1 | tee -a "$log" || finish 1
  printf '\nClose all TD desktop windows and ensure no transactions or restores are active.\n'
  printf 'All TD packages and owned services will be removed. Data, keys and private backups will be retained.\n'
  read -r -p 'Type REMOVE to confirm uninstallation, or press Enter to cancel: ' yes || finish 0
  [[ $yes == REMOVE ]] || { echo "Cancelled. No changes made."; finish 0; }
  sudo bash "$self" --uninstall --confirm-remove --user "$account" --packages "$here" 2>&1 | tee -a "$log" || finish 1
 else
  sudo bash "$self" --install --user "$account" --packages "$here" 2>&1 | tee -a "$log" || finish 1
 fi
 echo "Log: $log"
 echo "Keep this installer and launcher for future installation or removal."
 finish 0
fi
mode=--plan
case "${1:-}" in --plan|--install|--apply|--undo|--uninstall-plan|--uninstall) mode=$1; shift;; --help|-h) sed -n '2,10p' "$0"; exit;; esac
[[ $mode != --apply ]] || mode=--install
account=${SUDO_USER:-}
packages=""
confirm=0
while (($#)); do
 case "$1" in
  --user) [[ $# -ge 2 ]] || exit 2; account=$2; shift 2;;
  --packages) [[ $# -ge 2 ]] || exit 2; packages=$2; shift 2;;
  --confirm-remove) confirm=1; shift;;
  *) echo "Unknown argument: $1"; exit 2;;
 esac
done
die(){ echo "ERROR: $*" >&2; exit 1; }
[[ $(id -u) == 0 ]] || die "Run with sudo."
arch=$(dpkg --print-architecture)
case "$arch" in amd64) nodearch=x64;; arm64) nodearch=arm64;; *) die "Unsupported CPU architecture.";; esac
[[ $account =~ ^[a-z_][a-z0-9_-]*$ && $account != root ]] || die "Specify the non-root TD account with --user."
entry=$(getent passwd "$account") || die "Unknown TD account."
uid=$(cut -d: -f3 <<<"$entry")
[[ $uid =~ ^[0-9]+$ ]] && (( uid >= 1000 && uid != 65534 )) || die "Use a normal TD login account."
home=$(cut -d: -f6 <<<"$entry")
group=$(id -gn "$account")
[[ $home =~ ^/[a-zA-Z0-9_./-]+$ && $home != / && $group =~ ^[a-z_][a-z0-9_-]*$ ]] || die "Unsupported home or group."
[[ -d "$home" && ! -L "$home" ]] || die "TD home directory missing or linked."
packages=${packages:-$home/Downloads}
version=$PACKAGE_VERSION
cs=(simulator server client)
reverse=(client server simulator)
units=(td-simulator.service td-server.service td-client.service)
wrapper=/usr/local/sbin/td-cloud-control
state=/var/lib/td-cloud-systemd
marker=$state/managed
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
title(){ case "$1" in simulator) echo Simulator;; server) echo Server;; client) echo Client;; esac; }
ctl(){
 local c=$1 action=$2 p prefix=service
 [[ $c != simulator ]] || prefix=sim
 p="/usr/lib/TD-$(title "$c")/payload"
 runuser -u "$account" -- env HOME="$home" "$p/runtime/$nodearch/node" "$p/control.cjs" "$prefix-$action" </dev/null 9>&-
}
status_ok(){
 local c=$1 p result
 p="/usr/lib/TD-$(title "$c")/payload"
 result=$(ctl "$c" status) || return 1
 printf '%s' "$result" | "$p/runtime/$nodearch/node" -e 'const s=JSON.parse(require("fs").readFileSync(0,"utf8"));if(!s.running||s.warning||!Number.isInteger(s.pid))process.exit(1);console.log(s.pid)'
}
no_pending(){
 [[ ! -e "$home/.transportdesk-cs/td-restore.pending" && ! -e "$home/.transportdesk-cs/td-restore.journal" ]] || die "A restore is pending. Complete it before this change."
}
cat > "$tmp/td-cloud-control" <<'WRAPPER'
#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
c=$1; action=$2
case "$c" in
 simulator) title=Simulator; prefix=sim; root=$HOME/.td-rfc-lab;;
 server) title=Server; prefix=service; root=$HOME/.transportdesk-cs;;
 client) title=Client; prefix=service; root=$HOME/.transportdesk-client;;
 *) exit 2;;
esac
p="/usr/lib/TD-$title/payload"
node="$p/runtime/x64/node"
ctl(){ "$node" "$p/control.cjs" "$prefix-$1" </dev/null; }
# Reject any live worker belonging to another service or desktop session.
owned_status(){
 printf '%s' "$1" | "$node" -e '
 const fs=require("fs"),s=JSON.parse(fs.readFileSync(0,"utf8"));
 const own=fs.readFileSync("/proc/self/cgroup","utf8");
 for(const pid of new Set([s.pid,...(s.processes||[]).map(x=>x.pid)])){
   if(!Number.isInteger(pid)||pid<2)continue;
   try{if(fs.readFileSync("/proc/"+pid+"/cgroup","utf8")!==own)process.exit(1)}
   catch(e){if(e.code!=="ENOENT"&&e.code!=="ESRCH")throw e}
 }'
}
before=$(ctl status)
owned_status "$before" || { echo "TD process belongs to another session; refusing to touch it." >&2; exit 1; }
if [[ $action == stop ]]; then
 ctl stop >/dev/null
 exit
fi
[[ $action == start ]] || exit 2
result=$(ctl start)
owned_status "$result"
# The Node launcher (rather than the replaceable network worker) is the main PID.
pid=$(printf '%s' "$result" | "$node" -e '
 const fs=require("fs"),path=require("path"),[c,root,p]=process.argv.slice(1);
 const s=JSON.parse(fs.readFileSync(0,"utf8"));
 if(!s.running||s.warning||!Number.isInteger(s.pid)||s.pid<2)process.exit(1);
 let pid=s.pid;
 if(c!=="simulator"){
   const r=JSON.parse(fs.readFileSync(path.join(root,"processes",c+".json"),"utf8"));
   if(r.pid!==s.pid||!Number.isInteger(r.launcher)||r.launcher<2)process.exit(1);
   pid=r.launcher;
   const argv=fs.readFileSync("/proc/"+pid+"/cmdline","utf8").split("\0");
   if(!argv.includes(path.join(p,"application","run.cjs")))process.exit(1);
 }
 if(fs.readFileSync("/proc/"+pid+"/cgroup","utf8")!==fs.readFileSync("/proc/self/cgroup","utf8"))process.exit(1);
 console.log(pid);
 ' "$c" "$root" "$p")
printf '%s\n' "$pid" > "/run/td-cloud-$c/main.pid"
echo "TD $c ready; supervised PID $pid"
WRAPPER
if [[ $arch == arm64 ]]; then sed -i "s|/runtime/x64/node|/runtime/arm64/node|g" "$tmp/td-cloud-control"; fi
chmod 755 "$tmp/td-cloud-control"
echo "=== TD SERVICE INTEGRATION: $mode ==="
if [[ $mode != --plan && $mode != --uninstall-plan ]]; then
 exec 9>/run/lock/td-cloud-integration.lock
 flock -n 9 || die "Another integration operation is active."
fi
present=0
for c in "${cs[@]}"; do
 t=$(title "$c")
 after="network-online.target tailscaled.service"
 case "$c" in server) after+=" td-simulator.service";; client) after+=" td-server.service";; esac
 p="/usr/lib/TD-$t/payload"

 cat > "$tmp/td-$c.service" <<UNIT
[Unit]
Description=Transport Desk $t (managed cloud service)
Wants=network-online.target
After=$after
StartLimitIntervalSec=180
StartLimitBurst=4

[Service]
Type=forking
User=$account
Group=$group
Environment=HOME=$home
WorkingDirectory=$home
RuntimeDirectory=td-cloud-$c
RuntimeDirectoryMode=0700
PIDFile=/run/td-cloud-$c/main.pid
ExecStart=$wrapper $c start
ExecStop=$wrapper $c stop
TimeoutStartSec=90
TimeoutStopSec=60
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
 unit="td-$c.service"; file="/etc/systemd/system/$unit"
 actual=$(systemctl show "$unit" -p FragmentPath --value 2>/dev/null || true)
 dropins=$(systemctl show "$unit" -p DropInPaths --value 2>/dev/null || true)
 [[ -z "$dropins" ]] || die "$unit has existing overrides; refusing to change it."
 if [[ -e "$file" || -L "$file" ]]; then
  [[ ! -L "$file" && -f "$marker" && ! -L "$marker" && "$actual" == "$file" ]] || die "Unrecognized unit $unit."
  cmp -s "$file" "$tmp/$unit" || die "Unit differs: $unit."
  present=$((present+1))
  echo "$unit: matching registration; reuse."
 else
  [[ -z "$actual" ]] || die "Existing unit $unit is not owned by this installer."
  if [[ $mode == --uninstall* || $mode == --undo ]]; then echo "$unit: not registered."; else echo "$unit: would register."; fi
 fi
done
[[ ! -L "$state" && ! -L "$wrapper" && ! -L "$marker" ]] || die "Unexpected symlink."
if (( present )); then
 [[ $present == 3 && -f "$wrapper" && -f "$marker" ]] || die "Partial installation; no changes."
 cmp -s "$wrapper" "$tmp/td-cloud-control" || die "Existing wrapper differs."
else
 [[ ! -e "$wrapper" && ! -e "$marker" ]] || die "Unexpected pre-existing integration files."
fi
# Pin the approved package hashes. Only use authentic packages decrypted by Cuberoot.
declare -A sha=(
 [server]=@HASH_SERVER@
 [client]=@HASH_CLIENT@
 [simulator]=@HASH_SIMULATOR@
 [owner]=@HASH_OWNER@
)
[[ "$arch" == '@ARCH@' ]] || die "Download the installer for $arch."
for hash in "${sha[@]}"; do [[ $hash =~ ^[0-9a-f]{64}$ ]] || die "Release package hashes are missing."; done
roles=(simulator server client owner)
# Browser duplicate downloads have a suffix such as " (1).deb".
# Search the installer folder and original installer archive folder. Only accepted hashes are used.
find_package(){
 local c=$1 d f expected="TD-${1^}_${version}_${arch}"
 for d in "$packages" "$packages/TD-$VERSION" "$home/Downloads" "$home/Downloads/TD-$VERSION"; do
  [[ -d "$d" ]] || continue
  for f in "$d/$expected.deb" "$d/$expected "*".deb"; do
   [[ -f "$f" && ! -L "$f" ]] || continue
   printf '%s\n' "$f"; return
  done
 done
 return 1
}
declare -A selected=()
installed=()
needed=()
declare -A have=()
for c in "${roles[@]}"; do
 v=$(dpkg-query -W -f='${db:Status-Status} ${Version}' "td-$c" 2>/dev/null || true)
 if [[ $v == 'installed '* ]]; then
  have[$c]=${v#installed }
  installed+=("td-$c")
  echo "td-$c: installed ${have[$c]}"
 elif [[ -n $v && $v != 'config-files '* && $v != 'not-installed '* ]]; then
  die "td-$c is in an incomplete package state: $v"
 else
  echo "td-$c: not installed"
 fi
 if [[ $mode == --install || $mode == --plan ]]; then
  if [[ -n ${have[$c]:-} ]] && dpkg --compare-versions "${have[$c]}" gt "$version"; then die "Refusing to downgrade td-$c."; fi
  if f=$(find_package "$c"); then
   selected[$c]=$f
   if [[ ${have[$c]:-} != "$version" ]]; then
    needed+=("$c")
    echo "td-$c: would install $version from $f"
   fi
  elif [[ -n ${have[$c]:-} && ${have[$c]} != "$version" ]]; then
   echo "td-$c: older installed version retained; download its new package to upgrade."
  fi
 fi
done
if [[ $mode == --plan || $mode == --uninstall-plan ]]; then
 if [[ $mode == --uninstall-plan ]]; then
  echo "Would stop/remove the owned units and remove installed TD packages: ${installed[*]:-none}."
  echo "Would first create a private backup. All TD user data, licences, Ubuntu, SAP and remote access remain."
 fi
 echo "DRY RUN COMPLETE — no changes."
 exit
fi
no_pending
# Snapshots stay root-private. No secret data is uploaded.
snapshot(){
 local label=$1 d bytes available
 local dirs=()
 for d in .transportdesk-cs .transportdesk-client .td-rfc-lab .transportdesk-owner; do
  [[ ! -L "$home/$d" ]] || die "Refusing linked TD directory $d."
  [[ ! -e "$home/$d" || -d "$home/$d" ]] || die "Invalid TD directory $d."
  [[ ! -d "$home/$d" ]] || dirs+=("$d")
 done
 (( ${#dirs[@]} )) || { echo "No existing TD data to archive."; return; }
 install -d -m 700 "$state"
 [[ $(stat -c '%u:%a' "$state") == 0:700 ]] || die "Backup directory permissions unexpected."
 backup="$state/$label-$(date -u +%Y%m%dT%H%M%SZ)-$$.tar.gz"
 bytes=$(du -sb "${dirs[@]/#/$home/}" | awk '{s+=$1} END {print s+0}')
 available=$(df -B1 --output=avail "$state" | tail -1)
 (( available > bytes + 104857600 )) || die "Not enough space for TD backup."
 tar -C "$home" -czf "$backup.partial" -- "${dirs[@]}"
 tar -tzf "$backup.partial" >/dev/null
 mv "$backup.partial" "$backup"
 echo "Snapshot verified: $backup"
}
# Detect any installed TD program running, including a GUI controller.
# Process arguments are checked against exact package payload paths or executable paths.
assert_no_td_processes(){
 local d cmd exe c p ignore_owned=${1:-}
 for d in /proc/[0-9]*; do
  if [[ $ignore_owned == ignore-owned ]] && grep -Eq "^0::/system.slice/td-(simulator|server|client)\.service$" "$d/cgroup" 2>/dev/null; then continue; fi
  exe=$(readlink "$d/exe" 2>/dev/null || true)
  cmd=$(tr '\0' '\n' 2>/dev/null < "$d/cmdline" || true)
  for c in "${roles[@]}"; do
   p="/usr/lib/TD-${c^}/payload/"
   if [[ $exe == "$p"* || $exe == "/usr/bin/td-$c" ]] || grep -Eq "^/usr/lib/TD-${c^}/payload/|^/usr/bin/td-$c$" <<<"$cmd"; then
    die "TD $c is still running. Close its desktop window and stop its service first."
   fi
  done
 done
}
remove_integration(){
 for c in "${reverse[@]}"; do systemctl stop "td-$c.service"; done
 systemctl disable "${units[@]}"
 for u in "${units[@]}"; do rm -- "/etc/systemd/system/$u"; done
 rm -- "$wrapper" "$marker"
 systemctl daemon-reload
}
if [[ $mode == --uninstall ]]; then
 (( confirm )) || die "Removal requires --confirm-remove. Use --uninstall-plan first."
 if (( ${#installed[@]} == 0 && present == 0 )); then echo "Already uninstalled; no changes."; exit; fi
 # Only this supported version is removable by this revision.
 for c in "${roles[@]}"; do [[ -z ${have[$c]:-} || ${have[$c]} == "$version" ]] || die "Unsupported installed version for td-$c."; done
 if (( ${#installed[@]} )); then
  plan=$(apt-get -s --no-auto-remove remove "${installed[@]}") || die "APT removal preview failed."
  while read -r action pkg rest; do
   case "$action" in
    Remv) [[ " ${installed[*]} " == *" ${pkg%%:*} "* ]] || die "APT would remove an unrelated package: $pkg";;
    Inst|Conf|Purg) die "Unexpected APT operation: $action $pkg";;
   esac
  done <<<"$plan"
 fi
 if (( present )); then
  assert_no_td_processes ignore-owned
  for c in "${reverse[@]}"; do systemctl stop "td-$c.service"; done
 fi
 # Refuse removal if desktop/controller processes still exist.
 # On failure leave stopped services registered, so systemctl start can recover.
 assert_no_td_processes
 snapshot pre-uninstall
 if (( present )); then remove_integration; fi
 # Only remove shortcuts that still match the package's menu entry, never user-created ones.
 for pkg in "${installed[@]}"; do
  while IFS= read -r f; do
   [[ $f == /usr/share/applications/*.desktop && -f $f ]] || continue
   target="$home/Desktop/${f##*/}"
   if [[ -f "$target" && ! -L "$target" ]] && cmp -s "$target" "$f"; then
    runuser -u "$account" -- rm -- "$target"
   fi
  done < <(dpkg-query -L "$pkg")
 done
 if (( ${#installed[@]} )); then
  apt-get -y --no-auto-remove --no-install-recommends remove "${installed[@]}" </dev/null 9>&- || die "APT removal failed; backup retained; inspect package status."
 fi
 for c in "${roles[@]}"; do
  [[ $(dpkg-query -W -f='${db:Status-Status}' "td-$c" 2>/dev/null || true) != installed ]] || die "td-$c still installed."
 done
 echo "UNINSTALL COMPLETE — packages and owned services removed. TD data, licensing and backups retained."
 echo "To reinstall, use --install with the same TD account and the original Cuberoot packages."
 exit
fi
if [[ $mode == --undo ]]; then
 if (( !present )); then echo "Already removed. No changes."; exit; fi
 for c in "${reverse[@]}"; do systemctl stop "td-$c.service"; done
 systemctl disable "${units[@]}"
 for u in "${units[@]}"; do rm -- "/etc/systemd/system/$u"; done
 rm -- "$wrapper" "$marker"
 systemctl daemon-reload
 echo "SERVICE INTEGRATION REMOVED. TD packages, settings, licences and backup archives retained."
 echo "Use the TD desktop Start buttons in Simulator, Server, Client order to return to manual operation."
 exit
fi
# Existing managed installation: do not replace packages under live services.
if (( present && ${#needed[@]} )); then
 for c in "${cs[@]}"; do
  [[ ${have[$c]:-} == "$version" || -n ${selected[$c]:-} ]] || die "Download all matching Server, Client and Simulator packages before upgrading."
  systemctl is-enabled --quiet "td-$c.service" || die "Managed $c is disabled; no changes."
  systemctl is-active --quiet "td-$c.service" || die "Managed $c is not active; no changes."
 done
fi
if (( ${#needed[@]} )); then
 files=()
 # Stage verified packages into a root-only folder, preventing replacement after validation.
 for c in "${needed[@]}"; do
  f=${selected[$c]}
  [[ -f "$f" && ! -L "$f" ]] || die "Download the exact package $f from Cuberoot first."
  cp -- "$f" "$tmp/${f##*/}"
  f="$tmp/${f##*/}"
  [[ $(sha256sum "$f" | cut -d' ' -f1) == "${sha[$c]}" ]] || die "Package hash mismatch: ${f##*/}"
  [[ $(dpkg-deb -f "$f" Package) == "td-$c" && $(dpkg-deb -f "$f" Version) == "$version" && $(dpkg-deb -f "$f" Architecture) == "$arch" ]] || die "Wrong package metadata."
  files+=("$f")
 done
 plan=$(apt-get -s --no-remove install "${files[@]}") || die "APT installation preview failed."
 if grep -Eq '^(Remv|Purg) ' <<<"$plan"; then die "APT would remove existing software."; fi
 if (( present )); then
  assert_no_td_processes ignore-owned
  # Stop in dependency order, retaining existing registration. On any failure after package
  # replacement starts, leave services stopped rather than launch mixed binaries.
  for c in "${reverse[@]}"; do systemctl stop "td-$c.service"; done
 else
  for c in "${reverse[@]}"; do
   [[ -n ${have[$c]:-} ]] || continue
   if status_ok "$c" >/dev/null; then ctl "$c" stop >/dev/null || die "Could not stop $c. Close its desktop window."; fi
  done
 fi
 assert_no_td_processes
 snapshot pre-package-install
 apt-get -y --no-remove install "${files[@]}" </dev/null 9>&- || die "APT installation failed; previous TD data snapshot retained. Managed services remain stopped; repair package installation before starting."
 if (( present )); then
  for c in "${cs[@]}"; do
   [[ $(dpkg-query -W -f='${db:Status-Status} ${Version}' "td-$c") == "installed $version" ]] || die "Mixed package versions; services remain stopped."
  done
  for c in "${cs[@]}"; do
   if ! systemctl start "td-$c.service" || ! status_ok "$c" >/dev/null; then
    for stop in "${reverse[@]}"; do systemctl stop "td-$stop.service" || true; done
    die "Upgrade readiness failed; all managed services stopped, previous data snapshot retained."
   fi
  done
  printf '%s\n' "$VERSION" > "$marker"
 fi
 echo "Verified package installation completed."
fi
# Restore the original installer's desktop shortcuts for newly installed packages.
# Never overwrite a pre-existing customized shortcut.
for c in "${needed[@]}"; do
 pkg="td-$c"
 [[ $(dpkg-query -W -f='${db:Status-Status} ${Version}' "$pkg") == "installed $version" ]] || die "Package $pkg did not install."
 entry=$(dpkg-query -L "$pkg" | grep '^/usr/share/applications/.*\.desktop$' | head -1 || true)
 [[ -n "$entry" && -f "$entry" ]] || continue
 desktop=$(runuser -u "$account" -- env HOME="$home" xdg-user-dir DESKTOP 2>/dev/null || true)
 [[ "$desktop" == "$home/"* ]] || desktop="$home/Desktop"
 runuser -u "$account" -- mkdir -p "$desktop"
 target="$desktop/${entry##*/}"
 if [[ ! -e "$target" && ! -L "$target" ]]; then
  runuser -u "$account" -- install -m 755 "$entry" "$target"
  if command -v gio >/dev/null; then runuser -u "$account" -- gio set "$target" metadata::trusted true 2>/dev/null || true; fi
 fi
done
# Standalone desktop client/owner/server installs remain supported.
# Cloud integration is only performed for a complete compatible simulator/server/client set.
complete=1
for c in "${cs[@]}"; do
 p="/usr/lib/TD-$(title "$c")/payload"
 if [[ $(dpkg-query -W -f='${db:Status-Status} ${Version}' "td-$c" 2>/dev/null || true) != "installed $version" ]]; then
  complete=0; continue
 fi
 [[ -x "$p/runtime/$nodearch/node" && -f "$p/control.cjs" ]] || die "Missing payload $c."
done
if (( !complete )); then
 (( !present )) || die "Managed installation has missing or incompatible package; no services changed."
 if (( ${#installed[@]} + ${#needed[@]} == 0 )); then die "No TD packages found. Download the appropriate packages beside the installer."; fi
 echo "PACKAGE INSTALLATION COMPLETE. Use the installed TD desktop applications."
 echo "Automatic cloud startup requires matching Simulator, Server and Client packages."
 exit
fi
# Optional owner is verified if installed.
if (( present )); then
 for c in "${cs[@]}"; do
  systemctl is-enabled --quiet "td-$c.service" || die "$c is disabled; leaving it unchanged."
  systemctl is-active --quiet "td-$c.service" || die "$c is not active; leaving it unchanged."
  pid=$(status_ok "$c") || die "$c is not healthy."
  grep -Fxq "0::/system.slice/td-$c.service" "/proc/$pid/cgroup" || die "$c is outside its service."
  echo "$c: active, enabled, healthy, correct cgroup."
 done
 if (( ${#needed[@]} )); then echo "MANAGED UPGRADE COMPLETE — matching packages and registered services active."; else echo "REPEAT INSTALL PASSED — no services restarted, no files changed."; fi
 exit
fi
# Fresh installation requires initial configuration or restore before services may run.
if [[ ! -f "$home/.transportdesk-cs/runtime.json" || ! -f "$home/.transportdesk-client/runtime.json" || ! -f "$home/.transportdesk-cs/data/activation.json" || ! -f "$home/.td-rfc-lab/state.json" ]]; then
 echo "PACKAGES INSTALLED — initial TD configuration or restore required."
 echo "Complete setup in the TD desktop apps, then run this same script with --install again."
 exit
fi
declare -A was_running=()
for c in "${cs[@]}"; do
 if status_ok "$c" >/dev/null; then was_running[$c]=1
 else
  p="/usr/lib/TD-$(title "$c")/payload"
  result=$(ctl "$c" status) || die "Unable to check $c."
  printf '%s' "$result" | "$p/runtime/$nodearch/node" -e 'const s=JSON.parse(require("fs").readFileSync(0,"utf8"));if(s.running||s.state!=="stopped"||s.stoppable||s.pid||s.processes?.length)process.exit(1)' || die "$c is not in a clean stopped state."
  was_running[$c]=0
 fi
done
dirs=(.transportdesk-cs .transportdesk-client .td-rfc-lab)
for d in "${dirs[@]}"; do [[ -d "$home/$d" && ! -L "$home/$d" ]] || die "Missing or linked TD directory $d."; done
if [[ -d "$home/.transportdesk-owner" && ! -L "$home/.transportdesk-owner" ]]; then dirs+=(.transportdesk-owner); fi
# Protect private TD data; this snapshot stays on the VM, does not transmit secrets.
install -d -m 700 "$state"
[[ $(stat -c '%u:%a' "$state") == 0:700 ]] || die "Backup directory permissions unexpected."
backup="$state/pre-adoption-$(date -u +%Y%m%dT%H%M%SZ)-$$.tar.gz"
bytes=$(du -sb "${dirs[@]/#/$home/}" | awk '{s+=$1} END {print s+0}')
available=$(df -B1 --output=avail "$state" | tail -1)
(( available > bytes + 104857600 )) || die "Not enough free space for rollback backup."
# Verify generated unit syntax before any service is stopped.
# systemd-analyze checks ExecStart's executable; use the temporary wrapper for validation.
mkdir "$tmp/verify"
for u in "${units[@]}"; do sed "s|$wrapper|$tmp/td-cloud-control|g" "$tmp/$u" > "$tmp/verify/$u"; done
systemd-analyze verify "${units[@]/#/$tmp/verify/}" || die "Unit validation failed."
changed=0
rollback(){
 local rc=$?
 trap - EXIT
 if (( rc && changed )); then
  echo "ADOPTION FAILED — returning TD to manual operation." >&2
  for c in "${reverse[@]}"; do systemctl stop "td-$c.service" >/dev/null 2>&1 || true; done
  systemctl disable "${units[@]}" >/dev/null 2>&1 || true
  for u in "${units[@]}"; do
   if cmp -s "$tmp/$u" "/etc/systemd/system/$u"; then rm -f "/etc/systemd/system/$u"; fi
  done
  if cmp -s "$tmp/td-cloud-control" "$wrapper"; then rm -f "$wrapper"; fi
  rm -f "$marker"
  systemctl daemon-reload || true
  for c in "${cs[@]}"; do
   if [[ ${was_running[$c]} == 1 ]] && ! status_ok "$c" >/dev/null 2>&1; then
    ctl "$c" start >/dev/null 2>&1 || echo "Manual recovery needed for $c." >&2
   fi
   if [[ ${was_running[$c]} == 1 ]]; then status_ok "$c" >/dev/null 2>&1 && echo "$c: running." || echo "$c: NOT RUNNING." >&2; fi
  done
  echo "No backup/data deletion performed. Snapshot (if completed): $backup" >&2
 fi
 rm -rf -- "$tmp"
 exit "$rc"
}
trap rollback EXIT
changed=1
echo "Stopping TD in reverse startup order (browser briefly unavailable)..."
for c in "${reverse[@]}"; do if [[ ${was_running[$c]} == 1 ]]; then ctl "$c" stop >/dev/null; fi; echo "$c: stopped."; done
no_pending
echo "Creating private rollback snapshot..."
tar -C "$home" -czf "$backup.partial" -- "${dirs[@]}"
tar -tzf "$backup.partial" >/dev/null
mv "$backup.partial" "$backup"
echo "Snapshot verified: $backup"
fingerprint(){
 for f in "$home/.transportdesk-cs/runtime.json" "$home/.transportdesk-client/runtime.json" "$home/.transportdesk-cs/data/activation.json"; do
  if [[ -f "$f" ]]; then sha256sum "$f"; fi
 done
 if [[ -d "$home/.transportdesk-owner" ]]; then
  find "$home/.transportdesk-owner" -type f -print0 | sort -z | xargs -0 -r sha256sum
 fi
}
fingerprint > "$tmp/before"
install -m 755 "$tmp/td-cloud-control" "$wrapper"
for u in "${units[@]}"; do install -m 644 "$tmp/$u" "/etc/systemd/system/$u"; done
printf '%s\n' "$VERSION" > "$marker"
systemctl daemon-reload
for c in "${cs[@]}"; do
 systemctl start "td-$c.service"
 pid=$(status_ok "$c") || die "$c failed its native readiness check."
 grep -Fxq "0::/system.slice/td-$c.service" "/proc/$pid/cgroup" || die "$c is outside its service."
 echo "$c: ready and isolated from VNC."
done
systemctl enable "${units[@]}"
# Do not misreport a success if a service exited shortly after starting.
sleep 5
for c in "${cs[@]}"; do
 systemctl is-active --quiet "td-$c.service"
 systemctl is-enabled --quiet "td-$c.service"
 pid=$(status_ok "$c")
 grep -Fxq "0::/system.slice/td-$c.service" "/proc/$pid/cgroup"
 echo "$c: active, enabled, healthy, correct cgroup."
done
fingerprint > "$tmp/after"
if cmp -s "$tmp/before" "$tmp/after"; then
 echo "CHECKED: Server/Client runtime config, activation and existing Owner files unchanged."
else
 echo "NOTICE: Native TD startup changed one or more checked files. Review before accepting the migration; original snapshot retained."
 echo "Service registration is active, but configuration-preservation verification DID NOT PASS."
 changed=0
 exit 3
fi
changed=0
echo "SERVICE ADOPTION COMPLETE — TD package version $version."
echo "Open the configured TD Client browser URL."
echo "Use systemctl to start/stop services, not the current desktop buttons."
