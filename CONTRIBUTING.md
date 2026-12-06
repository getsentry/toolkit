# Contributing

Thanks for helping out. To set up and learn the codebase, start at the
[Toolkit documentation index](docs/README.md) and `AGENTS.md`.

## Pull requests from outside contributors

Fixes for issues you find are welcome, and tiny fixes don't need an issue
first. We close pull requests that add noise:

- **Edge cases that don't matter.** Fixes for cases that can't happen, are very
  unlikely, or change nothing when they do. Check the callers and say how a
  real user hits the bug.
- **One pull request per instance of the same fix.** Fix every instance of a
  lint rule or pattern in one sweep.
- **Patches on symptoms.** When several bugs share a root cause, fix the cause,
  or reuse or add a shared helper, instead of patching each place.

Keep at most 10 non-draft pull requests open at a time. A workflow closes new
ones past that. Drafts don't count.
