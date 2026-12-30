// Fork: agent pools. The Pools page: an inbox, the agents, and one view per pool.
import { poolsInbox, poolsPoolDetails, poolsSorted } from "@t3tools/client-runtime/state/pools";
import type { Pool, PoolsSnapshot } from "@t3tools/contracts/pools";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { BotIcon, InboxIcon, PlusIcon, UsersRoundIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { SettingsLoadingNotice } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AddMemberDialog, CreatePoolDialog, NameAgentDialog } from "./poolsDialogs";
import { PoolsAgents } from "./PoolsAgents";
import { PoolsInbox } from "./PoolsInbox";
import { PoolsRestartBanner } from "./PoolsRestartBanner";
import { PoolStatusDot, usePoolsAct, usePoolsLive } from "./poolsShared";
import { POOL_TABS, type PoolTab, PoolView } from "./PoolView";

export interface PoolsSearch {
  readonly view?: "inbox" | "agents";
  readonly pool?: string;
  readonly tab?: PoolTab;
  readonly entry?: string;
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.slice(0, 200) : undefined;

export function poolsSearchFromUrl(raw: Record<string, unknown>): PoolsSearch {
  const view = raw.view === "inbox" || raw.view === "agents" ? raw.view : undefined;
  const pool = text(raw.pool);
  const tab = POOL_TABS.find((candidate) => candidate === raw.tab);
  const entry = text(raw.entry);
  return {
    ...(view ? { view } : {}),
    ...(pool ? { pool } : {}),
    ...(tab ? { tab } : {}),
    ...(entry ? { entry } : {}),
  };
}

type Dialog =
  | { readonly kind: "create" }
  | { readonly kind: "name" }
  | { readonly kind: "add"; readonly pool: Pool };

export function PoolsPage() {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/pools" });
  const navigate = useNavigate();
  const { environmentId, connected, snapshot, error } = usePoolsLive();
  const { act, canAct } = usePoolsAct(environmentId);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const go = (next: PoolsSearch) => void navigate({ to: "/pools", search: next });
  const openPool = (name: string, tab?: PoolTab) => go({ pool: name, ...(tab ? { tab } : {}) });

  const pools = snapshot ? poolsSorted(snapshot) : [];
  const inbox = snapshot ? poolsInbox(snapshot) : null;
  const requested = search.pool ? pools.find((pool) => pool.name === search.pool) : undefined;
  const fallbackPool = pools.find((pool) => pool.status !== "archived");
  const view: "inbox" | "agents" | "pool" =
    search.view ??
    (requested
      ? "pool"
      : inbox !== null && inbox.decide.length === 0 && fallbackPool
        ? "pool"
        : "inbox");
  const pool = view === "pool" ? (requested ?? fallbackPool ?? null) : null;

  const crumb =
    view === "inbox" ? gt`Inbox` : view === "agents" ? gt`Agents` : (pool?.name ?? null);

  let body: ReactNode;
  if (environmentId === null || !connected) {
    body = (
      <p className="text-sm text-muted-foreground">
        <T>Connect to this machine's server to see its agent pools.</T>
      </p>
    );
  } else if (error !== null) {
    body = (
      <p className="text-sm text-destructive" role="alert">
        {error}
      </p>
    );
  } else if (snapshot === null) {
    body = <SettingsLoadingNotice />;
  } else if (view === "inbox") {
    body = <PoolsInbox snapshot={snapshot} canAct={canAct} act={act} onOpenPool={openPool} />;
  } else if (view === "agents") {
    body = (
      <PoolsAgents
        environmentId={environmentId}
        snapshot={snapshot}
        canAct={canAct}
        act={act}
        onNameAgent={() => setDialog({ kind: "name" })}
        onOpenPool={openPool}
      />
    );
  } else if (pool === null) {
    body = <NoPools canAct={canAct} onCreate={() => setDialog({ kind: "create" })} />;
  } else {
    body = (
      <PoolView
        key={pool.poolId}
        environmentId={environmentId}
        snapshot={snapshot}
        pool={pool}
        tab={search.tab ?? "activity"}
        entry={search.entry}
        canAct={canAct}
        act={act}
        onTab={(tab) => openPool(pool.name, tab)}
        onEntry={(entry) => go({ pool: pool.name, tab: "knowledge", ...(entry ? { entry } : {}) })}
        onAddMember={() => setDialog({ kind: "add", pool })}
      />
    );
  }

  return (
    <SidebarInset
      {...workspaceAreaProps("pools", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader
          electron={isElectron}
          reserveNativeControls
          className="relative bg-background"
        >
          <WorkspaceBreadcrumb ariaLabel={gt`Pools breadcrumb`}>
            <WorkspaceBreadcrumbItem current={crumb === null}>
              <h1 className="truncate">
                <T context="page title, agent pools">Pools</T>
              </h1>
            </WorkspaceBreadcrumbItem>
            {crumb === null ? null : (
              <>
                <WorkspaceBreadcrumbSeparator>
                  <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
                </WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbItem current>
                  <WorkspaceBreadcrumbText>{crumb}</WorkspaceBreadcrumbText>
                </WorkspaceBreadcrumbItem>
              </>
            )}
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
          <div
            className="flex items-center gap-1 [-webkit-app-region:no-drag]"
            data-workspace-titlebar-controls
          >
            <Button
              size="sm"
              disabled={!canAct || snapshot === null}
              onClick={() => setDialog({ kind: "create" })}
            >
              <PlusIcon />
              <T>New pool</T>
            </Button>
          </div>
        </WorkspacePageHeader>
        <div className="flex min-h-0 flex-1">
          {snapshot ? (
            <PoolsRail
              snapshot={snapshot}
              pools={pools}
              decideCount={inbox?.decide.length ?? 0}
              view={view}
              poolId={pool?.poolId ?? null}
              onInbox={() => go({ view: "inbox" })}
              onAgents={() => go({ view: "agents" })}
              onPool={(name) => openPool(name)}
            />
          ) : null}
          <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <WorkspacePageContainer width="expanded" className="min-h-full">
              {snapshot !== null && snapshot.restart !== null ? (
                <div className="mb-2">
                  <PoolsRestartBanner snapshot={snapshot} canAct={canAct} act={act} />
                </div>
              ) : null}
              {body}
            </WorkspacePageContainer>
          </div>
        </div>
      </div>
      {dialog?.kind === "create" ? (
        <CreatePoolDialog
          act={act}
          onClose={() => setDialog(null)}
          onCreated={(name) => openPool(name, "members")}
        />
      ) : dialog?.kind === "name" && environmentId !== null && snapshot ? (
        <NameAgentDialog
          environmentId={environmentId}
          agents={snapshot.agents}
          act={act}
          onClose={() => setDialog(null)}
        />
      ) : dialog?.kind === "add" && snapshot ? (
        <AddMemberDialog
          pool={dialog.pool}
          agents={poolsPoolDetails(snapshot, dialog.pool).addableAgents}
          act={act}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </SidebarInset>
  );
}

function NoPools({
  canAct,
  onCreate,
}: {
  readonly canAct: boolean;
  readonly onCreate: () => void;
}) {
  return (
    <div className="rounded-xl border border-dashed border-border/60">
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <UsersRoundIcon />
          </EmptyMedia>
          <EmptyTitle>
            <T>No pools yet</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              A pool brings agents from any project together under one aim, with a shared knowledge
              base. Agents can also propose one.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        <Button size="sm" disabled={!canAct} onClick={onCreate}>
          <PlusIcon />
          <T>New pool</T>
        </Button>
      </Empty>
    </div>
  );
}

function PoolsRail({
  snapshot,
  pools,
  decideCount,
  view,
  poolId,
  onInbox,
  onAgents,
  onPool,
}: {
  readonly snapshot: PoolsSnapshot;
  readonly pools: ReadonlyArray<Pool>;
  readonly decideCount: number;
  readonly view: "inbox" | "agents" | "pool";
  readonly poolId: string | null;
  readonly onInbox: () => void;
  readonly onAgents: () => void;
  readonly onPool: (name: string) => void;
}) {
  const gt = useGT();
  const open = pools.filter((pool) => pool.status !== "archived");
  const archived = pools.filter((pool) => pool.status === "archived");
  const poolItem = (pool: Pool) => (
    <RailItem
      key={pool.poolId}
      active={view === "pool" && poolId === pool.poolId}
      icon={<PoolStatusDot status={pool.status} />}
      label={pool.name}
      count={pool.members.length}
      countLabel={gt`Members`}
      onClick={() => onPool(pool.name)}
    />
  );
  return (
    <nav
      aria-label={gt`Pools`}
      className="flex w-56 shrink-0 flex-col gap-4 overflow-y-auto border-e border-border/60 px-2 py-4"
    >
      <div className="flex flex-col gap-0.5">
        <RailItem
          active={view === "inbox"}
          icon={<InboxIcon />}
          label={gt`Inbox`}
          count={decideCount}
          countLabel={gt`Waiting for you`}
          highlight={decideCount > 0}
          onClick={onInbox}
        />
        <RailItem
          active={view === "agents"}
          icon={<BotIcon />}
          label={gt`Agents`}
          count={snapshot.agents.length}
          countLabel={gt`Agents`}
          onClick={onAgents}
        />
      </div>
      <RailGroup label={gt`Pools`}>
        {open.length === 0 ? (
          <p className="px-2.5 py-1 text-xs text-muted-foreground">
            <T>No pools yet</T>
          </p>
        ) : (
          open.map(poolItem)
        )}
      </RailGroup>
      {archived.length > 0 ? (
        <RailGroup label={gt({ context: "agent pools that are archived" })`Archived`}>
          {archived.map(poolItem)}
        </RailGroup>
      ) : null}
    </nav>
  );
}

function RailGroup({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <h2 className="px-2.5 pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </h2>
      {children}
    </div>
  );
}

function RailItem({
  active,
  icon,
  label,
  count,
  countLabel,
  highlight = false,
  onClick,
}: {
  readonly active: boolean;
  readonly icon: ReactNode;
  readonly label: string;
  readonly count: number;
  readonly countLabel: string;
  readonly highlight?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
        active
          ? "bg-accent font-medium text-accent-foreground"
          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
      )}
      onClick={onClick}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count > 0 ? (
        <span
          aria-label={`${countLabel}: ${count}`}
          className={cn(
            "rounded-full px-1.5 text-2xs tabular-nums",
            highlight ? "bg-primary text-primary-foreground" : "text-muted-foreground",
          )}
        >
          {count}
        </span>
      ) : null}
    </button>
  );
}
