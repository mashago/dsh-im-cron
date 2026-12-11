# dsh-im-cron — source layout and implementation notes

Contributor-facing. User documentation: [README.md](README.md) (English) / [README.zh-CN.md](README.zh-CN.md) (简体中文).

## Source layout

```text
index.js              plugin wiring: probe dshIm / sessionController → scheduler + guards + declared jobs
config.js             validation, defaults, path/timezone normalization
tools.js              the 10 imcron_* tools (global row im-cron-tools)
agent-settings.js     Loader row im-cron-agent (Web form)
target-settings.js    per-chat settings (targets.json): snapshot, atomic save, script-dir marker
client.js             Plugins-page forms
targets-view.js       Plugins-page read model for per-chat settings
jobs-view.js          Plugins-page read model for the jobs dialog
http-api.js           owner-only Web routes (/imcron/jobs, /imcron/targets, …)
diag.js               on-demand diagnostic log

core/schedule.js      at / cron / every parsing, nextDue, DST wall-clock engine
core/scheduler.js     deadline timer + fallback sweep, atomic claim, crash recovery, activeHours, maxRuns
core/job.js           payload dispatch → delivery states → runs bookkeeping
core/agent-turn.js    task sessions, turn ownership, two-stage timeout, answer extraction
core/scripts.js       script path resolution and directory escape checks
core/exec.js          process spawn, process tree, output tail
core/store.js         atomic state.json writes, runs.jsonl, corruption isolation

channel/index.js      backend registry (BACKENDS + backendFor)
channel/contract.js   backend contract typedefs + normalized delivery outcomes
channel/dsh-im.js     send / resolveTarget / describeTarget / describeConversation(+Sync)
cli.js                doctor / list / run / log
examples/             example configs and demo scripts
```

`channel/` is the **only** layer that talks to dsh-im (`channel/dsh-im.js`); everything under `core/` is channel-agnostic.

## Implementation notes

- The full config is declared in `Config`; defaults live only in `config.js`, and an invalid value fails the plugin row (a malformed `jobs` entry is skipped instead, so a typo cannot stop every task).
- Tools are plain `ToolDefinition` objects (no `@deepseek-ai/dsh-tools` dependency); each execute validates its own arguments. This avoids a dependency on a host-coupled package version.
- `@deepseek-ai/schemastery` is a dependency, not a peer: profile and `link:` installs do not provide it, and schema objects are consumed structurally.
