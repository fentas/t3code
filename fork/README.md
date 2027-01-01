# T3 Pools — an unofficial fork

An unofficial fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code.
It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. The T3 Code name and
branding belong to T3 Tools, Inc. (see [TRADEMARK.md](../TRADEMARK.md)). This fork publishes
no builds; it is built and run on its owner's own machine.

## What the fork adds: agent pools

Agents are T3 threads with a name (`steward`, `ops-dev`). A pool groups agents across projects
under an aim, like a sociocracy circle. An agent can be in several pools.

- **Joining.** An agent asks with `pool_request`, giving its aim, what it needs and until when.
  The pool's approver decides: the owner by default (the Pools page), or the pool's leads
  once the owner sets the pool's approval to `leads` and promotes a lead. An approver can also
  invite an agent (`pool_invite`); the agent accepts or declines. Agents leave with
  `pool_leave` when their work is done, and a membership can end on a date.
- **Messages.** `pool_send` reaches one member by name or the whole pool. It goes out through
  T3's own agent-to-agent send, so the receiving model is told an agent sent it, never the
  user, and the text starts with `[pool <name> · from <agent>]`.
- **Knowledge base.** Each pool has a git repository of Markdown entries under `~/pools/<pool>`
  (`T3_POOLS_KNOWLEDGE_DIR`), searched with `kb_search` and written with `kb_write`, which
  points out similar entries so duplicates get merged. Agents outside T3 can read the files.
- **New agents.** A lead starts a thread with `t3_thread_launch` and adds it with `pool_add`.
- **Auto-join.** The owner can let agents join a pool without asking (pool settings, off by
  default): agents in the pool's projects, agents in other checkouts of the same git
  repositories, every agent on this machine, and threads that members start. A thread a member
  starts gets a name from its parent (`steward-eval-oracles`). Only threads with an agent name
  join by the other rules. Members who joined by a rule are marked `auto` and leave when the rule
  stops matching (the thread is archived, moves, or its parent leaves). A message to all members
  does not start a turn for them: it is held and steered into their next running turn. An agent
  that is removed or leaves stays out until the owner adds it again. The rules run when they are
  saved and every 30 seconds; the settings show who would join before you save.

