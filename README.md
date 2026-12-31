# <img src="assets/icon.svg" alt="" width="36" height="36" valign="middle"> dsh-im-cron

**English** | [简体中文](README.zh-CN.md)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

**A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that adds scheduled tasks to IM chats**, for [`@xmanrui/dsh-im`](https://www.npmjs.com/package/@xmanrui/dsh-im). Create a task in the chat, let it run on time, get the result back in the same chat.

> Companion plugin for dsh-im, not a standalone IM channel.

## Screenshots

| A scheduled `agent` task in QQ | `imcron_list` in the chat |
|---|---|
| <img src="https://raw.githubusercontent.com/mashago/dsh-im-cron/master/docs/screenshots/qq-scheduled-agent-task.jpg" width="340" alt="QQ chat: the user asks for a top snapshot in one minute; the bot confirms the schedule and later replies with the report"> | <img src="https://raw.githubusercontent.com/mashago/dsh-im-cron/master/docs/screenshots/qq-task-list.jpg" width="340" alt="QQ chat: the user asks to list scheduled tasks; the bot answers with a table of tasks grouped by notify / command / agent"> |

---

## What it does (and does not)

This plugin **does not connect to an IM platform, send messages, or manage sessions**. It decides *when* to run, *what* to run, and *where the result goes*; dsh-im owns the channel.

| Concern | Owned by |
|---|---|
| IM connection, session binding, proactive send, target management | **dsh-im** |
| Scheduling, execution, result collection, bookkeeping | **this plugin** |

Delivery goes through dsh-im's `dshIm` service (`contractVersion: 1`). This plugin imports no dsh-im code; it only calls `send` / `describeConversation` / `resolveTarget`.

DSH's built-in `schedule_*` runs inside a session and only pushes the answer when `deliverModelAnswers` is on (off by default), so "remind me at 9" is silent by default. This plugin decouples the three concerns:

| Question | Answer |
|---|---|
| When does it run? | this plugin's scheduler (see [Scheduling precision](#scheduling-precision)) |
| Where does it run? | a dedicated task session for `agent`, not bound to the chat |
| Who receives it? | dsh-im's `botId + targetId`, decoupled from the session — a user `/new` does not affect delivery |

**Without dsh-im**: declared `jobs` (with an explicit target) still run and are logged to `runs.jsonl`, but there is no delivery channel — delivery is retried with backoff and the run records `deliver.status: pending`. Creating a task from a chat needs dsh-im, because the target is resolved from the conversation.

```text
You (QQ): remind me to write the daily report every morning at 9
Bot: created imc-3f7a19c2d84b6e01, next run 11-23 09:00

—— next day 09:00 ——
Bot: Daily report ✍️
```

---

## Three payloads

| Payload | On the deadline | Model cost |
|---|---|---|
| `notify` | send a fixed piece of text | **0** |
| `command` | spawn a script, push stdout back | **0** |
| `agent` | run **one** agent turn in a dedicated task session, push the answer back | 1 turn |

`notify` / `command` never touch a model. `agent` uses a model for execution only; delivery is model-free.

---

## Requirements

| Item | Required | Version |
|---|---|---|
| Node.js | ✅ | `>= 24.9.0` (plugin minimum; DSH 0.4 itself requires `^24.22.3 \|\| >=26.13.1`) |
| DeepSeek Harness | ✅ | `>= 0.2.2-rc.0 < 0.4.0-0`, plus explicit clauses for the 0.3 and 0.4.0 prereleases (enforced by `engines.dsh`); loading, plugin pages and catalogs were checked on `0.3.0-rc.4` and `0.4.0-rc.2`, and QQ agent-task delivery on `0.4.0-rc.2` |
| pnpm | ✅ | any recent release; `dsh plugin` forwards its arguments to pnpm |
| [`@xmanrui/dsh-im`](https://www.npmjs.com/package/@xmanrui/dsh-im) | **✅ for delivery** | `5.13.1` (the `dshIm` contract, `contractVersion: 1`, was verified against 5.10.0 and 5.13.1) |
| Platform | — | macOS and Linux tested (Ubuntu 22.04 / Node 24); Windows is statically checked only — the `command` payload accepts `.exe`/`.com` only (no shell, so no `.sh`/`.cmd`/`.bat`) |

---

## Channels

Routing is table-driven; the route shape follows dsh-im's `normalizeRoute`.

| Channel | Direct | Group | Route keys | Status |
|---|---|---|---|---|
| `qq` | ✅ | ✅ | `userOpenId` / `groupOpenId` | tested on a real bot |
| `feishu` | ✅ | ✅ | `openId` / `chatId` | direct + plain group tested on a real bot; topic (thread) chats rejected |
| `weixin` | ✅ | — | `toUserId` | structural; dsh-im has no group route |
| `dingtalk` | ✅ | ✅ | `userId` / `openConversationId` | structural |
| `wecom` | ✅ | ✅ | `chatId` (both) | structural |

`allowChannels` defaults to all five. A channel still needs a live bot in dsh-im; the list only controls where tasks may be created. Direct-chat address is `senderId` (wecom also sets `chatId` to the same id); group address is `chatId`. Feishu topic/thread chats (`thread-unsupported`), weixin groups, and any other dsh-im channel (`slack`, `telegram`, …) are rejected explicitly. A plain Feishu group needs `allowGroup`.

Verification: QQ and Feishu were run against real bots (for Feishu that covers a direct chat and a plain group with a `notify` task); dingtalk and wecom are checked against dsh-im's source and covered by unit tests. Declarative `jobs` default `target.channel` to `qq`; set it explicitly for another channel.

---

## Install

Both plugins must live in the **same DSH instance and the same profile** — this plugin finds dsh-im via `ctx.get('dshIm')`.

1. **pnpm on PATH** (needed for installing; `dsh plugin` forwards its arguments to it): `npm install -g pnpm`
2. **Install and configure dsh-im first** (at least one bot plus a receive target, confirmed to send and receive): `dsh plugin --profile web add @xmanrui/dsh-im`
3. **Install this plugin**:

   ```bash
   dsh plugin --profile web add dsh-im-cron                 # from npm
   dsh plugin --profile web add github:mashago/dsh-im-cron  # from the repository
   dsh plugin --profile web add /path/to/dsh-im-cron        # local directory / tarball
   ```

4. **Restart `dsh web`** so the rows load. Plugin code is read at startup, and enabling or upgrading needs a restart too. A `github:` install pins the resolved commit; upgrade with `remove` + `add` (a plain `add` keeps the lockfile).

Verify after the restart — the row must be there and the startup log must name dsh-im:

```bash
dsh --profile web --dump-config | grep im-cron
# [im-cron] delivery=dshIm agent=on jobs=N stateDir=~/.dsh/im-cron
```

`delivery=pending` means dsh-im was not detected at startup (it is probed again on every use): `notify` / `command` still run, delivery stays pending.

> **Changing the main row (`im-cron`: `timezone`, `scriptDir`, `activeHours`, `jobs`, caps, …) needs a DSH restart.**
> Live without a restart: the group-chat switch, the agent task-session settings, the per-chat settings, and the pause / resume / delete actions on the jobs page.

---

## Quick start

| You say | Payload created |
|---|---|
| "remind me about the meeting in 1 minute" | `notify` + `at` |
| "remind me to write the daily report every morning at 9" | `notify` + `cron` |
| "run stock-report.sh in 1 minute and tell me when it's done" | `command` + `at` |
| "run the closing script at 15:30 every day, no notification" | `command` + `cron` + `notify:never` |
| "summarize the financial news at 9 every day" | `agent` + `cron` |
| "check the processes every 2 minutes, stop after 3 runs" | `agent` + `every{minute,2}` + `maxRuns:3` |

Script payloads need the script placed in an allowed [script directory](#script-payload) first — the shared one, or this chat's own.

---

## Tools

Ten tools, all registered on the global row `im-cron-tools`. Visibility then depends on the session's preset (see [Troubleshooting](#troubleshooting)).

| Tool | Purpose | Key arguments |
|---|---|---|
| `imcron_remind` | send a fixed text on schedule | `name?`, `text`, `at`/`cron`/`every`, `timezone?`, `maxRuns?` |
| `imcron_run` | spawn a script on schedule | `name?`, `script`, `timeoutSeconds?`, schedule, `notify?`, `maxRuns?` |
| `imcron_ask` | run one turn on schedule | `name?`, `prompt`, schedule, `notify?` (`always`/`never`), `timeoutSeconds?`, `maxRuns?` |
| `imcron_init` | give this chat its own snapshot of the settings above (edited in the Plugins page, never from the chat) | — |
| `imcron_list` | this chat's tasks, next run, last result | — |
| `imcron_update` | change schedule / `name` / text / prompt / `notify` / `maxRuns` | `id` + the fields above |
| `imcron_remove` | delete a task (**not** the delivery target) | `id` |
| `imcron_pause` / `imcron_resume` | pause / resume | `id` |
| `imcron_trigger` | run once now, without changing the schedule or the water mark | `id` |

Behavior notes:

- Creation returns `{ id, nextRunAt, nextRunLocal, next3 }`; `nextRunAt`/`next3` are UTC instants, `nextRunLocal` is the same first run on the schedule's wall clock (what the confirmation shows), and `next3` lets the user confirm the time on the spot.
- `imcron_update` changes schedule / `name` / text / prompt / `notify` / `maxRuns` only; **payload type and target cannot be changed** — delete and recreate. A prompt edit only applies to `agent` tasks.
- Changing the schedule **re-anchors** it (old slots never fire) and clears a `needs-rebind` delivery state or an `invalid` payload state, so the job runs again. A text-only update leaves both alone; fix the target (or the payload) and use `imcron_resume`.
- `imcron_resume` also clears `needs-rebind` and `invalid`. Clearing `invalid` does not repair the payload: the next run fails again and records the reason, which is the only visible signal for a chat-created job whose payload cannot be edited.
- `imcron_list` does not return `sessionId` (only CLI `--verbose` and `runs.jsonl` do), and renders **enabled / paused / finished**, plus a hint when a job needs a rebind or its payload is invalid.
- Target isolation: the model cannot name a bot or a chat; the target comes from the current session. Management tools cannot see another chat's jobs (their ids and "not found" return the same error).
- `imcron_trigger` does not consume the `maxRuns` budget.

### Native `schedule_*` is disabled in IM sessions

Controlled by the global `hideNativeSchedule` switch (on by default; turn it off in Plugins → dsh-im-cron → General settings). Three layers, only the last one is mandatory:

| Layer | Mechanism |
|---|---|
| Prompt | system prompt section `tool:imcron` (IM sessions only, filtered by session id) |
| Visibility | `agent/created` → `tools.restrict({deny:['schedule_create','schedule_edit','schedule_list','schedule_view']})` |
| **Execution** | the `tools/execute` guard returns `isError`; the tool body never runs |

Native answers are not pushed by default, and the model reaches for those tools first. **Web / desktop sessions are untouched.** Unchecking the switch removes both layers (tools visible, calls allowed); live chat sessions keep the old restriction until DSH restarts.

---

## Time expressions

Three kinds, **mutually exclusive**:

```jsonc
// one-shot
{ "at": "2026-11-21T09:00:00+08:00" }
{ "at": { "date": "2026-11-21", "time": "09:00", "timezone": "Asia/Shanghai" } }

// wall-clock rules (5 fields)
{ "cron": "0 9 * * 1-5", "timezone": "Asia/Shanghai" }   // weekdays at 9
{ "cron": "0 9,18 * * *" }                               // every day at 9 and 18
{ "cron": "0 9 1 * *" }                                  // the 1st of every month
{ "cron": "0 9 L * *" }                                  // the last day of every month

// intervals
{ "every": { "unit": "minute", "count": 90 } }                            // every 90 minutes
{ "every": { "unit": "hour", "count": 3 } }                               // every 3 hours from now
{ "every": { "unit": "day", "count": 15, "at": "06:00", "timezone": "Asia/Shanghai" } }
{ "every": { "unit": "week", "count": 2, "at": "10:00", "timezone": "Asia/Shanghai" } }
```

| The user says | Use |
|---|---|
| a specific instant, a bare weekday ("this Saturday"), "tomorrow", "tonight" | `at` (one occurrence) |
| an explicit recurrence: every week / every day / weekdays / the Nth of each month / several times a day | **`cron`** (`every` cannot express these) |
| every N minutes / hours / days / weeks | `every` |

Rules:

- `cron` accepts exactly 5 fields; it rejects a seconds field, macros (`@daily`), "value + step" (`0/15`), and expressions with no future occurrence (e.g. `0 9 30 2 *`). It supports `L` (last day of month).
- `cron` takes **local wall-clock time**; do not convert to UTC first.
- `*/15` means "the 1st, 16th and 31st of each month", **not** "every 15 days". Use `every{day,15}`.
- `every` with `minute` / `hour` is **instant-based**: anchored to the whole minute at creation, so the interval is unchanged across DST.
- `every` with `day` / `week` follows the **local calendar**: wall-clock time is preserved across DST; a gap moves forward, an overlap takes the earlier instant.
- `at` must be strictly in the future; an instant in a DST gap is rejected.

> **First run**: `every{day|week, at}` starts at the **first future `at`** — a "every 15 days at 6am" task created in the afternoon first runs **tomorrow** at 06:00, not 15 days later. `minute` / `hour` count from the whole minute at creation. Check `next3` on creation.

---

## Configuration

```yaml
- insert:
    - id: im-cron
      name: dsh-im-cron
      config:
        timezone: Asia/Shanghai
        scriptDir: ~/.dsh/im-cron/workspace
        activeHours: { start: '08:00', end: '22:00' }
        agent:
          enabled: true
          timeoutSeconds: 900
          permissionPreset: danger-full-access
        # operator-declared tasks (no model involved)
        jobs:
          - id: decl-close
            name: closing prices
            schedule: { cron: '30 15 * * 1-5', timezone: Asia/Shanghai }
            payload: { kind: command, script: stock-report.sh }
            deliver: always
            target: { botId: qq_xxxxxxxxxxxxxxxx, targetId: cron-0123456789ab }
```

| Key | Default | Description |
|---|---|---|
| `channel` | `dshIm` | channel id (only dsh-im today) |
| `stateDir` | `$DSH_HOME/im-cron` | state directory |
| `scriptDir` | `<stateDir>/workspace` | script directory, see [Script payload](#script-payload). **The built-in default is created at startup** (an empty one simply has nothing to schedule yet); a configured path is not created. A leading `~` expands to the home directory |
| `timezone` | host time zone | default zone for parsing / displaying schedules |
| `pollSeconds` | `30` | fallback sweep interval (not trigger precision, see [Scheduling precision](#scheduling-precision)) |
| `activeHours` | empty (all day) | execution window `{start, end, timezone?}` |
| `defaultTimeoutSeconds` | `600` | default script timeout |
| `endedRetentionHours` | `24` | how long a finished task is kept — one-shot, `maxRuns` spent, or a schedule with no future occurrence; `0` = never clean up |
| `maxNotifyChars` | `2000` | reminder text limit (checked at creation) |
| `maxJobs` / `maxJobsPerTarget` | `500` / `50` | task count caps |
| `allowChannels` | all supported channels | channels allowed to create tasks (`qq`, `feishu`, `weixin`, `dingtalk`, `wecom`) |
| `allowGroup` | `false` | allow group-chat tasks; toggled live from the Plugins page. Turning it off also **stops that group's existing tasks at fire time**: the slot is consumed, so re-enabling resumes at the next occurrence instead of replaying what was missed. Script tasks in a group additionally need that chat's own `allowGroupScript` switch (off by default), see [Per-chat settings](#per-chat-settings) |
| `hideNativeSchedule` | `true` | hide and refuse DSH's native `schedule_*` in chat sessions (see [Native schedule_*](#native-schedule_-is-disabled-in-im-sessions)); toggled live from the Plugins page. Unchecking frees new sessions immediately; **live chat sessions recover the tools after a DSH restart** |
| `jobs` | `[]` | declarative tasks, upserted by id at startup (existing water marks are kept). A `command` payload's `script` is resolved inside `scriptDir` exactly like `imcron_run`; an entry whose script is missing, not executable, or outside the directory is skipped with a warning |
| `agent.enabled` | `true` | only the `agent` payload is disabled when `sessionController` is missing |
| `agent.timeoutSeconds` | `900` | **soft deadline** of an agent turn |
| `agent.stuckGraceSeconds` | empty (soft × 2) | **hard deadline** of an agent turn |
| `agent.maxConcurrent` | `2` | cap on concurrently running agent turns |
| `agent.permissionPreset` | empty | permission preset for task sessions, see [Permission preset](#permission-preset) |
| `agent.taskSessionMaxAgeDays` | `30` | rotate a task session older than this |

Every key is declared in the plugin's `Config` schema, so the Loader validates types and fills defaults. **An invalid value fails this plugin row** instead of silently using defaults; semantic errors (for example a malformed `activeHours` window) fail at startup with the field name. An unusable timezone only warns and falls back to the host zone. A mistyped **key name** never fails the row: it is reported as an unknown key and ignored, so `pollSecond` cannot silently look like it works. The CLI keeps the per-field fallback.

`jobs` is the source of truth for declared tasks: removing an entry (or the whole list) deletes that task on the next start; tasks created from a chat are never touched. A malformed declaration entry is skipped with a warning and the other tasks keep running — one typo must not take the whole schedule down. If a declaration is malformed or its schedule is invalid, that start also skips the cleanup instead of guessing which jobs were removed.

`activeHours`: slots outside the window are **skipped**, never deferred; `end` may be `24:00`, `start > end` means overnight (`22:00`–`06:00`), `start === end` turns **every slot off**, and an invalid zone only warns without restricting.

Only `allowGroup` appears in the main Plugins dialog (DSH renders volatile fields only). The `agent.*` values are edited through the separate **General settings** dialog / `im-cron-agent` row; everything else is YAML + restart.

---

## Script payload

`imcron_run` accepts **one existing executable file**, never a shell string.

```bash
mkdir -p ~/.dsh/im-cron/workspace
cat > ~/.dsh/im-cron/workspace/stock-report.sh <<'EOF'
#!/bin/sh
echo "report generated at $(date '+%F %T %Z')"
EOF
chmod +x ~/.dsh/im-cron/workspace/stock-report.sh
```

A script must:

1. live inside an allowed script directory — the shared `scriptDir` or, when the chat has one, its own `<scriptDir>/<targetId>` (relative or absolute; **it must still resolve inside after resolution**). Another chat's own directory under the shared root (a `<targetId>/` carrying `.imcron-target.json`) is excluded during resolution
2. be a regular file
3. be directly executable: on POSIX the execute bit and a shebang; on Windows a native `.exe`/`.com` (batch/shell scripts need an exe wrapper)

Rejected cases:

| Error code | Triggered when |
|---|---|
| `script-dir-missing` | `scriptDir` does not exist |
| `script-not-found` | the file does not exist |
| `script-outside-dir` | `realpath` escapes the directory (including `../` and symlinks) |
| `script-other-target` | the script lives in another chat's own script directory under the shared root |
| `script-not-executable` | no execute permission (POSIX) |
| `script-platform-unsupported` | cannot be spawned directly on this platform (Windows: only `.exe`/`.com`) |
| `command-not-allowed-in-group` | creating a script task in a group chat whose "allow script tasks" switch is off |

Run conventions:

| Item | Value |
|---|---|
| cwd | `scriptDir` |
| Environment | `IMCRON_JOB`, `IMCRON_OCCURRENCE` |
| Timeout | the task's `timeoutSeconds`, else `defaultTimeoutSeconds` |
| Success | exit 0 |
| Delivered | stdout; whether it is sent at all is the [delivery policy](#delivery-policy). On failure: the exit code + the last 15 lines of stderr |

---

## Delivery policy

| `deliver` | Success | Failure |
|---|---|---|
| `always` | send the result; a `command` that printed nothing sends nothing (the run records `deliver.status: skipped`, `reason: no-output`); an empty `agent` answer sends `✅ <task> 完成（无输出）` (runtime strings are Chinese) | send `⚠️ <task> failed` + digest |
| `on-failure` | send nothing | same as above |
| `never` | send nothing | send nothing (only `runs.jsonl`) |

Defaults: `notify` → `always`, `command` → `always`, `agent` → `always`.

`on-failure` is for a failure-only alert: it also drops a successful run's output, even when the script printed a warning and exited 0.

Silence is never silent: a run that sent nothing still lands in `runs.jsonl`, and failure output is always delivered under `always` / `on-failure`.

A retry stops if the task was deleted or paused during the backoff. A failure message carries at most 2 000 characters of stderr (the record keeps 4 000), so one huge line cannot make the IM backend reject the alert.

dsh-im has no `retryable` flag; error codes drive the decision:

| Error code | Handling |
|---|---|
| `bot-not-connected`, `cancelled`, `channel-unavailable` | keep `pending`, retry with backoff (5s, 30s) |
| `delivery-failed` / `send-result-unknown` | **do not retry** (a chunk may have been sent; resending duplicates); retry once as plain text |
| `unknown-bot` / `unknown-target` | mark the task `needs-rebind`, warn once |
| `invalid-target` / `bad-request` / `capability-unavailable`, … | record `failed`, no retry |

---

## Scheduling precision

| Mechanism | Role | Precision |
|---|---|---|
| **Deadline timer** | points at the nearest `nextDue` and fires directly | milliseconds |
| **Fallback sweep** (`pollSeconds`) | re-runs a pass after sleep, clock jumps, or a dead timer | ≤ `pollSeconds` |

The timer is an optimization; the sweep is the guarantee that a slot is noticed. Tasks run independently — a slow `agent` turn does not delay other tasks (per-task single-flight still applies).

A slot missed while DSH was down or the host was asleep is **skipped**, and only a slot reached inside the freshness window (`max(2 × pollSeconds, 60s)`) still fires. Waits longer than 6 hours are recomputed in slices, which also handles DST. Measured deviation: **9–38 ms** (mostly around 10 ms).

---

## The `agent` payload

- One task, one **dedicated task session**: the first run calls `sessionController.create({cwd, agentPreset})` (then pins the configured model on that Agent via `agent.model.select`, validated by `llm.resolveCallConfig`); later runs reuse it via `resolveAgent`, re-pinning only the model/effort when you change it. cwd defaults to `$DSH_HOME/im-cron/agent` — a folder of its own, because the session's cwd *is* the writable root under `workspace-write`, and a task must never be able to rewrite the plugin's state files or its shared scripts. A task frozen on the old default (the state directory itself) migrates on its next run. Set `cwd` on the agent-session row to change it.
- The session is **not bound to a chat** → the channel never mirrors it → the answer appears **once**, when the plugin sends it.
- Turn ownership follows the message id of our `followup`: `turn/start` carries only `{turn}`; a matching `user/message` claims it; `turn/end` for that turn closes it.
- **Two-stage timeout**: the soft deadline only logs and keeps waiting; only the hard deadline cancels the turn and records `failed/stuck`. A turn finishing between the two still delivers its answer.
- Concurrency: `agent.maxConcurrent`; waiting longer than `2 × pollSeconds` records `skipped: busy`; the previous run of the same task still going records `skipped: running`.
- Self-healing: `session/not-found` → recreate; `turn/end` with `blocked` (archived session) → drop it and recreate next run.
- The session title is `⏰ <task name>` (a title the user set by hand is never overwritten).

### Permission preset

`agent.permissionPreset` applies to **task sessions only** (it writes that session's own log); chat and Web sessions are unaffected.

The value is a **name from the deployment's permission table** (`permissionPresets` in the profile), not a free
sandbox/approval pair, and the form lists whatever that table advertises. With the recommended table:

| Value | sandbox | approval | Consequence |
|---|---|---|---|
| empty | deployment default | | with the stock table that is `workspace-write` + `ask`: calls needing approval **hang until the timeout** (see [Troubleshooting](#troubleshooting)) |
| `workspace-write-strict` | writable inside the workspace | `never` | **recommended for unattended tasks**: in-workspace writes pass, wider writes and escalations are rejected immediately |
| `workspace-write` | writable inside the workspace | `ask` | only useful while a human watches the GUI; without one it hangs |
| `read-only` | read-only | `never` | pure lookups; any write or escalation fails fast |
| `danger-full-access` | fully open | `never` | no sandbox, no approval; setuid programs such as `ps` / `top` can run |

With no preset configured, a deployment that advertises `workspace-write-strict` gets it automatically; otherwise the
task follows the deployment default. An unknown name is reported by the run (warning) instead of silently switching.

Equivalent YAML:

```yaml
- id: im-cron-agent
  name: dsh-im-cron/agent-settings
  config:
    cwd: ~/.dsh/im-cron
    provider: deepseek-account
    model: deepseek-flash
    reasoningEffort: low
    permissionPreset: workspace-write-strict
```

Or use **Web → Plugins → dsh-im-cron → General settings**. The dialog copy follows the GUI language (Settings → General → Language). Provider, model and reasoning effort are picked from the Host's model catalog (`session/modelCatalog`): one list grouped by provider, and an effort list that only offers the levels the chosen model supports. Both keep a "follow deployment / model default" option, and if the catalog cannot be read the form falls back to plain text fields. It takes effect on the next agent run (the fields are Loader-volatile and `agent-turn.js` re-reads them). Model, reasoning-effort and permission changes apply to the live task session; only `cwd`, `agentPreset`, or clearing a model pin rebuild that session. A task's model pin never changes the deployment default model. The same dialog also has the group-chat switch and "hide DSH's native schedule tools" switch. Notify / script payloads are unaffected.

---

## Per-chat settings

The Plugins page has a third action, **Chat settings**, that edits one chat's own copy of the task-session settings (working directory, agent preset, model, reasoning effort, permission preset, group switch, group script switch) and its own script directory.

- `imcron_init`, called from the chat, creates that copy as a **snapshot of the current global defaults**. From then on the target no longer follows the global row.
- Editing is **page-only**: the chat cannot change the copy, and the tool never promises it can.
- A target with no entry keeps using the global row, exactly like previous versions.
- The page lists the union of targets that have a job and targets that have an entry. A target without an entry is read-only there.
- `allowGroup` is copied as well, so the global switch is a default and **not a master kill switch**: once a group is initialised, only that group's own switch decides. Either switch is enforced at fire time, not only when a task is created — turning it off stops the group's messages immediately, and `imcron_trigger` is refused.
- `allowGroupScript` ("allow script tasks in this group") is off by default and only shown for group chats. It is checked **only when creating a task**: turning it off stops new script tasks in that group but leaves existing ones running. It also needs that group's `allowGroup` to be on.
- Changes apply on the next run. Changing `cwd` or `agentPreset` rebuilds that chat's task sessions once.

Script directories are per chat too:

| | Where | Who can write |
|---|---|---|
| shared | `scriptDir` (default `<stateDir>/workspace`) | operator only |
| per chat | `<scriptDir>/<targetId>` | operator **and** that chat's session |

Enabling a per-chat directory creates it with a `.imcron-target.json` marker and registers the chat's session as a writable root for that subtree, so writing scripts there stops asking for approval. Clearing the directory revokes that grant on the session's next turn. The shared directory grants nothing. `imcron_run` accepts scripts from both, preferring the chat's own file, and freezes the directory that validated the script into the job; **another chat's own directory under the shared root** (identified by the marker's `{botId,targetId}`) is excluded during resolution. Note that `command` payloads run **without a sandbox**: letting a chat write a script directory means its inbound messages can reach unsandboxed execution.

---

## Jobs page

Next to **General settings**, the **View tasks** button opens one dialog with every job of every delivery target:

- grouped by target (channel + conversation label), then by status (`运行中` / `暂停中` / `已结束` / `异常`);
- newest created first inside a status;
- actions follow the status: running → pause / delete, paused → run (resume) / delete, ended and stalled jobs → delete only;
- each row shows the task's content preview (reminder text, script path, or the first 500 characters of the prompt),
  schedule, next run (absolute + relative), run budget, last run (result / duration / delivery / error), delivery
  policy, active hours, creation and end time, and the job id.

The page is **owner-only and global**: unlike the chat-scoped `imcron_*` tools it lists and manages jobs across all
targets, because a page has no chat context. A job whose delivery target disappeared (`needs-rebind`) or whose payload
is invalid can only be repaired from its chat (`imcron_resume`), so the page only offers delete for those. Deleting a
job does not cancel a run already in flight. The list is read when the dialog opens and on **刷新**; it does not poll.

---

## Execution cap

`maxRuns` (1–10000) can be set at creation: after N scheduled runs the task is marked finished.

- Only scheduled runs count: `imcron_trigger` does not consume the budget.
- An interrupted run (process restart) **does** count.
- `imcron_update` resets the counter when it changes `maxRuns`.
- `imcron_list` shows progress: `已跑 2/3`.

---

## CLI

```bash
node cli.js doctor                        # state dir, task counts, script dir, last run
node cli.js list [--verbose]              # tasks, next run, last result (--verbose adds sessionId)
node cli.js run <id> [--config cfg.json]  # run once now (no channel, so delivery is skipped)
node cli.js log [--job <id>] [-n 50]      # tail of runs.jsonl
```

Common flag `--state-dir DIR` (default `$DSH_HOME/im-cron`).

---

## State and files

```
$DSH_HOME/im-cron/
  state.json              { version: 1, jobs: [...] }
  state.json.bak          copy from before the previous write
  targets.json            per-chat settings: label, allowGroup, allowGroupScript, task-session overrides
  targets.json.bak        copy from before the previous write
  runs.jsonl              run records, one per line
  agent/                  default working directory for agent task sessions (created at startup)
  workspace/              shared script directory (default location; created at startup)
    <targetId>/           that chat's own script directory (created when enabled)
  *.corrupt-<ts>          quarantined state/settings files (moved aside, never read)
  *.tmp-<pid>-<rand>      in-flight writes; a leftover file is safe to delete
```

- Writes are `tmp → fsync → rename`. `state.json.bak` is the file that was on disk before the current one — it is renamed into place, never copied, so it can only ever hold a complete state.
- A corrupt `state.json` is moved to `state.json.corrupt-<timestamp>`; the plugin then recovers from `state.json.bak` (so chat-created tasks survive) and only starts empty when both copies are unusable. Note that a recovery also brings back a task deleted shortly before the corruption.
- A stored task whose schedule cannot be computed (an older version, a hand edit) is marked `state: invalid` and skipped instead of stopping the whole scheduling loop; `imcron_resume` clears it.
- `runs.jsonl` fields: `at`, `jobId`, `mode`, `occurrence`, `trigger`, `durationMs`, `result{kind,exit?,reason?}`, `deliver{status,attempts?,error?,reason?}`, `sessionId?`, `turn?`, `textTail?`.
- Every job also carries a compact `lastRun` (`at`, `durationMs`, `result`, `deliver`) so the task list and `imcron_list` do not depend on the log; `runs.jsonl` remains the full history.
- `textTail` (the last 500 characters that were delivered) and `result.detail` (failure output, capped at 4 000) mean script output ends up on disk: **do not print secrets from a scheduled script**, and treat `~/.dsh/im-cron` as sensitive. Read access follows the OS user; the sandbox restricts writes, not reads.

### Idempotency

For any `(jobId, occurrence)`, **the on-disk state allows exactly one execution to start**:

1. before running, the claim (`lastFiredFor` + `endedAt` + `inflight`) is fsynced to `state.json`;
2. if the claim cannot be persisted, **this round does not run**;
3. if the process dies mid-run, startup records `result.kind=interrupted`, clears the claim, and **does not replay** (at-most-once).

---

## Source layout

The file map and the implementation notes live in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Contract with dsh-im

The plugin depends only on the **service methods** dsh-im exposes; it does not import its code or read its state files:

| Method | Purpose |
|---|---|
| `send(botId, targetId, text, { format })` | proactive send: no session, no turn, no model |
| `describeConversation(sessionId)` | session → `{channel, botId, chatType, chatId, senderId}` |
| `describeConversationSync(sessionId)` | the same as an in-memory fast path; used by the routing guard and prompt scope |
| `listTargets(botId)` | reuse saved delivery targets |
| `createTarget(botId, {targetId, name, kind, route})` | create a target (exactly these 4 keys) |

At startup it checks `contractVersion >= 1`; if a method is missing, only delivery is disabled — the plugin still loads.

**When upgrading dsh-im, check two things**: whether `contractVersion` changed and whether the `send` argument shape changed. The adapter lives in `channel/dsh-im.js`.

> You can hand-write the two rows in the profile instead of installing the bundle; see `examples/config.yml`.

### Backends

The plugin talks to one **chat backend**, selected by `channel` (which is also the Cordis service id it probes). `channel/index.js` holds the registry; `channel/contract.js` documents the shape a backend must implement. Adding a backend means one module plus one registry entry — scheduling, retries, state, script directories and agent sessions stay untouched.

A backend returns `botChatUid`, the stable identity of "this bot in this chat" (it must survive `/new`). Per-chat settings are keyed on it, so shared code never composes an id itself.

Delivery errors are normalized before they leave the adapter:

| Outcome | Meaning |
|---|---|
| `sent` | delivered |
| `transient` | retry later (bot offline, provider down, cancelled) |
| `format` | rich text refused; retried once as plain text |
| `target-invalid` | the chat or target is gone; the job needs a rebind |
| `permanent` | do not retry |

`core/job.js` only knows these five; dsh-im's own error codes never reach it.

## Security model

| Surface | Control |
|---|---|
| What can run (scripts) | only an **existing executable inside `scriptDir`**; no shell strings; other chats' own directories under the shared root are excluded; disabled in group chats by default (until that chat's `allowGroupScript` is on) |
| What can run (agent) | whatever the task session's preset allows; user chat sessions are untouched; an unanswered approval hangs until the timeout |
| Who can receive | the target is resolved from the current session; **the model cannot name a bot / chat** |
| How much can be sent | `maxJobs`, `maxJobsPerTarget`, `maxNotifyChars`, checked at creation |
| How much can run | `agent.maxConcurrent`, one run per task at a time; `cron` / `every` granularity is 1 minute (`at` can be per-second) |
| Audit | every run and delivery is written to `runs.jsonl`, **including the delivered text tail (500 chars) and the failure output (up to 4 000 chars)** — a script that prints a secret writes it there; the file is only readable by the DSH user (it lives under `~/.dsh`, which is 0700) |

---

## Troubleshooting

| Symptom | Look at first | Fix |
|---|---|---|
| did not run on time | `下次` (next) in `cli.js list`, task count in `cli.js doctor` | confirm DSH is running and the task is `启用` (enabled); precision comes from the timer, `pollSeconds` is only a fallback |
| ran but nothing arrived, and the run says `deliver.status: skipped` | `deliver.reason` and the task's `deliver` policy | `reason: no-output` = the script succeeded without printing anything (by design); no `reason` = policy `never`; `on-failure` also drops a successful run's output — switch it to `always` with `imcron_update` |
| ran but nothing arrived | `deliver.status` / `error` in `runs.jsonl` | `bot-not-connected` → reconnect; `unknown-target` → `needs-rebind`: `imcron_resume` recreates the chat's target and re-arms the job (or change the schedule once) |
| the model says "can't create a task" | whether the chat is on a supported channel, `allowGroup`, `allowChannels` | the tools only work in IM sessions |
| a group task stopped firing | that group's `allowGroup` (chat entry, else the global row) and the log line `暂停执行` | the switch is a runtime gate: slots are consumed while it is off and the next occurrence runs after re-enabling |
| the model never calls `imcron_*` | does the preset hide the tools | check the profile / preset tool set |
| an agent task is always skipped | `result.reason` | `running` = the previous run has not finished; `busy` = over `maxConcurrent` |
| an agent task reports `stuck` | `approval/asked` in the task session log | most likely waiting on `ask`; configure `danger-full-access` |
| `result.kind=interrupted` | the previous `inflight` for that task | the process died mid-run; that slot is not replayed. A one-shot task is finished — recreate it |
| `ps` / `top` reports `Operation not permitted` (macOS) | the task session's `sandbox/mode` | on macOS `workspace-write` cannot exec setuid programs; use `pgrep` / `lsof`, or `danger-full-access` |
| cannot create a script task | the `scriptDir` line in `cli.js doctor` | the directory is missing, the file is outside it, lacks `chmod +x`, or on Windows is not `.exe`/`.com` |

### Diagnostic log

Off by default. Set the variable **before starting DSH**:

```bash
IMCRON_DIAG=1 dsh web
IMCRON_DIAG=1 IMCRON_DIAG_FILE=/tmp/imcron-trace.log dsh web   # change the output location
```

JSON Lines: `<ISO time> [<module instance id>] <event> {<JSON>}`. **Two different instance ids in one process** mean the module was loaded twice — the classic "config does not take effect" cause. Tests never write.

---

## Known limitations

- Group-chat proactive messages may be throttled; failures are recorded as `delivery-failed` and not resent (they may already have arrived).
- The CLI has no channel, so `cli.js run` never delivers: the run records `deliver: skipped` (`reason: no-output` when the command printed nothing, `error: channel-unavailable` otherwise).
- Task sessions appear in the Web sidebar under **Ungrouped** (title `⏰ <task name>`). They rotate every 30 days by default; **old sessions are not deleted**.
- Reminder text is limited at creation; script / model output is unbounded and chunked by dsh-im at 4500 characters.
- With several instances sharing one `stateDir`, idempotency holds within a single process (startup recovery takes over leftover claims).
- Feishu **topic groups are not supported**: every message there carries a `thread_id`, so the conversation is a `thread` the router rejects (`thread-unsupported`); dsh-im has no thread delivery target either. Plain Feishu groups work. weixin groups are rejected. dingtalk and wecom have not been tested against a real bot; Windows is statically checked only.
- `runs.jsonl` is append-only; task lists read each job's own `lastRun` and only scan the log for tasks created before that field existed. A per-minute task grows the file by roughly 0.25–0.5 GB per year; a daily task is negligible.

---

## Development

```bash
npm install
npm test          # node --test, 310 cases
```

Coverage: time expressions and DST, the scheduler's atomic claim / crash recovery / `maxRuns` / `activeHours`, the three payloads and delivery states, turn ownership and timeouts, script path validation, tool arguments and copy.

---

## License

[MIT](LICENSE)
