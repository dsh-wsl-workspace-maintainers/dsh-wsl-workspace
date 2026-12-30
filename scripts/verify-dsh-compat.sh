#!/usr/bin/env bash
# Verify each release in its own DSH_HOME. Install, boot and check the
# plugin, then remove it and boot again to confirm the route disappeared.
# Keep every log and verdict under the announced base, including failures.
# Usage: scripts/verify-dsh-compat.sh <dsh-version> [more versions...]
set -uo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: $0 <dsh-version> [more versions...]" >&2
  exit 2
fi

BASE="${TEMP:-/tmp}/dsh-compat-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BASE"
# compat.yml uploads this exact directory. Announce it even on early RED exits.
echo "compat-base: $BASE"
PORT="${COMPAT_PORT:-3091}"
PLUGIN_API="http://127.0.0.1:${PORT}/wsl-workspace/api"
WEB_URL="http://127.0.0.1:${PORT}/"
# CI stages the unpacked tarball. Maintainers can test a registry release.
PLUGIN_NAME="dsh-wsl-workspace"
PLUGIN_REF="${PLUGIN_REF:-$PLUGIN_NAME}"

# curl already prints 000 on failed connections. Default only an empty result.
http_code() {
  local timeout=$1 code
  shift
  code="$(curl -s -o /dev/null -w '%{http_code}' --noproxy '*' --max-time "$timeout" "$@" 2>/dev/null)"
  printf '%s' "${code:-000}"
}

api_code() {
  http_code 5 -X POST "$PLUGIN_API" -H 'Content-Type: application/json' \
    -d '{"method":"listDistros","params":{}}'
}

verdict() {
  echo "$VERSION $1 ${2:-unknown}" >> "$BASE/verdicts.txt"
}

# Keep the PID in the caller, including when readiness fails. The web UI
# can answer 401 or redirect. Check plugin registration separately below.
boot() {
  node "$BIN" web --port "$PORT" --no-open > "$WORK/boot-$1.log" 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 60); do
    if [ "$(http_code 2 "$WEB_URL")" != "000" ]; then
      return 0
    fi
    sleep 2
  done
  return 1
}

reject_boot() {
  kill "$SERVER_PID" 2>/dev/null
  verdict "$1"
}

stop_server() {
  kill "$SERVER_PID" 2>/dev/null
  wait "$SERVER_PID" 2>/dev/null
}

