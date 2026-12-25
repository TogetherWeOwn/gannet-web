#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE

tmp_dir=""
cleanup() {
  if [[ -n "$tmp_dir" ]]; then
    rm -rf -- "$tmp_dir"
    tmp_dir=""
  fi
}

run_contract() {
  local tarball work_dir pkg_dir test_file
  local -a test_files=(
    tests/command.test.ts
    tests/contract.test.ts
    tests/history-budget.test.ts
    tests/money.test.ts
    tests/repeated-mistakes.test.ts
  )
  tarball="$(node -e '
const fs = require("node:fs");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const spec = pkg.dependencies && pkg.dependencies["@gannet/contract"];
if (typeof spec !== "string" || spec.includes("..") || !/^file:vendor\/[A-Za-z0-9._-]+\.tgz$/.test(spec)) {
  console.error("agent-check.sh: invalid @gannet/contract vendored path: " + String(spec));
  process.exit(1);
}
process.stdout.write(spec.slice("file:".length));
')"

  if [[ ! -f "$tarball" || -L "$tarball" ]]; then
    echo "agent-check.sh: missing vendored tarball $tarball" >&2
    exit 1
  fi

  tmp_dir="$(mktemp -d)" || exit 126
  trap cleanup EXIT
  trap 'cleanup; trap - TERM; kill -TERM $$' TERM
  trap 'cleanup; trap - INT; kill -INT $$' INT

  work_dir="$tmp_dir/work"
  pkg_dir="$tmp_dir/pkg"
  mkdir -p -- "$work_dir/node_modules/@gannet" "$pkg_dir" || exit 126
  cp -RP -- package.json contract vendor scripts src tests "$work_dir/" || exit 126
  tar -xzf "$tarball" -C "$pkg_dir" || exit 1
  if [[ ! -d "$pkg_dir/package" ]]; then
    echo "agent-check.sh: unpacked tarball missing package/ directory" >&2
    exit 1
  fi
  mv -- "$pkg_dir/package" "$work_dir/node_modules/@gannet/contract" || exit 126

  (
    cd "$work_dir"
    for test_file in "${test_files[@]}"; do
      if [[ ! -f "$test_file" || -L "$test_file" ]]; then
        echo "agent-check.sh: missing required test file $test_file" >&2
        exit 1
      fi
    done
    node scripts/contract.ts check
    node --test "${test_files[@]}"
  )
}

case "${#}:${1:-}" in
  1:contract)
    run_contract
    ;;
  *)
    echo "usage: agent-check.sh contract" >&2
    exit 64
    ;;
esac
