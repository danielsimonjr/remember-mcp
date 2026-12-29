# Documentation index

Design documents:

- [architecture/OVERVIEW.md](architecture/OVERVIEW.md) — what the server does, the layout, the key numbers.
- [architecture/ARCHITECTURE.md](architecture/ARCHITECTURE.md) — the principles and the design decisions.
- [architecture/COMPONENTS.md](architecture/COMPONENTS.md) — each module and its public functions.
- [architecture/DATAFLOW.md](architecture/DATAFLOW.md) — the path of each operation through the code.
- [architecture/API.md](architecture/API.md) — the 13 tools and the library classes.

Generated reports:

- [architecture/FILE_INVENTORY.md](architecture/FILE_INVENTORY.md) — every source file and its disposition.
- [architecture/TEST_COVERAGE.md](architecture/TEST_COVERAGE.md) — which source files the tests import.
- [architecture/DEPENDENCY_GRAPH.md](architecture/DEPENDENCY_GRAPH.md) — which module imports which.
- [architecture/unused-analysis.md](architecture/unused-analysis.md) — files and exports that nothing uses.
- [architecture/duplicate-symbols.md](architecture/duplicate-symbols.md) — names that more than one file defines.

Regenerate the reports with `repo-tools map . --out=docs/architecture`.
Check them against the code with `repo-tools check . --docs=docs/architecture`.

Completed plans and specs go to `docs/archive/`.

The root [README](../README.md#documentation) carries the same list with
one-line descriptions.