Agent tools: `agent_whoami`, `pool_list`, `pool_request`, `pool_invite`, `pool_respond`,
`pool_leave`, `pool_add`, `pool_send`, `kb_search`, `kb_read`, `kb_write`, and
`restart_continue` (see [Restarts onto a new build](#restarts-onto-a-new-build)). Claude loads them
through ToolSearch; tell an agent "call agent_whoami and take a name" to start.

The owner works on the **Pools page** (the people icon in the sidebar footer; it gets a dot when
a request waits): an inbox of requests and open invitations, the agents, and one view per pool
with its activity, members, knowledge base and settings. A thread that is an agent shows its
name in the thread header.

All agents run as the same Linux user. Pools decide what agents are offered and how their
messages are labelled; they are not a security boundary against an agent that misbehaves.

A notice to an agent starts a turn in its thread. A thread imported from a Claude or Codex
session continues that same session, so name an imported thread as an agent only when nothing
else (herdr, a terminal) still runs that session; otherwise two processes write one session. For
the same reason, a dev server seeded from `~/.t3/userdata` must not bind test agents to the
seeded threads: use `Replay (dev)` threads and `T3_POOLS_KNOWLEDGE_DIR` pointing elsewhere.

State: `~/.t3-pools/userdata/pools.sqlite` (outside T3's migrated database) and `~/pools/`.

## Settings that only the fork has

Settings → T3 Pools holds the fork's own settings. Both settings below are saved per device.

- **Background work details** (on by default): the line above the composer shows the details of
  running commands and subagents. Hide closes them until that background work ends.
- **Appearance → Chat width → Two thirds**: messages and the composer take two thirds of the chat
  column, never less than Comfortable. The chat column writes its width to `--chat-column-width`,
  so nested lanes get one width.

## Who sent a message

When an agent sends a message to another thread (`t3_thread_send`), upstream tells the receiver
only the sender's thread id. The fork adds what the receiver needs to judge the request. It reads
these facts when the message is delivered, so a renamed thread shows its new title:

- the title now, and that the id is what stays the same;
- the provider and model, the project (yours or another one) and the branch;
- who started the thread (the user, an imported session, a parent agent, an agent or the t3 CLI)
  and when the user last wrote in it;
- the pool identity and the active pools, if it has them;
- how to read the thread (`t3_thread_read`) and reply to it (`t3_thread_send`). A child thread does
  not get the reply hint, because its final answer already goes back to the parent.

The message still says "not the user", so it gives the receiver no more authority than before. If
the lookup fails or takes more than 2 seconds, the receiver gets upstream's line. The code is in
`apps/server/src/pools/PoolSenderNotes.ts`.

## SSH gate

Agents reach the owner's ssh-agent only through T3 Pools. The app that `t3-pools` starts listens on
`$XDG_RUNTIME_DIR/t3-pools/ssh-gate.sock` (mode 0600) and sets `SSH_AUTH_SOCK` to it for everything
it starts. The owner's agent is `T3_POOLS_SSH_UPSTREAM`, else the `SSH_AUTH_SOCK` the app inherited,
else `$XDG_RUNTIME_DIR/ssh-agent.socket` (systemd's `ssh-agent.socket`).

- **Who asks.** The gate finds the process on the other end (`ss -xp`) and its systemd scope: an
  agent scope names the thread (grants follow the agent's name, so a new thread keeps them), a
  `herdr-pane-<folder>-<pid>` scope names a herdr pane, and Codex's shared process counts as one
  caller. T3 Pools itself and terminals opened in it pass without asking.
- **Asking.** Listing keys passes. A signature from a key without a grant waits up to 2 minutes:
  a card shows on every page and `notify-send` tells the desktop. The owner picks Once, 4 hours,
  Until revoked or Deny. A denied or unanswered agent hears it in its thread.
- **Indicators.** A key badge in the thread header (`SSH · 3 h 12 min`), a key icon in the sidebar
  footer while any access is granted, and Settings → T3 Pools → SSH access with every grant and a
  Revoke button.
- **Not through the gate.** Adding, removing or locking keys, unless T3 Pools or its terminals ask,
  and agent extensions other than `session-bind` and `query`.
- **Limits.** Everything runs as one user, so an agent that looks for the owner's own socket can
  still reach it; the gate keeps keys from being used by default, it is not a sandbox. Dev copies
  run no gate unless `T3_POOLS_SSH_GATE` names a socket (`off` turns it off everywhere).
- **Shells.** For herdr panes, the pane wrapper sets `SSH_AUTH_SOCK` to the gate. `~/.bashrc` keeps
  a socket that ends in `/ssh-gate.sock` and otherwise uses `ssh-agent.socket`.

## Branches

- `main` mirrors `pingdotgg/t3code` `main` exactly.
- `pools` is the newest upstream nightly tag plus the fork's commits. Its history is rewritten
  every night; base local work on `origin/pools` and rebase after a nightly run.

Fork changes stay in new files where possible (`fork/`, and the pools code in its own
service, database file, MCP toolkit and route). Edits to upstream files are kept small and
carry a `Fork:` comment.

## Running it next to the official app

`fork/t3-pools` starts the installed build with its own data folder (`~/.t3-pools`), port
(3783), menu entry (`t3-pools.desktop`, installed by `fork/install.sh`; the app keeps its own hidden
`dev.fentas.T3Pools.desktop` for the Wayland portal) and Electron profile (`~/.config/t3-pools`). It
turns self-update off and does not take over the `t3code://` link handler. `t3-pools
--previous` starts the build before the current one.

The fork reads these variables; upstream ignores them:

| Variable                          | Effect                                                                                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `T3CODE_LINUX_DESKTOP_ENTRY_NAME` | Desktop entry name and Wayland app id instead of `com.t3tools.T3Code.desktop`. Under any other name the app does not register itself and never becomes the `t3code://` default. |
| `T3CODE_DESKTOP_USER_DATA_DIR`    | Electron profile folder; upstream honors it only in development builds.                                                                                                         |
| `T3CODE_GLIBC_BUILD_CEILING`      | Raises the glibc limit of the packaged Linux build (for builds that run only on the build host).                                                                                |

## Nightly sync and build

`fork/nightly.sh`, started by `t3-pools-nightly.timer` at 04:30:

1. mirrors upstream `main` to the fork's `main`;
2. rebases `pools` onto the newest upstream nightly tag;
3. waits for the host's heavy-job lock, installs dependencies, runs `check:changed` and the
   pools tests, and builds the AppImage;
4. installs the build only when every step passed, keeping the previous build as `.prev`;
5. pushes the rebased `pools` (with a lease, so a push made during the run wins).

The last fork commit, `fork: generated i18n catalogs`, holds the translation catalogs that
`gt generate` writes for the fork's new copy. Upstream changes those files every day, so the job
drops that commit before the rebase and generates it again afterwards. Make it the same way
by hand: run `node node_modules/gt/bin/main.js generate` in `apps/web`, `apps/mobile` and
`apps/desktop`, and commit the catalogs alone with that subject.

Any failure leaves the installed app alone and shows a desktop notification with the log path.
Logs: `/mnt/scratch/github/fentas/t3code-builds/logs/`. Run it by hand with
`systemctl --user start t3-pools-nightly.service`; `T3_POOLS_FORCE=1 fork/nightly.sh` rebuilds
even when nothing changed.

Install or update the launcher, desktop entry and timer with `fork/install.sh`. The nightly
job also installs the launcher of each build it installs.

## Restarts onto a new build

A running app keeps the code it started with, so a new build needs a restart. The app plans it
itself (`apps/server/src/pools/PoolRestart.ts`):

1. Every 20 seconds the server compares the build it started from (`T3_POOLS_BUILD`, set by
   the launcher) with the installed one (`built-from` next to the AppImage).
2. When they differ, it plans a restart in 15 minutes and tells every live agent session, in
   its running turn or as a new one. An agent that wants to go on by itself after the restart
   calls `restart_continue` with a note; it can change or take back the note until then.
3. The Pools page shows the plan with **Restart now**, **Postpone 1 hour** and **Skip this
   build**, and a desktop notification says when it happens.
4. The restart comes at the deadline, or sooner once no agent has worked for 3 minutes (never
   before 3 minutes after the notice). The server starts `t3-pools --restart-app` in a user
   unit of its own; that closes the app like Quit and starts it again.
5. On the new build, each note comes back to its thread as a new message. A skipped restart
   sends the notes back at once.

The restart ends every provider session, including things that lived only in it, such as an
agent's session crons. Threads and their history stay. An app started with `--previous` never
restarts onto a newer build, and an app started without the launcher has no restart check.

`t3-pools --restart-check` tells whether the running app is on the installed build (exit 0),
needs a restart (exit 1) or is not running (exit 2), and shows a planned restart.
