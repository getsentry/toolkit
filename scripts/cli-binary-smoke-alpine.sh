#!/bin/sh
# Smoke-test a musl binary on Alpine, which has none of the binary's C++
# runtime libraries. Adds only the ones the installer asks for, and Node.js for
# the smoke test script. Run it from the repository root in an Alpine
# container, as root, with the env vars cli-binary-smoke.mjs reads.
set -eu

apk add --no-cache libstdc++ libatomic nodejs
exec node scripts/cli-binary-smoke.mjs
