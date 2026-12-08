#!/bin/bash
# Source this helper from a launcher. Only the TD-owned runtime is installed.
td_ensure_node() {
  if command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' >/dev/null 2>&1; then return; fi
  local td_platform td_arch td_store td_checks td_name td_expected td_actual td_archive td_current
  case "$(uname -s)" in Darwin) td_platform=darwin;; Linux) td_platform=linux;; *) echo 'Install a supported Node.js 24 runtime for this operating system, then rerun this launcher.' >&2; return 1;; esac
  case "$(uname -m)" in x86_64|amd64) td_arch=x64;; arm64|aarch64) td_arch=arm64;; *) echo 'This CPU needs an IT-provided supported Node.js runtime.' >&2; return 1;; esac
  td_store="${TD_NODE_DIR:-$HOME/.local/share/transportdesk-node}"
  mkdir -p "$td_store" && chmod 700 "$td_store" || return 1
  if [[ -r "$td_store/current-version" ]]; then
    td_current=$(cat "$td_store/current-version")
    if [[ "$td_current" =~ ^node-v24\.[0-9]+\.[0-9]+-(darwin|linux)-(x64|arm64)$ ]] && [[ "$td_current" == *"-$td_platform-$td_arch" ]] && [[ -x "$td_store/$td_current/bin/node" ]]; then
      export PATH="$td_store/$td_current/bin:$PATH"
      if node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' >/dev/null 2>&1; then return; fi
    fi
  fi
  command -v curl >/dev/null || { echo 'curl is required to obtain the verified Node.js runtime.' >&2; return 1; }
  td_checks="$td_store/SHASUMS256.txt"
  echo 'Installing a private Node.js 24 runtime from nodejs.org. Existing system Node.js is unchanged.' >&2
  curl --fail --location --retry 2 --proto '=https' --tlsv1.2 --output "$td_checks" https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt || return 1
  td_name=$(awk -v suffix="-$td_platform-$td_arch.tar.gz" 'index($2,suffix) && substr($2,length($2)-length(suffix)+1)==suffix {print $2;exit}' "$td_checks")
  [[ "$td_name" =~ ^node-v24\.[0-9]+\.[0-9]+-(darwin|linux)-(x64|arm64)\.tar\.gz$ ]] || { echo 'No matching official Node.js 24 archive was found.' >&2; return 1; }
  td_expected=$(awk -v file="$td_name" '$2==file {print $1}' "$td_checks")
  td_archive="$td_store/$td_name"
  curl --fail --location --retry 2 --proto '=https' --tlsv1.2 --output "$td_archive" "https://nodejs.org/dist/latest-v24.x/$td_name" || return 1
  if command -v sha256sum >/dev/null; then td_actual=$(sha256sum "$td_archive" | awk '{print $1}'); else td_actual=$(shasum -a 256 "$td_archive" | awk '{print $1}'); fi
  [[ "$td_actual" == "$td_expected" ]] || { echo 'Node.js checksum did not match. The archive was not executed.' >&2; return 1; }
  tar -xzf "$td_archive" -C "$td_store" || return 1
  printf '%s\n' "${td_name%.tar.gz}" > "$td_store/current-version"
  chmod 600 "$td_store/current-version"
  export PATH="$td_store/${td_name%.tar.gz}/bin:$PATH"
  node --version
}
