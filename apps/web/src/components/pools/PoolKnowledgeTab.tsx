// Fork: agent pools. A pool's knowledge base: search and filter the entries, read one beside the list.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  Pool,
  PoolKnowledgeEntrySummary,
  PoolKnowledgeKind,
  PoolsSnapshot,
} from "@t3tools/contracts/pools";
import { T, useGT, useMessages, Var } from "gt-react";
import { BookOpenIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { poolsEnvironment } from "../../state/pools";
import { useEnvironmentQuery } from "../../state/query";
import ChatMarkdown from "../ChatMarkdown";
import { PullRequestSearchInput } from "../pullRequest/PullRequestListFilters";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  AgentAvatar,
  confirmDestructive,
  KNOWLEDGE_KIND_LABELS,
  type PoolsAct,
} from "./poolsShared";

const KIND_ORDER: ReadonlyArray<PoolKnowledgeKind> = [
  "lesson",
  "runbook",
  "protocol",
  "decision",
  "reference",
];

export function PoolKnowledgeTab({
  environmentId,
  snapshot,
  pool,
  entries,
  selected,
  canAct,
  act,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PoolsSnapshot;
  readonly pool: Pool;
  readonly entries: ReadonlyArray<PoolKnowledgeEntrySummary>;
  readonly selected: string | undefined;
  readonly canAct: boolean;
  readonly act: PoolsAct;
  readonly onSelect: (slug: string | undefined) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<PoolKnowledgeKind | "all">("all");
  if (entries.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border/60">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BookOpenIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No knowledge yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Members write lessons, runbooks and decisions with kb_write. They land as Markdown
                in{" "}
                <code className="font-mono text-xs">
                  <Var>{`${snapshot.knowledgeRoot}/${pool.name}`}</Var>
                </code>
                .
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  const kinds = KIND_ORDER.filter((candidate) => entries.some((entry) => entry.kind === candidate));
  const needle = query.trim().toLowerCase();
  const shown = entries
    .filter(
      (entry) =>
        (kind === "all" || entry.kind === kind) &&
        (needle === "" ||
          entry.title.toLowerCase().includes(needle) ||
          entry.tags.some((tag) => tag.toLowerCase().includes(needle)) ||
          entry.slug.includes(needle)),
    )
    .toSorted((left, right) => left.title.localeCompare(right.title));
  const open = entries.find((entry) => entry.slug === selected) ?? null;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <PullRequestSearchInput
          value={query}
          label={gt`Search knowledge`}
          placeholder={gt`Search titles and tags`}
          onChange={setQuery}
          onSubmit={setQuery}
        />
        {kinds.length > 1 ? (
          <ToggleGroup
            value={[kind]}
            onValueChange={(value) => {
              const next = value[0];
              setKind(next === undefined ? "all" : (next as PoolKnowledgeKind | "all"));
            }}
            className="flex-wrap"
          >
            <Toggle value="all" size="sm">
              <T context="knowledge entries of every kind">All</T>
            </Toggle>
            {kinds.map((candidate) => (
              <Toggle key={candidate} value={candidate} size="sm">
                {m(KNOWLEDGE_KIND_LABELS[candidate])}
              </Toggle>
            ))}
          </ToggleGroup>
        ) : null}
        <ul className="flex flex-col gap-0.5" aria-label={gt`Knowledge entries`}>
          {shown.map((entry) => (
            <li key={entry.slug}>
              <button
                type="button"
                aria-current={entry.slug === selected ? "true" : undefined}
                className={cn(
                  "flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors",
                  entry.slug === selected
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-muted/50",
                )}
                onClick={() => onSelect(entry.slug)}
              >
                <span className="line-clamp-2 text-sm text-foreground" dir="auto">
                  {entry.title}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{m(KNOWLEDGE_KIND_LABELS[entry.kind])}</span>
                  <span aria-hidden>·</span>
                  <span className="truncate">{entry.author}</span>
                  <span aria-hidden>·</span>
                  <RelativeTime timestamp={entry.updatedAt} />
                </span>
              </button>
            </li>
          ))}
          {shown.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              <T>No entries match.</T>
            </li>
          ) : null}
        </ul>
      </div>
      <div className="min-w-0">
        {open === null ? (
          <div className="flex h-full min-h-64 items-center justify-center rounded-xl border border-dashed border-border/60 p-6 text-center text-sm text-muted-foreground">
            <T>Pick an entry to read it.</T>
          </div>
        ) : (
          <KnowledgeReader
            key={open.slug}
            environmentId={environmentId}
            pool={pool}
            summary={open}
            canAct={canAct}
            onDelete={async () => {
              const confirmed = await confirmDestructive(
                gt`Delete "${{ title: open.title }}" from the knowledge base of ${{ pool: pool.name }}? Git keeps its history.`,
              );
              if (!confirmed) return;
              if (await act({ _tag: "deleteKnowledge", poolId: pool.poolId, slug: open.slug }))
                onSelect(undefined);
            }}
          />
        )}
      </div>
    </div>
  );
}

function KnowledgeReader({
  environmentId,
  pool,
  summary,
  canAct,
  onDelete,
}: {
  readonly environmentId: EnvironmentId;
  readonly pool: Pool;
  readonly summary: PoolKnowledgeEntrySummary;
  readonly canAct: boolean;
  readonly onDelete: () => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    poolsEnvironment.knowledgeEntry({
      environmentId,
      input: { poolId: pool.poolId, slug: summary.slug },
    }),
    m,
  );
  const entry = query.data;
  return (
    <article className="rounded-xl border border-border/60 bg-card/40 shadow-xs/5">
      <header className="flex items-start gap-3 border-b border-border/50 px-5 py-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h3 className="text-base font-semibold text-foreground" dir="auto">
            {summary.title}
          </h3>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <Badge variant="outline" size="sm">
              {m(KNOWLEDGE_KIND_LABELS[summary.kind])}
            </Badge>
            <span className="flex items-center gap-1.5">
              <AgentAvatar name={summary.author} size="sm" />
              {summary.author}
            </span>
            <span aria-hidden>·</span>
            <RelativeTime timestamp={summary.updatedAt} />
            {summary.tags.map((tag) => (
              <Badge key={tag} variant="secondary" size="sm">
                {tag}
              </Badge>
            ))}
          </div>
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Delete ${{ title: summary.title }}`}
          disabled={!canAct}
          onClick={() => void onDelete()}
        >
          <Trash2Icon />
        </Button>
      </header>
      <div className="px-5 py-4">
        {query.error !== null ? (
          <p className="text-sm text-destructive" role="alert">
            {query.error}
          </p>
        ) : entry === null ? (
          <div className="space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        ) : (
          <ChatMarkdown
            text={entry.body}
            cwd={undefined}
            environmentId={environmentId}
            parseRawHtml={false}
          />
        )}
      </div>
      {entry ? (
        <footer className="border-t border-border/50 px-5 py-2.5">
          <code className="block truncate font-mono text-2xs text-muted-foreground" dir="ltr">
            {entry.path}
          </code>
        </footer>
      ) : null}
    </article>
  );
}
