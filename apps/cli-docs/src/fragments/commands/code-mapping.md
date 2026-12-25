

## Input Format

```json
[
  { "stackRoot": "com/example/module", "sourceRoot": "src/main/java/com/example/module" },
  { "stackRoot": "com/example/other", "sourceRoot": "src/main/java/com/example/other" }
]
```

## Important Notes

- Repository name and default branch are **auto-detected** from git remotes if
  not provided via `--repo` and `--default-branch`.
- Mappings are uploaded in batches of 300 per API request.
