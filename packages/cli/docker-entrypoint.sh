#!/bin/sh
# Runs `sentry` with the container's arguments. Like the v3 image, a first
# argument of `sh` runs the shell instead: GitLab CI and other runners start
# a job's script in the image as `sh -c "<script>"`.
set -eu
case "${1-}" in
sh | /bin/sh) exec "$@" ;;
*) exec /usr/local/bin/sentry "$@" ;;
esac
