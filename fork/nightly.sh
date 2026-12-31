#!/usr/bin/env bash
# Nightly job for the fentas/t3code fork:
#   1. mirror upstream main to the fork's main,
#   2. rebase `pools` onto the newest upstream nightly tag,
#   3. check and build the desktop AppImage,
#   4. install the build and its launcher only when every step passed (the previous build stays as
#      .prev); the running app sees the new build and plans its own restart (PoolRestart.ts),
#   5. push the rebased `pools`.
# On any failure the installed app is left alone and a desktop notification says why.
set -euo pipefail

REPO=${T3_POOLS_REPO:-/mnt/scratch/github/fentas/t3code}
WORK=${T3_POOLS_NIGHTLY_WORKTREE:-/mnt/scratch/github/fentas/t3code-nightly}
BUILDS=${T3_POOLS_BUILDS:-/mnt/scratch/github/fentas/t3code-builds}
INSTALL_DIR=$BUILDS/installed
STORE=${T3_POOLS_PNPM_STORE:-/mnt/scratch/.pnpm-store}
# Host-wide lock for heavy jobs, shared with the kubehz agents (one heavy job per host).
HEAVY_LOCK=${T3_POOLS_HEAVY_LOCK:-/tmp/claude-1000/kubehz-heavy.lock}
HEAVY_WAIT=${T3_POOLS_HEAVY_WAIT:-7200}
FORCE=${T3_POOLS_FORCE:-0}

stamp=$(date +%Y%m%d-%H%M)
mkdir -p "$BUILDS/logs" "$INSTALL_DIR"
log=$BUILDS/logs/nightly-$stamp.log
exec > >(tee -a "$log") 2>&1

notify() { # urgency, summary, body
  notify-send -a "T3 Pools nightly" -u "$1" "$2" "$3" 2>/dev/null || true
}
fail() {
  echo "FAILED: $1"
  notify critical "T3 Pools nightly failed" "$1 — log: $log"
  exit 1
}
trap 'fail "unexpected error at line $LINENO"' ERR

exec 8>"$BUILDS/nightly.lock"
flock -n 8 || { echo "another nightly run is active"; exit 0; }

echo "== $(date -Is) fetch"
git -C "$REPO" fetch --quiet upstream --tags --prune
git -C "$REPO" fetch --quiet origin --prune

echo "== mirror upstream main to origin main"
git -C "$REPO" push --quiet --force-with-lease=main:"$(git -C "$REPO" rev-parse origin/main)" \
  origin refs/remotes/upstream/main:refs/heads/main || fail "could not mirror upstream main"
git -C "$REPO" fetch --quiet origin

new_base=$(git -C "$REPO" describe --tags --abbrev=0 --match 'v*-nightly.*' upstream/main)
pools_tip=$(git -C "$REPO" rev-parse origin/pools)
old_base=$(git -C "$REPO" merge-base origin/pools upstream/main)
echo "newest nightly tag: $new_base; pools tip: ${pools_tip:0:10}; pools base: ${old_base:0:10}"

if [[ $(git -C "$REPO" rev-parse "$new_base^{commit}") == "$old_base" && -f $INSTALL_DIR/built-from && $(cat "$INSTALL_DIR/built-from") == "$pools_tip" && $FORCE != 1 ]]; then
  echo "nothing new: pools is on $new_base and that build is installed"
  exit 0
fi

# The generated i18n catalogs are the last fork commit. Upstream changes those files daily, so
# the commit is dropped before the rebase and made again from the rebased source.
GENERATED_SUBJECT="fork: generated i18n catalogs"
rebase_tip=$pools_tip
if [[ $(git -C "$REPO" log -1 --format=%s "$pools_tip") == "$GENERATED_SUBJECT" ]]; then
  rebase_tip=$(git -C "$REPO" rev-parse "$pools_tip^")
fi

echo "== rebase pools onto $new_base"
if [[ ! -d $WORK ]]; then
  git -C "$REPO" worktree add --detach "$WORK" "$pools_tip"
fi
cd "$WORK"
git rebase --abort 2>/dev/null || true
git checkout --quiet --detach "$rebase_tip"
git reset --quiet --hard
git clean -fdq -e node_modules
if ! git rebase --quiet --onto "$new_base" "$old_base"; then
  conflicts=$(git diff --name-only --diff-filter=U | head -20 | tr '\n' ' ')
  git rebase --abort
  fail "rebase onto $new_base has conflicts: $conflicts"
fi

# Toolchain pinned by upstream: package.json engines.node and packageManager.
node_version=$(jq -r '.engines.node' package.json)
pnpm_version=$(jq -r '.packageManager' package.json | sed 's/^pnpm@//; s/+.*//')
mise install --quiet "node@$node_version" "pnpm@$pnpm_version"
run() {
  systemd-run --user --scope --quiet --collect ${RUN_UNIT:+--unit="$RUN_UNIT"} -p MemoryMax=14G -p MemorySwapMax=0 -- \
    timeout -k 10 "$1" mise exec "node@$node_version" "pnpm@$pnpm_version" -- \
    env npm_config_store_dir="$STORE" "${@:2}"
}

echo "== wait for the heavy-job lock ($HEAVY_LOCK, up to ${HEAVY_WAIT}s)"
mkdir -p "$(dirname "$HEAVY_LOCK")"
exec 9>>"$HEAVY_LOCK"
flock -w "$HEAVY_WAIT" 9 || fail "heavy-job lock stayed busy for ${HEAVY_WAIT}s"