for VERSION in "$@"; do
  echo "=============================================================="
  echo " verifying @deepseek-ai/dsh@$VERSION"
  echo "=============================================================="
  WORK="$BASE/$VERSION"
  mkdir -p "$WORK/pkg" "$WORK/dsh-home"
  DSH_HOME="$(cygpath -w "$WORK/dsh-home")"
  export DSH_HOME

  echo "[install] npm i @deepseek-ai/dsh@$VERSION"
  if ! (cd "$WORK/pkg" \
        && npm init -y >/dev/null 2>&1 \
        && npm i "@deepseek-ai/dsh@$VERSION" --no-audit --no-fund >/dev/null 2>&1); then
    echo "  ✖ harness installation failed"
    verdict INSTALL_FAIL
    continue
  fi
  BIN="$WORK/pkg/node_modules/@deepseek-ai/dsh/lib/bin.js"

  # pnpm links the real path. Stage beside dsh so optional peers resolve.
  ADD_REF="$PLUGIN_REF"
  SRC_UNIX="$(cygpath -u "$PLUGIN_REF" 2>/dev/null || printf '%s' "$PLUGIN_REF")"
  if [ -d "$SRC_UNIX" ]; then
    DEST="$WORK/pkg/node_modules/dsh-wsl-workspace"
    rm -rf "$DEST"
    mkdir -p "$WORK/pkg/node_modules"
    if ! cp -r "$SRC_UNIX" "$DEST"; then
      echo "  ✖ staging the plugin source into the case tree failed"
      verdict STAGE_FAIL
      continue
    fi
    ADD_REF="$(cygpath -w "$DEST")"
  fi

  echo "[install] dsh plugin --profile web add $ADD_REF"
  if ! node "$BIN" plugin --profile web add "$ADD_REF" > "$WORK/plugin-add.log" 2>&1; then
    echo "  ✖ plugin add failed (see $WORK/plugin-add.log)"
    verdict PLUGIN_ADD_FAIL
    continue
  fi
  grep -q 'dsh-wsl-workspace' "$WORK/dsh-home/profiles/web/package.json" \
    && echo "  ✔ profile manifest carries the plugin"

  echo "[start] booting web on :$PORT"
  if ! boot with-plugin; then
    echo "  ✖ server did not serve the web UI"
    reject_boot BOOT_FAIL
    continue
  fi
  echo "  ✔ web UI is up"
  # the plugin route registers while the server is still coming up — poll
  # for its 200 instead of taking one shot that races plugin loading
  CODE=000
  for _ in $(seq 1 20); do
    CODE="$(api_code)"
    [ "$CODE" = "200" ] && break
    sleep 2
  done
  if [ "$CODE" = "200" ]; then
    echo "  ✔ plugin route answers 200 (plugin loaded and registered)"
  else
    echo "  ✖ plugin route answered $CODE (expected 200)"
    reject_boot ROUTE_FAIL
    continue
  fi
  # Match the manual runtime.json and discover the actual Ubuntu name.
  # Create Linux directories before accessing the share (9P can lag).
  node -e 'const {writeFileSync}=require("node:fs");writeFileSync(process.argv[1],JSON.stringify({port:Number(process.argv[2]),version:process.argv[3],runId:process.argv[4],commit:process.argv[5]},null,2))' \
    "$WORK/runtime.json" "$PORT" "$VERSION" "$(git rev-parse --short HEAD)"
  COMPAT_DISTRO="${WSL_COMPAT_DISTRO:-$(wsl.exe -l -q 2>/dev/null | tr -d '\0' \
    | sed '/^\s*$/d' | grep -i -m1 ubuntu || true)}"
  if [ -z "$COMPAT_DISTRO" ]; then
    echo "  ! no WSL distribution found for the asserted API pass — NOT VERIFIED"
    verdict HOST_API_NOT_VERIFIED
  else
    # Keep the Linux default out of the environment. MSYS rewrites POSIX
    # values passed to native executables, corrupting the UNC path.
    COMPAT_LINUX=/tmp/dsh-wsl-compat
    wsl.exe -d "$COMPAT_DISTRO" -- bash -c \
      "mkdir -p '$COMPAT_LINUX/.agents' '$COMPAT_LINUX/dsh-win-fixture'" >/dev/null 2>&1 || true
    HOST_API_LOG="$WORK/host-api.log"
    if WSL_COMPAT_DISTRO="$COMPAT_DISTRO" WSL_COMPAT_USER="${WSL_COMPAT_USER:-root}" \
       node scripts/compatibility/host-api.mjs "$WORK/runtime.json" > "$HOST_API_LOG" 2>&1; then
      echo "  ✔ asserted API pass $(tail -1 "$HOST_API_LOG")"
    else
      echo "  ✖ asserted API pass failed: $(tail -1 "$HOST_API_LOG")"
      sed 's/^/      /' "$HOST_API_LOG" | tail -15
      reject_boot HOST_API_FAIL
      continue
    fi
  fi
  # A working route can hide a failed preset registration (#47). Missing
  # evidence and an empty roster both count as NOT VERIFIED.
  VARIANTS_LINE="$(grep -o 'WSL preset variants: [0-9]*/[0-9]* registered' "$WORK/boot-with-plugin.log" | tail -1)"
  V_GOT="$(printf '%s' "$VARIANTS_LINE" | sed -n 's|.*variants: \([0-9]*\)/[0-9]* registered.*|\1|p')"
  V_EXPECT="$(printf '%s' "$VARIANTS_LINE" | sed -n 's|.*variants: [0-9]*/\([0-9]*\) registered.*|\1|p')"
  if [ -z "$VARIANTS_LINE" ]; then
    echo "  ! no variant-outcome line in the boot log — NOT VERIFIED"
    verdict VARIANTS_NOT_VERIFIED
  elif [ "$V_EXPECT" = "0" ]; then
    echo "  ! the booted roster offered no source preset (0/0) — NOT VERIFIED"
    verdict VARIANTS_NOT_VERIFIED
  elif [ "$V_GOT" != "$V_EXPECT" ]; then
    echo "  ✖ variant generation published $V_GOT of $V_EXPECT sources: $(tail -1 "$WORK/boot-with-plugin.log")"
    reject_boot VARIANTS_FAIL
    continue
  else
    echo "  ✔ $VARIANTS_LINE"
  fi
  if grep -i 'dsh-wsl-workspace.*\(error\|fail\)' "$WORK/boot-with-plugin.log"; then
    echo "  ✖ plugin errors found in the boot log"
    reject_boot LOG_ERRORS
    continue
  fi
  echo "  ✔ no plugin errors in the boot log"
  stop_server
  sleep 2

  echo "[uninstall] dsh plugin --profile web remove dsh-wsl-workspace"
  if ! node "$BIN" plugin --profile web remove dsh-wsl-workspace > "$WORK/plugin-remove.log" 2>&1; then
    echo "  ✖ plugin remove failed (see $WORK/plugin-remove.log)"
    verdict REMOVE_FAIL
    continue
  fi
  echo "  ✔ removed"
  if ! boot without-plugin; then
    echo "  ✖ server did not come back after removal"
    reject_boot REBOOT_FAIL
    continue
  fi
  CODE="$(api_code)"
  if [ "$CODE" != "200" ]; then
    echo "  ✔ plugin route gone after removal ($CODE) — clean uninstall"
    verdict PASS compatible
  else
    echo "  ✖ plugin route still present after removal"
    verdict REMOVE_INCOMPLETE
  fi
  stop_server
done

echo "=============================================================="
# An empty run or even one unverified release must fail the whole sweep.
if [ ! -s "$BASE/verdicts.txt" ]; then
  echo "verify-dsh-compat: RED — verdicts.txt is missing or empty (no version reached a verdict)" >&2
  exit 1
fi
echo " verdicts ($BASE/verdicts.txt):"
cat "$BASE/verdicts.txt"

if grep -qv ' PASS compatible$' "$BASE/verdicts.txt"; then
  echo "verify-dsh-compat: RED — at least one verdict is not 'PASS compatible'" >&2
  exit 1
fi
echo "verify-dsh-compat: OK — $(wc -l < "$BASE/verdicts.txt") verdict(s), all PASS compatible"
