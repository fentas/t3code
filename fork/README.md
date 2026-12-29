# T3 Pools — an unofficial fork

An unofficial fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code.
It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. The T3 Code name and
branding belong to T3 Tools, Inc. (see [TRADEMARK.md](../TRADEMARK.md)). This fork publishes
no builds; it is built and run on its owner's own machine.

## What the fork adds

Agent pools: agents with stable names, pools of agents across projects with a stated aim,
join requests and invitations that a pool's approver accepts, messages between pool members
that name the sending agent (never the human), and a knowledge base per pool. Work in progress
on the `pools` branch.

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

Any failure leaves the installed app alone and shows a desktop notification with the log path.
Logs: `/mnt/scratch/github/fentas/t3code-builds/logs/`. Run it by hand with
`systemctl --user start t3-pools-nightly.service`; `T3_POOLS_FORCE=1 fork/nightly.sh` rebuilds
even when nothing changed.

Install or update the launcher, desktop entry and timer with `fork/install.sh`.
