/**
 * RememberSystem — hybrid active (SQLite) + archive (QR video) manager.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { ActiveStore, ownerWhere, type OwnerScope } from "./active-store.ts";
import { ensureDir } from "./ensure-dir.ts";
import {
  encodeChunks,
  searchSidecar,
  sidecarChunkCount,
} from "./archive.ts";
import {
  type ArchiveIndex,
  type ArchiveInfo,
  type ArchiveStats,
  type HybridMemoryResult,
  MemoryLocation,
  type SystemStats,
} from "./types.ts";

export const MAX_CONTENT_CHARS = 100_000;
export const MAX_QUERY_K = 100;

function stableChunkId(timestamp: string, chunk: string): string {
  const digest = createHash("sha256").update(chunk, "utf8").digest("hex").slice(0, 16);
  return `archive_${timestamp}_${digest}`;
}

/**
 * Options of `RememberSystem`. Each option has a default.
 */
export interface RememberSystemOptions {
  active_db?: string;
  archive_dir?: string;
  archive_threshold_days?: number;
  archive_min_salience?: number;
}

/**
 * Hybrid memory manager.
 * It keeps memories in an `ActiveStore` and moves old, low-salience memories into QR-video archives.
 * A query searches both stores, unless the caller excludes the archives.
 */
export class RememberSystem {
  readonly activeDb: string;
  readonly archiveDir: string;
  readonly archiveThresholdDays: number;
  readonly archiveMinSalience: number;
  readonly active: ActiveStore;
  archiveIndex: ArchiveIndex = {};
  private writeLock: Promise<void> = Promise.resolve();
  private archiveLock: Promise<void> = Promise.resolve();

  constructor(opts: RememberSystemOptions = {}) {
    this.activeDb = opts.active_db ?? "remember_active.db";
    this.archiveDir = opts.archive_dir ?? "archives/";
    this.archiveThresholdDays = opts.archive_threshold_days ?? 60;
    this.archiveMinSalience = opts.archive_min_salience ?? 0.2;

    ensureDir(this.archiveDir);
    this.active = new ActiveStore(this.activeDb);
    this._loadArchiveIndex();
  }

  /** Normalize user_id into the archive bookkeeping key (`None` → `"default"`). */
  static archiveKey(userId?: string | null): string {
    return userId || "default";
  }

  /**
   * Encode an archive key into the file-name part of an archive.
   * Each character outside `a-z`, `0-9` and `-` becomes `%XX` per UTF-8 byte, with upper-case hex digits.
   * The result has no path separator, no dot and no underscore, so it cannot leave the archive folder.
   * Two keys that differ only in case get names that differ in more than case, so a case-insensitive file system keeps them apart.
   * Throws when the encoded key is longer than 200 characters.
   */
  static encodeArchiveKey(key: string): string {
    let out = "";
    for (const byte of Buffer.from(key, "utf8")) {
      const c = String.fromCharCode(byte);
      out += /[a-z0-9-]/.test(c) ? c : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
    if (out.length > 200) throw new Error(`archive key is too long for a file name (${out.length} > 200 encoded characters)`);
    return out;
  }

  /** Decode the file-name part of an archive into its key. Returns null when the part is not a valid encoding. */
  static decodeArchiveKey(part: string): string | null {
    try {
      return decodeURIComponent(part);
    } catch {
      return null;
    }
  }

  private async withWriteLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const prev = this.writeLock;
    this.writeLock = prev.then(() => gate);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async withArchiveLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const prev = this.archiveLock;
    this.archiveLock = prev.then(() => gate);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private _loadArchiveIndex(): void {
    if (!existsSync(this.archiveDir)) return;
    for (const name of readdirSync(this.archiveDir)) {
      if (!name.endsWith(".mp4")) continue;
      const stem = name.slice(0, -4);
      if (!stem.startsWith("user_")) continue;
      const rest = stem.slice("user_".length);
      const lastUnderscore = rest.lastIndexOf("_");
      if (lastUnderscore <= 0) continue;
      const userId = RememberSystem.decodeArchiveKey(rest.slice(0, lastUnderscore));
      if (userId === null) continue;
      const timestamp = rest.slice(lastUnderscore + 1);
      if (!/^\d+$/.test(timestamp)) continue;

      const videoPath = join(this.archiveDir, name);
      const indexPath = join(this.archiveDir, `${stem}.json`);
      if (!this.archiveIndex[userId]) this.archiveIndex[userId] = {};
      this.archiveIndex[userId]![timestamp] = {
        file: videoPath,
        index: indexPath,
        created_at: Number(timestamp),
        memory_count: sidecarChunkCount(indexPath),
      };
    }
  }

  private static validateContent(content: string): string {
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("content must be a non-empty string");
    }
    if (content.length > MAX_CONTENT_CHARS) {
      throw new Error(
        `content exceeds ${MAX_CONTENT_CHARS} characters (${content.length} given)`,
      );
    }
    return content;
  }

