// Fork: agent pools. One git repository of Markdown entries per pool, under a root folder
// (`T3_POOLS_KNOWLEDGE_DIR`, default `~/pools`). Plain files, so agents outside T3 can read them too.
import {
  PoolsError,
  type PoolKnowledgeEntry,
  type PoolKnowledgeEntrySummary,
  type PoolKnowledgeKind,
} from "@t3tools/contracts/pools";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import {
  isSlug,
  parseKnowledgeFile,
  renderKnowledgeFile,
  scoreEntry,
  SIMILAR_THRESHOLD,
  similarity,
  slugify,
  snippet,
  terms,
  type KnowledgeFile,
} from "./poolRules.ts";

export interface KnowledgeWriteInput {
  readonly poolName: string;
  readonly poolId: string;
  readonly slug?: string | undefined;
  readonly title: string;
  readonly kind: PoolKnowledgeKind;
  readonly tags: ReadonlyArray<string>;
  readonly body: string;
  readonly author: string;
}

export interface KnowledgeSearchHit extends PoolKnowledgeEntrySummary {
  readonly poolName: string;
  readonly score: number;
  readonly snippet: string;
}

export interface KnowledgeWriteResult {
  readonly slug: string;
  readonly path: string;
  readonly created: boolean;
  /** Other entries in the pool that look like the same knowledge; merge them when they are. */
  readonly similar: ReadonlyArray<PoolKnowledgeEntrySummary>;
}

export interface KnowledgePool {
  readonly poolId: string;
  readonly poolName: string;
}

