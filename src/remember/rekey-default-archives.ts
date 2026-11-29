/**
 * Re-key archives that an earlier version wrote under the key `default` for memories of another owner.
 *
 * Before the owner-key fix, `archive_memories` without `user_id` wrote the memories of every owner
 * into one archive `user_default_<seconds>`. Neither the sidecar nor the video records the owner of
 * a chunk, and the pass deleted the active rows. The owner therefore cannot be read from the data.
 * This tool lists every `default` archive (the dry run, the default) and renames an archive pair
 * to `user_<owner>_<seconds>` only for the stems that an operator map names (`--apply --map`).
 *
 * The tool opens no database. A dry run reads the archive folder and writes nothing.
 * A second apply with the same map is a no-op, because a renamed stem is no longer under `default`.
 * An archive that holds the memories of more than one owner cannot be split by this tool; leave it out of the map.
 *
 * Usage: bun run src/remember/rekey-default-archives.ts --archive-dir <dir> [--map <file.json>] [--apply]
 */

import { existsSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { sidecarChunkCount } from "./archive.ts";

const DEFAULT_STEM = /^user_default_(\d+)$/;

/** One archive under the key `default`. `chunks` is 0 when the sidecar cannot be read. */
export interface DefaultArchive {
  stem: string;
  timestamp: string;
  chunks: number;
  files: string[];
}

/** One planned rename of an archive pair. */
export interface RekeyMove {
  stem: string;
  owner: string;
  target: string;
  files: Array<{ from: string; to: string }>;
}

/**
 * The result of a dry run.
 * `unknown` lists the map stems that are not a `default` archive now.
 * `collisions` lists the stems whose target name exists already.
 */
export interface RekeyPlan {
  candidates: DefaultArchive[];
  moves: RekeyMove[];
  unknown: string[];
  collisions: string[];
}

function validOwner(owner: unknown): owner is string {
  return (
    typeof owner === "string" &&
    owner.length > 0 &&
    owner !== "default" &&
    owner !== "." &&
    owner !== ".." &&
    !/[\\/]/.test(owner)
  );
}

/**
 * List the `default` archives of `archiveDir` and plan a rename for each stem in `map`.
 * Reads the folder only. Throws when the folder does not exist or when an owner is not valid.
 */
export function planRekey(archiveDir: string, map: Record<string, string>): RekeyPlan {
  if (!existsSync(archiveDir) || !statSync(archiveDir).isDirectory()) {
    throw new Error(`archive folder not found: ${archiveDir}`);
  }
  for (const [stem, owner] of Object.entries(map)) {
    if (!validOwner(owner)) throw new Error(`invalid owner for ${stem}: ${JSON.stringify(owner)}`);
  }

  const names = readdirSync(archiveDir);
  const byStem = new Map<string, DefaultArchive>();
  for (const name of names) {
    const dot = name.lastIndexOf(".");
    if (dot <= 0) continue;
    const ext = name.slice(dot);
    if (ext !== ".mp4" && ext !== ".json") continue;
    const stem = name.slice(0, dot);
    const m = DEFAULT_STEM.exec(stem);
    if (!m) continue;
    const entry = byStem.get(stem) ?? { stem, timestamp: m[1]!, chunks: 0, files: [] };
    entry.files.push(name);
    byStem.set(stem, entry);
  }
  const candidates = [...byStem.values()].sort((a, b) => a.stem.localeCompare(b.stem));
  for (const c of candidates) {
    c.files.sort();
    c.chunks = sidecarChunkCount(join(archiveDir, `${c.stem}.json`));
  }

  const moves: RekeyMove[] = [];
  const unknown: string[] = [];
  const collisions: string[] = [];
  for (const [stem, owner] of Object.entries(map).sort(([a], [b]) => a.localeCompare(b))) {
    const c = byStem.get(stem);
    if (!c) {
      unknown.push(stem);
      continue;
    }
    const target = `user_${owner}_${c.timestamp}`;
    if (existsSync(join(archiveDir, `${target}.mp4`)) || existsSync(join(archiveDir, `${target}.json`))) {
      collisions.push(stem);
      continue;
    }
    moves.push({
      stem,
      owner,
      target,
      files: c.files.map((f) => ({ from: f, to: target + f.slice(stem.length) })),
    });
  }
  return { candidates, moves, unknown, collisions };
}

/** Rename the files of each planned move. Returns the number of archives moved. */
export function applyRekey(archiveDir: string, plan: RekeyPlan): number {
  for (const move of plan.moves) {
    for (const f of move.files) renameSync(join(archiveDir, f.from), join(archiveDir, f.to));
  }
  return plan.moves.length;
}

/** Parsed command-line options. */
export interface RekeyArgs {
  archiveDir: string;
  mapFile: string | null;
  apply: boolean;
}

/** Parse the command line. Throws when `--archive-dir` is missing or a flag has no value. */
export function parseArgs(argv: string[]): RekeyArgs {
  let archiveDir: string | null = null;
  let mapFile: string | null = null;
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") apply = true;
    else if (a === "--archive-dir" || a === "--map") {
      const v = argv[++i];
      if (!v) throw new Error(`${a} needs a value`);
      if (a === "--archive-dir") archiveDir = v;
      else mapFile = v;
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!archiveDir) throw new Error("--archive-dir is required");
  return { archiveDir, mapFile, apply };
}

/**
 * Run the tool. Writes the report through `log`.
 * Returns 0 on success, 1 when a map stem is unknown or collides, and 2 for a usage error.
 */
export function runCli(argv: string[], log: (line: string) => void = console.log): number {
  let args: RekeyArgs;
  let map: Record<string, string> = {};
  let plan: RekeyPlan;
  try {
    args = parseArgs(argv);
    if (args.apply && !args.mapFile) {
      throw new Error(
        "--apply needs --map <file.json> (archive stem -> owner): no archive records the owner of its chunks",
      );
    }
    if (args.mapFile) map = JSON.parse(readFileSync(args.mapFile, "utf8")) as Record<string, string>;
    plan = planRekey(args.archiveDir, map);
  } catch (err) {
    log(`error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  const chunks = plan.candidates.reduce((n, c) => n + c.chunks, 0);
  log(`archive folder: ${args.archiveDir}`);
  log(`default archives: ${plan.candidates.length} (${chunks} chunks)`);
  for (const c of plan.candidates) log(`  ${c.stem}: ${c.chunks} chunks [${c.files.join(", ")}]`);
  log("owner of a chunk: not recorded in the sidecar or the video; re-key needs an operator map");
  for (const m of plan.moves) log(`  move ${m.stem} -> ${m.target}`);
  for (const s of plan.unknown) log(`  skip ${s}: not a default archive in this folder`);
  for (const s of plan.collisions) log(`  skip ${s}: target exists`);

  if (!args.apply) {
    log(`dry run: ${plan.moves.length} archive(s) would move; nothing written`);
  } else {
    log(`applied: ${applyRekey(args.archiveDir, plan)} archive(s) moved`);
  }
  return plan.unknown.length > 0 || plan.collisions.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