  private static validateK(k: number, name = "k"): number {
    if (!Number.isInteger(k) || k < 1 || k > MAX_QUERY_K) {
      throw new Error(`${name} must be an integer between 1 and ${MAX_QUERY_K}`);
    }
    return k;
  }

  async addMemory(opts: {
    content: string;
    user_id?: string | null;
    tags?: string[] | null;
    metadata?: Record<string, unknown> | null;
  }): Promise<Record<string, unknown>> {
    const content = RememberSystem.validateContent(opts.content);
    const result = await this.withWriteLock(() =>
      this.active.addMemory({
        content,
        user_id: opts.user_id,
        tags: opts.tags,
        metadata: opts.metadata,
      }),
    );
    return { ...result, location: MemoryLocation.ACTIVE };
  }

  async query(opts: {
    query: string;
    k?: number;
    user_id?: string | null;
    all_owners?: boolean;
    include_archive?: boolean;
    sectors?: string[] | null;
  }): Promise<HybridMemoryResult[]> {
    if (typeof opts.query !== "string" || !opts.query.trim()) {
      throw new Error("query must be a non-empty string");
    }
    const k = RememberSystem.validateK(opts.k ?? 10);
    const includeArchive = opts.include_archive !== false;
    ownerWhere(opts); // throws for all_owners with a user_id

    const results: HybridMemoryResult[] = [];
    const active = this.active.query({
      query: opts.query,
      k,
      user_id: opts.user_id,
      all_owners: opts.all_owners,
      sectors: opts.sectors,
    });

    for (const mem of active) {
      results.push({
        id: mem.id,
        content: mem.content,
        score: mem.score ?? 0,
        location: MemoryLocation.ACTIVE,
        sectors: mem.sectors,
        primary_sector: mem.primary_sector,
        salience: mem.salience,
        last_seen_at: mem.last_seen_at,
      });
    }

    if (includeArchive) {
      const keys = opts.all_owners
        ? Object.keys(this.archiveIndex)
        : [RememberSystem.archiveKey(opts.user_id)];
      for (const key of keys) {
        if (key in this.archiveIndex) {
          results.push(...(await this._queryArchives(opts.query, key, k)));
        }
      }
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, k);
  }

  private async _queryArchives(
    query: string,
    key: string,
    k: number,
  ): Promise<HybridMemoryResult[]> {
    const userArchives = this.archiveIndex[key] ?? {};
    const results: HybridMemoryResult[] = [];

    for (const [timestamp, info] of Object.entries(userArchives)) {
      try {
        const hits = searchSidecar(info.index, query, k);
        for (const hit of hits) {
          results.push({
            id: stableChunkId(timestamp, hit.text),
            content: hit.text,
            score: hit.score * 0.8,
            location: MemoryLocation.ARCHIVE,
            sectors: ["semantic"],
            primary_sector: "semantic",
            salience: 0,
            last_seen_at: info.created_at,
            archived_at: info.created_at,
            archive_file: info.file,
          });
        }
      } catch (err) {
        console.error(`Error querying archive ${info.file}:`, err);
      }
    }
    return results;
  }

