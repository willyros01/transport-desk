#!/usr/bin/env bash
set -euo pipefail
app="$1"
component="$2"
payload="$app/Contents/Resources/payload"
for arch in arm64 x64; do
  node="$payload/runtime/$arch/node"
  test -x "$node"
  codesign --verify --strict "$node"
  codesign -d --entitlements :- "$node" 2>/dev/null | grep -q 'com.apple.security.cs.allow-jit'
  "$node" -e 'let f=new Function("x","return x+1"); for(let i=0;i<100000;i++) if(f(i)!==i+1) process.exit(1); if(process.arch!==process.argv[1]) process.exit(2)' "$arch"
  output=$(printf '{}' | "$node" "$payload/control.cjs" inspect)
  printf '%s' "$output" | "$node" -e 'const fs=require("fs");if(JSON.parse(fs.readFileSync(0,"utf8")).component!==process.argv[1])process.exit(1)' "$component"
  echo "PASS: signed $component $arch runtime"
done
