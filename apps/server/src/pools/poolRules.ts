// Fork: agent pools. Pure rules shared by PoolService and its tests: names, who may decide,
// membership expiry, knowledge entry files, and the knowledge search score.
import {
  POOLS_OWNER,
  type PoolKnowledgeKind,
  type PoolKnowledgeWrite,
  type PoolMember,
} from "@t3tools/contracts/pools";

const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/u;

/** Agent and pool names are short handles: lowercase letters, digits and dashes. */
export const normalizeName = (value: string): string | undefined => {
  const name = value.trim().toLowerCase();
  return NAME.test(name) ? name : undefined;
};

export const NAME_RULE =
  "1–32 characters: lowercase letters, digits and dashes, starting with a letter or digit";

/** Who acts: the owner from Settings, or an agent by its id. */
export type PoolActor =
  | { readonly kind: "owner" }
  | { readonly kind: "agent"; readonly agentId: string };

export const OWNER: PoolActor = { kind: "owner" };

export const actorKey = (actor: PoolActor): string =>
  actor.kind === "owner" ? POOLS_OWNER : actor.agentId;

export const isActive = (member: Pick<PoolMember, "expiresAt">, nowIso: string): boolean =>
  member.expiresAt === null || member.expiresAt > nowIso;

export interface PoolGovernance {
  readonly approval: "owner" | "leads";
  readonly knowledgeWrite: PoolKnowledgeWrite;
  readonly members: ReadonlyArray<PoolMember>;
}

const activeMember = (pool: PoolGovernance, agentId: string, nowIso: string) =>
  pool.members.find((member) => member.agentId === agentId && isActive(member, nowIso));

export const isMember = (pool: PoolGovernance, agentId: string, nowIso: string): boolean =>
  activeMember(pool, agentId, nowIso) !== undefined;

export const isLead = (pool: PoolGovernance, agentId: string, nowIso: string): boolean =>
  activeMember(pool, agentId, nowIso)?.role === "lead";

/**
 * Who decides join requests, invites and removals: always the owner; the pool's active leads
 * too once the owner set its approval to `leads`. A pool whose leads all left falls back to
 * the owner, since nobody else is left to decide.
 */
export const canDecide = (pool: PoolGovernance, actor: PoolActor, nowIso: string): boolean =>
  actor.kind === "owner" || (pool.approval === "leads" && isLead(pool, actor.agentId, nowIso));

export const canWriteKnowledge = (
  pool: PoolGovernance,
  actor: PoolActor,
  nowIso: string,
): boolean => {
  if (actor.kind === "owner") return true;
  switch (pool.knowledgeWrite) {
    case "members":
      return isMember(pool, actor.agentId, nowIso);
    case "leads":
      return isLead(pool, actor.agentId, nowIso);
    case "owner":
      return false;
  }
};

/** A file name for a knowledge entry, from its title. */
export const slugify = (title: string): string => {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64)
    .replace(/-+$/u, "");
  return slug.length > 0 ? slug : "entry";
};

export const isSlug = (value: string): boolean => /^[a-z0-9][a-z0-9-]{0,63}$/u.test(value);

const KNOWLEDGE_KINDS: ReadonlyArray<PoolKnowledgeKind> = [
  "lesson",
  "protocol",
  "runbook",
  "reference",
  "decision",
];

export interface KnowledgeFile {
  readonly title: string;
  readonly kind: PoolKnowledgeKind;
  readonly tags: ReadonlyArray<string>;
  readonly author: string;
  readonly updatedAt: string;
  readonly body: string;
}

const quote = (value: string) => JSON.stringify(value);

/** Writes an entry as Markdown with a small front matter block that humans can edit. */
export const renderKnowledgeFile = (entry: KnowledgeFile): string =>
  [
    "---",
    `title: ${quote(entry.title)}`,
    `kind: ${entry.kind}`,
    `tags: [${entry.tags.map(quote).join(", ")}]`,
    `author: ${quote(entry.author)}`,
    `updated: ${entry.updatedAt}`,
    "---",
    "",
    entry.body.trim(),
    "",
  ].join("\n");

const unquote = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      // A hand-edited value that is not JSON stays as written.
    }
  }
  return trimmed.replace(/^["']|["']$/gu, "");
};

/** Reads an entry back; a file without front matter becomes a reference titled after its slug. */
export const parseKnowledgeFile = (
  text: string,
  fallback: { readonly slug: string; readonly updatedAt: string },
): KnowledgeFile => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u.exec(text);
  const fields = new Map<string, string>();
  if (match !== null) {
    for (const line of (match[1] ?? "").split(/\r?\n/u)) {
      const colon = line.indexOf(":");
      if (colon > 0) fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  }
  const kind = fields.get("kind");
  const tagsField = fields.get("tags");
  const tags =
    tagsField === undefined
      ? []
      : tagsField
          .replace(/^\[|\]$/gu, "")
          .split(",")
          .map(unquote)
          .filter((tag) => tag.length > 0);
  const title = fields.get("title");
  return {
    title: title === undefined ? fallback.slug : unquote(title),
    kind: KNOWLEDGE_KINDS.find((known) => known === kind) ?? "reference",
    tags,
    author: unquote(fields.get("author") ?? "unknown"),
    updatedAt: fields.get("updated") ?? fallback.updatedAt,
    body: match === null ? text.trim() : text.slice(match[0].length).trim(),
  };
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "for",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

export const terms = (text: string): ReadonlyArray<string> =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((term) => term.length > 1 && !STOP_WORDS.has(term));

/** Title and tag hits count most; body hits count once per occurrence, up to five per term. */
export const scoreEntry = (
  queryTerms: ReadonlyArray<string>,
  entry: Pick<KnowledgeFile, "title" | "tags" | "body">,
): number => {
  if (queryTerms.length === 0) return 0;
  const title = new Set(terms(entry.title));
  const tags = new Set(entry.tags.flatMap(terms));
  const bodyCounts = new Map<string, number>();
  for (const term of terms(entry.body)) bodyCounts.set(term, (bodyCounts.get(term) ?? 0) + 1);
  let score = 0;
  for (const term of queryTerms) {
    if (title.has(term)) score += 3;
    if (tags.has(term)) score += 2;
    score += Math.min(bodyCounts.get(term) ?? 0, 5) * 0.5;
  }
  return score;
};

/** The first body line that mentions a query term, for search results. */
export const snippet = (body: string, queryTerms: ReadonlyArray<string>): string => {
  const lines = body.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  const hit = lines.find((line) => terms(line).some((term) => queryTerms.includes(term)));
  const line = (hit ?? lines[0] ?? "").trim();
  return line.length > 200 ? `${line.slice(0, 197)}…` : line;
};

/** Entries this similar to a new one are probably the same lesson and worth merging. */
export const similarity = (
  a: Pick<KnowledgeFile, "title" | "tags" | "body">,
  b: Pick<KnowledgeFile, "title" | "tags" | "body">,
): number => {
  const setA = new Set([...terms(a.title), ...a.tags.flatMap(terms), ...terms(a.body)]);
  const setB = new Set([...terms(b.title), ...b.tags.flatMap(terms), ...terms(b.body)]);
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const term of setA) if (setB.has(term)) shared += 1;
  return shared / Math.min(setA.size, setB.size);
};

export const SIMILAR_THRESHOLD = 0.45;