  async archiveOldMemories(opts: {
    age_days?: number | null;
    min_salience?: number | null;
    user_id?: string | null;
    all_owners?: boolean;
  } = {}): Promise<ArchiveStats> {
    const scope = { user_id: opts.user_id, all_owners: opts.all_owners };
    ownerWhere(scope); // throws for all_owners with a user_id
    let ageDays =
      opts.age_days === null || opts.age_days === undefined
        ? this.archiveThresholdDays
        : Number(opts.age_days);
    let minSalience =
      opts.min_salience === null || opts.min_salience === undefined
        ? this.archiveMinSalience
        : Number(opts.min_salience);
    ageDays = Math.trunc(ageDays);
    if (ageDays < 0) throw new Error("age_days must be >= 0");

    const ageThresholdMs = Date.now() - ageDays * 24 * 60 * 60 * 1000;

    return this.withArchiveLock(async () => {
      const eligible = await this.withWriteLock(() =>
        this.active.selectEligible({
          ...scope,
          age_threshold_ms: ageThresholdMs,
          min_salience: minSalience,
        }),
      );

      if (eligible.length === 0) {
        return {
          archived_count: 0,
          active_remaining: this.active.count(scope),
          archive_size_bytes: 0,
          compression_ratio: 1,
          failed_owners: 0,
        };
      }

      // The archive key is the owner of each memory, never the caller's user_id.
      // One pass writes one archive per owner.
      const byOwner = new Map<string, Array<{ id: string; content: string }>>();
      for (const m of eligible) {
        const key = RememberSystem.archiveKey(m.user_id);
        const group = byOwner.get(key);
        if (group) group.push(m);
        else byOwner.set(key, [m]);
      }

      let archivedCount = 0;
      let archiveSize = 0;
      let originalSize = 0;
      let failedOwners = 0;
      for (const [key, group] of byOwner) {
        let fileKey: string;
        try {
          fileKey = RememberSystem.encodeArchiveKey(key);
        } catch (err) {
          console.error(`Archive skipped for one owner:`, err);
          failedOwners += 1;
          continue;
        }
        const timestamp = this._nextArchiveTimestamp(key, fileKey);
        const archiveFilename = `user_${fileKey}_${timestamp}`;
        const videoPath = join(this.archiveDir, `${archiveFilename}.mp4`);
        const indexPath = join(this.archiveDir, `${archiveFilename}.json`);
        const contents = group.map((m) => m.content);

        try {
          await encodeChunks(contents, videoPath, indexPath);
        } catch (err) {
          console.error(`Memvid encoding failed for ${videoPath}:`, err);
          failedOwners += 1;
          continue;
        }

        let size: number;
        try {
          size = await this.withWriteLock(() =>
            this._commitArchive({
              key,
              timestamp,
              videoPath,
              indexPath,
              memoryIds: group.map((m) => m.id),
            }),
          );
        } catch (err) {
          console.error(`Archive commit failed for ${videoPath}:`, err);
          failedOwners += 1;
          continue;
        }
        archivedCount += group.length;
        archiveSize += size;
        originalSize += contents.reduce((n, c) => n + Buffer.byteLength(c, "utf8"), 0);
      }

      return {
        archived_count: archivedCount,
        active_remaining: this.active.count(scope),
        archive_size_bytes: archiveSize,
        compression_ratio: archiveSize > 0 ? originalSize / archiveSize : 1,
        failed_owners: failedOwners,
      };
    });
  }

  /**
   * Return the first Unix second, from now on, that no archive of this key uses.
   * An archive name holds whole seconds. Two passes in one second would write the same files.
   * A second is taken when the index lists it.
   * A second is also taken when a video or a sidecar of that name exists on disk.
   */
  private _nextArchiveTimestamp(key: string, fileKey: string): number {
    const indexed = this.archiveIndex[key] ?? {};
    const taken = (second: number): boolean => {
      const stem = join(this.archiveDir, `user_${fileKey}_${second}`);
      return String(second) in indexed || existsSync(`${stem}.mp4`) || existsSync(`${stem}.json`);
    };
    let second = Math.floor(Date.now() / 1000);
    while (taken(second)) second += 1;
    return second;
  }

  /**
   * Delete the memories of one written archive, then record the archive under its owner key.
   * Returns the video size in bytes.
   * When the delete throws, the method removes the video and the sidecar, leaves the index unchanged and throws again.
   * The memories then stay active, and a later pass archives them once.
   */
  private _commitArchive(opts: {
    key: string;
    timestamp: number;
    videoPath: string;
    indexPath: string;
    memoryIds: string[];
  }): number {
    try {
      this.active.deleteByIds(opts.memoryIds);
    } catch (err) {
      for (const path of [opts.videoPath, opts.indexPath]) {
        try {
          unlinkSync(path);
        } catch {
          // The file was not written; nothing to remove.
        }
      }
      throw err;
    }

    const key = opts.key;
    if (!this.archiveIndex[key]) this.archiveIndex[key] = {};
    this.archiveIndex[key]![String(opts.timestamp)] = {
      file: opts.videoPath,
      index: opts.indexPath,
      created_at: opts.timestamp,
      memory_count: opts.memoryIds.length,
    };

    try {
      return statSync(opts.videoPath).size;
    } catch {
      return 0;
    }
  }

