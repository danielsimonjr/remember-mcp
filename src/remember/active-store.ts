/**
 * Active memory store backed by bun:sqlite.
 *
 * Replaces openmemory-python's MemorySystem for the hot path: add, query,
 * salience, and forget. Embeddings are the local hasher (see embeddings.ts).
 */

import { Database } from "bun:sqlite";
import { ensureDir } from "./ensure-dir.ts";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import {
  blobToEmbedding,
  cosine,
  currentVector,
  embed,
  embeddingToBlob,
  hasNonAscii,
} from "./embeddings.ts";
import { classifySectors } from "./sectors.ts";
import type { SectorType } from "./types.ts";

/**
 * A memory that the active store read back, with its JSON columns decoded.
 * `score` is present only on a query result.
 */
export interface ActiveMemoryRow {
  id: string;
  content: string;
  user_id: string | null;
  primary_sector: SectorType;
  sectors: SectorType[];
  salience: number;
  created_at: number;
  last_seen_at: number;
  tags: string[];
  metadata: Record<string, unknown>;
  score?: number;
}

/**
 * The fields that `ActiveStore.addMemory` returns for a new memory.
 */
export interface AddMemoryResult {
  id: string;
  content: string;
  primary_sector: string;
  sectors: string[];
  salience: number;
  user_id: string | null;
  tags: string[];
  created_at: number;
}

// Fresh memories start below 1.0 so an explicit `min_salience: 1.0`
// archival (the "archive everything eligible by age" probe used in tests
// and by operators) actually selects them. `salience < min_salience` is
// the keep-floor rule — matching the Python openmemory path.
const INITIAL_SALIENCE = 0.85;
const HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * The owners that one read or one archive pass covers.
 * A `user_id` selects that owner. No `user_id` (or `"default"`) selects the owner `default`:
 * the rows with no owner, an empty owner or the owner `"default"`.
 * `all_owners: true` selects every row. It cannot be combined with a `user_id`.
 */
export interface OwnerScope {
  user_id?: string | null;
  all_owners?: boolean;
}

/**
 * Return the SQL condition and its parameters for an owner scope.
 * Throws for `all_owners` with a `user_id`, and for an `all_owners` that is not a boolean.
 */
export function ownerWhere(scope: OwnerScope): { sql: string; params: string[] } {
  if (scope.all_owners !== undefined && typeof scope.all_owners !== "boolean") {
    throw new Error("all_owners must be a boolean");
  }
  if (scope.all_owners) {
    if (scope.user_id) throw new Error("all_owners cannot be combined with user_id");
    return { sql: "1 = 1", params: [] };
  }
  if (scope.user_id && scope.user_id !== "default") {
    return { sql: "user_id = ?", params: [scope.user_id] };
  }
  return { sql: "(user_id IS NULL OR user_id = '' OR user_id = 'default')", params: [] };
}

function decaySalience(salience: number, lastSeenAt: number, now: number): number {
  const age = Math.max(0, now - lastSeenAt);
  const factor = Math.pow(0.5, age / HALF_LIFE_MS);
  return Math.max(0, salience * factor);
}

/**
 * Active memory store on `bun:sqlite`.
 * It stores each memory with a hashed embedding. A query ranks the memories by similarity and by decayed salience.
 * It also selects the memories that are due for archival.
 */
