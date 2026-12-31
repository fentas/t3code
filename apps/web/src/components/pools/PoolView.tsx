// Fork: agent pools. One pool: its aim and people, then activity, members, knowledge and settings.
import {
  poolsInbox,
  poolsLastActivity,
  poolsPoolDetails,
  poolsTimeline,
  type PoolTimelineItem,
} from "@t3tools/client-runtime/state/pools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  Pool,
  PoolAgent,
  PoolApproval,
  PoolKnowledgeWrite,
  PoolMember,
  PoolsAction,
  PoolsSnapshot,
} from "@t3tools/contracts/pools";
import { part, plural, T, useGT, useLocale, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckIcon,
  ClockIcon,
  CrownIcon,
  EllipsisIcon,
  MessagesSquareIcon,
  PencilIcon,
  SquareArrowOutUpRightIcon,
  Undo2Icon,
  UserMinusIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useProjects } from "../../state/entities";
import { cn } from "../../lib/utils";
import { SettingsGroup } from "../settings/SettingsGroup";
import { RelativeTime } from "../RelativeTime";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { AUTO_JOIN_VIA_LABELS, PoolAutoJoinGroup, PoolProjectsRow } from "./PoolAutoJoinSettings";
import { PoolKnowledgeTab } from "./PoolKnowledgeTab";
import {
  AgentAvatar,
  agentThreadParams,
  AgentThreadLink,
  APPROVAL_LABELS,
  APPROVALS,
  AvatarStack,
  confirmDestructive,
  KNOWLEDGE_WRITE_LABELS,
  KNOWLEDGE_WRITES,
  MEMBER_ROLE_LABELS,
  type PoolsAct,
  STATUS_LABELS,
  usePartyName,
} from "./poolsShared";

export type PoolTab = "activity" | "members" | "knowledge" | "settings";
export const POOL_TABS: ReadonlyArray<PoolTab> = ["activity", "members", "knowledge", "settings"];

