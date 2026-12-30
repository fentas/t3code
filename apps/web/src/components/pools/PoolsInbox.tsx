// Fork: agent pools. The Pools inbox: requests the owner decides, open invitations, past decisions.
import { poolsInbox } from "@t3tools/client-runtime/state/pools";
import { POOLS_OWNER, type PoolRequest, type PoolsSnapshot } from "@t3tools/contracts/pools";
import { T, useGT, Var } from "gt-react";
import { CheckIcon, InboxIcon, MessageSquarePlusIcon, Undo2Icon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { SettingsGroup } from "../settings/SettingsGroup";
import { RelativeTime } from "../RelativeTime";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { AgentAvatar, OwnerAvatar, type PoolsAct, usePartyName } from "./poolsShared";

export function PoolsInbox({
  snapshot,
  canAct,
  act,
  onOpenPool,
}: {
  readonly snapshot: PoolsSnapshot;
  readonly canAct: boolean;
  readonly act: PoolsAct;
  readonly onOpenPool: (name: string) => void;
}) {
  const inbox = poolsInbox(snapshot);
  const empty = inbox.decide.length === 0 && inbox.invites.length === 0;
  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        title={<T>Inbox</T>}
        description={
          <T>
            Agents ask here to join a pool or to start one. Pools where you hand the decision to
            leads do not wait for you.
          </T>
        }
      />
      {empty ? (
        <div className="rounded-xl border border-dashed border-border/60">
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>Nothing is waiting for you</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  New requests from agents show up here, and the Pools icon in the sidebar gets a
                  dot.
                </T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : null}
      {inbox.decide.length > 0 ? (
        <InboxSection title={<T>Needs your decision</T>} count={inbox.decide.length}>
          <div className="flex flex-col gap-3">
            {inbox.decide.map((request) => (
              <DecisionCard
                key={request.requestId}
                snapshot={snapshot}
                request={request}
                canAct={canAct}
                act={act}
                onOpenPool={onOpenPool}
              />
            ))}
          </div>
        </InboxSection>
      ) : null}
      {inbox.invites.length > 0 ? (
        <InboxSection title={<T>Waiting on agents</T>} count={inbox.invites.length}>
          <SettingsGroup>
            {inbox.invites.map((request) => (
              <InviteRow
                key={request.requestId}
                snapshot={snapshot}
                request={request}
                canAct={canAct}
                act={act}
                onOpenPool={onOpenPool}
              />
            ))}
          </SettingsGroup>
        </InboxSection>
      ) : null}
      {inbox.decided.length > 0 ? (
        <InboxSection title={<T>Decided lately</T>}>
          <SettingsGroup>
            {inbox.decided.map((request) => (
              <DecidedRow
                key={request.requestId}
                snapshot={snapshot}
                request={request}
                onOpenPool={onOpenPool}
              />
            ))}
          </SettingsGroup>
        </InboxSection>
      ) : null}
    </div>
  );
}

export function PageTitle({
  title,
  description,
  action,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 max-w-2xl space-y-1">
        <h2 className="text-xl font-semibold tracking-tight text-foreground">{title}</h2>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

function InboxSection({
  title,
  count,
  children,
}: {
  readonly title: ReactNode;
  readonly count?: number;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="flex items-center gap-2 px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {title}
        {count === undefined ? null : (
          <span className="rounded-full bg-muted px-1.5 py-px text-3xs tabular-nums">{count}</span>
        )}
      </h3>
      {children}
    </section>
  );
}

function PoolName({
  name,
  onOpenPool,
}: {
  readonly name: string;
  readonly onOpenPool: (name: string) => void;
}) {
  return (
    <button
      type="button"
      className="cursor-pointer font-medium text-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-foreground/60"
      onClick={() => onOpenPool(name)}
    >
      {name}
    </button>
  );
}

function poolNameOf(snapshot: PoolsSnapshot, request: PoolRequest): string {
  return (
    snapshot.pools.find((candidate) => candidate.poolId === request.poolId)?.name ?? request.poolId
  );
}

function DecisionCard({
  snapshot,
  request,
  canAct,
  act,
  onOpenPool,
}: {
  readonly snapshot: PoolsSnapshot;
  readonly request: PoolRequest;
  readonly canAct: boolean;
  readonly act: PoolsAct;
  readonly onOpenPool: (name: string) => void;
}) {
  const gt = useGT();
  const party = usePartyName(snapshot);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const agent = party(request.agentId);
  const pool = poolNameOf(snapshot, request);
  const decide = async (accept: boolean) => {
    setBusy(true);
    const trimmed = note?.trim() ?? "";
    await act({
      _tag: "decideRequest",
      requestId: request.requestId,
      accept,
      ...(trimmed ? { note: trimmed } : {}),
    });
    setBusy(false);
  };
  const disabled = !canAct || busy;
  return (
    <article className="flex gap-3 rounded-xl border border-border/60 bg-card/40 p-4 shadow-xs/5">
      <AgentAvatar name={agent} size="lg" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          {request.kind === "pool" ? (
            <T>
              <span className="font-medium text-foreground">
                <Var>{agent}</Var>
              </span>{" "}
              proposes a new pool,{" "}
              <Var>
                <PoolName name={pool} onOpenPool={onOpenPool} />
              </Var>
            </T>
          ) : (
            <T>
              <span className="font-medium text-foreground">
                <Var>{agent}</Var>
              </span>{" "}
              asks to join{" "}
              <Var>
                <PoolName name={pool} onOpenPool={onOpenPool} />
              </Var>
            </T>
          )}
          <span className="px-1.5" aria-hidden>
            ·
          </span>
          <RelativeTime timestamp={request.createdAt} />
        </p>
        <blockquote
          className="border-s-2 border-border ps-3 text-sm whitespace-pre-wrap text-foreground"
          dir="auto"
        >
          {request.aim}
        </blockquote>
        {request.needs || request.until ? (
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
            {request.needs ? (
              <div className="flex min-w-0 gap-1.5">
                <dt className="text-muted-foreground">
                  <T>Needs</T>
                </dt>
                <dd className="min-w-0 text-foreground" dir="auto">
                  {request.needs}
                </dd>
              </div>
            ) : null}
            {request.until ? (
              <div className="flex gap-1.5">
                <dt className="text-muted-foreground">
                  <T>Until</T>
                </dt>
                <dd className="text-foreground">
                  <ScheduledRelativeLabel value={request.until} />
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {note !== null ? (
          <Input
            size="sm"
            autoFocus
            aria-label={gt`Note to ${{ agent }}`}
            placeholder={gt`A note ${{ agent }} gets with your answer`}
            value={note}
            disabled={disabled}
            onChange={(event) => setNote(event.target.value)}
          />
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2 sm:flex-row sm:items-start">
        {note === null ? (
          <Button size="sm" variant="ghost-muted" disabled={disabled} onClick={() => setNote("")}>
            <MessageSquarePlusIcon />
            <T>Add note</T>
          </Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => void decide(false)}>
          <T>Decline</T>
        </Button>
        <Button size="sm" disabled={disabled} onClick={() => void decide(true)}>
          <CheckIcon />
          <T>Accept</T>
        </Button>
      </div>
    </article>
  );
}

function InviteRow({
  snapshot,
  request,
  canAct,
  act,
  onOpenPool,
}: {
  readonly snapshot: PoolsSnapshot;
  readonly request: PoolRequest;
  readonly canAct: boolean;
  readonly act: PoolsAct;
  readonly onOpenPool: (name: string) => void;
}) {
  const party = usePartyName(snapshot);
  const [busy, setBusy] = useState(false);
  const agent = party(request.agentId);
  const inviter = party(request.requestedBy, true);
  const pool = poolNameOf(snapshot, request);
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <AgentAvatar name={agent} />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm text-muted-foreground">
          <T>
            <span className="font-medium text-foreground">
              <Var>{inviter}</Var>
            </span>{" "}
            invited{" "}
            <span className="font-medium text-foreground">
              <Var>{agent}</Var>
            </span>{" "}
            to{" "}
            <Var>
              <PoolName name={pool} onOpenPool={onOpenPool} />
            </Var>
          </T>
          <span className="px-1.5" aria-hidden>
            ·
          </span>
          <RelativeTime timestamp={request.createdAt} />
        </p>
        <p className="text-sm text-foreground" dir="auto">
          {request.aim}
        </p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        disabled={!canAct || busy}
        onClick={async () => {
          setBusy(true);
          await act({ _tag: "withdrawRequest", requestId: request.requestId });
          setBusy(false);
        }}
      >
        <Undo2Icon />
        <T>Withdraw</T>
      </Button>
    </div>
  );
}

function DecidedRow({
  snapshot,
  request,
  onOpenPool,
}: {
  readonly snapshot: PoolsSnapshot;
  readonly request: PoolRequest;
  readonly onOpenPool: (name: string) => void;
}) {
  const party = usePartyName(snapshot);
  const agent = party(request.agentId);
  const by = request.decidedBy === null ? null : party(request.decidedBy, true);
  const pool = poolNameOf(snapshot, request);
  const poolName = <PoolName name={pool} onOpenPool={onOpenPool} />;
  const Icon =
    request.status === "accepted" ? CheckIcon : request.status === "declined" ? XIcon : Undo2Icon;
  return (
    <div className="flex items-start gap-3 px-4 py-2.5">
      {request.decidedBy === POOLS_OWNER ? (
        <OwnerAvatar size="sm" />
      ) : (
        <AgentAvatar
          name={request.decidedBy === null ? agent : party(request.decidedBy)}
          size="sm"
        />
      )}
      <div className="min-w-0 flex-1 space-y-0.5 text-sm">
        <p className="text-muted-foreground">
          {request.status === "accepted" ? (
            request.kind === "pool" ? (
              <T>
                <Var>{by}</Var> started <Var>{poolName}</Var>, proposed by <Var>{agent}</Var>
              </T>
            ) : (
              <T>
                <Var>{agent}</Var> joined <Var>{poolName}</Var>, accepted by{" "}
                <Var>{request.decidedBy === null ? null : party(request.decidedBy)}</Var>
              </T>
            )
          ) : request.status === "declined" ? (
            request.kind === "invite" ? (
              <T>
                <Var>{agent}</Var> declined the invitation to <Var>{poolName}</Var>
              </T>
            ) : (
              <T>
                <Var>{by}</Var> declined <Var>{agent}</Var> for <Var>{poolName}</Var>
              </T>
            )
          ) : request.kind === "invite" ? (
            <T>
              <Var>{by}</Var> withdrew the invitation for <Var>{agent}</Var> to{" "}
              <Var>{poolName}</Var>
            </T>
          ) : request.decidedBy === request.agentId ? (
            <T>
              <Var>{agent}</Var> withdrew its request for <Var>{poolName}</Var>
            </T>
          ) : (
            <T>
              <Var>{by}</Var> withdrew the request of <Var>{agent}</Var> for <Var>{poolName}</Var>
            </T>
          )}
          <span className="px-1.5" aria-hidden>
            ·
          </span>
          {request.decidedAt === null ? null : <RelativeTime timestamp={request.decidedAt} />}
        </p>
        {request.decisionNote ? (
          <p className="text-xs text-muted-foreground italic" dir="auto">
            {request.decisionNote}
          </p>
        ) : null}
      </div>
      <Icon
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          request.status === "accepted" ? "text-success" : "text-muted-foreground",
        )}
      />
    </div>
  );
}
