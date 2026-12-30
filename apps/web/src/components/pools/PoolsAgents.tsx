// Fork: agent pools. Every named agent, the pools it is in, and naming new ones.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PoolAgent, PoolsSnapshot } from "@t3tools/contracts/pools";
import { T, useGT, Var } from "gt-react";
import { BotIcon, EllipsisIcon, PencilIcon, Trash2Icon, UserRoundPlusIcon } from "lucide-react";
import { useState } from "react";

import { SettingsGroup } from "../settings/SettingsGroup";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { EditAgentDialog } from "./poolsDialogs";
import { PageTitle } from "./PoolsInbox";
import {
  AgentAvatar,
  AgentThreadLink,
  confirmDestructive,
  PoolStatusDot,
  type PoolsAct,
} from "./poolsShared";

export function PoolsAgents({
  environmentId,
  snapshot,
  canAct,
  act,
  onNameAgent,
  onOpenPool,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PoolsSnapshot;
  readonly canAct: boolean;
  readonly act: PoolsAct;
  readonly onNameAgent: () => void;
  readonly onOpenPool: (name: string) => void;
}) {
  const [editing, setEditing] = useState<PoolAgent | null>(null);
  const agents = snapshot.agents.toSorted((left, right) => left.name.localeCompare(right.name));
  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title={<T>Agents</T>}
        description={
          <T>
            A named thread is an agent. Agents name themselves with agent_whoami, or you name a
            thread here. Other agents see the name, never yours.
          </T>
        }
        action={
          <Button size="sm" variant="outline" disabled={!canAct} onClick={onNameAgent}>
            <UserRoundPlusIcon />
            <T>Name a thread</T>
          </Button>
        }
      />
      {agents.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/60">
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BotIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No agents yet</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Tell an agent “call agent_whoami and take a name”, or name a thread yourself.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <SettingsGroup>
          {agents.map((agent) => (
            <AgentRow
              key={agent.agentId}
              environmentId={environmentId}
              snapshot={snapshot}
              agent={agent}
              canAct={canAct}
              act={act}
              onEdit={() => setEditing(agent)}
              onOpenPool={onOpenPool}
            />
          ))}
        </SettingsGroup>
      )}
      {editing ? (
        <EditAgentDialog agent={editing} act={act} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

function AgentRow({
  environmentId,
  snapshot,
  agent,
  canAct,
  act,
  onEdit,
  onOpenPool,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PoolsSnapshot;
  readonly agent: PoolAgent;
  readonly canAct: boolean;
  readonly act: PoolsAct;
  readonly onEdit: () => void;
  readonly onOpenPool: (name: string) => void;
}) {
  const gt = useGT();
  const pools = snapshot.pools.filter((pool) =>
    pool.members.some((member) => member.agentId === agent.agentId),
  );
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <AgentAvatar name={agent.name} size="lg" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium text-foreground">{agent.name}</span>
          {agent.role ? (
            <span className="text-muted-foreground" dir="auto">
              {agent.role}
            </span>
          ) : null}
        </p>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <AgentThreadLink environmentId={environmentId} agent={agent} className="max-w-96" />
          <span aria-hidden>·</span>
          <span>
            <T>
              Named{" "}
              <Var>
                <RelativeTime timestamp={agent.createdAt} />
              </Var>
            </T>
          </span>
        </p>
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {pools.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              <T>In no pool</T>
            </span>
          ) : (
            pools.map((pool) => (
              <Badge
                key={pool.poolId}
                variant="outline"
                render={<button type="button" onClick={() => onOpenPool(pool.name)} />}
              >
                <PoolStatusDot status={pool.status} />
                {pool.name}
              </Badge>
            ))
          )}
        </div>
      </div>
      <Menu>
        <MenuTrigger
          render={<Button size="icon-xs" variant="ghost" disabled={!canAct} />}
          aria-label={gt`Actions for ${{ agent: agent.name }}`}
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={onEdit}>
            <PencilIcon />
            <T>Edit name and role</T>
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            variant="destructive"
            onClick={async () => {
              const confirmed = await confirmDestructive(
                gt`Remove agent ${{ agent: agent.name }}? It leaves every pool. Its thread stays.`,
              );
              if (confirmed) await act({ _tag: "removeAgent", agentId: agent.agentId });
            }}
          >
            <Trash2Icon />
            <T>Remove agent</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
