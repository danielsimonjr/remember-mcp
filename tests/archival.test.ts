import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RememberSystem } from "../src/remember/system.ts";

function system(dir: string, overrides: Record<string, unknown> = {}) {
  return new RememberSystem({
    active_db: join(dir, "active.db"),
    archive_dir: join(dir, "archives") + "/",
    archive_threshold_days: 0,
    archive_min_salience: 0.5,
    ...overrides,
  });
}

describe("archival", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  function tmp() {
    const d = mkdtempSync(join(tmpdir(), "remember-arch-"));
    dirs.push(d);
    return d;
  }

  test("archives only low-salience memories and conserves totals", async () => {
    const s = system(tmp());
    await s.addMemory({ content: "High value: the deploy key rotation runbook", tags: ["ops"] });
    await s.addMemory({ content: "Trivia: the office plant needs water", tags: ["misc"] });
    await s.addMemory({ content: "High value: the incident postmortem for 08-13", tags: ["ops"] });

    const before = await s.getStats();
    expect(before.active_count).toBe(3);
    expect(before.archive_count).toBe(0);

    const result = await s.archiveOldMemories({ age_days: 0, min_salience: 0.5 });
    expect(result.archived_count + result.active_remaining).toBe(before.active_count);

    const after = await s.getStats();
    expect(after.active_count).toBe(result.active_remaining);
    expect(after.total_memories).toBe(before.total_memories);
    if (result.archived_count > 0) {
      expect(after.archive_file_count).toBeGreaterThanOrEqual(1);
      expect(after.archive_count).toBe(result.archived_count);
    }
    s.close();
  }, 120_000);

  test("default user archive is recorded under 'default'", async () => {
    const s = system(tmp());
    for (const text of ["alpha runbook", "beta postmortem", "gamma trivia"]) {
      await s.addMemory({ content: text, tags: ["t"] });
    }
    const result = await s.archiveOldMemories({
      age_days: 0,
      min_salience: 1.0,
      user_id: null,
    });
    expect(result.archived_count).toBeGreaterThan(0);
    expect(Object.keys(s.archiveIndex).length).toBeGreaterThan(0);
    expect("default" in s.archiveIndex).toBe(true);
    const after = await s.getStats();
    expect(after.archive_count).toBeGreaterThan(0);
    s.close();
  }, 120_000);

  test("an archive key is the owner of each memory, not the caller's user_id", async () => {
    const s = system(tmp());
    await s.addMemory({ content: "alice keeps the pager rota", user_id: "alice" });
    await s.addMemory({ content: "an unowned note about lunch" });
    const result = await s.archiveOldMemories({ age_days: 0, min_salience: 1.0, all_owners: true });
    expect(result.archived_count).toBe(2);
    expect(Object.keys(s.archiveIndex).sort()).toEqual(["alice", "default"]);
    const hits = await s.query({ query: "pager rota", user_id: "alice" });
    expect(hits.some((h) => h.content.includes("pager rota"))).toBe(true);
    const unowned = await s.query({ query: "pager rota" });
    expect(unowned.some((h) => h.content.includes("pager rota"))).toBe(false);
    s.close();
  }, 120_000);

  test("no user_id scopes archive and query to the owner 'default' only", async () => {
    const s = system(tmp());
    await s.addMemory({ content: "alice keeps the pager rota", user_id: "alice" });
    await s.addMemory({ content: "an unowned note about the pager" });
    expect((await s.query({ query: "pager", include_archive: false })).map((h) => h.content)).toEqual([
      "an unowned note about the pager",
    ]);
    const result = await s.archiveOldMemories({ age_days: 0, min_salience: 1.0 });
    expect(result.archived_count).toBe(1);
    expect(result.active_remaining).toBe(0);
    expect(Object.keys(s.archiveIndex)).toEqual(["default"]);
    expect(s.active.count({ user_id: "alice" })).toBe(1);
    s.close();
  }, 120_000);

  test("all_owners: true archives and queries every owner", async () => {
    const s = system(tmp());
    await s.addMemory({ content: "alice keeps the pager rota", user_id: "alice" });
    await s.addMemory({ content: "an unowned note about the pager" });
    const active = await s.query({ query: "pager", all_owners: true, include_archive: false });
    expect(active).toHaveLength(2);
    const result = await s.archiveOldMemories({ age_days: 0, min_salience: 1.0, all_owners: true });
    expect(result.archived_count).toBe(2);
    expect(Object.keys(s.archiveIndex).sort()).toEqual(["alice", "default"]);
    const archived = await s.query({ query: "pager rota", all_owners: true });
    expect(archived.some((h) => h.content.includes("alice keeps"))).toBe(true);
    s.close();
  }, 120_000);

  test("all_owners with a user_id is an error", async () => {
    const s = system(tmp());
    await expect(s.query({ query: "x", user_id: "alice", all_owners: true })).rejects.toThrow(
      "all_owners",
    );
    await expect(
      s.archiveOldMemories({ age_days: 0, user_id: "alice", all_owners: true }),
    ).rejects.toThrow("all_owners");
    s.close();
  });

  test("a stored config that still carries auto_archive_enabled is ignored without an error", () => {
    const d = tmp();
    const legacy = {
      active_db: join(d, "active.db"),
      archive_dir: join(d, "archives") + "/",
      auto_archive_enabled: true,
    } as unknown as ConstructorParameters<typeof RememberSystem>[0];
    const s = new RememberSystem(legacy);
    expect("autoArchiveEnabled" in s).toBe(false);
    s.close();
  });

  test("archiving nothing is a no-op", async () => {
    const s = system(tmp());
    await s.addMemory({ content: "keep me", tags: ["k"] });
    const before = await s.getStats();
    const result = await s.archiveOldMemories({ age_days: 0, min_salience: -1 });
    expect(result.archived_count).toBe(0);
    const after = await s.getStats();
    expect(after.active_count).toBe(before.active_count);
    s.close();
  });

  test("age_days=0 is not treated as missing", async () => {
    const s = system(tmp(), { archive_threshold_days: 60 });
    await s.addMemory({ content: "fresh memory to archive now", tags: ["t"] });
    const result = await s.archiveOldMemories({ age_days: 0, min_salience: 1.0 });
    expect(result.archived_count).toBe(1);
    s.close();
  }, 120_000);

  test("an owner key with path parts stays inside archive_dir and survives a restart", async () => {
    const d = tmp();
    const owners = ["x/../../ESC", "../x", "a/b", "Alice", "alice", "a_1", "CON"];
    const s = system(d);
    for (const o of owners) await s.addMemory({ content: `note of owner ${o} about the pager rota`, user_id: o });
    const result = await s.archiveOldMemories({ age_days: 0, min_salience: 1.0, all_owners: true });
    expect(result.archived_count).toBe(owners.length);
    s.close();
    // Nothing was written next to archive_dir or above it.
    expect(readdirSync(d).filter((n) => !n.startsWith("active.db")).sort()).toEqual(["archives"]);
    expect(existsSync(join(d, "..", "ESC"))).toBe(false);
    const files = readdirSync(join(d, "archives"));
    expect(files.length).toBe(owners.length * 2);
    for (const f of files) expect(statSync(join(d, "archives", f)).isFile()).toBe(true);

    const again = system(d);
    expect(Object.keys(again.archiveIndex).sort()).toEqual([...owners].sort());
    for (const o of owners) {
      const hits = await again.query({ query: "pager rota", user_id: o });
      expect(hits.filter((h) => h.archived_at != null).map((h) => h.content)).toEqual([
        `note of owner ${o} about the pager rota`,
      ]);
    }
    again.close();
  }, 240_000);

  test("a failed delete leaves no archive behind, and a retry archives each memory once", async () => {
    const d = tmp();
    const s = system(d);
    await s.addMemory({ content: "alice keeps the pager rota", user_id: "alice" });
    await s.addMemory({ content: "bob keeps the pager rota too", user_id: "bob" });
    const store = (s as unknown as { active: { deleteByIds: (ids: string[]) => number } }).active;
    const real = store.deleteByIds.bind(store);
    let calls = 0;
    store.deleteByIds = (ids: string[]) => {
      calls += 1;
      if (calls === 2) throw new Error("disk I/O error");
      return real(ids);
    };
    const first = await s.archiveOldMemories({ age_days: 0, min_salience: 1.0, all_owners: true });
    expect(first.archived_count).toBe(1);
    expect(first.failed_owners).toBe(1);
    expect(Object.keys(s.archiveIndex).length).toBe(1);
    expect(readdirSync(join(d, "archives")).length).toBe(2);

    const retry = await s.archiveOldMemories({ age_days: 0, min_salience: 1.0, all_owners: true });
    expect(retry.archived_count).toBe(1);
    expect(retry.failed_owners).toBe(0);
    for (const owner of ["alice", "bob"]) {
      const hits = await s.query({ query: "pager rota", user_id: owner });
      expect(hits.filter((h) => h.content.includes("pager rota")).length).toBe(1);
    }
    s.close();
    const again = system(d);
    for (const owner of ["alice", "bob"]) {
      const hits = await again.query({ query: "pager rota", user_id: owner });
      expect(hits.filter((h) => h.content.includes("pager rota")).length).toBe(1);
    }
    again.close();
  }, 240_000);

  test("get_stats with the owner default counts the rows with no owner too", async () => {
    const s = system(tmp());
    await s.addMemory({ content: "an unowned note about lunch" });
    await s.addMemory({ content: "a default note about the rota", user_id: "default" });
    await s.addMemory({ content: "alice keeps the pager rota", user_id: "alice" });
    expect(s.active.count({ user_id: "default" })).toBe(2);
    expect((await s.getStats({ user_id: "default" })).active_count).toBe(2);
    expect((await s.getStats()).active_count).toBe(2);
    expect((await s.getStats({ user_id: "alice" })).active_count).toBe(1);
    expect((await s.getStats({ all_owners: true })).active_count).toBe(3);
    s.close();
  });

  test("get_stats without user_id counts the archives of the owner default only", async () => {
    const s = system(tmp());
    await s.addMemory({ content: "alice keeps the pager rota", user_id: "alice" });
    await s.addMemory({ content: "an unowned note about lunch" });
    await s.archiveOldMemories({ age_days: 0, min_salience: 1.0, all_owners: true });
    expect((await s.getStats()).archive_count).toBe(1);
    expect((await s.getStats({ user_id: "alice" })).archive_count).toBe(1);
    expect((await s.getStats({ all_owners: true })).archive_count).toBe(2);
    s.close();
  }, 120_000);

  test("recall without user_id finds the archives of the owner default only", async () => {
    const s = system(tmp());
    await s.addMemory({ content: "alice keeps the pager rota", user_id: "alice" });
    await s.archiveOldMemories({ age_days: 0, min_salience: 1.0, user_id: "alice" });
    const file = Object.values(s.archiveIndex["alice"]!)[0]!.file;
    await expect(s.recallFromArchive({ archive_file: file, content: "alice keeps the pager rota" })).rejects.toThrow(
      "Unknown archive",
    );
    const back = await s.recallFromArchive({ archive_file: file, content: "alice keeps the pager rota", user_id: "alice" });
    expect(back).toBeTruthy();
    s.close();
  }, 120_000);

  test("a non-boolean all_owners is an error", async () => {
    const s = system(tmp());
    const bad = "true" as unknown as boolean;
    await expect(s.query({ query: "x", all_owners: bad })).rejects.toThrow("all_owners must be a boolean");
    await expect(s.archiveOldMemories({ age_days: 0, all_owners: bad })).rejects.toThrow("all_owners must be a boolean");
    await expect(s.getStats({ all_owners: bad })).rejects.toThrow("all_owners must be a boolean");
    s.close();
  });
});
