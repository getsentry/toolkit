---
title: Migrating from v3 (sentry-cli)
description: Upgrade guide from the legacy sentry-cli (v3) to the new sentry CLI (v4), including the sentry-cli → sentry rename, command changes, and copy-paste compatibility shims.
---

Version 4 is a ground-up rewrite of the Sentry CLI. The most visible change is
the name: the tool is now called **`sentry`** (not `sentry-cli`), shipped from
the **`sentry`** npm package (not `@sentry/cli`). Most of your commands keep
working — many old names are kept as hidden aliases — but a handful moved, and
the output/exit-code behavior was modernized.

This guide covers everything that changed and gives you **copy-paste shims** so
existing scripts and muscle memory keep working while you migrate.

:::tip[In a hurry?]
Add the [compatibility shim](#drop-in-compatibility-shim) to your shell profile
and most `sentry-cli …` invocations keep working unchanged. Then migrate at your
own pace.
:::

## What changed at a glance

| Area | v3 (`sentry-cli`) | v4 (`sentry`) |
|------|-------------------|---------------|
| Binary name | `sentry-cli` | `sentry` |
| npm package | `@sentry/cli` | `sentry` (`@sentry/cli@4` is the same code, deprecated) |
| Command groups | plural (`releases`, `projects`) | singular (`release`, `project`) |
| Output | plain text | Markdown on a TTY, plain when piped, `--json` for machines |
| Exit codes | mostly `1` | [semantic ranges](/exit-codes/) (auth=1x, input=2x, API=3x…) |
| Auth | token-only | OAuth device flow (`sentry auth login`) **or** token |
| Some commands | `login`, `update`, `upload-dif`, `deploys` | moved (see [table](#command-changes)) |
| Flags | per-command `--auth-token`/`--url`/`--header`/… | `--org`/`--project`/`--log-level`/`-v` kept; others → env vars (see [Global flags](#global-flags-and-options)) |

Your **environment variables** (`SENTRY_AUTH_TOKEN`, `SENTRY_ORG`,
`SENTRY_PROJECT`, `SENTRY_DSN`, `SENTRY_URL`) and your **`.sentryclirc`** file
are still read, so CI credentials keep working as-is. `sentry.properties` and
`.env` files are not; see [Configuration](#configuration).

## Installation

Uninstall the old package/binary and install the new one.

```bash
# npm / pnpm / yarn / bun
npm uninstall -g @sentry/cli
npm install -g sentry            # or: pnpm add -g sentry / yarn global add sentry / bun add -g sentry

# Homebrew
brew uninstall sentry-cli
brew install getsentry/tools/sentry

# pip
pip install --upgrade sentry-cli

# Install script
curl https://cli.sentry.dev/install -fsS | bash

# One-off, no install
npx sentry@latest --help
```

Verify:

```bash
sentry --version
sentry auth status
```

### Where v3 was published

v4 is also published under the v3 names, so upgrading through the channel you
already use gets you v4. Every channel installs a `sentry` command; none
installs a `sentry-cli` that runs v4, except as below. Pin the major version
to stay on v3.

The v4 binary, when run as `sentry-cli`, and PyPI `sentry-cli`'s `sentry-cli`
command print that the command is now `sentry`, link this guide and the v3
pins, and exit 1. From 4.3.0, the install script
(`https://cli.sentry.dev/install`, which `https://sentry.io/get-cli/` runs) also
puts a `sentry-cli` next to `sentry` that does the same, unless another
`sentry-cli` is already on your `PATH`. From 4.7.0, so do `@sentry/cli`'s
`sentry-cli` bin and the Homebrew `sentry` formula's `sentry-cli`. The formula
leaves it out when another `sentry-cli`, such as `sentry-cli@3`'s, is on your
`PATH`. The `sentry` npm package has no `sentry-cli` bin, so it can be
installed next to `@sentry/cli@3`. `@sentry/cli`'s `sentry-cli` runs as `sentry`
when pnpm or npm on Windows installed it: their bin shims don't pass on the
name.

One exception keeps build steps uploading: run as `sentry-cli`, the binary
runs `debug-files upload` and `sourcemaps upload` as `sentry`, with a warning
that a future release will stop. Build steps such as the Xcode run script
phase that sentry-wizard 9.1 and earlier added turn a failed upload into a
build warning, so without this the build passes and uploads nothing. v3 flags
of these commands run as their v4 equivalent, as in
[Renamed groups](#renamed-groups-plural--singular). This applies to the binary's own
`sentry-cli` (Homebrew, `@sentry/cli`) from the next release, and to the
install script's `sentry-cli` once you run the install script again. PyPI's
`sentry-cli` still only prints the message.

| v3 channel | What a v4 upgrade does | Stay on v3 |
|------------|------------------------|------------|
| npm `@sentry/cli` | Installs `@sentry/cli@4`, the `sentry` package under the old name. It is deprecated: switch to `sentry`. | `@sentry/cli@3` |
| Homebrew `getsentry/tools/sentry-cli` | The formula is renamed to `getsentry/tools/sentry`. Homebrew 6 and later don't follow the rename; see [Homebrew](#homebrew). | `getsentry/tools/sentry-cli@3` |
| PyPI `sentry-cli` | Installs the standalone v4 binary as `sentry`. | `sentry-cli<4` |
| `downloads.sentry-cdn.com/sentry-cli/<version>/` | v4 versions hold the v4 binaries, named like `sentry-linux-x64` and `sentry-darwin-arm64.gz`. | Use a 3.x version in the URL |
| Release registry `app:sentry-cli` | `latest` is v4, with download URLs on `downloads.sentry-cdn.com`. | `apps/sentry-cli/3` |
| `https://sentry.io/get-cli/` | Installs v4 with `https://cli.sentry.dev/install`, which needs bash. | `SENTRY_CLI_VERSION=3` |
| `sentry-cli update` | Finds no v4 binary under a v3 name, so it stops with "Could not get the latest release version." | Nothing to do |

The v3 file names, such as `sentry-cli-Linux-x86_64`, exist only for v3 versions,
including under `downloads.sentry-cdn.com/sentry-cli/latest/`. A script that
downloads one of them keeps getting v3, never a v4 binary that it would run as
`sentry-cli`.

A global install of `@sentry/cli@4` and one of `sentry` both provide the
`sentry` command, so npm refuses to install the second. Uninstall
`@sentry/cli` first. `sentry cli upgrade` keeps upgrading the npm package that
you installed, so it upgrades an `@sentry/cli` install in place.

The PyPI wheels need macOS 13.5 or later, or Linux with glibc 2.28 or later, on
x64 or arm64, or Windows on x64 or arm64. There are no musl (Alpine) wheels; use
`npm install -g sentry` there. The `sentry` PyPI package, which is self-hosted
Sentry, also installs a `sentry` command, so do not install both into one
environment.

### Homebrew

Install v4 by its full name, `getsentry/tools/sentry`, as in
[Installation](#installation). Homebrew 6 and later load a formula from
`getsentry/tools` only if you [trust](https://docs.brew.sh/Tap-Trust) it, and
trust doesn't follow a rename. Installing by the full name trusts the formula,
so there is no separate `brew trust` step. The old name doesn't get you v4:

- `brew install getsentry/tools/sentry-cli` fails with "Refusing to load
  formula getsentry/tools/sentry from untrusted tap getsentry/tools."
- An existing `sentry-cli` install stays on the version it has. `brew update`
  lists it under "Deleted Installed Formulae", and `brew upgrade` skips it.

To stay on v3, install `getsentry/tools/sentry-cli@3`. It follows the newest
3.x release and installs it as `sentry-cli` on macOS and Linux, next to
`sentry` if you have both:

```bash
brew uninstall sentry-cli    # if v3 is installed from getsentry/tools
brew install getsentry/tools/sentry-cli@3
```

### Docker

The v4 image keeps the `getsentry/sentry-cli` name and the `/work` working
directory, so `docker run --rm -v "$PWD:/work" getsentry/sentry-cli <command>`
keeps working once you update the [command names](#command-changes). `latest`
is v4. To stay on v3, use `getsentry/sentry-cli:3`, which follows the newest
3.x release, or a 3.x version tag. What changed:

- The entrypoint runs `sentry`. Like v3, it runs `sh` instead when that's the
  first argument; unlike v3, it doesn't drop a leading `sentry-cli` argument.
- The base image is distroless with a BusyBox shell instead of Alpine. Images
  from 4.0.0 through 4.7.0 have no shell, so GitLab CI jobs need 4.8.0 or
  later.
- The binary is `/usr/local/bin/sentry`; there is no `sentry-cli`, so scripts
  that run in the image must call `sentry`. v3 command syntax that has a
  single v4 equivalent runs under `sentry` with a warning. The image includes
  `git`.

Copying the binary into your own image needs the new path. The image's binary
needs glibc, so it doesn't run on Alpine; there, use the
[musl build](../getting-started/#direct-download) instead:

```dockerfile
# v3
COPY --from=getsentry/sentry-cli:3 /bin/sentry-cli /usr/local/bin/sentry-cli

# v4
COPY --from=getsentry/sentry-cli /usr/local/bin/sentry /usr/local/bin/sentry
```

A GitLab CI job keeps the same shape; rename the binary and the command:

```yaml
# v3
upload-sourcemaps:
  image:
    name: getsentry/sentry-cli:3
    entrypoint: [""]
  script:
    - sentry-cli sourcemaps upload ./dist

# v4
upload-sourcemaps:
  image:
    name: getsentry/sentry-cli:4.8.0
    entrypoint: [""]
  script:
    - sentry sourcemap upload ./dist
```

See [Docker](../getting-started/#docker) for usage.

## The `sentry-cli` → `sentry` rename

If you only ever call the top-level binary, the simplest bridge is a plain
alias so old commands and scripts resolve to the new binary:

```bash
# ~/.bashrc or ~/.zshrc
alias sentry-cli='sentry'
```

This is enough **if** you only used commands whose names didn't move (see the
[table below](#command-changes)). For the commands that did move, use the
[compatibility shim](#drop-in-compatibility-shim) instead of a plain alias.

For CI, either update your install step to `npm install -g sentry` and call
`sentry`, or add a one-line shim in your job:

```bash
# GitHub Actions / any CI shell
npm install -g sentry
sentry-cli() { sentry "$@"; }   # if you didn't use any moved commands
```

## Command changes

### Still work unchanged

These are identical, or the old plural form still works as a shortcut:

| v3 | v4 |
|----|----|
| `sentry-cli info` | `sentry info` |
| `sentry-cli bash-hook` | `sentry bash-hook` |
| `sentry-cli sourcemaps …` | `sentry sourcemaps …` (or `sentry sourcemap …`) |
| `sentry-cli debug-files …` | `sentry debug-files …` |

### Renamed groups (plural → singular)

Command **groups** are singular now. The plural name still works as a shortcut
for the bare **list** (`sentry releases` → lists releases), but any
**subcommand** must use the singular form. For now, the CLI runs the singular
command for you and warns that a future release will stop accepting the
plural form:

- `sentry releases new 1.0.0` warns and runs `sentry release create 1.0.0`.
- `sentry releases propose-version` exits with code 21 and names
  `sentry release propose-version`.

The same goes for other v3 syntax that v4 rejects, such as `-o`/`-p`,
`--auth-token`, `--url` before the command, `releases files … upload-sourcemaps`,
`releases deploys … new`, and flags v4 dropped: the CLI warns and runs the v4
command built from your arguments. Where v4 takes one directory per run, as
`sourcemap upload` does, it runs one command per directory and stops at the
first that fails. When an argument v3 also required is missing, such as a
deploy environment, the command fails with code 252 and the error names the v4
command to run.

| v3 | v4 |
|----|----|
| `sentry-cli organizations …` | `sentry org …` |
| `sentry-cli projects …` | `sentry project …` |
| `sentry-cli releases …` | `sentry release …` |
| `sentry-cli releases new …` | `sentry release create …` (`new` still works) |
| `sentry-cli releases propose-version` | `sentry release propose-version` |
| `sentry-cli issues …` | `sentry issue …` |
| `sentry-cli monitors …` | `sentry monitor …` |
| `sentry-cli repos …` | `sentry repo …` |
| `sentry-cli events …` | `sentry event …` |

```bash
# v3
sentry-cli releases new 1.0.0
sentry-cli releases propose-version
# v4
sentry release create 1.0.0
sentry release propose-version
```

### Moved commands

These live under a different group now:

| v3 | v4 |
|----|----|
| `sentry-cli login` | `sentry auth login` |
| `sentry-cli logout` | `sentry auth logout` |
| `sentry-cli update` | `sentry cli upgrade` |
| `sentry-cli uninstall` | `sentry cli uninstall` |
| `sentry-cli send-event …` | `sentry event send …` |
| `sentry-cli deploys new …` | `sentry release deploy …` (create) |
| `sentry-cli deploys list …` | `sentry release deploys …` (list) |
| `sentry-cli upload-dif …` | `sentry debug-files upload …` |
| `sentry-cli upload-dsym …` | `sentry debug-files upload …` |
| `sentry-cli difutil check …` | `sentry debug-files check …` |
| `sentry-cli upload-proguard …` | `sentry debug-files proguard upload …` |
| `sentry-cli proguard …` | `sentry debug-files proguard …` |
| `sentry-cli dart-symbol-map …` | `sentry debug-files dart-symbol-map …` |
| `sentry-cli react-native gradle` | `sentry sourcemap react-native gradle` |
| `sentry-cli react-native xcode` | `sentry sourcemap react-native xcode` |

Most of these were already soft-deprecated in v3 (hidden from `--help` in favor
of `debug-files` / `proguard`); v4 simply drops the legacy top-level spellings.
`send-event` and the `proguard`, `dart-symbol-map`, and `react-native` groups
are the exception: their v3 names still work for now, hidden from `--help`, so
build scripts that call them keep running. They may be removed later, so switch to the new names;
the [shim](#drop-in-compatibility-shim) already does.

`debug-files upload`, `sourcemap react-native gradle` and `sourcemap react-native xcode` take the
same `--wait[=seconds]` as `sourcemap upload`: replace v3's `--wait-for 600`
with `--wait=600`; `--wait=0` waits with no limit. The value must be attached
with `=`, because `--wait 600` reads `600` as a positional argument. Like
`sourcemap upload`, they now wait by default in CI; pass `--no-wait` to skip it.

`sourcemap react-native xcode` takes the build script as `--build-script <path>` and
passes its positional arguments to the script. v3's form, with the script as
the first positional argument, still works: without `--build-script`, a first
argument that is an executable file is taken as the script. When both are
given, `--build-script` wins. v3 took extra arguments only after `--` and never
passed them on; v4 passes them to the script.

`sentry-cli send-envelope` also has no direct v4 equivalent. To send an existing
envelope file, use `sentry event send ./envelope-file --raw` and update any v3
flags in the call. The shim below cannot translate `send-envelope` for you.

## Drop-in compatibility shim

Paste this shell function into your `~/.bashrc` / `~/.zshrc` (or a CI step). It
transparently translates every moved/renamed command to its v4 equivalent, so
existing `sentry-cli …` calls keep working. Anything it doesn't special-case is
passed straight through to `sentry`.

```bash
sentry-cli() {
  # v3 GLOBAL flags that became environment variables in v4 (see the "Global
  # flags" section below). They precede the command, so translate only the
  # LEADING run and stop at the first command word — this leaves command-level
  # flags untouched (notably `--url`, which `release create`/`deploy` use for
  # the release/deploy URL, not the Sentry host). Other still-valid v4 globals
  # are collected into `lead` and re-applied before the command.
  local envs=() lead=() headers="" allow_failure="" login_url="" login_args=()
  while [ "$#" -gt 0 ]; do
    case "${1:-}" in
      --auth-token)   envs+=("SENTRY_AUTH_TOKEN=$2" "SENTRY_FORCE_ENV_TOKEN=1"); shift 2 2>/dev/null || shift ;;
      --auth-token=*) envs+=("SENTRY_AUTH_TOKEN=${1#*=}" "SENTRY_FORCE_ENV_TOKEN=1"); shift ;;
      --url)          login_url="$2"; shift 2 2>/dev/null || shift ;;
      --url=*)        login_url="${1#*=}"; shift ;;
      # Multiple --header flags merge into one semicolon-separated var.
      --header)       headers="${headers:+$headers; }$2"; shift 2 2>/dev/null || shift ;;
      --header=*)     headers="${headers:+$headers; }${1#*=}"; shift ;;
      # Still-valid v4 globals: keep them (value-taking ones consume a value).
      --org|--project|--log-level|--fields) lead+=("$1" "$2"); shift 2 2>/dev/null || shift ;;
      --org=*|--project=*|--log-level=*|--fields=*) lead+=("$1"); shift ;;
      -v|--verbose|--json) lead+=("$1"); shift ;;
      # v3 `--allow-failure` (and SENTRY_ALLOW_FAILURE) is gone in v4 and would
      # be rejected as unknown. Strip it and emulate its "never fail" behavior.
      --allow-failure) allow_failure=1; shift ;;
      *)              break ;;
    esac
  done

  # v3 accepts auth, headers and allow-failure after the command too. Keep
  # --url on releases/deploys: there it can name the release or deploy URL.
  local command="${1:-}" remaining=()
  if [ -n "$login_url" ]; then
    if [ "$command" = login ]; then login_args=(--url "$login_url")
    else envs+=("SENTRY_HOST=$login_url" "SENTRY_URL=$login_url"); fi
  fi
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --auth-token)
        [ "$#" -ge 2 ] || { remaining+=("$1"); shift; continue; }
        envs+=("SENTRY_AUTH_TOKEN=$2" "SENTRY_FORCE_ENV_TOKEN=1"); shift 2 ;;
      --auth-token=*) envs+=("SENTRY_AUTH_TOKEN=${1#*=}" "SENTRY_FORCE_ENV_TOKEN=1"); shift ;;
      --header)
        [ "$#" -ge 2 ] || { remaining+=("$1"); shift; continue; }
        headers="${headers:+$headers; }$2"; shift 2 ;;
      --header=*) headers="${headers:+$headers; }${1#*=}"; shift ;;
      --allow-failure) allow_failure=1; shift ;;
      --url)
        if [ "$command" = login ] || [ "$command" = releases ] || [ "$command" = deploys ] || [ "$#" -lt 2 ]; then
          remaining+=("$1"); shift
        else
          envs+=("SENTRY_HOST=$2" "SENTRY_URL=$2"); shift 2
        fi ;;
      --url=*)
        if [ "$command" = login ] || [ "$command" = releases ] || [ "$command" = deploys ]; then
          remaining+=("$1")
        else
          envs+=("SENTRY_HOST=${1#*=}" "SENTRY_URL=${1#*=}")
        fi
        shift ;;
      *) remaining+=("$1"); shift ;;
    esac
  done
  set -- "${remaining[@]}"
  # Same values v3 accepted for SENTRY_ALLOW_FAILURE.
  case "${SENTRY_ALLOW_FAILURE:-}" in 1|true) allow_failure=1 ;; esac
  [ -n "$headers" ] && envs+=("SENTRY_CUSTOM_HEADERS=$headers")

  # `env` runs the real `sentry` (bypassing this function → no recursion),
  # re-applying any leading global flags before the translated command.
  local run=(env "${envs[@]}" sentry "${lead[@]}")

  _scli_set_host() {
    local word inserted="" updated=()
    for word in "${run[@]}"; do
      if [ -z "$inserted" ] && [ "$word" = sentry ]; then
        updated+=("SENTRY_HOST=$1" "SENTRY_URL=$1")
        inserted=1
      fi
      updated+=("$word")
    done
    run=("${updated[@]}")
  }

  # `deploys` handling (top-level or nested under `releases`). Bare/`list` map to
  # `release deploys` (list); only `new` (create) can't be shimmed — v4 takes the
  # environment/name as positionals, not v3's `-e`/`-n` flags — so flag those.
  local deploy_msg='sentry-cli: `deploys new` changed in v4 — environment/name are positionals now:\n  sentry release deploy <version> <environment> [name] [--url … --started … --finished …]\n'
  _scli_deploys() {
    local release="" listed="" dargs=()
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --url)
          [ "$#" -ge 2 ] || break
          _scli_set_host "$2"; shift 2 ;;
        --url=*) _scli_set_host "${1#*=}"; shift ;;
        *) break ;;
      esac
    done
    while [ "$#" -gt 0 ]; do
      case "$1" in
        list) listed=1; shift ;;
        -r|--release)
          release="${2:-}"
          shift 2 2>/dev/null || shift
          ;;
        --release=*) release="${1#*=}"; shift ;;
        new)
          if [ -z "$listed" ]; then printf '%b' "$deploy_msg" >&2; return 64; fi
          dargs+=("$1"); shift ;;
        *) dargs+=("$1"); shift ;;
      esac
    done
    [ -n "$release" ] && dargs=("$release" "${dargs[@]}")
    "${run[@]}" release deploys "${dargs[@]}"
  }

  _scli_group() {
    local grp="$1"; shift
    # v3 also accepts global flags between a plural group and its subcommand.
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --org|--project|--log-level|--fields)
          [ "$#" -ge 2 ] || break
          run+=("$1" "$2"); shift 2 ;;
        --org=*|--project=*|--log-level=*|--fields=*|-v|--verbose|--json)
          run+=("$1"); shift ;;
        --url)
          [ "$#" -ge 2 ] || break
          _scli_set_host "$2"; shift 2 ;;
        --url=*) _scli_set_host "${1#*=}"; shift ;;
        *) break ;;
      esac
    done

    if [ "$grp" = releases ]; then
      if [ "${1:-}" = deploys ]; then shift; _scli_deploys "$@"; return; fi
      if [ "$#" -eq 0 ] || [ "${1#-}" != "$1" ]; then "${run[@]}" release list "$@";
      else "${run[@]}" release "$@"; fi
      return
    fi

    case "$grp" in
      organizations) grp=org ;;
      projects)       grp=project ;;
      issues)         grp=issue ;;
      monitors)       grp=monitor ;;
      repos)          grp=repo ;;
      events)         grp=event ;;
    esac
    # Some groups default to `view`, so an empty group must explicitly list.
    if [ "$#" -eq 0 ] || [ "${1#-}" != "$1" ]; then "${run[@]}" "$grp" list "$@";
    else "${run[@]}" "$grp" "$@"; fi
  }

  _scli_dispatch() {
    case "${1:-}" in
    # Moved commands
    login)                   shift; "${run[@]}" auth login "${login_args[@]}" "$@" ;;
    logout)                  shift; "${run[@]}" auth logout "$@" ;;
    send-event)              shift; "${run[@]}" event send "$@" ;;
    send-envelope)           printf 'sentry-cli: use sentry event send <envelope-file> --raw and update v3 flags\n' >&2; return 64 ;;
    update)                  shift; "${run[@]}" cli upgrade "$@" ;;
    uninstall)               shift; "${run[@]}" cli uninstall "$@" ;;
    deploys)                 shift; _scli_deploys "$@" ;;
    upload-dif|upload-dsym)  shift; "${run[@]}" debug-files upload "$@" ;;
    upload-proguard)         shift; "${run[@]}" debug-files proguard upload "$@" ;;
    proguard|dart-symbol-map) "${run[@]}" debug-files "$@" ;;
    react-native)            "${run[@]}" sourcemap "$@" ;;
    difutil)                 shift; "${run[@]}" debug-files "$@" ;;

    # Renamed groups accept v3 globals before the subcommand.
    releases|organizations|projects|issues|monitors|repos|events)
      _scli_group "$@" ;;

    # Everything else is unchanged
    *) "${run[@]}" "$@" ;;
  esac
  }

  # v3's `--allow-failure`/`SENTRY_ALLOW_FAILURE` made any command exit 0. v4
  # dropped it, so emulate here: swallow a non-zero status when it was set.
  if [ -n "$allow_failure" ]; then
    _scli_dispatch "$@" || { printf 'sentry-cli: command failed, but --allow-failure/SENTRY_ALLOW_FAILURE was set — exiting 0\n' >&2; return 0; }
  else
    _scli_dispatch "$@"
  fi
}
```

:::note
`env` runs the real `sentry` binary, bypassing the function (no infinite
recursion), and applies the translated `--auth-token`/`--url`/`--header` values
for that one call only. In `fish`, port the same preprocessing + `switch`/`case`
into a `function sentry-cli … end`.
:::

## Global flags and options

v3 accepted many of the same flags on (nearly) every command. v4 keeps a small
set as **global flags** and moves the rest to environment variables — so the
biggest migration gotcha is flags that silently no longer exist.

### Still global (work on every command)

| v3 flag | v4 |
|---------|----|
| `--org <slug>` | `--org` (accepted; also `SENTRY_ORG`) |
| `--project <slug>` | `--project` (accepted; also `SENTRY_PROJECT`, or `org/project` combo) |
| `--log-level <level>` | `--log-level` |
| — | `-v` / `--verbose` |
| — | `--json`, `--fields` (new — structured output) |

Global flags work before or after the command. Use the long forms: v4 has no
`-o` (`--org`) or `-V` (`--version`). `-p` means `--project` only on
`release create` and `alert metrics create`/`edit`, and `--platform` on
`project list` and `event send`. `-r` (`--release`) is left only on
`event send` and `bash-hook`.

### Replaced by environment variables

| v3 flag | v4 replacement |
|---------|----------------|
| `--auth-token <tok>` | `SENTRY_AUTH_TOKEN` plus `SENTRY_FORCE_ENV_TOKEN=1` to override stored OAuth credentials (or `sentry auth login`) |
| `--url <url>` (self-hosted) | `SENTRY_URL` / `SENTRY_HOST`, or pass the URL as a command argument |
| `--header "K: V"` | `SENTRY_CUSTOM_HEADERS` |

The [compatibility shim](#drop-in-compatibility-shim) above translates
`--auth-token`, `--url`, and `--header` into these env vars automatically. For
`--auth-token`, it sets both `SENTRY_AUTH_TOKEN` and
`SENTRY_FORCE_ENV_TOKEN=1` so the explicit flag overrides stored OAuth
credentials as it did in v3.

### Dropped

- `--quiet` (and its `--silent` alias) has no direct replacement — pipe the
  output (non-TTY is plain) or use `--log-level error`.
- `--allow-failure` (and the `SENTRY_ALLOW_FAILURE` env var), which made any
  command exit `0` even on error, is **not implemented in v4**. `sentry`
  rejects the flag as unknown and ignores the env var. To keep optional CI
  steps from failing the build, either:
  - call `sentry-cli` through the [shim](#drop-in-compatibility-shim) above. It
    strips `--allow-failure` wherever it appears and honors
    `SENTRY_ALLOW_FAILURE=1` (or `true`, as in v3): the error is still printed,
    but the call returns `0`.
  - or handle the failure yourself, e.g. `sentry sourcemap upload ./dist || true`.
- `SENTRY_API_KEY` (the v3 `apiKey` option) and `SENTRY_VCS_REMOTE` (the
  `vcsRemote` option) are no longer honored — use `SENTRY_AUTH_TOKEN` for auth.
- `SENTRY_CUSTOM_HEADERS` only applies to self-hosted Sentry; custom headers are
  ignored for `sentry.io`.

:::caution
Command-specific flags changed more than the global ones, and some v3 flags
don't exist in v4 yet. A few notable ones:

- `release set-commits` drops `--ignore-missing` and `--ignore-empty`.
- `release set-commits --auto` falls back to local git history, as in v3,
  when the organization has no repository integration or no Sentry repository
  matches the checkout. It prints a warning when it does. Any other error still
  fails the command, and without a git checkout there is nothing to fall back
  to, so the `--auto` error is reported. 4.0.0 through 4.3.0 failed instead of
  falling back. Without a mode flag, v4 does the same as `--auto` (v3 without a
  flag read local history only). To read local history only, pass `--local`,
  or name the commit with `--commit owner/repo@sha`. The same applies to
  `auto: true` in the library's `sdk.release["set-commits"]`.
- `release deploy` takes separate positional arguments for the release,
  environment, and optional name (`[<org>/]<version> <environment> [name]`),
  not `--env`/`--name`.
- `sourcemap upload`/`inject` drop several flags (see [Sourcemaps](#sourcemaps)).
- `sourcemap resolve` scans a directory and reports how each JavaScript file's
  sourcemap resolves. It no longer maps a line and column to the original
  source.
- `debug-files upload` and `sourcemap react-native xcode` drop `--force-foreground`.
- `release list` drops `--raw`, `--delimiter`, and `--show-projects`; use
  `--json` (see [Output and scripting](#output-and-scripting)).
- `debug-files check --json` prints v3's keys (`type`, `variants`, `features`,
  `is_usable`, `problem`) next to the new `fileFormat`, `objects`, and
  `usable`, but not `note`.

Before relying on a flag, confirm it with `sentry <command> --help` — that's the
authoritative list for v4. If a flag you depend on is missing, please
[open an issue](https://github.com/getsentry/toolkit/issues).
:::

## Node.js wrapper (`SentryCli` class)

v3's `@sentry/cli` package exported a `SentryCli` class for programmatic use:

```js
// v3
const { SentryCli } = require("@sentry/cli");
const cli = new SentryCli(null, { authToken: process.env.SENTRY_AUTH_TOKEN });
await cli.releases.new("1.0.0");
await cli.releases.uploadSourceMaps("1.0.0", { include: ["./dist"] });
await cli.releases.setCommits("1.0.0", { auto: true });
await cli.releases.finalize("1.0.0");
```

v4 does **not** ship the `SentryCli` class. Instead, the `sentry` package is
itself usable as a library via `createSentrySDK()`, which exposes a typed method
for **every** command (full reference: [Library Usage](/library-usage/)):

```js
// v4
import createSentrySDK from "sentry";
const sdk = createSentrySDK({ token: process.env.SENTRY_AUTH_TOKEN });
await sdk.release.create({ orgVersion: "1.0.0" });
await sdk.sourcemap.upload({ directory: "./dist", release: "1.0.0" });
await sdk.release["set-commits"]({ orgVersion: "1.0.0", auto: true });
await sdk.release.finalize({ orgVersion: "1.0.0" });
```

:::note
The `sentry` npm package requires **Node.js 20+** (v3's `@sentry/cli` supported
older runtimes). On Node.js 22.15+ it uses the built-in `node:sqlite` module; on
Node.js 20–22.14 it falls back to a WASM SQLite driver from the optional
`@sentry/cli-sqlite-wasm` dependency, which npm and pnpm install only on those
versions, so no native module or extra install step is needed. The standalone binary bundles
its own runtime and is unaffected by your installed Node.js version.

For best performance we strongly recommend the standalone binary or Node.js
22.15+ — the WASM fallback can't use SQLite WAL mode, making its local cache
slower and less concurrency-friendly.
:::

Mapping:

| v3 (`@sentry/cli`) | v4 (`sentry`) |
|--------------------|---------------|
| `new SentryCli(configFile, { authToken })` | `createSentrySDK({ token })` (`configFile` dropped) |
| `cli.releases.new(v, { projects })` | `sdk.release.create({ orgVersion: v, project: projects.join(",") })` |
| `cli.releases.finalize(v)` | `sdk.release.finalize({ orgVersion: v })` |
| `cli.releases.setCommits(v, o)` | `sdk.release["set-commits"]({ orgVersion: v, ...o })` |
| `cli.releases.uploadSourceMaps(v, { include })` | `sdk.sourcemap.upload({ directory, release: v })` |
| `cli.releases.newDeploy(v, { env, name, url })` | `sdk.release.deploy({ orgVersion: v, environment: env, name, url })` |
| `cli.releases.proposeVersion()` | `sdk.release["propose-version"]()` |
| `cli.execute(args)` | `sdk.run(...args)` |
| `SentryCli.getVersion()` | `getVersion()` (also `createSentrySDK.getVersion()`) |
| `SentryCli.getPath()` | `getPath()` (also `createSentrySDK.getPath()`); a Node.js script, not a native binary |

Note the argument reshaping: the v3 `uploadSourceMaps` `include` array becomes
the `directory` argument of `sourcemap.upload`, and the release is optional
(sourcemap upload is keyed by debug ID, as it has been since v2).

### Moved SDK methods

The `proguard`, `dart-symbol-map`, `wasm-split`, and `react-native` commands
moved under `debug-files` and `sourcemap` in v4 (`wasm-split` is now
`debug-files wasm split`). Their old CLI names still run,
but the library SDK has only the new paths, so code written against earlier v4
releases needs an update. The [codemod](#codemod) makes it for you:

| Earlier v4 | Now |
|------------|-----|
| `sdk.proguard.upload` / `.uuid` | `sdk["debug-files"].proguard.upload` / `.uuid` |
| `sdk["dart-symbol-map"].upload` | `sdk["debug-files"]["dart-symbol-map"].upload` |
| `sdk["wasm-split"]` | `sdk["debug-files"].wasm.split` |
| `sdk["react-native"].gradle` / `.xcode` | `sdk.sourcemap["react-native"].gradle` / `.xcode` |

Their parameter types are renamed the same way: `ProguardUploadParams` is now
`DebugFilesProguardUploadParams`, and `ReactNativeXcodeParams` is now
`SourcemapReactNativeXcodeParams`. `sdk.run("proguard", "upload", …)` still
works, because it goes through the CLI's routes.

### Codemod

To automate the mechanical parts of this migration, run the
[Codemod](https://codemod.com) from your project root (it rewrites the import,
constructor, and method chain, moves the [SDK methods](#moved-sdk-methods)
of moved commands, and inserts `// TODO(sentry-v4): …` comments where
option shapes changed and need a manual check).

It's published to the [Codemod registry](https://codemod.com) as
`@getsentry/cli3to4`:

```bash
npx codemod@latest @getsentry/cli3to4
```

It rewrites `.js`/`.ts`/`.jsx`/`.tsx` files in place. Review the diff
afterward — argument shapes differ (especially for `uploadSourceMaps` and
`newDeploy`), so the codemod flags those rather than guessing. See
[`packages/codemod-cli3to4`](https://github.com/getsentry/toolkit/tree/main/packages/codemod-cli3to4)
for the source and test fixtures.

## Output and scripting

v4 produces richer human output (Markdown, rendered on a TTY) but stays
**script-friendly**:

- **Piping / non-TTY** automatically emits plain text — no ANSI codes.
  Hints and footers (`Detected from git HEAD`, pagination, cache age) go
  to stderr, so stdout holds only the result.
- **`--json`** on any command emits stable JSON for machines; combine with
  `--fields` to select columns.
- Color respects `NO_COLOR`, `FORCE_COLOR`, and `SENTRY_PLAIN_OUTPUT`.

```bash
# v3: parse text with grep/awk
sentry-cli releases list | awk '{print $1}'

# v4: query structured JSON
sentry release list --json | jq -r '.[].version'
```

If a script parsed the old plain-text tables, switch it to `--json` — it's far
more robust than screen-scraping.

`sentry --version` prints only the version number, without the v3
`sentry-cli ` prefix.

## Authentication

v4 adds a browser-based **OAuth device flow** for interactive use, while still
honoring tokens for CI:

```bash
# Interactive (opens a browser, no token needed)
sentry auth login

# Check who you are / token validity
sentry auth status
sentry auth whoami        # or the top-level: sentry whoami

# CI / non-interactive — unchanged from v3
export SENTRY_AUTH_TOKEN=sntrys_…
sentry auth status
```

Stored OAuth credentials take precedence over `SENTRY_AUTH_TOKEN` by default.
Set `SENTRY_FORCE_ENV_TOKEN=1` when an environment token must override a stored
login. (v4 also accepts `SENTRY_TOKEN` as an alias for it.)

Note: there is **no `--auth-token` flag** in v4 — authentication comes from
`sentry auth login`, `SENTRY_AUTH_TOKEN`, or `.sentryclirc`. See
[Global flags](#global-flags-and-options) below.

## Exit codes

v3 mostly exited `1` on any error. v4 uses [semantic exit
codes](/exit-codes/) so scripts and CI can branch on the failure category
(`1x` auth, `2x` input/config, `3x` API/network, `4x` feature/billing, …).

If a script did `sentry-cli … || handle_error`, it still works — any non-zero
code triggers the fallback. Only update it if you were matching the **specific**
value `1`.

## Sourcemaps

The command maps `sourcemaps` → `sourcemap` (the plural is aliased, so existing
invocations keep working):

```bash
# v3
sentry-cli sourcemaps upload ./dist

# v4 (either form works)
sentry sourcemap upload ./dist
```

:::caution[4.0.x breaks leading directives]
On 4.0.0 and 4.0.1, `sourcemap inject` and `sourcemap upload` put the debug ID
snippet above a file's leading directives, such as `"use strict"`,
`"use client"`, and `"use server"`, which turns them off. 4.1.0 fixed this.
Upgrade to 4.1.0 or later, then rebuild and inject again: files that 4.0.x
already changed stay broken.
:::

Two behavioral differences to be aware of:

- **Positional args:** v3 accepted multiple paths (`[PATHS]...`); v4 takes a
  single `<directory>` (both `upload` and `inject`). Run one invocation per
  directory.
- **Flags:** v4 `sourcemap upload` keeps `--release`, `--dist`, `--url-prefix`,
  `--ext`, `--ignore`, `--ignore-file`, `--strip-prefix`,
  `--strip-common-prefix`, `--no-rewrite`, `--allow-empty`, `--wait`. These
  v3 flags are
  **not present** in v4: `--url-suffix`, `--note`, `--validate`, `--decompress`,
  `--wait-for` (use `--wait=<seconds>`), `--no-sourcemap-reference`, `--debug-id-reference`,
  `--bundle`, `--bundle-sourcemap`, `--strict`. `sourcemap inject` also drops
  `--release`. Run `sentry sourcemap upload --help` for the current set.
- **Strip flags also rename uploaded files:** as in v3, `--strip-prefix` and
  `--strip-common-prefix` strip the `sources` paths inside each uploaded
  sourcemap (the files on disk are left as they are), for example
  `--strip-prefix ..` turns `../src/index.ts` into `src/index.ts`. In v4 they
  also strip the prefix from the uploaded file paths. As in v3, `--strip-prefix`
  can be repeated (each path loses the first prefix it starts with) and
  combined with `--strip-common-prefix`; uploaded file paths lose the explicit
  prefix first and then the common prefix of what's left. A few details differ:
  - they also work with `--no-rewrite`, which v3 rejected;
  - backslashes in `sources` become `/` before stripping, so
    `C:\work\app\a.ts` can be stripped;
  - a map's `sourceRoot` is not prepended to Windows drive paths such as
    `C:/work/a.ts`, which v3 treated as relative;
  - `--strip-common-prefix` stops at each source's directory, so a map with a
    single absolute source is stripped to its file name, where v3 left it
    unchanged.
- **`--wait` is on by default in CI:** when a CI environment variable such as
  `CI` or `GITHUB_ACTIONS` is set, `sourcemap upload` waits up to five minutes
  for Sentry to process the upload and exits with an error if processing
  fails or times out. Pass `--no-wait` to return as soon as Sentry accepts the
  upload, or `--wait` to wait outside CI. Replace v3's `--wait-for 600` with
  `--wait=600`; `--wait=0` waits with no limit. The value must be attached
  with `=`, because `--wait 600` reads `600` as the directory.
- **`--debug-id-reference` is now automatic:** in v3 that flag let `sourcemaps
  upload` take the debug ID from the linked sourcemap when it couldn't verify
  one in the bundle itself, for example in binary bundles.
  v4 does this by default. If a sourcemap already carries `debug_id`
  — from a bundler plugin configured with `sourcemaps.disable:
  'disable-upload'`, or copied across by a tool like React Native's
  `copy-debugid.js` — `inject` and `upload` adopt that ID rather than generating a
  new one.

See [`sourcemap`](/commands/sourcemap/) for details.

## Proxies

v4 sends its API requests and uploads through the proxy that `HTTPS_PROXY` or
`HTTP_PROXY` names, and skips it for the hosts in `NO_PROXY`. The lowercase
forms also work and win when both are set. What changed from v3:

- **`https://` requests read only `HTTPS_PROXY`.** v3 sent every request
  through `http_proxy` when it was set, so set `HTTPS_PROXY` for `sentry.io`
  and other `https://` servers.
- **`.sentryclirc` `[http]` proxy options are not read.** Replace
  `proxy_url`, `proxy_username`, and `proxy_password` with a URL that carries
  the credentials: `HTTPS_PROXY=http://user:password@proxy.example.com:3128`.
  Percent-encode special characters in them.

The standalone binary and the npm package on Node.js 24.14+ honor these
variables by default. On older Node.js, also set `NODE_USE_ENV_PROXY=1`
(Node.js 22.21+); the CLI warns when it can't apply the proxy.

## Configuration

Configuration precedence is unchanged in spirit and fully backward compatible:

1. CLI flags
2. `SENTRY_ORG` / `SENTRY_PROJECT` env vars (`SENTRY_PROJECT` accepts
   `org/project`). Without `SENTRY_ORG`, the org embedded in an org auth
   token (`sntrys_…`) is used, as in v3
3. Stored defaults (`sentry auth login` / `sentry cli defaults`)
4. DSN auto-detection from your source and `.env` files
5. Directory-name inference

Your existing **`.sentryclirc`** and `SENTRY_*` environment variables are still
read. See [Configuration](/configuration/) for the full list. What v4 no longer
reads:

- **`.sentryclirc` keys other than** `[defaults] org`, `project`, and `url`,
  and `[auth] token`. Files named `sentrycli.ini` are not read at all.
- **`sentry.properties`** and the `SENTRY_PROPERTIES` variable. Set
  `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`, and `SENTRY_URL` in the
  environment, or move the values to `.sentryclirc`.
- **`.env` files.** v3 loaded `.env` into its environment (`SENTRY_LOAD_DOTENV`,
  `SENTRY_DOTENV_PATH`); v4 reads them only to detect a DSN. Export the
  variables in the shell or CI job instead.
- **`CURL_CA_BUNDLE`, `SSL_CERT_FILE`, and `[http] verify_ssl`.** For a custom
  CA, set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` or run
  `sentry cli defaults ca-cert /path/to/ca.pem`.

A self-hosted `url` in `.sentryclirc` is used only when your credentials are
for that server: an organization auth token (`sntrys_…`) it issued, a login
with `sentry auth login --url <url>`, or `SENTRY_URL` set to the same URL.
Otherwise the command stops with exit code 13 before sending any request.

### Telemetry

v4 sends usage data and error reports about the CLI itself to Sentry. To opt
out, set `SENTRY_CLI_NO_TELEMETRY=1` or `DO_NOT_TRACK=1`, or run
`sentry cli defaults telemetry off`. Either variable opts out with any value
except an empty or false-like one (`0`, `false`, `no`, `off`), so
`DO_NOT_TRACK=true` works too.

## Getting help

- `sentry --help` — top-level command list
- `sentry <command> --help` — details and flags for any command
- [Command reference](/commands/) · [Exit codes](/exit-codes/) ·
  [Configuration](/configuration/)

If a command you relied on isn't covered here, please
[open an issue](https://github.com/getsentry/toolkit/issues) — we want the
migration to be painless.
