import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyRekey, parseArgs, planRekey, runCli } from "../src/remember/rekey-default-archives.ts";
import { RememberSystem } from "../src/remember/system.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** An archive folder with two `default` archives and one archive of alice. The videos are stand-ins. */
function fixture(): string {
  const d = mkdtempSync(join(tmpdir(), "remember-rekey-"));
  dirs.push(d);
  const sidecar = (n: number) =>
    JSON.stringify({
      version: 2,
      created_at: 1,
      total_chunks: n,
      chunks: Array.from({ length: n }, (_, i) => ({ text: `chunk ${i}`, embedding: [] })),
    });
  for (const [stem, n] of [["user_default_100", 2], ["user_default_200", 1], ["user_alice_5", 1]] as const) {
    writeFileSync(join(d, `${stem}.mp4`), "video");
    writeFileSync(join(d, `${stem}.json`), sidecar(n));
  }
  return d;
}

function snapshot(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .map((n) => `${n}:${statSync(join(dir, n)).mtimeMs}`);
}

describe("rekey of default archives", () => {
  test("a dry run lists every default archive with its chunk count and changes nothing", () => {
    const d = fixture();
    const before = snapshot(d);
    const plan = planRekey(d, {});
    expect(plan.candidates.map((c) => [c.stem, c.chunks])).toEqual([
      ["user_default_100", 2],
      ["user_default_200", 1],
    ]);
    expect(plan.moves).toEqual([]);
    expect(snapshot(d)).toEqual(before);
  });

  test("the CLI dry run reports the count and writes nothing", () => {
    const d = fixture();
    const before = snapshot(d);
    const out: string[] = [];
    const code = runCli(["--archive-dir", d], (l) => out.push(l));
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("default archives: 2 (3 chunks)");
    expect(out.join("\n")).toContain("dry run");
    expect(snapshot(d)).toEqual(before);
  });

  test("--apply without a map is refused, because no archive records its owner", () => {
    const d = fixture();
    const before = snapshot(d);
    const out: string[] = [];
    expect(runCli(["--archive-dir", d, "--apply"], (l) => out.push(l))).toBe(2);
    expect(out.join("\n")).toContain("--map");
    expect(snapshot(d)).toEqual(before);
  });

  test("apply renames both files of each mapped archive, and a second apply is a no-op", () => {
    const d = fixture();
    const plan = planRekey(d, { user_default_100: "alice" });
    expect(plan.moves.map((m) => [m.stem, m.target])).toEqual([["user_default_100", "user_alice_100"]]);
    expect(applyRekey(d, plan)).toBe(1);
    expect(readdirSync(d).sort()).toEqual([
      "user_alice_100.json",
      "user_alice_100.mp4",
      "user_alice_5.json",
      "user_alice_5.mp4",
      "user_default_200.json",
      "user_default_200.mp4",
    ]);
    const again = planRekey(d, { user_default_100: "alice" });
    expect(again.moves).toEqual([]);
    expect(again.unknown).toEqual(["user_default_100"]);
    expect(applyRekey(d, again)).toBe(0);

    const s = new RememberSystem({ active_db: ":memory:", archive_dir: d });
    expect(Object.keys(s.archiveIndex.alice ?? {}).sort()).toEqual(["100", "5"]);
    s.close();
  });

  test("a target that exists is skipped and reported", () => {
    const d = fixture();
    writeFileSync(join(d, "user_bob_200.json"), "{}");
    const plan = planRekey(d, { user_default_200: "bob" });
    expect(plan.moves).toEqual([]);
    expect(plan.collisions).toEqual(["user_default_200"]);
  });

  test("an owner that is empty, default or holds a path separator is refused", () => {
    const d = fixture();
    for (const owner of ["", "default", "a/b", "a\\b", ".."]) {
      expect(() => planRekey(d, { user_default_100: owner })).toThrow("owner");
    }
  });

  test("a missing archive folder fails loudly", () => {
    expect(() => planRekey(join(tmpdir(), "remember-rekey-no-such-dir"), {})).toThrow("archive folder");
    expect(() => parseArgs([])).toThrow("--archive-dir");
  });
});