echo "== install dependencies"
run 1800 pnpm install --frozen-lockfile || fail "pnpm install failed"

echo "== regenerate the i18n catalogs"
for app in apps/web apps/mobile apps/desktop; do
  (cd "$app" && run 600 node node_modules/gt/bin/main.js generate) || fail "gt generate failed in $app"
done
catalogs=(apps/web/src/i18n/translations apps/mobile/src/i18n/translations apps/desktop/src/i18n/translations)
# gt writes expanded JSON; the repo keeps its catalogs in its own formatter's layout.
run 600 pnpm exec vp fmt "${catalogs[@]}" >/dev/null || fail "formatting the catalogs failed"
if ! git diff --quiet -- "${catalogs[@]}"; then
  git add -- "${catalogs[@]}"
  git commit --quiet --no-verify -m "$GENERATED_SUBJECT"
fi
candidate=$(git rev-parse HEAD)
echo "candidate: ${candidate:0:10} ($(git rev-list --count "$new_base"..HEAD) fork commits)"

echo "== checks on the fork's changes"
run 2400 pnpm run check:changed || fail "check:changed failed"
if compgen -G "apps/server/src/pools/*.test.ts" >/dev/null; then
  run 1800 pnpm exec vp test run apps/server/src/pools apps/server/src/mcp/toolkits/pools ||
    fail "pools tests failed"
fi

echo "== build the AppImage"
out=$BUILDS/$stamp
# getconf prints one short line; `ldd --version | head -1` dies of SIGPIPE under pipefail at random.
glibc=$(getconf GNU_LIBC_VERSION)
glibc=${glibc##* }
run 3600 env T3CODE_DESKTOP_OUTPUT_DIR="$out" T3CODE_GLIBC_BUILD_CEILING="$glibc" pnpm dist:desktop:linux || fail "desktop build failed"
flock -u 9
appimage=$(find "$out" -maxdepth 1 -name '*.AppImage' -print -quit)
[[ -n $appimage ]] || fail "the build produced no AppImage"

# Checks pass on code that still refuses to start (for example a startup assertion), so start the
# built server on a scratch home and wait until it answers. Its timeout ends it either way.
echo "== smoke test: start the server on a scratch home"
smoke=$(mktemp -d "$BUILDS/smoke.XXXXXX")
port=$((37100 + RANDOM % 800))
# Own scope name: the server starts an ssh-agent that outlives it, and stopping the scope ends it.
smoke_unit=t3-pools-smoke-$stamp
RUN_UNIT=$smoke_unit run 90 node apps/server/src/bin.ts serve --port "$port" --base-dir "$smoke/home" --no-browser \
  >"$smoke/server.log" 2>&1 &
smoke_pid=$!
answered=0
for _ in $(seq 1 80); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/" || true)
  # 503 is the answer while startup still runs; a startup that fails ends the process instead.
  if [[ $code != 000 && $code != 503 ]]; then answered=1; break; fi
  kill -0 "$smoke_pid" 2>/dev/null || break
  sleep 1
done
if [[ $answered == 1 ]]; then
  # Stop the server it started: the owner of its scratch port.
  owner=$(ss -H -ltnp "sport = :$port" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
  [[ -n $owner ]] && kill "$owner" 2>/dev/null
fi
wait "$smoke_pid" 2>/dev/null || true
systemctl --user stop "$smoke_unit.scope" 2>/dev/null || true
if [[ $answered != 1 ]]; then
  cp "$smoke/server.log" "$BUILDS/logs/smoke-$stamp.log"
  rm -rf "$smoke"
  fail "the built server did not start (log: $BUILDS/logs/smoke-$stamp.log)"
fi
rm -rf "$smoke"
echo "server answered on port $port"

echo "== install $appimage"
cp "$appimage" "$INSTALL_DIR/T3-Pools.AppImage.new"
chmod +x "$INSTALL_DIR/T3-Pools.AppImage.new"
if [[ -f $INSTALL_DIR/T3-Pools.AppImage ]]; then
  mv -f "$INSTALL_DIR/T3-Pools.AppImage" "$INSTALL_DIR/T3-Pools.AppImage.prev"
  [[ -f $INSTALL_DIR/built-from ]] && mv -f "$INSTALL_DIR/built-from" "$INSTALL_DIR/built-from.prev"
fi
mv -f "$INSTALL_DIR/T3-Pools.AppImage.new" "$INSTALL_DIR/T3-Pools.AppImage"
echo "$candidate" >"$INSTALL_DIR/built-from"
echo "$new_base" >"$INSTALL_DIR/built-on-tag"
# The launcher's restart helper must match the build that calls it.
install -Dm755 "$WORK/fork/t3-pools" "$HOME/.local/bin/t3-pools"
"$HOME/.local/bin/t3-pools" --restart-check || true

echo "== push pools"
if git -C "$REPO" push --quiet --force-with-lease=pools:"$pools_tip" origin "$candidate":refs/heads/pools; then
  echo "pushed pools ${candidate:0:10}"
else
  # Someone pushed to pools during the run; their work wins, the next run rebases it.
  notify normal "T3 Pools nightly" "Installed ${new_base#v}; pools moved meanwhile, not pushed"
fi

# Keep the three newest build folders.
find "$BUILDS" -maxdepth 1 -type d -name '20*' | sort | head -n -3 | xargs -r rm -rf
find "$BUILDS/logs" -name 'nightly-*.log' -mtime +30 -delete

echo "== done $(date -Is)"
