// Fork: agent pools. The few places outside the Pools page that show pools: the sidebar's Pools
// icon and the agent label in a thread's header.
import {
  poolsAgentForThread,
  poolsAgentPoolNames,
  poolsOwnerQueue,
} from "@t3tools/client-runtime/state/pools";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { UsersRoundIcon } from "lucide-react";

import {
  usePrimaryEnvironmentId,
  useEnvironmentConnectedWithConfig,
} from "../../state/environments";
import { poolsEnvironment } from "../../state/pools";
import { useEnvironmentQueryData } from "../../state/query";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AgentAvatar } from "./poolsShared";

export function usePrimaryPoolsSnapshot(environmentId: EnvironmentId | null) {
  const connected = useEnvironmentConnectedWithConfig(environmentId);
  return useEnvironmentQueryData(
    connected && environmentId !== null
      ? poolsEnvironment.live({ environmentId, input: {} })
      : null,
  );
}

/** How many things wait for the owner on this machine: pool requests, and a planned restart. */
export function usePoolsWaitingCount(): number {
  const snapshot = usePrimaryPoolsSnapshot(usePrimaryEnvironmentId());
  if (!snapshot) return 0;
  const restart = snapshot.restart?.status === "planned" ? 1 : 0;
  return poolsOwnerQueue(snapshot).length + restart;
}

export function PoolsSidebarIcon({ waiting }: { readonly waiting: number }) {
  return (
    <>
      <UsersRoundIcon />
      {waiting > 0 ? (
        <span
          aria-hidden
          className="absolute right-1 top-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
        />
      ) : null}
    </>
  );
}

/** The agent name of a thread on this machine, linking to the Pools page; nothing for other threads. */
export function ThreadAgentBadge({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const primary = usePrimaryEnvironmentId();
  const snapshot = usePrimaryPoolsSnapshot(primary === environmentId ? primary : null);
  const agent = snapshot ? poolsAgentForThread(snapshot, threadId) : undefined;
  if (snapshot === null || agent === undefined) return null;
  const pools = poolsAgentPoolNames(snapshot, agent.agentId);
  const only = pools.length === 1 ? pools[0] : undefined;
  return (
    <SharedTooltipTrigger
      render={
        <Badge
          variant="outline"
          size="sm"
          render={
            <Link
              to="/pools"
              search={only ? { pool: only } : { view: "agents" }}
              aria-label={gt`Agent ${{ agent: agent.name }}`}
            />
          }
        />
      }
      label={
        pools.length === 0 ? (
          <T>
            This thread is the agent <Var>{agent.name}</Var>. It is in no pool yet.
          </T>
        ) : (
          <T>
            This thread is the agent <Var>{agent.name}</Var>, in <Var>{pools.join(", ")}</Var>.
          </T>
        )
      }
    >
      <AgentAvatar name={agent.name} size="xs" />
      {agent.name}
    </SharedTooltipTrigger>
  );
}
