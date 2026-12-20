# Remote access

Drive T3 Code from your phone, browser (`app.t3.codes`), or another desktop app while your agents run on a host computer or server. The host must stay awake and running while you work.

## T3 Connect (recommended)

T3 Connect links your host to your other devices without router port-forwarding.

- **Desktop host**: Open **Settings → Sharing & access**, sign in, and turn on **T3 Connect** (note: closing the desktop app's last window stops its local server—use the [background service](./background-service.md) for unattended access).
- **CLI / headless host**: Run `t3 up` (or `t3 connect` / `t3 up --connect --lan --yes` for non-interactive scripts) and complete the printed sign-in link on any device. Check status with `t3 status [--json]`.
- **Other devices**: Sign in to the same T3 Connect account. Every environment on the account is added and connects by itself. To leave one out on a device, switch it off or remove it in **Settings → Environments**. A removed environment stays removed on that device until you add it again or sign out.

### Add a machine without signing in on it

On the machine you want to add, run this command with a verified email address on your T3 account. Check the address carefully. Whoever owns it can approve the request and control this machine.

```sh
t3 connect --for you@example.com
```

Save the code the command prints. You can close the terminal. Within 7 days, open your account menu → **T3 Connect** on a signed-in device. Check that the code matches before you approve the machine. The background service connects it automatically.

Run `t3 connect request status` to check progress or `t3 connect request cancel` to withdraw the request. If setup fails after the machine uses your approval, run the command again and approve the new code.

### Name your environments

Environments use their machine's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Environments**, run `t3 environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away.

### Approve new devices

By default, any device signed into your T3 Connect account can connect. Turn on **Require approval for new devices** in **Settings → Sharing & access** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `t3 auth connect-device approve <code>`. Revoke devices anytime in **Settings → Sharing & access** or `t3 auth connect-device revoke <code>`.

### More machines with T3 Chat

Free T3 Connect accounts can link up to **3 host machines** (phones and browsers don't count). Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat** to raise the limit to **10** (Pro) or **100** (Premier).

## Trevize Cloud

Trevize runs Trevize Code environments in cloud sandboxes with your repositories
checked out, so agents keep working when your own machines are off. Open
**Settings → Connections → Trevize Cloud** and choose **Sign in with Trevize**.
Trevize opens in your browser; check that it shows the same code as T3 Code and
approve it. If your team uses its own Trevize deployment, change the Trevize URL
before signing in. **Use an API key** signs in with a Trevize API key (`tvz_…`)
instead, for a Trevize that does not offer browser sign-in yet.

Pick a workspace to see its environments. **New environment** starts a sandbox
with the repositories you choose, each added as a project. With **Automatically
connect Trevize environments** on (the default), every running environment in
any of your workspaces is paired with this device within about 30 seconds, so
work started from Trevize, such as a task from Linear, shows up in the sidebar
without any clicks. Environments that are archived, or that you lose access to,
are removed from this device; environments you paired by hand are never
touched. **Sync now** checks immediately.

**Connect** pairs an environment by hand; it then appears under
**Environments** like any other paired machine and reconnects on startup. If a
saved environment stops accepting this device, choose **Reconnect** to pair it
again without adding a duplicate.

Trevize stops idle environments. A saved environment that is stopped shows as
**Sleeping** and is not woken in the background. Opening one of its threads, or
choosing **Wake**, starts it again, which can take a minute.

To run a single agent in the cloud instead of on this machine, start a new thread in a project with a GitHub remote, choose **Cloud** in the composer's workspace picker (next to **Current checkout** and **New worktree**), and send your first message. **New cloud agent** in the command palette opens such a draft for the current project. Trevize starts a fresh sandbox that clones the repository, connects it to this device, and opens the thread there once the agent is running; a cold start can take a few minutes, and you can keep working meanwhile. The first message must be text only. **Cloud** appears only while you are signed in to a workspace with cloud environments enabled. With several workspaces, a cloud agent or space runs in the one that has its repositories connected, trying the **Default workspace** from Trevize Cloud settings first. When no workspace has the repository, **Cloud** offers to connect it on Trevize instead. A cloud agent's thread has **Archive** where other threads have **Settle**: it stops and removes the sandbox on Trevize, so push anything you want to keep first, and it works while the sandbox is asleep. New threads you start from a cloud agent open on this machine instead of its sandbox.

A cloud agent's thread is listed under its project: the same sidebar entry as your local checkout of that repository, not a project of its own.

To add a cloud project, run **Add project** from the command palette and choose **Trevize Cloud**. It lists the repositories your workspaces have connected to Trevize; choosing one creates its cloud project, or opens the project when the repository already has one. **Several repositories in one project** lets you tick two or more repositories of a workspace and makes one project of them, in which an agent gets a checkout of each. **Connect another repository** opens the workspace's GitHub settings on Trevize. On mobile, add cloud projects from the desktop or web app.

A project you already have on a machine becomes a cloud project with **Add to Trevize Cloud**, in the project's right-click menu in the sidebar and in the command palette. It adds the project's GitHub repository as a cloud project in the workspace that has it connected, and the two share one sidebar entry from then on. When no workspace has the repository, it opens the Trevize page that connects it. The entry is absent when the project has no GitHub remote or its repository is a cloud project already.

If your workspace has spaces enabled, **Spaces** appear at the top of the sidebar. A space is an orchestrator chat that plans work and hands it to agents, each in its own cloud environment, with a shared `/shared` folder they all read and write. Create one with **+** next to Spaces (or **New space** in the command palette): pick the GitHub projects to clone, instructions saved as `/shared/SPACE.md`, how many sandboxes may run at once, and the orchestrator's model. The orchestrator starts with the space's first sandbox, which can take a few minutes. In a space, the first tab is the orchestrator chat; **+** opens one of its agents in another tab, and the **Space** panel on the right shows the orchestrator's task list and the files in `/shared`. Agents report back to the orchestrator chat as compact updates (finished, failed, waiting, or a pull request); click an agent's name in one to open its tab. An amber dot next to a space means an agent is waiting on you. A new space is **Members only** unless you choose **Everyone in the workspace**. Its owners add workspace teammates under **Members** in the **Space** panel (or **Members…** in the **⋯** menu) as owners, members, or viewers: members work in the space like you, viewers can read along but not send messages. Agents in a shared space use the workspace's Claude connection, not anyone's personal subscription, so Codex and OpenCode aren't available there. Owners archive a space from the **⋯** menu in its tab bar. A space's orchestrator and agent threads stay in the space: they are not listed with your regular threads.

Everyone in the workspace can connect to the same environment and sees the same
threads. A stopped environment keeps its files; **Stop** stops one immediately. Signing out of Trevize Cloud ends a browser sign-in's
Trevize session and forgets the credential on this device, but keeps
environments you already connected.

## Pair over a LAN or private network

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop) and create a one-time pairing link.
- **CLI host**: Run `t3 up --lan` (background service) or `t3 serve --lan` (foreground), then run `t3 pair` to generate a QR code / pairing URL (`t3code://pair` opens directly in the desktop app).
- **Hosted web app (`app.t3.codes`)**: Requires an HTTPS endpoint (T3 Connect or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser or pair from the desktop/mobile app. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, T3 Connect). T3 Code automatically learns LAN and Tailscale routes when network access is enabled, connects over the fastest working route, and switches back to higher-priority routes when you return home. On Android, connections follow the saved order. For example, placing LAN and Tailscale above T3 Connect gives both direct routes time to respond before the app tries the relay. Reorder or add routes in **Settings → Environments** (**Add route**).

Routes T3 Code finds for a machine you added through T3 Connect still sign in through T3 Connect, so they stop working if T3 Connect is unreachable. To make one independent, choose **Pair directly** on that route while you are connected through T3 Connect. The button appears only when the machine runs a T3 Code version that supports it; update the machine if you don't see it. The host then lists this device under **Sharing & access** like any paired device, and you can revoke it there. Signing out of T3 Connect, or switching accounts, removes these routes from the device.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled.
- **CLI**: Run `t3 serve --tailscale-serve` or `t3 pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Machines that are often offline

T3 Code learns which machines stay online. A machine that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another machine is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other machine can take the thread, also while it is online. There is no setting.

## Desktop-managed SSH

In the desktop app, open **Settings → Environments → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). T3 Code downloads its runtime to `~/.t3/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `t3 auth session revoke <id>`.
- If you open the T3 Code app on the host itself while a server started over SSH uses the host's default T3 home, the app stops that server and uses the home, and the SSH environment reconnects to the app's server. This interrupts work running on that server. A server from a newer T3 Code version is left running, and the app explains how to stop it.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: T3 Code lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo t3 browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the T3 server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Desktop on a remote environment

When an environment runs a desktop stream, you can watch and control it next to
your thread on web, desktop, and mobile. The stream goes through the
environment server, so it works over the local network, Tailscale, T3 Connect,
and hosted gateways. Decoding live video requires HTTPS or `localhost`.

Open **Desktop** from the right-panel launcher, the command palette (**Open
desktop**), the `desktop.toggle` shortcut (`mod+alt+shift+d`), or the desktop
button in a thread on mobile. Opening it starts the desktop on demand if it is
not running yet.

The viewer starts in view-only mode so stray clicks and keystrokes do not reach
the desktop. Choose **Take control** to send pointer and keyboard input, and
**Stop controlling** to return to view-only mode. Closing the panel disconnects
your viewer while leaving the desktop running on the environment.

To enable the Desktop panel on a server, set `T3CODE_REMOTE_DESKTOP_COMMAND` in
the server's environment to a command that starts or checks the desktop and
prints one JSON line `{"port":6901,"password":"…"}` to stdout, then restart the
server. Only sessions with terminal operate permission can open the desktop.

## Link another environment

Link two T3 Code machines so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Environments → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `t3 environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking. Update both machines first: older versions refuse links unless **Settings → Labs → Linked environments** is on (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

Signed in to Trevize Cloud, the list (and the agent's move card) also offers **Trevize Cloud** for a project with a GitHub repository connected to Trevize, on desktop, web and mobile. Choosing it starts a new cloud sandbox for that repository, links this machine to it and moves the thread there; starting the sandbox can take a few minutes. The sandbox then appears with your other cloud sessions.

A machine that cannot reach yours, such as a cloud sandbox, can still hand its threads back: the list also offers each machine this app is connected to that has a full-access link to the thread's machine. That machine fetches the thread over its own link, so the thread's machine needs no link back. If it stops answering for an hour before the thread arrives, the thread stays where it was.

A **No project** thread continues in its own new folder under **No project** on the other machine. Update T3 Code on both machines first. The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move stops if the folder contains links, special files, nested Git repositories, or names with colons or backslashes. If the other machine treats two names as the same file, the move also stops. In both cases the original thread stays active.

A Git checkout continues in a new worktree of the project with the same repository. After either kind of move, the copy here becomes read-only with a way to open it there.

If the thread's branch is already checked out on the other machine, that checkout is left alone and the new worktree starts without a branch, on the thread's commit. Scheduled tasks that send to the thread stay on this machine and turn off the next time they run, so create them again on the other machine. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. Outside **No project**, the thread's folder must be a Git repository with at least one commit.

Update T3 Code on both machines before moving a thread with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other machine needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their threads stay on the original machine. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate checkout has only pushed commits that the thread’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `t3code/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the thread on later moves. The report lists work left behind, for example when a checkout contains unpushed LFS files or the bundle would exceed 50 MB.

If the other machine has one of these subagent branches checked out at a different commit, the move is refused. Switch that worktree to another branch before you try again.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** or via `t3 auth --help`.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `t3 pair`, `t3 auth pairing create`, or `t3 auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Re-pair with a fresh link to change an existing client's scopes.
- **Deregister from T3 Connect**: Open your account menu → **T3 Connect → Deregister** (or `t3 connect unlink` / `t3 connect logout` on CLI hosts). Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Environments → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same T3 home, **Open in** still works locally).

## Troubleshooting

See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
