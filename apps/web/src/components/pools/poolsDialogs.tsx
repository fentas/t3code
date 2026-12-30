// Fork: agent pools. Dialogs of the Pools page: new pool, add an agent, name or edit an agent.
import { poolsThreadCandidates } from "@t3tools/client-runtime/state/pools";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Pool, PoolAgent, PoolApproval, PoolKnowledgeWrite } from "@t3tools/contracts/pools";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { ChevronDownIcon, MessageSquareIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useDestinationThreadShells } from "../../state/entities";
import { useThreadSearch } from "../../state/queries";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  AgentAvatar,
  APPROVAL_LABELS,
  APPROVALS,
  Field,
  KNOWLEDGE_WRITE_LABELS,
  KNOWLEDGE_WRITES,
  type PoolsAct,
} from "./poolsShared";

/** A dialog that is a form: Enter submits, Cancel and Escape close. */
function FormDialog({
  title,
  description,
  submitLabel,
  ready,
  onClose,
  onSubmit,
  children,
}: {
  readonly title: string;
  readonly description: ReactNode;
  readonly submitLabel: string;
  readonly ready: boolean;
  readonly onClose: () => void;
  readonly onSubmit: () => Promise<boolean>;
  readonly children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const done = await onSubmit();
    setBusy(false);
    if (done) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogPanel>{children}</DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!ready || busy}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function CreatePoolDialog({
  act,
  onClose,
  onCreated,
}: {
  readonly act: PoolsAct;
  readonly onClose: () => void;
  readonly onCreated: (name: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [name, setName] = useState("");
  const [aim, setAim] = useState("");
  const [approval, setApproval] = useState<PoolApproval>("owner");
  const [knowledgeWrite, setKnowledgeWrite] = useState<PoolKnowledgeWrite>("members");
  return (
    <FormDialog
      title={gt`New pool`}
      description={gt`A pool brings agents from any project together under one aim. It gets its own knowledge base.`}
      submitLabel={gt`Create pool`}
      ready={name.trim() !== "" && aim.trim() !== ""}
      onClose={onClose}
      onSubmit={async () => {
        const created = await act({
          _tag: "createPool",
          name: name.trim(),
          aim: aim.trim(),
          approval,
          knowledgeWrite,
        });
        if (created) onCreated(name.trim().toLowerCase());
        return created;
      }}
    >
      <Field
        label={gt`Name`}
        htmlFor="pool-create-name"
        hint={gt`Lowercase letters, digits and dashes, like infra or docs-ux.`}
      >
        <Input
          id="pool-create-name"
          autoFocus
          placeholder={gt`e.g. infra`}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label={gt`Aim`} htmlFor="pool-create-aim">
        <Textarea
          id="pool-create-aim"
          placeholder={gt`What the pool works toward`}
          value={aim}
          onChange={(event) => setAim(event.target.value)}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={gt`Who accepts members`}>
          <Select value={approval} onValueChange={(value) => setApproval(value as PoolApproval)}>
            <SelectTrigger aria-label={gt`Who accepts members`}>
              <SelectValue>{m(APPROVAL_LABELS[approval])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {APPROVALS.map((option) => (
                <SelectItem key={option} value={option}>
                  {m(APPROVAL_LABELS[option])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
        <Field label={gt`Who writes knowledge`}>
          <Select
            value={knowledgeWrite}
            onValueChange={(value) => setKnowledgeWrite(value as PoolKnowledgeWrite)}
          >
            <SelectTrigger aria-label={gt`Who writes knowledge`}>
              <SelectValue>{m(KNOWLEDGE_WRITE_LABELS[knowledgeWrite])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {KNOWLEDGE_WRITES.map((option) => (
                <SelectItem key={option} value={option}>
                  {m(KNOWLEDGE_WRITE_LABELS[option])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
      </div>
    </FormDialog>
  );
}

const UNTIL_OPTIONS: ReadonlyArray<{ readonly days: number | null; readonly label: Msg | string }> =
  [
    { days: null, label: msg({ context: "pool membership length" })`No end` },
    { days: 1, label: msg({ context: "pool membership length" })`1 day` },
    { days: 3, label: msg({ context: "pool membership length" })`3 days` },
    { days: 7, label: msg({ context: "pool membership length" })`1 week` },
    { days: 14, label: msg({ context: "pool membership length" })`2 weeks` },
    { days: 30, label: msg({ context: "pool membership length" })`30 days` },
  ];

const DAY_MS = 24 * 60 * 60 * 1000;

/** The last day of a membership that lasts `days` from today, as the server reads it. */
function untilDate(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
}

export function AddMemberDialog({
  pool,
  agents,
  act,
  onClose,
}: {
  readonly pool: Pool;
  readonly agents: ReadonlyArray<PoolAgent>;
  readonly act: PoolsAct;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [agentId, setAgentId] = useState(agents.length === 1 ? (agents[0]?.agentId ?? "") : "");
  const [aim, setAim] = useState("");
  const [lead, setLead] = useState(false);
  const [days, setDays] = useState<number | null>(null);
  const selected = agents.find((agent) => agent.agentId === agentId) ?? null;
  const untilLabel =
    UNTIL_OPTIONS.find((option) => option.days === days)?.label ?? UNTIL_OPTIONS[0]?.label ?? "";
  return (
    <FormDialog
      title={gt`Add an agent to ${{ pool: pool.name }}`}
      description={gt`The agent joins right away, without a request, and is told its part.`}
      submitLabel={gt`Add agent`}
      ready={selected !== null && aim.trim() !== ""}
      onClose={onClose}
      onSubmit={() =>
        selected === null
          ? Promise.resolve(false)
          : act({
              _tag: "addMember",
              poolId: pool.poolId,
              agentId: selected.agentId,
              aim: aim.trim(),
              role: lead ? "lead" : "member",
              until: days === null ? null : untilDate(days),
            })
      }
    >
      {agents.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>Every agent is in this pool already. Name another thread on the Agents page first.</T>
        </p>
      ) : (
        <>
          <Field label={gt`Agent`}>
            <Select
              value={selected?.agentId ?? null}
              onValueChange={(value) => setAgentId(value ?? "")}
            >
              <SelectTrigger aria-label={gt`Agent to add`}>
                <SelectValue>
                  {selected ? (
                    <span className="flex min-w-0 items-center gap-2">
                      <AgentAvatar name={selected.name} size="sm" />
                      {selected.name}
                    </span>
                  ) : (
                    gt`Choose an agent`
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {agents.map((agent) => (
                  <SelectItem key={agent.agentId} value={agent.agentId}>
                    <span className="flex min-w-0 items-center gap-2">
                      <AgentAvatar name={agent.name} size="sm" />
                      <span className="truncate">{agent.name}</span>
                      {agent.role ? (
                        <span className="truncate text-muted-foreground" dir="auto">
                          {agent.role}
                        </span>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
          <Field label={gt`Its part`} htmlFor="pool-add-aim">
            <Input
              id="pool-add-aim"
              placeholder={gt`What this agent does in the pool`}
              value={aim}
              onChange={(event) => setAim(event.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={gt`Role in pool`}>
              <Select
                value={lead ? "lead" : "member"}
                onValueChange={(value) => setLead(value === "lead")}
              >
                <SelectTrigger aria-label={gt`Role in pool`}>
                  <SelectValue>{lead ? gt`Lead` : gt`Member`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="member">
                    <T context="role of an agent in a pool">Member</T>
                  </SelectItem>
                  <SelectItem value="lead">
                    <T context="role of an agent in a pool">Lead</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            </Field>
            <Field label={gt`Membership ends`}>
              <Select
                value={days === null ? "none" : String(days)}
                onValueChange={(value) =>
                  setDays(value === "none" || value === null ? null : Number(value))
                }
              >
                <SelectTrigger aria-label={gt`Membership ends`}>
                  <SelectValue>{m(untilLabel)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {UNTIL_OPTIONS.map((option) => (
                    <SelectItem
                      key={option.days ?? "none"}
                      value={option.days === null ? "none" : String(option.days)}
                    >
                      {m(option.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>
          </div>
        </>
      )}
    </FormDialog>
  );
}

export function NameAgentDialog({
  environmentId,
  agents,
  act,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<PoolAgent>;
  readonly act: PoolsAct;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [thread, setThread] = useState<{ id: ThreadId; title: string } | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  return (
    <FormDialog
      title={gt`Name a thread`}
      description={gt`A named thread is an agent: other agents find it by name, and its messages carry the name.`}
      submitLabel={gt`Name agent`}
      ready={thread !== null && name.trim() !== ""}
      onClose={onClose}
      onSubmit={() =>
        thread === null
          ? Promise.resolve(false)
          : act({
              _tag: "registerAgent",
              threadId: thread.id,
              name: name.trim(),
              ...(role.trim() ? { role: role.trim() } : {}),
            })
      }
    >
      <Field label={gt`Thread`}>
        <AgentThreadPicker
          environmentId={environmentId}
          agents={agents}
          value={thread}
          onSelect={setThread}
        />
      </Field>
      <Field
        label={gt`Name`}
        htmlFor="pool-register-name"
        hint={gt`Lowercase letters, digits and dashes, like ops-dev.`}
      >
        <Input
          id="pool-register-name"
          placeholder={gt`e.g. ops-dev`}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label={gt`Role (optional)`} htmlFor="pool-register-role">
        <Input
          id="pool-register-role"
          placeholder={gt`What this agent is for`}
          value={role}
          onChange={(event) => setRole(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

export function EditAgentDialog({
  agent,
  act,
  onClose,
}: {
  readonly agent: PoolAgent;
  readonly act: PoolsAct;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(agent.name);
  const [role, setRole] = useState(agent.role);
  const changed = name.trim() !== "" && (name.trim() !== agent.name || role.trim() !== agent.role);
  return (
    <FormDialog
      title={gt`Edit ${{ agent: agent.name }}`}
      description={gt`Other agents see the new name from their next message on.`}
      submitLabel={gt`Save`}
      ready={changed}
      onClose={onClose}
      onSubmit={() =>
        act({
          _tag: "updateAgent",
          agentId: agent.agentId,
          ...(name.trim() !== agent.name ? { name: name.trim() } : {}),
          ...(role.trim() !== agent.role ? { role: role.trim() } : {}),
        })
      }
    >
      <Field label={gt`Name`} htmlFor="pool-agent-name">
        <Input
          id="pool-agent-name"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label={gt`Role`} htmlFor="pool-agent-role">
        <Input
          id="pool-agent-role"
          value={role}
          onChange={(event) => setRole(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

function AgentThreadPicker({
  environmentId,
  agents,
  value,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<PoolAgent>;
  readonly value: { readonly id: ThreadId; readonly title: string } | null;
  readonly onSelect: (thread: { id: ThreadId; title: string }) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shells = useDestinationThreadShells(open);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch(open ? [environmentId] : [], query, { titlesOnly: true });
  const rows = poolsThreadCandidates(shells, {
    environmentId,
    agents,
    query,
    untitledTitle: gt`Untitled thread`,
  });
  const items = rows.map((row) => row.id);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const label = value?.title ?? gt`Choose a thread`;
  return (
    <Combobox
      items={items}
      filteredItems={items}
      filter={null}
      autoHighlight
      open={open}
      onOpenChange={handleOpenChange}
      value={value?.id ?? null}
      onValueChange={(next) => {
        const row = rows.find((candidate) => candidate.id === next);
        if (row) onSelect(row);
        handleOpenChange(false);
      }}
    >
      <ComboboxTrigger
        aria-label={gt`Thread to name`}
        render={<Button variant="outline" />}
        className="w-full justify-between"
      >
        <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-left" dir={textDirection(label)}>
          {label}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </ComboboxTrigger>
      <ComboboxPopup align="start" side="bottom" className="w-96">
        <ComboboxSearchInput
          aria-label={gt`Search threads`}
          placeholder={gt`Search all threads...`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>
          <T>No threads found.</T>
        </ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-72">
          {rows.map((row, index) => (
            <ComboboxItem key={row.id} index={index} value={row.id}>
              <span className="block truncate" dir={textDirection(row.title)}>
                {row.title}
              </span>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