export function PoolView({
  environmentId,
  snapshot,
  pool,
  tab,
  entry,
  canAct,
  act,
  onTab,
  onEntry,
  onAddMember,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PoolsSnapshot;
  readonly pool: Pool;
  readonly tab: PoolTab;
  readonly entry: string | undefined;
  readonly canAct: boolean;
  readonly act: PoolsAct;
  readonly onTab: (tab: PoolTab) => void;
  readonly onEntry: (slug: string | undefined) => void;
  readonly onAddMember: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const party = usePartyName(snapshot);
  const projects = useProjects();
  const details = poolsPoolDetails(snapshot, pool);
  const memberNames = pool.members.map(
    (member) => snapshot.agents.find((agent) => agent.agentId === member.agentId)?.name ?? "?",
  );
  const projectNames = pool.projectIds.map(
    (projectId) =>
      projects.find(
        (project) => project.environmentId === environmentId && project.id === projectId,
      )?.title ?? projectId,
  );
  const proposal = poolsInbox(snapshot).decide.find(
    (request) => request.kind === "pool" && request.poolId === pool.poolId,
  );
  const tabLabel: Record<PoolTab, string> = {
    activity: gt({ context: "tab of an agent pool" })`Activity`,
    members: gt({ context: "tab of an agent pool" })`Members`,
    knowledge: gt({ context: "tab of an agent pool" })`Knowledge`,
    settings: gt({ context: "tab of an agent pool" })`Settings`,
  };
  const tabCount: Partial<Record<PoolTab, number>> = {
    members: pool.members.length,
    knowledge: details.knowledge.length,
  };
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-3xl space-y-2">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-xl font-semibold tracking-tight text-foreground">
              {pool.name}
            </h2>
            <Badge
              variant={
                pool.status === "active"
                  ? "success"
                  : pool.status === "proposed"
                    ? "warning"
                    : "outline"
              }
            >
              {m(STATUS_LABELS[pool.status])}
            </Badge>
          </div>
          <p className="text-sm whitespace-pre-wrap text-muted-foreground" dir="auto">
            {pool.aim}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {memberNames.length > 0 ? <AvatarStack names={memberNames} /> : null}
            <span>
              {gt`${plural(
                { count: pool.members.length },
                {
                  one: part`${{ count: pool.members.length }} member`,
                  other: part`${{ count: pool.members.length }} members`,
                },
              )}`}
            </span>
            <span aria-hidden>·</span>
            <span>
              {gt`${plural(
                { count: details.knowledge.length },
                {
                  one: part`${{ count: details.knowledge.length }} knowledge entry`,
                  other: part`${{ count: details.knowledge.length }} knowledge entries`,
                },
              )}`}
            </span>
            <span aria-hidden>·</span>
            <span>
              <T>
                Last activity{" "}
                <Var>
                  <RelativeTime timestamp={poolsLastActivity(snapshot, pool)} />
                </Var>
              </T>
            </span>
            {projectNames.length > 0 ? (
              <>
                <span aria-hidden>·</span>
                <span>{projectNames.join(", ")}</span>
              </>
            ) : null}
          </div>
        </div>
        {pool.status === "active" ? (
          <Button size="sm" variant="outline" disabled={!canAct} onClick={onAddMember}>
            <UserPlusIcon />
            <T>Add agent</T>
          </Button>
        ) : null}
      </header>

      {pool.status === "proposed" && proposal ? (
        <Banner tone="warning">
          <span className="min-w-0 flex-1">
            <T>
              <Var>{party(proposal.agentId)}</Var> proposed this pool. Accept it to start it with
              that agent as its first lead.
            </T>
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!canAct}
            onClick={() =>
              void act({ _tag: "decideRequest", requestId: proposal.requestId, accept: false })
            }
          >
            <T>Decline</T>
          </Button>
          <Button
            size="sm"
            disabled={!canAct}
            onClick={() =>
              void act({ _tag: "decideRequest", requestId: proposal.requestId, accept: true })
            }
          >
            <CheckIcon />
            <T>Accept</T>
          </Button>
        </Banner>
      ) : null}
      {pool.status === "archived" ? (
        <Banner tone="muted">
          <span className="min-w-0 flex-1">
            <T>This pool is archived. Agents cannot join it or send to it.</T>
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!canAct}
            onClick={() => void act({ _tag: "updatePool", poolId: pool.poolId, status: "active" })}
          >
            <ArchiveRestoreIcon />
            <T>Restore</T>
          </Button>
        </Banner>
      ) : null}

      <div
        role="tablist"
        aria-label={gt`Pool sections`}
        className="flex gap-5 border-b border-border/60"
      >
        {POOL_TABS.map((candidate) => (
          <button
            key={candidate}
            type="button"
            role="tab"
            aria-selected={tab === candidate}
            className={cn(
              "-mb-px flex cursor-pointer items-center gap-1.5 border-b-2 px-0.5 pb-2.5 text-sm transition-colors",
              tab === candidate
                ? "border-foreground font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
            onClick={() => onTab(candidate)}
          >
            {tabLabel[candidate]}
            {tabCount[candidate] ? (
              <span className="rounded-full bg-muted px-1.5 text-2xs text-muted-foreground tabular-nums">
                {tabCount[candidate]}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      <div role="tabpanel" aria-label={tabLabel[tab]}>
        {tab === "activity" ? (
          <PoolActivity snapshot={snapshot} pool={pool} />
        ) : tab === "members" ? (
          <PoolMembers
            environmentId={environmentId}
            snapshot={snapshot}
            pool={pool}
            canAct={canAct}
            act={act}
            onAddMember={onAddMember}
          />
        ) : tab === "knowledge" ? (
          <PoolKnowledgeTab
            environmentId={environmentId}
            snapshot={snapshot}
            pool={pool}
            entries={details.knowledge}
            selected={entry}
            canAct={canAct}
            act={act}
            onSelect={onEntry}
          />
        ) : (
          <PoolSettings
            environmentId={environmentId}
            snapshot={snapshot}
            pool={pool}
            canAct={canAct}
            act={act}
          />
        )}
      </div>
    </div>
  );
}

function Banner({
  tone,
  children,
}: {
  readonly tone: "warning" | "muted";
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm",
        tone === "warning"
          ? "border-warning/30 bg-warning/8 text-foreground"
          : "border-border/60 bg-muted/40 text-muted-foreground",
      )}
    >
      {children}
    </div>
  );
}

// ── Activity ───────────────────────────────────────────────────────────────

function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function PoolActivity({
  snapshot,
  pool,
}: {
  readonly snapshot: PoolsSnapshot;
  readonly pool: Pool;
}) {
  const gt = useGT();
  const locale = useLocale();
  const nowMinute = useNowMinute();
  const items = poolsTimeline(snapshot, pool);
  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border/60">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessagesSquareIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No activity yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Members talk here with pool_send. Joins, requests and decisions show up here too.
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  const now = Date.parse(`${nowMinute}:00.000Z`);
  const today = dayKey(new Date(now).toISOString());
  const yesterday = dayKey(new Date(now - 24 * 60 * 60 * 1000).toISOString());
  const dayLabel = (iso: string) => {
    const key = dayKey(iso);
    if (key === today) return gt`Today`;
    if (key === yesterday) return gt`Yesterday`;
    return new Intl.DateTimeFormat(locale, {
      weekday: "long",
      month: "long",
      day: "numeric",
    }).format(new Date(iso));
  };
  return (
    <ol className="flex flex-col">
      {items.map((item, index) => {
        const previous = items[index - 1];
        const newDay = previous === undefined || dayKey(previous.at) !== dayKey(item.at);
        return (
          <Fragment key={timelineKey(item)}>
            {newDay ? (
              <li className="flex items-center gap-3 pt-4 pb-2 first:pt-0" aria-hidden={false}>
                <span className="text-xs font-medium text-muted-foreground">
                  {dayLabel(item.at)}
                </span>
                <span className="h-px flex-1 bg-border/60" />
              </li>
            ) : null}
            <li>
              <TimelineEntry snapshot={snapshot} item={item} />
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}

function timelineKey(item: PoolTimelineItem): string {
  return item.kind === "message"
    ? item.message.messageId
    : item.kind === "joined"
      ? `joined:${item.member.agentId}`
      : item.request.requestId;
}

function TimelineEntry({
  snapshot,
  item,
}: {
  readonly snapshot: PoolsSnapshot;
  readonly item: PoolTimelineItem;
}) {
  const party = usePartyName(snapshot);
  const name = (id: string) => party(id);
  if (item.kind === "message") {
    const from = name(item.message.fromAgentId);
    const to = item.message.toAgentId === null ? null : name(item.message.toAgentId);
    return (
      <div className="flex gap-3 rounded-lg px-2 py-2.5 hover:bg-muted/30">
        <AgentAvatar name={from} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
            <span className="font-medium text-foreground">{from}</span>
            <span className="text-xs text-muted-foreground">
              {to === null ? (
                <T>to everyone</T>
              ) : (
                <T>
                  to <Var>{to}</Var>
                </T>
              )}
            </span>
            <span className="text-xs text-muted-foreground">
              <RelativeTime timestamp={item.message.createdAt} />
            </span>
          </p>
          <p className="mt-0.5 text-sm whitespace-pre-wrap text-foreground/90" dir="auto">
            {item.message.text}
          </p>
        </div>
      </div>
    );
  }
  if (item.kind === "joined") {
    const agent = name(item.member.agentId);
    return (
      <EventRow icon={<UserPlusIcon />} at={item.at}>
        <T>
          <span className="font-medium text-foreground">
            <Var>{agent}</Var>
          </span>{" "}
          joined
        </T>
        {item.member.aim ? (
          <span className="text-muted-foreground" dir="auto">
            : {item.member.aim}
          </span>
        ) : null}
      </EventRow>
    );
  }
  const request = item.request;
  const agent = name(request.agentId);
  const by = request.decidedBy === null ? null : party(request.decidedBy, true);
  const subject = (
    <span className="font-medium text-foreground">
      <Var>{agent}</Var>
    </span>
  );
  if (request.status === "pending") {
    return (
      <EventRow icon={<ClockIcon />} at={item.at}>
        {request.kind === "invite" ? (
          <T>
            <Var>{party(request.requestedBy, true)}</Var> invited <Var>{subject}</Var>; waiting on
            the answer
          </T>
        ) : (
          <T>
            <Var>{subject}</Var> asked to join; waiting for a decision
          </T>
        )}
      </EventRow>
    );
  }
  return (
    <EventRow icon={request.status === "declined" ? <XIcon /> : <Undo2Icon />} at={item.at}>
      {request.status === "declined" ? (
        request.kind === "invite" ? (
          <T>
            <Var>{subject}</Var> declined the invitation
          </T>
        ) : (
          <T>
            <Var>{by}</Var> declined <Var>{subject}</Var>
          </T>
        )
      ) : request.kind === "invite" ? (
        <T>
          <Var>{by}</Var> withdrew the invitation for <Var>{subject}</Var>
        </T>
      ) : request.decidedBy === request.agentId ? (
        <T>
          <Var>{subject}</Var> withdrew its request
        </T>
      ) : (
        <T>
          <Var>{by}</Var> withdrew the request of <Var>{subject}</Var>
        </T>
      )}
      {request.decisionNote ? (
        <span className="text-muted-foreground" dir="auto">
          : {request.decisionNote}
        </span>
      ) : null}
    </EventRow>
  );
}

function EventRow({
  icon,
  at,
  children,
}: {
  readonly icon: ReactNode;
  readonly at: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-2 py-1.5 text-xs text-muted-foreground">
      <span className="flex size-7 shrink-0 items-center justify-center [&_svg]:size-3.5">
        {icon}
      </span>
      <p className="min-w-0 flex-1 truncate">{children}</p>
      <span className="shrink-0">
        <RelativeTime timestamp={at} />
      </span>
    </div>
  );
}

// ── Members ────────────────────────────────────────────────────────────────

function PoolMembers({
  environmentId,
  snapshot,
  pool,
  canAct,
  act,
  onAddMember,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PoolsSnapshot;
  readonly pool: Pool;
  readonly canAct: boolean;
  readonly act: PoolsAct;
  readonly onAddMember: () => void;
}) {
  const party = usePartyName(snapshot);
  const invites = poolsPoolDetails(snapshot, pool).invites;
  const members = pool.members.toSorted(
    (left, right) =>
      (left.role === "lead" ? 0 : 1) - (right.role === "lead" ? 0 : 1) ||
      left.joinedAt.localeCompare(right.joinedAt),
  );
  if (members.length === 0 && invites.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border/60">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UserPlusIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No members yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Add an agent, or wait for agents to ask with pool_request.</T>
            </EmptyDescription>
          </EmptyHeader>
          {pool.status === "active" ? (
            <Button size="sm" disabled={!canAct} onClick={onAddMember}>
              <UserPlusIcon />
              <T>Add agent</T>
            </Button>
          ) : null}
        </Empty>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {members.length > 0 ? (
        <SettingsGroup>
          {members.map((member) => (
            <MemberRow
              key={member.agentId}
              environmentId={environmentId}
              agent={snapshot.agents.find((agent) => agent.agentId === member.agentId) ?? null}
              pool={pool}
              member={member}
              canAct={canAct}
              act={act}
            />
          ))}
        </SettingsGroup>
      ) : null}
      {invites.length > 0 ? (
        <div className="space-y-2">
          <h3 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            <T>Invited</T>
          </h3>
          <SettingsGroup>
            {invites.map((invite) => {
              const agent = party(invite.agentId);
              return (
                <div
                  key={invite.requestId}
                  className="flex items-center gap-3 px-4 py-3 opacity-80"
                >
                  <AgentAvatar name={agent} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">{agent}</p>
                    <p className="truncate text-xs text-muted-foreground" dir="auto">
                      {invite.aim}
                    </p>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Invited by <Var>{party(invite.requestedBy)}</Var>
                    </T>
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={!canAct}
                    onClick={() =>
                      void act({ _tag: "withdrawRequest", requestId: invite.requestId })
                    }
                  >
                    <T>Withdraw</T>
                  </Button>
                </div>
              );
            })}
          </SettingsGroup>
        </div>
      ) : null}
    </div>
  );
}

function MemberRow({
  environmentId,
  agent,
  pool,
  member,
  canAct,
  act,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: PoolAgent | null;
  readonly pool: Pool;
  readonly member: PoolMember;
  readonly canAct: boolean;
  readonly act: PoolsAct;
}) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const name = agent?.name ?? member.agentId;
  const run = async (action: PoolsAction) => {
    setBusy(true);
    await act(action);
    setBusy(false);
  };
  const remove = async () => {
    const confirmed = await confirmDestructive(
      gt`Remove ${{ agent: name }} from ${{ pool: pool.name }}? The agent is told.`,
    );
    if (confirmed)
      await run({ _tag: "removeMember", poolId: pool.poolId, agentId: member.agentId });
  };
  const disabled = !canAct || busy;
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <AgentAvatar name={name} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <span className="font-medium text-foreground">{name}</span>
          {member.role === "lead" ? (
            <Badge variant="info" size="sm">
              <CrownIcon />
              {m(MEMBER_ROLE_LABELS.lead)}
            </Badge>
          ) : null}
          {member.via !== null ? (
            <Badge variant="outline" size="sm">
              {m(AUTO_JOIN_VIA_LABELS[member.via])}
            </Badge>
          ) : null}
          {agent?.role ? (
            <span className="truncate text-xs text-muted-foreground" dir="auto">
              {agent.role}
            </span>
          ) : null}
        </p>
        <p className="text-sm text-foreground/90" dir="auto">
          {member.aim}
        </p>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {agent ? (
            <AgentThreadLink environmentId={environmentId} agent={agent} className="max-w-80" />
          ) : null}
          <span aria-hidden>·</span>
          <span>
            <T>
              Joined{" "}
              <Var>
                <RelativeTime timestamp={member.joinedAt} />
              </Var>
            </T>
          </span>
          {member.expiresAt ? (
            <>
              <span aria-hidden>·</span>
              <span>
                <T>
                  Leaves{" "}
                  <Var>
                    <ScheduledRelativeLabel value={member.expiresAt} />
                  </Var>
                </T>
              </span>
            </>
          ) : null}
        </p>
      </div>
      <Menu>
        <MenuTrigger
          render={<Button size="icon-xs" variant="ghost" disabled={disabled} />}
          aria-label={gt`Actions for ${{ agent: name }}`}
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            onClick={() =>
              void run({
                _tag: "setMemberRole",
                poolId: pool.poolId,
                agentId: member.agentId,
                role: member.role === "lead" ? "member" : "lead",
              })
            }
          >
            <CrownIcon />
            {member.role === "lead" ? <T>Make member</T> : <T>Make lead</T>}
          </MenuItem>
          {agent ? (
            <MenuItem
              render={
                <Link
                  to="/$environmentId/$threadId"
                  params={agentThreadParams(environmentId, agent)}
                />
              }
            >
              <SquareArrowOutUpRightIcon />
              <T>Open thread</T>
            </MenuItem>
          ) : null}
          <MenuSeparator />
          <MenuItem variant="destructive" onClick={() => void remove()}>
            <UserMinusIcon />
            <T>Remove from pool</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

// ── Settings ───────────────────────────────────────────────────────────────

function PoolSettings({
  environmentId,
  snapshot,
  pool,
  canAct,
  act,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PoolsSnapshot;
  readonly pool: Pool;
  readonly canAct: boolean;
  readonly act: PoolsAct;
}) {
  const gt = useGT();
  const m = useMessages();
  const [aimDraft, setAimDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const update = async (
    patch: Omit<Extract<PoolsAction, { _tag: "updatePool" }>, "_tag" | "poolId">,
  ) => {
    setBusy(true);
    const updated = await act({ _tag: "updatePool", poolId: pool.poolId, ...patch });
    setBusy(false);
    return updated;
  };
  const aimChanged = aimDraft !== null && aimDraft.trim() !== "" && aimDraft.trim() !== pool.aim;
  const disabled = !canAct || busy;
  const hasLead = pool.members.some((member) => member.role === "lead");
  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup>
        <SettingRow
          title={gt`Aim`}
          description={gt`Agents read it when they look for a pool to join.`}
          control={
            aimDraft === null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => setAimDraft(pool.aim)}
              >
                <PencilIcon />
                <T>Edit</T>
              </Button>
            ) : (
              <>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAimDraft(null)}>
                  <T>Cancel</T>
                </Button>
                <Button
                  size="sm"
                  disabled={disabled || !aimChanged}
                  onClick={async () => {
                    if (await update({ aim: aimDraft.trim() })) setAimDraft(null);
                  }}
                >
                  <T>Save</T>
                </Button>
              </>
            )
          }
        >
          {aimDraft === null ? (
            <p className="text-sm whitespace-pre-wrap text-foreground/90" dir="auto">
              {pool.aim}
            </p>
          ) : (
            <Textarea
              autoFocus
              aria-label={gt`Aim of ${{ pool: pool.name }}`}
              value={aimDraft}
              disabled={disabled}
              onChange={(event) => setAimDraft(event.target.value)}
            />
          )}
        </SettingRow>
        <PoolProjectsRow environmentId={environmentId} pool={pool} disabled={disabled} act={act} />
        <SettingRow
          title={gt`Who accepts members`}
          description={
            pool.approval === "owner"
              ? gt`Requests to join wait in your inbox.`
              : hasLead
                ? gt`The pool's leads decide. You can still decide any request.`
                : gt`No lead yet, so requests still wait for you. Make a member lead on the Members tab.`
          }
          control={
            <Select
              value={pool.approval}
              onValueChange={(value) => void update({ approval: value as PoolApproval })}
              disabled={disabled}
            >
              <SelectTrigger size="sm" className="min-w-36" aria-label={gt`Who accepts members`}>
                <SelectValue>{m(APPROVAL_LABELS[pool.approval])}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {APPROVALS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {m(APPROVAL_LABELS[option])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingRow
          title={gt`Who writes knowledge`}
          description={gt`Who may add and change entries with kb_write. Every member can read them.`}
          control={
            <Select
              value={pool.knowledgeWrite}
              onValueChange={(value) =>
                void update({ knowledgeWrite: value as PoolKnowledgeWrite })
              }
              disabled={disabled}
            >
              <SelectTrigger size="sm" className="min-w-36" aria-label={gt`Who writes knowledge`}>
                <SelectValue>{m(KNOWLEDGE_WRITE_LABELS[pool.knowledgeWrite])}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {KNOWLEDGE_WRITES.map((option) => (
                  <SelectItem key={option} value={option}>
                    {m(KNOWLEDGE_WRITE_LABELS[option])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingRow
          title={gt`Knowledge folder`}
          description={gt`A git repository of Markdown files; every change is a commit by its author.`}
        >
          <code
            className="block truncate rounded-md bg-muted/50 px-2 py-1 font-mono text-xs text-muted-foreground"
            dir="ltr"
          >
            {`${snapshot.knowledgeRoot}/${pool.name}`}
          </code>
        </SettingRow>
      </SettingsGroup>
      {pool.status === "active" ? (
        <PoolAutoJoinGroup
          environmentId={environmentId}
          pool={pool}
          machine={snapshot.machine}
          disabled={disabled}
          act={act}
        />
      ) : null}
      {pool.status === "proposed" ? null : (
        <SettingsGroup>
          <SettingRow
            title={pool.status === "archived" ? gt`Restore pool` : gt`Archive pool`}
            description={
              pool.status === "archived"
                ? gt`Agents can join and send to the pool again.`
                : gt`Members stay listed, but agents can no longer join or send. Knowledge stays.`
            }
            control={
              <Button
                size="sm"
                variant={pool.status === "archived" ? "outline" : "destructive-outline"}
                disabled={disabled}
                onClick={async () => {
                  if (pool.status === "archived") {
                    await update({ status: "active" });
                    return;
                  }
                  if (await confirmDestructive(gt`Archive ${{ pool: pool.name }}?`))
                    await update({ status: "archived" });
                }}
              >
                {pool.status === "archived" ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                {pool.status === "archived" ? <T>Restore</T> : <T>Archive</T>}
              </Button>
            }
          />
        </SettingsGroup>
      )}
    </div>
  );
}

function SettingRow({
  title,
  description,
  control,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly control?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="space-y-3 px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h3 className="text-sm font-medium text-foreground">{title}</h3>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {control ? <div className="flex shrink-0 items-center gap-2">{control}</div> : null}
      </div>
      {children}
    </div>
  );
}
