<!-- repo-map:no-verification -->
<!-- GENERATED FILE -- do not edit by hand.
     Regenerate with `repo-tools map`. -->

# Test Coverage Analysis

## Summary

| Metric | Count |
|--------|-------|
| Total Source Files | 16 |
| Total Test Files | 15 |
| Source Files with Tests | 11 |
| Source Files without Tests | 5 |
| Coverage (raw, direct-import) | **68.8%** |
---

## Source Files Not Imported By A Test

The following 5 source files are not directly imported by any test file:

### root/

- `src/example.ts`
- `src/index.ts`
- `src/server.ts`

### remember/

- `src/remember/active-store.ts`
- `src/remember/sectors.ts`

---

## Source Files Imported By A Test

| Source File | Test Files |
|-------------|------------|
| `remember/archive.ts` | `embeddings.test.ts`, `file-indexing.test.ts`, `video.test.ts` |
| `remember/embeddings.ts` | `embeddings.test.ts` |
| `remember/ensure-dir.ts` | `ensure-dir.test.ts` |
| `remember/file-indexer.ts` | `file-indexing.test.ts`, `version.test.ts` |
| `remember/index.ts` | `version.test.ts` |
| `remember/rekey-default-archives.ts` | `rekey-default-archives.test.ts` |
| `remember/scheduler.ts` | `scheduler.test.ts`, `version.test.ts` |
| `remember/system.ts` | `archival.test.ts`, `archive-names.test.ts`, `embeddings.test.ts`, `recall.test.ts`, `rekey-default-archives.test.ts`, `scheduler.test.ts`, `version.test.ts`, `video.test.ts` |
| `remember/types.ts` | `version.test.ts` |
| `src/tools.ts` | `tool-contract.test.ts` |
| `src/version.ts` | `version.test.ts` |

---

## Test File Details

| Test File | Imports from Source |
|-----------|---------------------|
| `tests/archival.test.ts` | 1 files |
| `tests/archive-names.test.ts` | 1 files |
| `tests/bare-paths.test.ts` | 0 files |
| `tests/embeddings.test.ts` | 3 files |
| `tests/ensure-dir.test.ts` | 1 files |
| `tests/file-indexing.test.ts` | 2 files |
| `tests/mcp-stdio.test.ts` | 0 files |
| `tests/protocol.test.ts` | 0 files |
| `tests/recall.test.ts` | 1 files |
| `tests/rekey-default-archives.test.ts` | 2 files |
| `tests/scheduler.test.ts` | 2 files |
| `tests/tool-contract.test.ts` | 1 files |
| `tests/tool-handlers.test.ts` | 0 files |
| `tests/version.test.ts` | 6 files |
| `tests/video.test.ts` | 2 files |
