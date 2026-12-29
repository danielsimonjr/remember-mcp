<!-- repo-map:no-verification -->
<!-- GENERATED FILE -- do not edit by hand.
     Regenerate with `repo-tools map`. -->

# Complete File Inventory

This report lists each source file that the map census finds, with a disposition. The census reads the files that git tracks. Outside a git work tree, it walks the folder. The census skips tool state, dependency folders and build output (for example `.git/`, `node_modules/`, `dist/` and `target/`), and `obj/` and `bin/` for C#.

**Language**: typescript

**Total files**: 30

## Disposition counts

| Disposition | Count | Meaning |
| --- | --: | --- |
| `reachable` | 11 | A `src`-area file that an entry root reaches. |
| `build-entry` | 3 | A `src`-area file that is an entry root, or an ambient `.d.ts` file that the compiler reads. |
| `test-only` | 0 | A `src`-area file that only a test reaches. |
| `orphan` | 1 | A `src`-area file that nothing reaches. Delete it, or wire it to a root. |
| `test` | 15 | A file in a `test/` or `tests/` folder, or a `*.test.ts` or `*.spec.ts` file. |
| `tool` | 0 | A file in a `tools/` or `scripts/` folder outside `src/`. |
| `config` | 0 | A `*.config.*` file of TypeScript or JavaScript. |
| `example` | 0 | A file in `examples/` or `docs/`. |
| `bench` | 0 | A file in `bench/` or `benchmarks/`, or a `*.bench.*` file. |
| **Total** | **30** | |

## Per-area counts

| Area | Files |
| --- | --: |
| `src` | 15 |
| `tests` | 15 |

## Per-package counts

| Package | Files |
| --- | --: |
| `(root)` | 15 |
| `remember-mcp` | 15 |

## All files

| File | Package | Area | Disposition | Lines |
| --- | --- | --- | --- | --: |
| `src/example.ts` | remember-mcp | src | orphan | 97 |
| `src/index.ts` | remember-mcp | src | build-entry | 38 |
| `src/remember/active-store.ts` | remember-mcp | src | reachable | 339 |
| `src/remember/archive.ts` | remember-mcp | src | reachable | 235 |
| `src/remember/embeddings.ts` | remember-mcp | src | reachable | 147 |
| `src/remember/ensure-dir.ts` | remember-mcp | src | reachable | 29 |
| `src/remember/file-indexer.ts` | remember-mcp | src | reachable | 671 |
| `src/remember/index.ts` | remember-mcp | src | build-entry | 11 |
| `src/remember/scheduler.ts` | remember-mcp | src | reachable | 107 |
| `src/remember/sectors.ts` | remember-mcp | src | reachable | 104 |
| `src/remember/system.ts` | remember-mcp | src | reachable | 555 |
| `src/remember/types.ts` | remember-mcp | src | reachable | 78 |
| `src/server.ts` | remember-mcp | src | build-entry | 59 |
| `src/tools.ts` | remember-mcp | src | reachable | 588 |
| `src/version.ts` | remember-mcp | src | reachable | 5 |
| `tests/archival.test.ts` | (root) | tests | test | 267 |
| `tests/archive-names.test.ts` | (root) | tests | test | 147 |
| `tests/bare-paths.test.ts` | (root) | tests | test | 155 |
| `tests/embeddings.test.ts` | (root) | tests | test | 353 |
| `tests/ensure-dir.test.ts` | (root) | tests | test | 51 |
| `tests/file-indexing.test.ts` | (root) | tests | test | 645 |
| `tests/mcp-stdio.test.ts` | (root) | tests | test | 141 |
| `tests/mcp-stdio.ts` | (root) | tests | test | 204 |
| `tests/protocol.test.ts` | (root) | tests | test | 104 |
| `tests/recall.test.ts` | (root) | tests | test | 83 |
| `tests/scheduler.test.ts` | (root) | tests | test | 182 |
| `tests/tool-contract.test.ts` | (root) | tests | test | 40 |
| `tests/tool-handlers.test.ts` | (root) | tests | test | 611 |
| `tests/version.test.ts` | (root) | tests | test | 11 |
| `tests/video.test.ts` | (root) | tests | test | 182 |

## Skipped links

Links (symbolic links and junctions) that the census did not follow. A link can point to another repository, so no file behind a link is in this inventory or in the graph.

_None._

## Warnings

_None._