export class ActiveStore {
  readonly dbPath: string;
  readonly db: Database;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      ensureDir(dirname(dbPath));
    }
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec("PRAGMA busy_timeout=5000");
    this.db.exec("PRAGMA synchronous=NORMAL");
    this.db.exec("PRAGMA foreign_keys=ON");
    this._migrate();
  }

  private _migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        user_id TEXT,
        primary_sector TEXT NOT NULL,
        sectors_json TEXT NOT NULL,
        salience REAL NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        tags_json TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        embedding BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id);
      CREATE INDEX IF NOT EXISTS idx_memories_salience ON memories(salience);
      CREATE INDEX IF NOT EXISTS idx_memories_created ON memories(created_at);
    `);
    // user_version 0: a row may hold a vector that a version before the non-ASCII fix of embed() wrote, built from
    // its ASCII tokens only. Embed each row with non-ASCII content again, once, then mark the store as version 1.
    const { user_version } = this.db.query("PRAGMA user_version").get() as { user_version: number };
    if (user_version < 1) {
      this.db.transaction(() => {
        const update = this.db.query("UPDATE memories SET embedding = ? WHERE id = ?");
        for (const row of this.db.query("SELECT id, content FROM memories").all() as Array<{ id: string; content: string }>) {
          if (hasNonAscii(row.content)) update.run(embeddingToBlob(embed(row.content)), row.id);
        }
        this.db.exec("PRAGMA user_version = 1");
      })();
    }
  }

  addMemory(opts: {
    content: string;
    user_id?: string | null;
    tags?: string[] | null;
    metadata?: Record<string, unknown> | null;
  }): AddMemoryResult {
    const now = Date.now();
    const { primary, sectors } = classifySectors(opts.content);
    const id = randomUUID();
    const tags = opts.tags ?? [];
    const metadata = opts.metadata ?? {};
    const embedding = embed(opts.content);

    this.db
      .query(
        `INSERT INTO memories (
          id, content, user_id, primary_sector, sectors_json, salience,
          created_at, last_seen_at, tags_json, metadata_json, embedding
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        opts.content,
        opts.user_id ?? null,
        primary,
        JSON.stringify(sectors),
        INITIAL_SALIENCE,
        now,
        now,
        JSON.stringify(tags),
        JSON.stringify(metadata),
        embeddingToBlob(embedding),
      );

    return {
      id,
      content: opts.content,
      primary_sector: primary,
      sectors,
      salience: INITIAL_SALIENCE,
      user_id: opts.user_id ?? null,
      tags,
      created_at: now,
    };
  }

  query(opts: {
    query: string;
    k: number;
    user_id?: string | null;
    all_owners?: boolean;
    sectors?: string[] | null;
  }): ActiveMemoryRow[] {
    const now = Date.now();
    const owner = ownerWhere(opts);
    const qVec = embed(opts.query);
    const rows = this.db
      .query(`SELECT * FROM memories WHERE ${owner.sql}`)
      .all(...owner.params);

    const sectorFilter = opts.sectors?.length
      ? new Set(opts.sectors.map((s) => s.toLowerCase()))
      : null;

    const scored: ActiveMemoryRow[] = [];
    for (const raw of rows as Record<string, unknown>[]) {
      const sectors = JSON.parse(String(raw.sectors_json)) as SectorType[];
      if (sectorFilter && !sectors.some((s) => sectorFilter.has(s))) continue;

      const lastSeen = Number(raw.last_seen_at);
      const salience = decaySalience(Number(raw.salience), lastSeen, now);
      // A row written before embed() read non-ASCII text holds the vector that ranks all such rows equal.
      const emb = currentVector(blobToEmbedding(raw.embedding as Buffer), String(raw.content));
      const sim = cosine(qVec, emb);
      // Blend similarity with salience so fresh/important memories rise.
      const score = sim * 0.85 + salience * 0.15;

      scored.push({
        id: String(raw.id),
        content: String(raw.content),
        user_id: (raw.user_id as string | null) ?? null,
        primary_sector: raw.primary_sector as SectorType,
        sectors,
        salience,
        created_at: Number(raw.created_at),
        last_seen_at: lastSeen,
        tags: JSON.parse(String(raw.tags_json)) as string[],
        metadata: JSON.parse(String(raw.metadata_json)) as Record<string, unknown>,
        score,
      });
    }

    scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const top = scored.slice(0, opts.k);

    // Touch last_seen for returned hits (reinforces salience).
    const touch = this.db.query(
      `UPDATE memories SET last_seen_at = ?, salience = MIN(1.0, salience + 0.05) WHERE id = ?`,
    );
    const bump = this.db.transaction((ids: string[]) => {
      for (const id of ids) touch.run(now, id);
    });
    bump(top.map((r) => r.id));

    return top;
  }

  selectEligible(opts: {
    user_id?: string | null;
    all_owners?: boolean;
    age_threshold_ms: number;
    min_salience: number;
  }): Array<{ id: string; content: string; user_id: string | null }> {
    const now = Date.now();
    const owner = ownerWhere(opts);
    const rows = this.db
      .query(
        `SELECT id, content, user_id, salience, last_seen_at, created_at FROM memories
         WHERE ${owner.sql} AND created_at <= ?`,
      )
      .all(...owner.params, opts.age_threshold_ms) as Record<string, unknown>[];

    const eligible: Array<{
      id: string;
      content: string;
      user_id: string | null;
      salience: number;
      created_at: number;
    }> = [];
    for (const raw of rows) {
      const salience = decaySalience(
        Number(raw.salience),
        Number(raw.last_seen_at),
        now,
      );
      if (salience < opts.min_salience) {
        eligible.push({
          id: String(raw.id),
          content: String(raw.content),
          user_id: (raw.user_id as string | null) ?? null,
          salience,
          created_at: Number(raw.created_at),
        });
      }
    }
    eligible.sort((a, b) => a.salience - b.salience || a.created_at - b.created_at);
    return eligible.map(({ id, content, user_id }) => ({ id, content, user_id }));
  }

  deleteByIds(ids: string[]): number {
    if (ids.length === 0) return 0;
    const del = this.db.query(`DELETE FROM memories WHERE id = ?`);
    const tx = this.db.transaction((list: string[]) => {
      for (const id of list) del.run(id);
    });
    tx(ids);
    return ids.length;
  }

  /** Count the memories of an owner scope. See `OwnerScope`. */
  count(scope: OwnerScope = {}): number {
    const owner = ownerWhere(scope);
    const row = this.db
      .query(`SELECT COUNT(*) AS count FROM memories WHERE ${owner.sql}`)
      .get(...owner.params) as { count: number };
    return Number(row.count);
  }

  /** Count the memories of an owner scope and return their average decayed salience. See `OwnerScope`. */
  countAndAvgSalience(scope: OwnerScope = {}): { count: number; avg: number } {
    const now = Date.now();
    const owner = ownerWhere(scope);
    const rows = this.db
      .query(`SELECT salience, last_seen_at FROM memories WHERE ${owner.sql}`)
      .all(...owner.params) as Array<{ salience: number; last_seen_at: number }>;

    if (rows.length === 0) return { count: 0, avg: 0 };
    let sum = 0;
    for (const r of rows) {
      sum += decaySalience(Number(r.salience), Number(r.last_seen_at), now);
    }
    return { count: rows.length, avg: sum / rows.length };
  }

  close(): void {
    this.db.close();
  }
}
