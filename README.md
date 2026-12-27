# Bento extension for hooked

hooked as the **interactive runner** of [Bento](https://github.com/bento-pm/bento) agents. Bento
keeps the issue, the agent and the history of its runs; hooked runs the session and a person drives
it. Off by default once installed (Settings → Extensions → Bento). It needs a Bento with registered
runners (bento-pm/bento#299).

## Install

In hooked: Settings → Extensions → Install from git, `https://github.com/batleforc/hooked-ext-bento`
(add `#branch` for another branch than `main`), then switch Bento on. While you develop, link the
folder instead (the folder name must be the id, `bento`):

```bash
ln -s "$PWD" ~/.claude/hooked/extensions/bento
curl -X POST localhost:4123/api/extensions/reload -H 'Content-Type: application/json' -d '{"id":"bento"}'
```

## Test

```bash
npm test                                   # node --test, no dependency
HOOKED_CHECKOUT=../hooked npm run check    # loads it into a real hooked (npm ci there first)
```

CI (`.github/workflows/ci.yml`) runs both, the check against hooked's `main`, and again every Monday.

## What it does

- **Settings** (Settings → Extensions → Bento): `bento.url`, the Bento server, and
  `bento.autoStart`, off by default (see *Several machines*).
- **This machine's key.** An admin registers the machine in Bento (Settings → Runners): its name, its
  labels and the agents it runs. *Connect this machine* on the page takes the key shown there.
  `GET /api/v1/runner` tells what the machine is registered as: it has no say in it. The key and the
  project of each agent live in `runner.json` in the extension's data dir (mode 0600), never in
  hooked's settings: a hub reads every machine's `GET /api/settings`.
- **Page** (`desktop.view`, `lib/view.js`): each agent's sessions, with their issues: only the
  pending ones this machine may run, and those it runs (`GET /api/v1/workspaces/{ws}/agent-sessions`).
  *Start* on a pending one asks for the project, then claims it (`claim` with `session`) and starts a
  hooked session here: the issue as its prompt, in a worktree of the project on the branch
  `bento/<identifier>` (with the session's id appended when that branch exists). No project: hooked's
  default folder, no worktree. A running one has *Open*, its `external_url`.
- **Reports**, with the machine's key (`lib/protocol.js`, plain fetch after the reference runner of
  Bento's TypeScript SDK, `sdk/typescript/src/runner.ts`, which is not published):
  - `PATCH` `running` and `external_url` (`<origin>/session/<id>`, the origin the person used for
    *Start*; none for a session started by `bento.autoStart`) at launch;
  - `turn:end` → one `turn` step (the agent's last words, the tool calls count) and the usage since
    the last report: tokens and cost from hooked's summary of the session (the cost is
    `server/pricing.js`'s), then `waiting` (with what for: a question, a plan, a permission, or a
    reply) or `running`. hooked's own `/compact` is no turn;
  - every 20 s (three calls a lease): `heartbeat`, or a `PATCH` when the session moved between
    working and waiting, or to another card; every 3 s while it waits, a `heartbeat`, so an answer
    from Bento arrives quickly;
  - the session gone → `finish`: `failed` when it ended on an error, else `succeeded`, with its last
    words, its branch and the last pull request it linked (`prLinks`, what the GitHub extension
    watches). `session:end` only notes how it ended: a hooked restart ends every session, then
    resumes them, so the next tick finishes the run only if its session is still gone.
- **The claim**: the claim gives a token (`claim`), kept with the run (`runs.json`)
  and sent as `?claim=` on every `heartbeat`, `steps`, `PATCH` and `finish`.
- **Answers from Bento.** `waiting` sends the card's options as `choices`, which a person picks
  from on the issue page: `Allow once` / `Allow always` / `Deny` for a permission, the options of a
  question (one question, single choice), `Approve` / `Keep planning` for a plan, `Open` / `Draft` /
  `Deny` for a pull request. A reply in hooked, or a question with several parts, sends none: any
  text. A call's answer carrying `answer` hands it to that card through hooked's own `/api/reply`
  or `/api/plan` (the path a click in hooked takes, with the internal token), then `PATCH`
  `running` takes it up. A card answered in hooked first (it is no longer open, or another took its
  place) drops the answer, and the `PATCH` of where the session is takes it up all the same.
- **Cancel** in Bento: the next answer says `canceled`, and the session is killed. Any other end
  in Bento (409: the lease ran out, or another claim took the session since) only stops the
  reporting, nothing more is sent for it: the session stays the person's.
- **Agent tools** (`tools.cjs`): `bento_issue` reads the session's issue, `bento_comment` writes on
  it as the agent, through its session (`…/agent-sessions/{id}/issue` and `/comments`). They post their launch key to `/api/bento/issue` and `/api/bento/comment`; the
  key of the run stays in hooked.
- **Presence**: the look for new sessions, every 10 s, also shows the machine online in Bento.
- The loops start from `afterResume`. Every process holds the runs of the sessions it drives (a
  `npm run live` too); only the service finishes the runs whose session is gone, and looks
  for the sessions launched for the machine: a `npm run live` next to it shares `runs.json`, and must not end the service's runs.

## Several machines

Each machine works for itself, with or without a hub: install the extension on it, set the Bento URL
and connect it with its own key. It needs a route to the Bento server.

- **An admin decides in Bento** the machine's name, its labels and its agents. Bento shows it no
  other session. Removing it there stops its key at once.
- **Pick the machine in Bento** when launching the agent: by name, by label, or any runner. With
  `bento.autoStart` on, the machine starts the sessions launched on its name or labels within 10 s,
  in the agent's project. Off, they wait for a *Start* on its page. Several machines with the label:
  the first to claim it runs it.
- A session launched on any runner always waits for a *Start*, on the machine where it should run.
- `bento.autoStart` lets anyone who may launch these agents in Bento run them here, so it is each
  machine's own choice. The hub's `allow.launch` plays no part: the hub is not involved.

## Data

`runner.json` (`{ key, projects: { <agent>: <folder> } }`) and `runs.json`
(`{ <hooked session>: { url, key, workspace, session, claim, issue, branch, externalUrl, state, reported } }`),
both 0600 in `~/.claude/hooked/extension-data/bento/`.

## From a version with the agents' keys

1. Update Bento first: an older one has no runner keys, and this version does nothing with it.
2. In Bento, register every machine of an agent at once: from the first one on, the agent's own key takes no more sessions.
3. Update the extension on each machine, *Connect this machine* with its key, and set the projects again.
4. Delete the old `agents.json`, next to `runner.json`: it is not read any more, and still holds the agents' keys.