  private _lookupArchive(
    archiveFile: string,
    userId?: string | null,
  ): ArchiveInfo | null {
    if (!archiveFile || typeof archiveFile !== "string") return null;
    const needle = basename(archiveFile);
    const stem = basename(needle, extname(needle));
    // No user_id means the owner "default" only, as in query and archive passes.
    const scopes = [this.archiveIndex[RememberSystem.archiveKey(userId)] ?? {}];

    for (const archives of scopes) {
      for (const info of Object.values(archives)) {
        const filePath = info.file || "";
        const fileName = basename(filePath);
        const fileStem = basename(filePath, extname(filePath));
        if (
          archiveFile === filePath ||
          archiveFile === fileName ||
          archiveFile === fileStem ||
          needle === fileName ||
          needle === fileStem ||
          stem === fileStem
        ) {
          return info;
        }
      }
    }
    return null;
  }

  async recallFromArchive(opts: {
    archive_file: string;
    content: string;
    user_id?: string | null;
  }): Promise<Record<string, unknown>> {
    const content = RememberSystem.validateContent(opts.content);
    const info = this._lookupArchive(opts.archive_file, opts.user_id);
    // Tagged FileNotFoundError so MCP tools can map it like the Python server.
    if (!info) {
      throw Object.assign(new Error(`Unknown archive: ${opts.archive_file}`), {
        name: "FileNotFoundError",
      });
    }
    if (!existsSync(info.file)) {
      throw Object.assign(new Error(`Archive file missing on disk: ${info.file}`), {
        name: "FileNotFoundError",
      });
    }
    return this.addMemory({
      content,
      user_id: opts.user_id,
      metadata: { recalled_from: info.file },
    });
  }

  private _archiveTotals(
    scope: OwnerScope,
  ): { memoryCount: number; fileCount: number; sizeBytes: number } {
    const groups = scope.all_owners
      ? Object.values(this.archiveIndex)
      : [this.archiveIndex[RememberSystem.archiveKey(scope.user_id)] ?? {}];

    let memoryCount = 0;
    let fileCount = 0;
    let sizeBytes = 0;
    for (const archives of groups) {
      fileCount += Object.keys(archives).length;
      for (const info of Object.values(archives)) {
        memoryCount += Number(info.memory_count || 0);
        try {
          sizeBytes += statSync(info.file).size;
        } catch {
          // missing file
        }
      }
    }
    return { memoryCount, fileCount, sizeBytes };
  }

  /**
   * Return the counts, the sizes and the average salience for an owner scope.
   * A string is the `user_id`. No `user_id` means the owner `default` only; `all_owners: true` covers every owner.
   * `active_db_size` is always the size of the whole database file.
   */
  async getStats(scope: OwnerScope | string | null = {}): Promise<SystemStats> {
    const owners: OwnerScope = typeof scope === "string" || scope === null ? { user_id: scope } : scope;
    const { count: activeCount, avg: avgSalience } = this.active.countAndAvgSalience(owners);
    const { memoryCount, fileCount, sizeBytes } = this._archiveTotals(owners);

    let activeDbSize = 0;
    if (existsSync(this.activeDb)) {
      try {
        activeDbSize = statSync(this.activeDb).size;
      } catch {
        activeDbSize = 0;
      }
    }

    const totalSize = activeDbSize + sizeBytes;
    return {
      active_count: activeCount,
      archive_count: memoryCount,
      archive_file_count: fileCount,
      total_memories: activeCount + memoryCount,
      active_db_size: activeDbSize,
      archive_size: sizeBytes,
      total_size: totalSize,
      compression_ratio: activeDbSize > 0 ? totalSize / activeDbSize : 1,
      avg_salience: avgSalience,
    };
  }

  close(): void {
    this.active.close();
  }
}

export { MemoryLocation };
