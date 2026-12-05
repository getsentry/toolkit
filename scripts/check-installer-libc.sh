#!/bin/sh
# Run this branch's installer in a Linux container and check its libc
# detection. Run it from the repository root, as root.
#
# EXPECTED_LIBC=glibc: on a glibc distro, install the musl package, which adds
#   the musl loader, and check the installer still installs a working binary.
# EXPECTED_LIBC=old-glibc: on a distro with glibc older than 2.28, such as
#   CentOS 7, check the installer stops when v4 is asked for, and otherwise
#   installs a working v3 sentry-cli.
# EXPECTED_LIBC=musl: on bare Alpine, check the installer asks for bash and
#   curl when run with sh. Then check it names the apk packages the musl
#   binary needs, and that installing exactly those lets it install a working
#   binary.
set -eu

expected="${EXPECTED_LIBC:?set EXPECTED_LIBC to glibc, old-glibc, or musl}"

log=$(mktemp)
# Usage: run_installer <shell> [args...]. Sets status, and log to the
# installer's output.
run_installer() {
  SENTRY_INSTALL_DIR=$(mktemp -d)
  export SENTRY_INSTALL_DIR
  status=0
  shell=$1
  shift
  "$shell" packages/cli/install --no-modify-path "$@" >"$log" 2>&1 || status=$?
  cat "$log"
}

# Usage: expect_failure_naming <text> <what>. Fails unless the last run
# failed and printed <text>.
expect_failure_naming() {
  if [ "$status" -eq 0 ]; then
    echo "Installer succeeded; expected it to stop because $2" >&2
    exit 1
  fi
  if ! grep -qF "$1" "$log"; then
    echo "Installer did not print '$1' when $2" >&2
    exit 1
  fi
}

if command -v apt-get >/dev/null 2>&1; then
  apt-get update
  # Slim images lack libatomic1, which binaries before 4.1.0 link against.
  apt-get install -y --no-install-recommends \
    bash ca-certificates curl gzip libatomic1 musl
elif command -v pacman >/dev/null 2>&1; then
  pacman -Syu --noconfirm --needed bash curl gzip musl
elif command -v apk >/dev/null 2>&1; then
  run_installer sh
  expect_failure_naming "apk add bash curl" "bash and curl are missing"
  apk add --no-cache bash curl
elif ! command -v bash >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
  echo "No supported package manager in this image" >&2
  exit 1
fi

if [ "$expected" != "old-glibc" ]; then
  loader="/lib/ld-musl-$(uname -m).so.1"
  if [ ! -e "$loader" ]; then
    echo "Expected $loader to exist; the check would not cover the musl loader" >&2
    exit 1
  fi
fi

case "$expected" in
  glibc)
    run_installer bash
    if [ "$status" -ne 0 ]; then
      echo "Installer exited $status on glibc with $loader present" >&2
      exit 1
    fi
    "$SENTRY_INSTALL_DIR/sentry" --version
    ;;
  old-glibc)
    run_installer bash --version 4.0.1
    expect_failure_naming "needs glibc 2.28 or later" "v4 is asked for on old glibc"
    expect_failure_naming "SENTRY_CLI_VERSION=3.8.2" "v4 is asked for on old glibc"

    run_installer bash
    if [ "$status" -ne 0 ]; then
      echo "Installer exited $status instead of installing v3 on old glibc" >&2
      exit 1
    fi
    "$SENTRY_INSTALL_DIR/sentry-cli" --version
    ;;
  musl)
    run_installer bash
    expect_failure_naming "Run: apk add" "the C++ runtime libraries are missing"
    packages=$(sed -n 's/.*Run: apk add \([^,]*\),.*/\1/p' "$log")
    xargs apk add --no-cache <<EOF
$packages
EOF
    run_installer bash
    if [ "$status" -ne 0 ]; then
      echo "Installer exited $status on musl after apk add $packages" >&2
      exit 1
    fi
    "$SENTRY_INSTALL_DIR/sentry" --version
    ;;
  *)
    echo "Unknown EXPECTED_LIBC: $expected" >&2
    exit 1
    ;;
esac