export class PoolKnowledge extends Context.Service<
  PoolKnowledge,
  {
    readonly root: string;
    readonly ensurePool: (poolName: string) => Effect.Effect<void, PoolsError>;
    readonly list: (
      pool: KnowledgePool,
    ) => Effect.Effect<ReadonlyArray<PoolKnowledgeEntrySummary>, PoolsError>;
    readonly read: (
      pool: KnowledgePool,
      slug: string,
    ) => Effect.Effect<PoolKnowledgeEntry, PoolsError>;
    readonly search: (
      pools: ReadonlyArray<KnowledgePool>,
      query: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<KnowledgeSearchHit>, PoolsError>;
    readonly write: (input: KnowledgeWriteInput) => Effect.Effect<KnowledgeWriteResult, PoolsError>;
    readonly remove: (
      pool: KnowledgePool,
      slug: string,
      author: string,
    ) => Effect.Effect<void, PoolsError>;
  }
>()("t3/pools/PoolKnowledge") {}

const fail = (message: string) => new PoolsError({ message });

export const make = Effect.fn("PoolKnowledge.make")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;

  const poolDir = (poolName: string) => path.join(root, poolName);

  const git = (dir: string, args: ReadonlyArray<string>) =>
    runner.run({ command: "git", args: ["-C", dir, ...args], timeout: "20 seconds" }).pipe(
      Effect.flatMap((output) =>
        output.code === 0
          ? Effect.void
          : Effect.logWarning("pool knowledge git command failed", {
              args: args.join(" "),
              stderr: output.stderr.slice(0, 500),
            }),
      ),
      // A missing or failing git still leaves the file written; history is a bonus.
      Effect.catch((error) =>
        Effect.logWarning("pool knowledge git unavailable", { message: error.message }),
      ),
    );

  const commit = Effect.fn("PoolKnowledge.commit")(function* (
    dir: string,
    files: ReadonlyArray<string>,
    message: string,
    author: string,
  ) {
    yield* git(dir, ["add", "--all", "--", ...files]);
    yield* git(dir, [
      "-c",
      `user.name=${author}`,
      "-c",
      `user.email=${author}@pools.invalid`,
      "commit",
      "--quiet",
      "--no-verify",
      "-m",
      message,
    ]);
  });

  const ensurePool = Effect.fn("PoolKnowledge.ensurePool")(function* (poolName: string) {
    const dir = poolDir(poolName);
    yield* fs
      .makeDirectory(dir, { recursive: true })
      .pipe(Effect.mapError(() => fail(`Could not create the knowledge folder ${dir}.`)));
    const hasGit = yield* fs.exists(path.join(dir, ".git")).pipe(Effect.orElseSucceed(() => false));
    if (!hasGit) {
      yield* git(dir, ["init", "--quiet", "--initial-branch=main"]);
      const readme = path.join(dir, "README.md");
      if (!(yield* fs.exists(readme).pipe(Effect.orElseSucceed(() => false)))) {
        yield* fs
          .writeFileString(
            readme,
            `# Pool ${poolName}\n\nKnowledge base of the "${poolName}" agent pool, written by its members through T3 Pools. One Markdown file per entry.\n`,
          )
          .pipe(Effect.orElseSucceed(() => undefined));
        yield* commit(dir, ["README.md"], `pool ${poolName}: start the knowledge base`, "t3-pools");
      }
    }
  });

  const readEntry = Effect.fn("PoolKnowledge.readEntry")(function* (
    pool: KnowledgePool,
    slug: string,
  ) {
    const file = path.join(poolDir(pool.poolName), `${slug}.md`);
    const text = yield* fs
      .readFileString(file)
      .pipe(Effect.mapError(() => fail(`Pool ${pool.poolName} has no knowledge entry ${slug}.`)));
    const info = yield* fs.stat(file).pipe(Effect.option);
    const mtime = Option.flatMap(info, (stat) => stat.mtime);
    const fallbackUpdated = Option.match(mtime, {
      onNone: () => DateTime.formatIso(DateTime.makeUnsafe(0)),
      onSome: (date) => DateTime.formatIso(DateTime.makeUnsafe(date)),
    });
    const parsed = parseKnowledgeFile(text, { slug, updatedAt: fallbackUpdated });
    return { file, parsed };
  });

  const summary = (pool: KnowledgePool, slug: string, parsed: KnowledgeFile) => ({
    poolId: pool.poolId,
    slug,
    title: parsed.title,
    kind: parsed.kind,
    tags: [...parsed.tags],
    author: parsed.author,
    updatedAt: parsed.updatedAt,
  });

  const listParsed = Effect.fn("PoolKnowledge.listParsed")(function* (pool: KnowledgePool) {
    const dir = poolDir(pool.poolName);
    if (!(yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false)))) return [];
    const names = yield* fs
      .readDirectory(dir)
      .pipe(Effect.mapError(() => fail(`Could not read the knowledge folder ${dir}.`)));
    const slugs = names
      .filter((name) => name.endsWith(".md") && name !== "README.md")
      .map((name) => name.slice(0, -3))
      .filter(isSlug)
      .sort();
    return yield* Effect.forEach(slugs, (slug) =>
      readEntry(pool, slug).pipe(Effect.map(({ parsed }) => ({ slug, parsed }))),
    );
  });

  const list = Effect.fn("PoolKnowledge.list")(function* (pool: KnowledgePool) {
    const entries = yield* listParsed(pool);
    return entries.map(({ slug, parsed }) => summary(pool, slug, parsed));
  });

  const read = Effect.fn("PoolKnowledge.read")(function* (pool: KnowledgePool, slug: string) {
    if (!isSlug(slug)) return yield* fail(`"${slug}" is not an entry name.`);
    const { file, parsed } = yield* readEntry(pool, slug);
    return { ...summary(pool, slug, parsed), body: parsed.body, path: file };
  });

  const search = Effect.fn("PoolKnowledge.search")(function* (
    pools: ReadonlyArray<KnowledgePool>,
    query: string,
    limit: number,
  ) {
    const queryTerms = terms(query);
    const hits: Array<KnowledgeSearchHit> = [];
    for (const pool of pools) {
      for (const { slug, parsed } of yield* listParsed(pool)) {
        const score = queryTerms.length === 0 ? 1 : scoreEntry(queryTerms, parsed);
        if (score > 0)
          hits.push({
            ...summary(pool, slug, parsed),
            poolName: pool.poolName,
            score,
            snippet: snippet(parsed.body, queryTerms),
          });
      }
    }
    return hits
      .sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  });

  const write = Effect.fn("PoolKnowledge.write")(function* (input: KnowledgeWriteInput) {
    const pool = { poolId: input.poolId, poolName: input.poolName };
    yield* ensurePool(input.poolName);
    const existing = yield* listParsed(pool);
    const taken = new Set(existing.map(({ slug }) => slug));
    let slug: string;
    let created: boolean;
    if (input.slug !== undefined) {
      if (!isSlug(input.slug))
        return yield* fail(`"${input.slug}" is not an entry name (lowercase, digits, dashes).`);
      slug = input.slug;
      created = !taken.has(slug);
    } else {
      const base = slugify(input.title);
      slug = base;
      for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
      created = true;
    }
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const entry: KnowledgeFile = {
      title: input.title.trim(),
      kind: input.kind,
      tags: input.tags.map((tag) => tag.trim().toLowerCase()).filter((tag) => tag.length > 0),
      author: input.author,
      updatedAt,
      body: input.body,
    };
    const file = path.join(poolDir(input.poolName), `${slug}.md`);
    yield* fs
      .writeFileString(file, renderKnowledgeFile(entry))
      .pipe(Effect.mapError(() => fail(`Could not write ${file}.`)));
    yield* commit(
      poolDir(input.poolName),
      [`${slug}.md`],
      `${created ? "add" : "update"} ${slug}: ${entry.title}`,
      input.author,
    );
    const similar = existing
      .filter(
        (other) => other.slug !== slug && similarity(entry, other.parsed) >= SIMILAR_THRESHOLD,
      )
      .slice(0, 3)
      .map((other) => summary(pool, other.slug, other.parsed));
    return { slug, path: file, created, similar };
  });

  const remove = Effect.fn("PoolKnowledge.remove")(function* (
    pool: KnowledgePool,
    slug: string,
    author: string,
  ) {
    if (!isSlug(slug)) return yield* fail(`"${slug}" is not an entry name.`);
    const file = path.join(poolDir(pool.poolName), `${slug}.md`);
    yield* fs
      .remove(file)
      .pipe(Effect.mapError(() => fail(`Pool ${pool.poolName} has no knowledge entry ${slug}.`)));
    yield* commit(poolDir(pool.poolName), [`${slug}.md`], `remove ${slug}`, author);
  });

  return PoolKnowledge.of({ root, ensurePool, list, read, search, write, remove });
});

export const layer = Layer.effect(
  PoolKnowledge,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const configured = yield* Config.String("T3_POOLS_KNOWLEDGE_DIR").pipe(Effect.option);
    const home = yield* Config.String("HOME").pipe(Effect.orElseSucceed(() => "."));
    const root = Option.getOrElse(configured, () => path.join(home, "pools"));
    return yield* make(root);
  }),
);
