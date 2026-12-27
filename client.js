/**
 * Plugins-page controls for the `im-cron-agent` settings (Web → 插件 → dsh-im-cron).
 *
 * Hand-written client module. The bundle page renders the whole README above
 * its configuration section, so an inline form there would sit far down the
 * page. Instead a "通用设置" button joins the page head actions
 * (`plugins.detail.actions`) and opens the six fields in a dialog. The row page
 * (`plugins.row.config`) keeps the same form inline.
 *
 * Both surfaces read the row's client form controller through the
 * `configForms` service. Saves write the profile patch, and the Loader commits
 * volatile values in place, so the next agent task run sees the change without
 * a restart.
 *
 * The provider / model / reasoning-effort fields are chosen from the Host's
 * model catalog (`models/catalog` on DSH 0.3, `session/modelCatalog` before
 * that) as one grouped menu plus an effort
 * menu that only lists the levels the chosen model offers, instead of free
 * text: a typo there fails `selectModel` and silently drops the whole pin.
 * Selections stay drafts until 「保存」, and if the catalog cannot be read the
 * form falls back to the plain text inputs.
 */
window.__ModuleLoader__.load({
  id: 'dsh-im-cron',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PACKAGE_NAME = 'dsh-im-cron'

    /**
     * UI copy. Both `zh` and `en` are required by the host locale service; the
     * Chinese dictionary is also the fallback used before that service answers.
     */
    const STRINGS = Object.freeze({
      zh: Object.freeze({
      "field.cwd": "agent任务会话工作目录",
      "field.cwd.hint": "默认 = 插件目录下的 agent/（通常 ~/.dsh/im-cron/agent）",
      "field.preset.hint": "默认 = 部署默认 preset（通常是 standard）",
      "field.provider": "模型提供方",
      "field.provider.hint": "默认 = 部署默认模型路由",
      "common.model": "模型",
      "field.model.hint": "默认 = 部署默认模型",
      "field.effort": "推理等级",
      "field.effort.hint": "默认 = provider 默认档",
      "field.permission": "agent任务会话权限",
      "field.permission.hint": "默认 = 部署默认权限档",
      "permission.fallback.ws": "workspace-write（沙箱内，需审批）",
      "permission.fallback.wsHint": "无人值守时会挂到超时",
      "permission.fallback.full": "danger-full-access（无沙箱，不审批）",
      "permission.summary": "权限档={value}",
      "permission.summaryDefault": "默认（跟随部署配置）",
      "catalog.followDeployment": "跟随部署默认",
      "catalog.followDeploymentWhy": "由部署的默认模型决定",
      "catalog.failureOption": "{name}（目录读取失败）",
      "catalog.followModel": "跟随模型默认",
      "catalog.followModelWhy": "使用模型或服务提供方的默认强度",
      "catalog.modelDefaultNow": "当前模型默认：{name}",
      "catalog.noModelCatalog": "当前 DSH 没有模型目录接口（session/modelCatalog）",
      "catalog.modelReadFailed": "模型目录读取失败",
      "catalog.modelEmpty": "模型目录为空（没有可用的模型提供方）",
      "catalog.permissionDeploymentDefault": "由部署的默认权限档决定",
      "catalog.permissionDeploymentNamed": "部署默认：{name}",
      "catalog.noPermissionCatalog": "当前 DSH 没有权限目录接口（permissionPresets.catalog）",
      "catalog.permissionReadFailed": "权限目录读取失败",
      "catalog.providerNoModel": "{provider}/（未选模型）",
      "catalog.noProviderModel": "（未选提供方）/{model}",
      "catalog.followModelNamed": "跟随模型默认（{name}）",
      "warn.providerPair": "模型与提供方需成对设置；当前只填了一个，运行时会被忽略。",
      "warn.modelMissing": "当前保存的模型不在目录里（provider 可能已下线），请重选或改为跟随部署默认。",
      "warn.effortMissing": "当前保存的思考强度不在该模型的可选范围，请重选或留空。",
      "warn.permissionMissing": "当前保存的权限档不在部署预设表里（可能改名或已移除），请重选。",
      "hint.model": "默认 = 跟随部署默认模型。换模型会把思考强度重置为「跟随模型默认」。",
      "field.effortShort": "思考强度",
      "hint.effortNeedsModel": "先选择模型，再设置思考强度。",
      "hint.effortUnsupported": "该模型未提供可调的思考强度。",
      "hint.effortDefault": "默认 = 跟随模型默认强度。",
      "catalog.modelError": "模型目录读取失败：{error}。可手填下方字段，或点重试。",
      "catalog.reloadModels": "重新读取模型目录",
      "catalog.reloadingModels": "正在读取模型目录…（可先手填）",
      "settings.section": "agent 任务会话",
      "settings.intro": "保存后下一次任务执行即生效：模型 / 思考强度 / 权限档原地生效；只有 cwd、preset 或改回「跟随部署默认」会重建会话。任务模型不会改动部署默认模型。留空 = 使用下方标注的默认值。",
      "catalog.permissionError": "权限目录读取失败：{error}（显示的是内置回退列表）",
      "settings.groupSwitch": "允许在群聊里使用定时任务",
      "settings.groupSwitchHint": "随「保存」一起提交；关闭后没有独立配置的群聊无法创建任务，有独立配置的聊天看它自己的开关。脚本任务另需该聊天的「允许在这个群里创建脚本任务」。拨动后需点保存。",
      "settings.hideNativeSchedule": "在聊天里隐藏 DSH 原生自动化任务（schedule_*）",
      "settings.hideNativeScheduleHint": "勾选后，聊天会话里的模型看不到、也调不到 schedule_create / schedule_edit / schedule_list / schedule_view，改用 imcron_*；Web 与 Desktop 会话不受影响。取消勾选后新会话立即放开，已活跃的聊天会话要等 DSH 重启才恢复这几个工具。原生 Schedule 的回复默认不会推送到聊天。",
      "common.saving": "保存中…",
      "common.save": "保存",
      "settings.saved": "已保存，下次任务执行时生效",
      "common.saveFailed": "保存失败，请重试",
      "settings.noEditableConfig": "这个插件还没有可编辑的配置。",
      "settings.notReady": "设置服务尚未就绪；刷新页面后再试。",
      "common.loading": "读取配置…",
      "settings.rowNotExposed": "当前版本没有把 im-cron-agent 的配置暴露给页面。",
      "settings.button": "通用设置",
      "settings.dialogTitle": "定时任务设置",
      "settings.pageTitle": "dsh-im-cron 设置",
      "common.close": "关闭",
      "jobs.status.running": "运行中",
      "jobs.status.paused": "暂停中",
      "jobs.status.ended": "已结束",
      "jobs.status.broken": "异常",
      "common.pause": "暂停",
      "common.run": "运行",
      "common.delete": "删除",
      "jobs.mode.notify": "提醒",
      "jobs.mode.command": "命令",
      "jobs.error.unauthorized": "未登录或登录已过期，请用带 token 的链接重新打开",
      "jobs.error.forbidden": "没有权限（需要 Web 所有者身份）",
      "jobs.error.notFound": "任务不存在，可能已被删除",
      "jobs.error.ended": "任务已结束，只能删除",
      "jobs.error.needsResume": "该任务需要在聊天里用 imcron_resume 修复",
      "jobs.error.badRequest": "接口不接受这个请求",
      "jobs.error.unavailable": "宿主还没就绪（Web 服务或连接服务未挂载），稍后再试",
      "relative.minutes": "{count} 分钟",
      "relative.hours": "{count} 小时",
      "relative.days": "{count} 天",
      "relative.after": "{text}后",
      "relative.before": "{text}前",
      "duration.minutes": "{count} 分钟",
      "activeHours.range": "仅在 {start}–{end} 点{zone}",
      "common.confirmDelete": "确认删除",
      "common.cancel": "取消",
      "common.working": "处理中…",
      "jobs.previewScript": "脚本：{preview}",
      "jobs.previewPrompt": "提示词：{preview}",
      "jobs.next": "下次 {when}{relative}",
      "jobs.budget": "已跑 {done}/{max}",
      "jobs.neverRan": "还没跑过",
      "jobs.last": "上次 {when}",
      "jobs.lastDeliver": "投递 {status}",
      "jobs.lastError": "错误 {error}",
      "jobs.policy": "投递 {policy}",
      "jobs.created": "创建于 {when}",
      "jobs.ended": "结束于 {when}",
      "common.unknown": "未知",
      "jobs.status.executing": "执行中",
      "jobs.state.needsRebind": "投递目标失效",
      "jobs.state.invalid": "载荷无效",
      "jobs.title": "定时任务",
      "common.refreshing": "读取中…",
      "common.refresh": "刷新",
      "jobs.intro": "全部投递目标的任务，按目标 → 状态分组，同状态内按创建时间倒序。修改后点刷新或重开本窗口。",
      "common.readFailed": "读取失败：{error}",
      "jobs.empty": "还没有定时任务。",
      "jobs.groupTitle": "{channel} · {label}",
      "jobs.groupCount": " · {count} 个任务",
      "jobs.groupCountOne": " · {count} 个任务",
      "jobs.botChatUid": "botChatUid：{id}",
      "permission.label": "权限档",
      "error.missingTarget": "缺少投递目标参数",
      "error.badTarget": "设置格式不正确",
      "error.unknownSetting": "包含无法识别的设置项",
      "error.settingTooLong": "设置值过长",
      "error.labelTooLong": "label 最长 80 个字符",
      "error.dirClaimed": "该目录已经属于另一个聊天，请人工处理",
      "error.markerCorrupt": "目录标记文件损坏，请人工处理",
      "error.markerUnreadable": "无法读取目录标记文件",
      "error.scriptDirUnavailable": "当前没有可用的脚本目录",
      "error.badAction": "无效的操作",
      "chat.dm": "私聊",
      "chat.group": "群聊",
      "targets.inheritedHint": "留空 = 跟随通用设置：{value}",
      "targets.followGeneral": "跟随通用设置（留空）",
      "targets.followGeneralModel": "跟随通用设置 / 模型默认",
      "targets.saved": "已保存，下一次任务运行生效",
      "targets.labelHint": "列表里显示的名字，留空则回退到自动生成的规则。",
      "targets.cwdHint": "影响这个聊天的 agent 任务：下一次运行会重建任务会话（上下文丢失，session 变新）；提醒和脚本任务不受影响。",
      "targets.presetHint": "留空 = 跟随通用设置。改动同样会让下一次运行重建任务会话。",

      "targets.allowGroup": "允许在这个聊天里使用定时任务（allowGroup）",
      "targets.allowGroupHint": "只对群聊有意义；这是初始化时快照下来的值，全局开关之后不再影响它。关掉后这个群的定时任务立即停止执行（槽位消费掉），重新打开从下一个排期点继续。",
      "targets.allowGroupScript": "允许在这个群里创建脚本任务",
      "targets.allowGroupScriptHint": "只对群聊有意义，默认关闭。打开后这个群可以建脚本任务；脚本仍只能来自脚本目录（本聊天目录优先，再共享目录，其他聊天的独立目录不可用），不经 shell。群定时任务总开关关闭时依然建不了。关掉后已有的脚本任务仍会继续执行。",
      "targets.scriptDir": "脚本目录",
      "targets.scriptDirOwnLong": "独立目录：{dir}{missing}",
      "targets.scriptDirSharedHint": "共享目录：聊天只能读引用，脚本由 operator 放置",
      "targets.scriptDirEnabled": "已启用独立脚本目录",
      "targets.scriptDirRebuild": "重建目录",
      "targets.scriptDirRebuildOrEnabled": "重建 / 已启用",
      "targets.scriptDirEnable": "启用独立目录",
      "targets.scriptDirRestored": "已恢复共享脚本目录",
      "targets.scriptDirRestore": "恢复共享目录",
      "targets.scriptDirWarning": "启用后这个聊天可以直接往该目录写脚本，不再弹审批；里面的脚本会被无沙箱执行。",
      "common.saveFailedDetail": "保存失败：{error}",
      "targets.restore": "恢复继承全局",
      "targets.restoreHint": "删除这个聊天的独立设置，之后跟随全局默认；脚本目录和已有任务都会保留。如果它还有任务，列表里会继续留一行（显示为“继承全局”）。",
      "targets.title": "会话设置",
      "targets.intro": "每个聊天一份设置，覆盖「通用设置」里的 agent 任务会话默认值；留空即跟随通用设置。保存后下一次任务运行生效；改工作目录或 preset 会重建该聊天的任务会话。首次配置需要在聊天里让助手调用 imcron_init。",
      "targets.empty": "还没有任何聊天用过定时任务。",
      "targets.rowTitle": "{channel} · {label}",
      "targets.badge.own": "独立配置",
      "targets.badge.inherit": "继承全局",
      "targets.count": " · {count} 个任务",
      "targets.countOne": " · {count} 个任务",
      "targets.noOwnConfig": "这个聊天还没有独立配置：在它的聊天里让助手调用 imcron_init 之后才能在这里编辑。",
      "targets.edit": "编辑设置",
      "targets.scriptDirOwn": "脚本目录：{dir}",
      "targets.scriptDirShared": "脚本目录：共享",
      "targets.dialogTitle": "会话设置：{label}",
      "jobs.button": "查看任务",
      "common.inParens": "（{text}）",
      "common.unknownChannel": "未知渠道",
      "common.unknownTarget": "未知目标",
      "common.unknownValue": "（未知）",
      "common.notSet": "（未设置）",
      "targets.scriptDirMissing": "（目录缺失，建议重建）",
      }),
      en: Object.freeze({
      "field.cwd": "Agent task session working directory",
      "field.cwd.hint": "Default = agent/ inside the plugin directory (usually ~/.dsh/im-cron/agent)",
      "field.preset.hint": "Default = the deployment's preset (usually standard)",
      "field.provider": "Provider",
      "field.provider.hint": "Default = the deployment's model route",
      "common.model": "Model",
      "field.model.hint": "Default = the deployment's model",
      "field.effort": "Reasoning effort",
      "field.effort.hint": "Default = the provider's default",
      "field.permission": "Agent task session permission",
      "field.permission.hint": "Default = the deployment's permission preset",
      "permission.fallback.ws": "workspace-write (sandboxed, asks for approval)",
      "permission.fallback.wsHint": "Unattended runs hang until the timeout",
      "permission.fallback.full": "danger-full-access (no sandbox, no approval)",
      "permission.summary": "permission={value}",
      "permission.summaryDefault": "default (follows the deployment)",
      "catalog.followDeployment": "Follow deployment default",
      "catalog.followDeploymentWhy": "Decided by the deployment's default model",
      "catalog.failureOption": "{name} (catalog read failed)",
      "catalog.followModel": "Follow model default",
      "catalog.followModelWhy": "Use the model's or provider's default effort",
      "catalog.modelDefaultNow": "Current model default: {name}",
      "catalog.noModelCatalog": "This DSH has no model catalog service (session/modelCatalog)",
      "catalog.modelReadFailed": "Could not read the model catalog",
      "catalog.modelEmpty": "The model catalog is empty (no provider available)",
      "catalog.permissionDeploymentDefault": "Decided by the deployment's default permission preset",
      "catalog.permissionDeploymentNamed": "Deployment default: {name}",
      "catalog.noPermissionCatalog": "This DSH has no permission catalog service (permissionPresets.catalog)",
      "catalog.permissionReadFailed": "Could not read the permission catalog",
      "catalog.providerNoModel": "{provider}/ (no model)",
      "catalog.noProviderModel": "(no provider)/{model}",
      "catalog.followModelNamed": "Follow model default ({name})",
      "warn.providerPair": "Provider and model must be set together; only one is filled in, so it is ignored at run time.",
      "warn.modelMissing": "The saved model is not in the catalog (the provider may be gone); pick another or follow the deployment default.",
      "warn.effortMissing": "The saved reasoning effort is not offered by this model; pick another or clear it.",
      "warn.permissionMissing": "The saved permission preset is not in the deployment's table (renamed or removed); pick another.",
      "hint.model": "Default = follow the deployment's model. Changing the model resets the reasoning effort to follow the model default.",
      "field.effortShort": "Reasoning effort",
      "hint.effortNeedsModel": "Pick a model first, then set the reasoning effort.",
      "hint.effortUnsupported": "This model does not offer a configurable reasoning effort.",
      "hint.effortDefault": "Default = follow the model's default effort.",
      "catalog.modelError": "Could not read the model catalog: {error}. Fill the fields below, or retry.",
      "catalog.reloadModels": "Reload the model catalog",
      "catalog.reloadingModels": "Reading the model catalog… (plain fields still work)",
      "settings.section": "Agent task session",
      "settings.intro": "Takes effect on the next agent run: model, reasoning effort and permission preset apply in place; only cwd, preset, or going back to \"follow deployment default\" rebuild the session. A task model never changes the deployment default. Empty = use the default shown below.",
      "catalog.permissionError": "Could not read the permission catalog: {error} (showing the built-in fallback list)",
      "settings.groupSwitch": "Allow scheduled tasks in group chats",
      "settings.groupSwitchHint": "Submitted with \"Save\"; while off, group chats without their own settings cannot create tasks, and a chat with its own settings follows its own switch. Script tasks additionally need that chat's \"allow script tasks\" switch. Toggle, then save.",
      "settings.hideNativeSchedule": "Hide DSH's native schedule tools in chat sessions (schedule_*)",
      "settings.hideNativeScheduleHint": "When checked, a chat session's model cannot see or call schedule_create / schedule_edit / schedule_list / schedule_view and uses imcron_* instead; Web and Desktop sessions are unaffected. Unchecking applies to new sessions immediately; live chat sessions get those tools back after a DSH restart. Native Schedule answers are not delivered to the chat by default.",
      "common.saving": "Saving…",
      "common.save": "Save",
      "settings.saved": "Saved; applies on the next task run",
      "common.saveFailed": "Save failed, please retry",
      "settings.noEditableConfig": "This plugin has no editable configuration.",
      "settings.notReady": "The settings service is not ready yet; reload the page.",
      "common.loading": "Reading configuration…",
      "settings.rowNotExposed": "This version does not expose the im-cron-agent configuration to the page.",
      "settings.button": "General settings",
      "settings.dialogTitle": "Scheduled task settings",
      "settings.pageTitle": "dsh-im-cron settings",
      "common.close": "Close",
      "jobs.status.running": "Running",
      "jobs.status.paused": "Paused",
      "jobs.status.ended": "Ended",
      "jobs.status.broken": "Needs attention",
      "common.pause": "Pause",
      "common.run": "Run",
      "common.delete": "Delete",
      "jobs.mode.notify": "Reminder",
      "jobs.mode.command": "Command",
      "jobs.error.unauthorized": "Not signed in, or the session expired — reopen the URL with its token",
      "jobs.error.forbidden": "Not allowed (the Web owner identity is required)",
      "jobs.error.notFound": "That task does not exist; it may have been deleted",
      "jobs.error.ended": "That task has ended; it can only be deleted",
      "jobs.error.needsResume": "Repair this task from its chat with imcron_resume",
      "jobs.error.badRequest": "The endpoint rejected this request",
      "jobs.error.unavailable": "The host is not ready yet (Web or connection service missing); try again later",
      "relative.minutes": "{count} min",
      "relative.hours": "{count} h",
      "relative.days": "{count} d",
      "relative.after": "in {text}",
      "relative.before": "{text} ago",
      "duration.minutes": "{count} min",
      "activeHours.range": "only {start}–{end}{zone}",
      "common.confirmDelete": "Confirm delete",
      "common.cancel": "Cancel",
      "common.working": "Working…",
      "jobs.previewScript": "Script: {preview}",
      "jobs.previewPrompt": "Prompt: {preview}",
      "jobs.next": "Next {when}{relative}",
      "jobs.budget": "Runs {done}/{max}",
      "jobs.neverRan": "Never ran",
      "jobs.last": "Last {when}",
      "jobs.lastDeliver": "Delivery {status}",
      "jobs.lastError": "Error {error}",
      "jobs.policy": "Delivery {policy}",
      "jobs.created": "Created {when}",
      "jobs.ended": "Ended {when}",
      "common.unknown": "Unknown",
      "jobs.status.executing": "Running now",
      "jobs.state.needsRebind": "Delivery target is gone",
      "jobs.state.invalid": "Invalid payload",
      "jobs.title": "Scheduled tasks",
      "common.refreshing": "Reading…",
      "common.refresh": "Refresh",
      "jobs.intro": "Every task of every delivery target, grouped by target, then by status, newest first. Reopen or refresh this window after changes.",
      "common.readFailed": "Could not read: {error}",
      "jobs.empty": "No scheduled tasks yet.",
      "jobs.groupTitle": "{channel} · {label}",
      "jobs.groupCount": " · {count} tasks",
      "jobs.groupCountOne": " · {count} task",
      "jobs.botChatUid": "botChatUid: {id}",
      "permission.label": "Permission",
      "error.missingTarget": "Missing delivery target parameters",
      "error.badTarget": "Malformed target",
      "error.unknownSetting": "Contains an unknown setting",
      "error.settingTooLong": "A setting value is too long",
      "error.labelTooLong": "label is limited to 80 characters",
      "error.dirClaimed": "That directory already belongs to another chat; fix it by hand",
      "error.markerCorrupt": "The directory marker is corrupt; fix it by hand",
      "error.markerUnreadable": "Could not read the directory marker",
      "error.scriptDirUnavailable": "No script directory is available",
      "error.badAction": "Unknown action",
      "chat.dm": "Direct chat",
      "chat.group": "Group chat",
      "targets.inheritedHint": "Empty = follow the general settings: {value}",
      "targets.followGeneral": "Follow general settings (leave empty)",
      "targets.followGeneralModel": "Follow general settings / model default",
      "targets.saved": "Saved; applies on the next task run",
      "targets.labelHint": "Shown in the list; empty falls back to the generated rule.",
      "targets.cwdHint": "Affects this chat's agent tasks: the next run rebuilds the task session (context is lost, a new session starts); reminders and script tasks are unaffected.",
      "targets.presetHint": "Empty = follow the general settings. Changing it also rebuilds the task session on the next run.",

      "targets.allowGroup": "Allow scheduled tasks in this chat (allowGroup)",
      "targets.allowGroupHint": "Only meaningful for group chats; this value was snapshotted on init, so the global switch no longer affects it. Turning it off stops this group's scheduled tasks immediately (slots are consumed); turning it back on resumes at the next occurrence.",
      "targets.allowGroupScript": "Allow script tasks in this group",
      "targets.allowGroupScriptHint": "Only meaningful in a group chat; off by default. When on, this group can create script tasks. Scripts still come from the script directories (this chat's own first, then the shared one; other chats' own directories are not reachable) and never run through a shell. The group task switch must also be on. Turning this off does not stop script tasks that already exist.",
      "targets.scriptDir": "Script directory",
      "targets.scriptDirOwnLong": "Own directory: {dir}{missing}",
      "targets.scriptDirSharedHint": "Shared directory: the chat may reference scripts, the operator places them",
      "targets.scriptDirEnabled": "Own script directory enabled",
      "targets.scriptDirRebuild": "Rebuild",
      "targets.scriptDirRebuildOrEnabled": "Rebuild / enabled",
      "targets.scriptDirEnable": "Enable own directory",
      "targets.scriptDirRestored": "Back to the shared script directory",
      "targets.scriptDirRestore": "Use shared directory",
      "targets.scriptDirWarning": "While enabled this chat can write scripts there without an approval prompt, and those scripts run without a sandbox.",
      "common.saveFailedDetail": "Save failed: {error}",
      "targets.restore": "Restore inheritance",
      "targets.restoreHint": "Deletes this chat's own settings so it follows the global defaults again; the script directory and existing tasks stay. If it still has tasks, the list keeps a read-only row.",
      "targets.title": "Chat settings",
      "targets.intro": "One set of settings per chat, overriding the agent task-session defaults from General settings; empty follows the general settings. Takes effect on the next run; changing the working directory or preset rebuilds that chat's task session. First-time setup needs imcron_init from the chat.",
      "targets.empty": "No chat has used scheduled tasks yet.",
      "targets.rowTitle": "{channel} · {label}",
      "targets.badge.own": "Own settings",
      "targets.badge.inherit": "Inherits global",
      "targets.count": " · {count} tasks",
      "targets.countOne": " · {count} task",
      "targets.noOwnConfig": "This chat has no own settings yet: call imcron_init from the chat before editing it here.",
      "targets.edit": "Edit settings",
      "targets.scriptDirOwn": "Script directory: {dir}",
      "targets.scriptDirShared": "Script directory: shared",
      "targets.dialogTitle": "Chat settings: {label}",
      "jobs.button": "View tasks",
      "common.inParens": " ({text})",
      "common.unknownChannel": "unknown channel",
      "common.unknownTarget": "unknown target",
      "common.unknownValue": "(unknown)",
      "common.notSet": "(not set)",
      "targets.scriptDirMissing": " (missing — rebuild it)",
      }),
    })

    /** The host locale service, resolved lazily: it may load after this plugin. */
    let localeService = null
    function t(key, params) {
      if (localeService !== null) {
        try {
          return localeService.bind('imcron')(key, params)
        } catch {
          // fall through to the built-in dictionary
        }
      }
      const template = STRINGS.zh[key] ?? key
      if (params === undefined || typeof template !== 'string') return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    }

    const FIELDS = [
      ['cwd', 'field.cwd', 'field.cwd.hint'],
      ['agentPreset', 'agentPreset', 'field.preset.hint'],
      ['provider', 'field.provider', 'field.provider.hint'],
      ['model', 'common.model', 'field.model.hint'],
      ['reasoningEffort', 'field.effort', 'field.effort.hint'],
      ['permissionPreset', 'field.permission', 'field.permission.hint'],
    ]

    /** Offered when the deployment's permission catalog cannot be read. */
    const fallbackPermissionOptions = () => ([
      { value: 'workspace-write', name: t('permission.fallback.ws'), description: t('permission.fallback.wsHint') },
      { value: 'danger-full-access', name: t('permission.fallback.full') },
    ])

    const styles = {
      form: { display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '640px' },
      field: { display: 'flex', flexDirection: 'column', gap: '4px' },
      label: { fontWeight: 600, fontSize: '13px' },
      input: {
        padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsh-border, #c9ced6)',
        background: 'var(--dsh-surface, transparent)', color: 'inherit', fontSize: '13px',
      },
      hint: { opacity: 0.65, fontSize: '12px' },
      warn: { margin: 0, fontSize: '12px', color: 'var(--dsh-danger, #b42318)' },
      picker: { position: 'relative', display: 'flex', flexDirection: 'column' },
      pickerButton: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
        textAlign: 'left', cursor: 'pointer',
      },
      pickerValue: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      pickerChevron: { flex: 'none', opacity: 0.6, fontSize: '11px' },
      menu: {
        position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 30,
        maxHeight: '260px', overflowY: 'auto', padding: '4px',
        border: '1px solid var(--dsh-border, #c9ced6)', borderRadius: '8px',
        background: 'var(--dsh-surface, Canvas)', color: 'inherit',
        boxShadow: '0 10px 28px rgba(15, 23, 42, 0.18)',
      },
      menuGroup: { padding: '6px 8px 2px', fontSize: '11px', opacity: 0.6, letterSpacing: '0.04em' },
      menuOption: {
        display: 'flex', flexDirection: 'column', gap: '2px', width: '100%', padding: '6px 8px',
        textAlign: 'left', fontSize: '13px', border: 'none', borderRadius: '6px',
        background: 'transparent', color: 'inherit', cursor: 'pointer',
      },
      menuOptionSelected: { background: 'color-mix(in srgb, CanvasText 9%, transparent)' },
      menuOptionHover: { background: 'var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, CanvasText 6%, transparent))' },
      menuOptionHint: { fontSize: '11px', opacity: 0.6 },
      targetGroup: {
        display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '14px',
        paddingTop: '12px', borderTop: '1px solid var(--dsh-border, #c9ced6)',
      },
      targetHead: { fontSize: '13px', fontWeight: 600, overflowWrap: 'anywhere' },
      statusGroup: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px' },
      statusHead: { fontSize: '12px', opacity: 0.7 },
      jobRow: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
        padding: '8px 10px', borderRadius: '8px',
        border: '1px solid color-mix(in srgb, CanvasText 10%, transparent)',
      },
      jobMain: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 },
      jobTitle: { fontSize: '13px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      jobMeta: { fontSize: '12px', opacity: 0.7, wordBreak: 'break-all' },
      jobPreview: {
        fontSize: '12px', opacity: 0.9, maxWidth: '560px',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      jobActions: { display: 'flex', gap: '6px', flex: 'none' },
      badge: {
        fontSize: '11px', padding: '1px 6px', borderRadius: '999px',
        background: 'color-mix(in srgb, CanvasText 9%, transparent)', fontWeight: 400,
      },
      dangerButton: {
        padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px',
        border: '1px solid color-mix(in srgb, #b42318 45%, transparent)',
        background: 'transparent', color: 'var(--dsh-danger, #b42318)',
      },
      smallButton: {
        padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px',
        border: '1px solid var(--dsh-border, #c9ced6)', background: 'transparent', color: 'inherit',
      },
      row: { display: 'flex', alignItems: 'center', gap: '12px' },
      /** Page-head action: the host's row does not wrap, so keep it narrow. */
      actionButton: {
        padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px',
        border: '1px solid var(--dsh-border, #c9ced6)', background: 'transparent', color: 'inherit',
        whiteSpace: 'nowrap', flex: 'none',
      },
      wrapRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px' },
      wrapHint: { flex: '1 1 220px', minWidth: 0, fontSize: '12px', opacity: 0.7 },
      button: { padding: '6px 14px', borderRadius: '6px', border: '1px solid var(--dsh-border, #c9ced6)', cursor: 'pointer', fontSize: '13px' },
      title: { margin: 0, fontSize: '15px', overflowWrap: 'anywhere' },
      note: { margin: 0, fontSize: '12px', opacity: 0.7 },
      overlay: {
        position: 'fixed', inset: 0, zIndex: 1000, padding: '24px',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'rgba(15, 23, 42, 0.45)',
      },
      dialog: {
        width: 'min(680px, 100%)', maxHeight: '85vh', overflowY: 'auto', padding: '20px 22px',
        borderRadius: '10px', boxShadow: '0 16px 48px rgba(0, 0, 0, 0.25)',
        background: 'var(--dsh-surface, Canvas)', color: 'inherit',
        border: '1px solid color-mix(in srgb, CanvasText 18%, transparent)',
      },
      dialogHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', marginBottom: '6px' },
      dialogHeadMain: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 },
      dialogMeta: { fontSize: '12px', opacity: 0.7, wordBreak: 'break-all' },
      groupBox: {
        marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '6px',
      },
      checkboxLabel: { display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600, fontSize: '13px' },
      close: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '18px', lineHeight: 1, opacity: 0.6, padding: '4px 6px' },
    }

    const inputStyle = styles.input
    const fieldStyle = styles.field

    /** The plugin's client context, needed to reach the settings form service. */
    let clientCtx = null

    function valuesOf(state) {
      const value = state?.value ?? {}
      const out = {}
      for (const [field] of FIELDS) out[field] = typeof value[field] === 'string' ? value[field] : ''
      return out
    }

    function describe(value) {
      const parts = []
      if (value.cwd) parts.push(`cwd=${value.cwd}`)
      if (value.agentPreset) parts.push(`preset=${value.agentPreset}`)
      if (value.provider && value.model) parts.push(`model=${value.provider}/${value.model}`)
      if (value.reasoningEffort) parts.push(`effort=${value.reasoningEffort}`)
      if (value.permissionPreset) parts.push(t('permission.summary', { value: value.permissionPreset }))
      return parts.length === 0 ? t('permission.summaryDefault') : parts.join(' · ')
    }

    /** The settings controller for the `im-cron-agent` row, from the client service. */
    function agentFormController() {
      try {
        return clientCtx?.get?.('configForms')?.get('im-cron-agent')
      } catch {
        return undefined
      }
    }

    /** The plugin row's own settings controller (the hot group switch). */
    function pluginFormController() {
      try {
        return clientCtx?.get?.('configForms')?.get('im-cron')
      } catch {
        return undefined
      }
    }

    /** Follow one config form controller; `undefined` until the service answers. */
    function useFormSnapshot(controller) {
      const [snapshot, setSnapshot] = React.useState(() => controller?.getSnapshot())
      React.useEffect(() => {
        if (controller === undefined) return undefined
        const update = () => setSnapshot(controller.getSnapshot())
        update()
        return controller.subscribe(update)
      }, [controller])
      return snapshot
    }

    // ---- model catalog ----------------------------------------------------
    // Only pure helpers live here; the shipped entries are exposed as
    // `internals` below so test/client.test.js can exercise this same file.

    const MAX_ID_LENGTH = 1024
    const MAX_LABEL_LENGTH = 256

    function cleanId(value) {
      if (typeof value !== 'string') return ''
      const id = value.trim()
      return id === '' || id.length > MAX_ID_LENGTH ? '' : id
    }

    function cleanLabel(value, fallback) {
      if (typeof value !== 'string') return fallback
      const label = value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim()
      return label === '' ? fallback : label.slice(0, MAX_LABEL_LENGTH)
    }

    function normalizeReasoning(value) {
      if (value === null || typeof value !== 'object' || !Array.isArray(value.efforts)) return undefined
      const efforts = []
      const seen = new Set()
      for (const level of value.efforts) {
        const id = cleanId(level?.id)
        if (id === '' || seen.has(id)) continue
        seen.add(id)
        const description = cleanLabel(level?.description, '')
        efforts.push({ id, name: cleanLabel(level?.name, id), ...(description === '' ? {} : { description }) })
      }
      if (efforts.length === 0) return undefined
      const defaultEffort = cleanId(value.defaultEffort)
      return { efforts, ...(seen.has(defaultEffort) ? { defaultEffort } : {}) }
    }

    /** Accept either the remote value or the whole `{ok, value}` envelope. */
    function normalizeCatalog(value) {
      const source = value !== null && typeof value === 'object' && value.groups === undefined
        && value.value !== null && typeof value.value === 'object' ? value.value : value
      const groups = []
      const seen = new Set()
      const seenGroups = new Set()
      for (const group of Array.isArray(source?.groups) ? source.groups : []) {
        const id = cleanId(group?.id)
        if (id === '' || seenGroups.has(id)) continue
        const models = []
        for (const model of Array.isArray(group?.models) ? group.models : []) {
          const modelId = cleanId(model?.id)
          if (modelId === '' || seen.has(`${id}\u0000${modelId}`)) continue
          seen.add(`${id}\u0000${modelId}`)
          const description = cleanLabel(model?.description, '')
          const reasoning = normalizeReasoning(model?.reasoning)
          models.push({
            id: modelId,
            name: cleanLabel(model?.name, modelId),
            ...(description === '' ? {} : { description }),
            ...(reasoning === undefined ? {} : { reasoning }),
          })
        }
        if (models.length > 0) {
          seenGroups.add(id)
          groups.push({ id, name: cleanLabel(group?.name, id), models })
        }
      }
      const failures = []
      for (const failure of Array.isArray(source?.failures) ? source.failures : []) {
        const id = cleanId(failure?.id)
        if (id === '') continue
        failures.push({ id, name: cleanLabel(failure?.name, id), message: cleanLabel(failure?.message, '') })
      }
      return { groups, failures }
    }

    function modelEntry(catalog, provider, model) {
      const providerId = cleanId(provider)
      const modelId = cleanId(model)
      if (providerId === '' || modelId === '') return undefined
      const group = catalog?.groups?.find((candidate) => candidate.id === providerId)
      return group?.models.find((candidate) => candidate.id === modelId)
    }

    function effortEntry(entry, effort) {
      const id = cleanId(effort)
      if (id === '' || entry?.reasoning === undefined) return undefined
      return entry.reasoning.efforts.find((level) => level.id === id)
    }

    function effortName(entry, effort) {
      const matched = effortEntry(entry, effort)
      if (matched !== undefined) return matched.name
      return cleanId(effort) === '' ? '' : effort
    }

    /** Menu rows for the model picker; each option carries the draft patch it applies. */
    function modelOptions(catalog, draft, emptyLabel = undefined) {
      const followDefault = {
        kind: 'option',
        key: 'model:default',
        label: emptyLabel ?? t('catalog.followDeployment'),
        description: t('catalog.followDeploymentWhy'),
        // A half-filled pair is not "following the default": the label says so
        // and the form warns, so the menu must not claim a check mark either.
        selected: cleanId(draft.provider) === '' && cleanId(draft.model) === '',
        patch: { provider: '', model: '', reasoningEffort: '' },
      }
      const options = [followDefault]
      for (const group of catalog?.groups ?? []) {
        options.push({ kind: 'heading', key: `group:${group.id}`, label: group.name })
        for (const model of group.models) {
          options.push({
            kind: 'option',
            key: `model:${group.id}/${model.id}`,
            label: model.name,
            description: model.description ?? `${group.id}/${model.id}`,
            selected: draft.provider === group.id && draft.model === model.id,
            patch: { provider: group.id, model: model.id, reasoningEffort: '' },
          })
        }
      }
      for (const failure of catalog?.failures ?? []) {
        options.push({
          kind: 'option',
          key: `failure:${failure.id}`,
          label: t('catalog.failureOption', { name: failure.name }),
          ...(failure.message === '' ? {} : { description: failure.message }),
          disabled: true,
        })
      }
      return options
    }

    /** Menu rows for the effort picker; only the selected model's levels appear. */
    function effortOptions(entry, effort, emptyLabel = undefined) {
      const current = cleanId(effort)
      const defaultName = effortName(entry, entry?.reasoning?.defaultEffort)
      const options = [{
        kind: 'option',
        key: 'effort:default',
        label: emptyLabel ?? t('catalog.followModel'),
        description: defaultName === '' ? t('catalog.followModelWhy') : t('catalog.modelDefaultNow', { name: defaultName }),
        selected: current === '',
        patch: { reasoningEffort: '' },
      }]
      for (const level of entry?.reasoning?.efforts ?? []) {
        options.push({
          kind: 'option',
          key: `effort:${level.id}`,
          label: level.name,
          ...(level.description === undefined ? {} : { description: level.description }),
          selected: current === level.id,
          patch: { reasoningEffort: level.id },
        })
      }
      return options
    }

    /** One cached catalog for the page; the remote call is single-flight. */
    const catalogStore = {
      status: 'idle',
      value: null,
      error: null,
      promise: null,
      listeners: new Set(),
    }

    function catalogSnapshot() {
      return { status: catalogStore.status, value: catalogStore.value, error: catalogStore.error }
    }

    function notifyCatalog() {
      for (const listener of [...catalogStore.listeners]) {
        try {
          listener()
        } catch {
          // one broken subscriber must not stop the rest
        }
      }
    }

    function setCatalog(patch) {
      Object.assign(catalogStore, patch)
      notifyCatalog()
    }

    /**
     * Resolve a remote service by its 0.4 colon name, then the older dotted
     * name. Child services stay out of `inject`: two spellings there would wait
     * for both services instead of falling back.
     */
    function remoteService(ctx, name) {
      if (typeof ctx?.get !== 'function') return undefined
      return ctx.get(`remote:${name}`) ?? ctx.get(`remote.${name}`)
    }

    async function fetchCatalog(ctx) {
      // DSH 0.3 moved the catalog from the session face to the `models`
      // controller (`models/catalog`). DSH 0.4 moved associated services to
      // colon-separated names; older hosts only recognize the dotted names.
      const models = remoteService(ctx, 'models')
      const session = remoteService(ctx, 'session')
      let response
      if (typeof models?.catalog === 'function') response = await models.catalog()
      else if (typeof session?.modelCatalog === 'function') response = await session.modelCatalog()
      else throw new Error(t('catalog.noModelCatalog'))
      if (response !== null && typeof response === 'object' && response.ok === false) {
        const code = response.error?.code ?? 'catalog-failed'
        const message = response.error?.message ?? t('catalog.modelReadFailed')
        throw new Error(`${code}: ${message}`)
      }
      const value = response !== null && typeof response === 'object' && response.ok === true
        ? response.value : response
      const catalog = normalizeCatalog(value)
      if (catalog.groups.length === 0) throw new Error(t('catalog.modelEmpty'))
      return catalog
    }

    function loadCatalog({ force = false } = {}) {
      if (catalogStore.promise !== null) return catalogStore.promise
      if (!force && catalogStore.status === 'ready' && catalogStore.value !== null) return undefined
      setCatalog({ status: 'loading', error: null })
      const promise = fetchCatalog(clientCtx)
        .then((catalog) => {
          setCatalog({ status: 'ready', value: catalog, error: null, promise: null })
          return catalog
        })
        .catch((error) => {
          const message = error instanceof Error ? error.message : String(error)
          setCatalog({ status: 'error', value: null, error: message, promise: null })
          return null
        })
      catalogStore.promise = promise
      return promise
    }

    /**
     * Refetch after a Host event that can change the catalog. Keeps the list
     * already on screen while the request runs — swapping pickers back to text
     * inputs mid-edit would be worse than a slightly stale menu.
     */
    function refreshCatalog() {
      if (catalogStore.listeners.size === 0) {
        // Nothing on screen: drop the cache so the next mount refetches.
        catalogStore.status = 'idle'
        catalogStore.value = null
        catalogStore.error = null
        return
      }
      if (catalogStore.promise !== null) return
      catalogStore.promise = fetchCatalog(clientCtx)
        .then((catalog) => {
          setCatalog({ status: 'ready', value: catalog, error: null, promise: null })
        })
        .catch(() => {
          // Keep the list on screen; an explicit retry still reports the error.
          catalogStore.promise = null
        })
    }

    const CATALOG_EVENTS = [
      'llm/adapters-updated',
      'llm/models-updated',
      'settings/document-updated',
      'credentials/record-updated',
      'credentials/reference-updated',
    ]

    /** Follow Host events that can change the model catalog (providers, keys, defaults). */
    function followCatalogEvents(ctx) {
      const remote = ctx?.remote
      if (typeof remote?.$on !== 'function') return
      const disposers = []
      for (const event of CATALOG_EVENTS) {
        try {
          const dispose = remote.$on(event, refreshCatalog)
          if (typeof dispose === 'function') disposers.push(dispose)
        } catch {
          // An unknown event name must not take the settings page down.
        }
      }
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch {
              // already disposed with the remote face
            }
          }
        })
      }
    }

    /** Load the catalog once per page and follow store updates. */
    function useModelCatalog() {
      const [snapshot, setSnapshot] = React.useState(catalogSnapshot)
      React.useEffect(() => {
        const listener = () => setSnapshot(catalogSnapshot())
        catalogStore.listeners.add(listener)
        listener()
        loadCatalog()
        return () => {
          catalogStore.listeners.delete(listener)
        }
      }, [])
      return snapshot
    }

    // ---- permission catalog -----------------------------------------------
    // The preset names belong to the deployment's permission table; the form
    // renders whatever `permissionPresets.catalog()` advertises and falls back
    // to a small static list when that service is unavailable.

    function normalizePermissionCatalog(value) {
      const source = value !== null && typeof value === 'object' && !Array.isArray(value.options)
        && value.value !== null && typeof value.value === 'object' ? value.value : value
      const options = []
      const seen = new Set()
      for (const option of Array.isArray(source?.options) ? source.options : []) {
        const id = cleanId(option?.value)
        if (id === '' || seen.has(id)) continue
        seen.add(id)
        const description = cleanLabel(option?.description, '')
        options.push({ value: id, name: cleanLabel(option?.name, id), ...(description === '' ? {} : { description }) })
      }
      const defaultPreset = cleanId(source?.defaultPreset)
      return { options, defaultPreset: seen.has(defaultPreset) ? defaultPreset : '' }
    }

    /** Menu rows for the permission picker; the deployment catalog wins over the fallback. */
    function permissionOptions(catalog, current, emptyLabel = undefined) {
      const source = Array.isArray(catalog?.options) && catalog.options.length > 0
        ? catalog.options : fallbackPermissionOptions()
      const currentId = cleanId(current)
      const defaultOption = source.find((option) => option.value === catalog?.defaultPreset)
      const options = [{
        kind: 'option',
        key: 'permission:default',
        label: emptyLabel ?? t('catalog.followDeployment'),
        description: defaultOption === undefined ? t('catalog.permissionDeploymentDefault') : t('catalog.permissionDeploymentNamed', { name: defaultOption.name }),
        selected: currentId === '',
        patch: { permissionPreset: '' },
      }]
      for (const option of source) {
        options.push({
          kind: 'option',
          key: `permission:${option.value}`,
          label: option.name,
          ...(option.description === undefined ? {} : { description: option.description }),
          selected: currentId === option.value,
          patch: { permissionPreset: option.value },
        })
      }
      return options
    }

    /** The trigger label for the stored preset, falling back to the raw name. */
    function permissionLabel(catalog, current, emptyLabel = undefined) {
      const currentId = cleanId(current)
      if (currentId === '') return emptyLabel ?? t('catalog.followDeployment')
      const known = (Array.isArray(catalog?.options) ? catalog.options : [])
        .find((option) => option.value === currentId)
      return known?.name ?? currentId
    }

    /** The stored preset is not in the deployment table (renamed or removed). */
    function permissionUnknown(catalog, current) {
      const currentId = cleanId(current)
      if (currentId === '' || catalog === null || catalog === undefined) return false
      if (!Array.isArray(catalog.options) || catalog.options.length === 0) return false
      return !catalog.options.some((option) => option.value === currentId)
    }

    const permissionCatalog = { value: null, error: null, promise: null }

    async function fetchPermissionCatalog(ctx) {
      const api = remoteService(ctx, 'permissionPresets')
      if (typeof api?.catalog !== 'function') {
        throw new Error(t('catalog.noPermissionCatalog'))
      }
      const result = await api.catalog()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const code = result.error?.code ?? 'catalog-failed'
        const message = result.error?.message ?? t('catalog.permissionReadFailed')
        throw new Error(`${code}: ${message}`)
      }
      const value = result !== null && typeof result === 'object' && result.ok === true
        ? result.value : result
      return normalizePermissionCatalog(value)
    }

    function loadPermissionCatalog() {
      if (permissionCatalog.promise !== null) return permissionCatalog.promise
      if (permissionCatalog.value !== null) return Promise.resolve(permissionCatalog.value)
      permissionCatalog.promise = fetchPermissionCatalog(clientCtx)
        .then((value) => {
          permissionCatalog.value = value
          permissionCatalog.error = null
          return value
        })
        .catch((error) => {
          permissionCatalog.error = error instanceof Error ? error.message : String(error)
          return null
        })
        .finally(() => {
          permissionCatalog.promise = null
        })
      return permissionCatalog.promise
    }

    function usePermissionCatalog() {
      const [snapshot, setSnapshot] = React.useState(() => ({
        value: permissionCatalog.value, error: permissionCatalog.error,
      }))
      React.useEffect(() => {
        let alive = true
        loadPermissionCatalog().then(() => {
          if (alive) setSnapshot({ value: permissionCatalog.value, error: permissionCatalog.error })
        })
        return () => {
          alive = false
        }
      }, [])
      return snapshot
    }

    /** Row style: the hovered row lifts, the selected row wins over hover, disabled rows never lift. */
    function optionStyle(option, activeKey) {
      return {
        ...styles.menuOption,
        ...(option.selected === true ? styles.menuOptionSelected : {}),
        ...(option.key === activeKey && option.selected !== true && option.disabled !== true
          ? styles.menuOptionHover : {}),
        ...(option.disabled === true ? { opacity: 0.5, cursor: 'default' } : {}),
      }
    }

    /** Button plus popup menu; options are `heading` rows or selectable `option` rows. */
    function Picker({ value, placeholder, disabled, options, onSelect }) {
      const [open, setOpen] = React.useState(false)
      const [activeKey, setActiveKey] = React.useState(null)
      const rootRef = React.useRef(null)
      const buttonRef = React.useRef(null)

      React.useEffect(() => {
        if (!open) setActiveKey(null)
      }, [open])

      React.useEffect(() => {
        if (!open) return undefined
        const onDown = (event) => {
          if (rootRef.current?.contains(event.target) !== true) setOpen(false)
        }
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          setOpen(false)
          buttonRef.current?.focus()
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [open])

      const choose = (option) => {
        onSelect(option.patch)
        setOpen(false)
        buttonRef.current?.focus()
      }

      return h('div', { ref: rootRef, style: styles.picker },
        h('button', {
          ref: buttonRef,
          type: 'button',
          disabled,
          style: { ...styles.input, ...styles.pickerButton },
          'aria-haspopup': 'listbox',
          'aria-expanded': open,
          onClick: () => setOpen(!open),
        },
        h('span', { style: styles.pickerValue }, value === '' ? placeholder : value),
        h('span', { style: styles.pickerChevron, 'aria-hidden': true }, '▾')),
        open
          ? h('div', { role: 'listbox', style: styles.menu, onMouseLeave: () => setActiveKey(null) },
            ...options.map((option) => option.kind === 'heading'
              ? h('div', { key: option.key, style: styles.menuGroup, role: 'presentation' }, option.label)
              : h('button', {
                key: option.key,
                type: 'button',
                role: 'option',
                'aria-selected': option.selected === true,
                disabled: option.disabled === true,
                style: optionStyle(option, activeKey),
                onMouseEnter: () => {
                  if (option.disabled !== true) setActiveKey(option.key)
                },
                onFocus: () => {
                  if (option.disabled !== true) setActiveKey(option.key)
                },
                onClick: () => choose(option),
              },
              h('span', null, option.selected === true ? `✓ ${option.label}` : option.label),
              option.description === undefined
                ? null
                : h('span', { style: styles.menuOptionHint }, option.description))))
          : null)
    }

    /** The fields and their save control, shared by the dialog and the row page. */
    function AgentSettingsForm({ state, mutate, showHeading = true, group }) {
      const accepted = valuesOf(state)
      const acceptedKey = JSON.stringify(accepted)
      const groupKey = JSON.stringify([
        group?.state?.value?.allowGroup ?? null,
        group?.state?.value?.hideNativeSchedule ?? null,
      ])
      const [draft, setDraft] = React.useState(accepted)
      const [groupAllowed, setGroupAllowed] = React.useState(() => group?.state?.value?.allowGroup === true)
      const [hideNativeSchedule, setHideNativeSchedule] = React.useState(() => group?.state?.value?.hideNativeSchedule !== false)
      const [status, setStatus] = React.useState('idle')
      const catalogState = useModelCatalog()
      const permissionState = usePermissionCatalog()

      React.useEffect(() => {
        setDraft(valuesOf(state))
      }, [acceptedKey])

      React.useEffect(() => {
        if (group === undefined) return
        setGroupAllowed(group.state?.value?.allowGroup === true)
        setHideNativeSchedule(group.state?.value?.hideNativeSchedule !== false)
      }, [groupKey])

      const disabled = state.writable === false || status === 'saving'
      const groupDisabled = disabled || group?.state?.writable === false

      // A catalog failure must not block saving: the three model fields fall
      // back to their plain text inputs in that case.
      const catalogReady = catalogState.status === 'ready' && catalogState.value !== null
      const entry = catalogReady ? modelEntry(catalogState.value, draft.provider, draft.model) : undefined
      const storedEffort = catalogReady ? effortEntry(entry, draft.reasoningEffort) : undefined

      const providerSet = cleanId(draft.provider) !== ''
      const modelSet = cleanId(draft.model) !== ''
      const effortSet = cleanId(draft.reasoningEffort) !== ''
      // Never claim "following the default" while half of a pair is saved.
      const modelLabel = providerSet && modelSet
        ? entry?.name ?? `${draft.provider}/${draft.model}`
        : providerSet ? t('catalog.providerNoModel', { provider: draft.provider })
          : modelSet ? t('catalog.noProviderModel', { model: draft.model })
            : t('catalog.followDeployment')
      const defaultEffortName = entry?.reasoning?.defaultEffort === undefined
        ? '' : effortName(entry, entry.reasoning.defaultEffort)
      const effortLabel = !effortSet
        ? (defaultEffortName === '' ? t('catalog.followModel') : t('catalog.followModelNamed', { name: defaultEffortName }))
        : storedEffort?.name ?? draft.reasoningEffort

      const warnings = []
      if (catalogReady) {
        if (providerSet !== modelSet) {
          warnings.push(t('warn.providerPair'))
        } else if (providerSet && entry === undefined) {
          warnings.push(t('warn.modelMissing'))
        }
        if (effortSet && entry !== undefined && storedEffort === undefined) {
          warnings.push(t('warn.effortMissing'))
        }
      }
      if (permissionUnknown(permissionState.value, draft.permissionPreset)) {
        warnings.push(t('warn.permissionMissing'))
      }

      const fieldByName = new Map(FIELDS.map((item) => [item[0], item]))

      const textField = (name) => {
        const [, labelKey, hintKey] = fieldByName.get(name)
        const label = t(labelKey)
        const hint = t(hintKey)
        return h('label', { key: name, style: fieldStyle },
          h('span', { style: styles.label }, label),
          h('input', {
            value: draft[name] ?? '',
            disabled,
            placeholder: hint,
            style: inputStyle,
            onChange: (event) => setDraft({ ...draft, [name]: event.target.value }),
          }),
          h('small', { style: styles.hint }, hint))
      }

      const modelField = () => h('div', { key: 'model', style: fieldStyle },
        h('span', { style: styles.label }, t('common.model')),
        h(Picker, {
          value: modelLabel,
          disabled,
          options: modelOptions(catalogState.value, draft),
          onSelect: (patch) => setDraft({ ...draft, ...patch }),
        }),
        h('small', { style: styles.hint },
          t('hint.model')))

      const effortField = () => h('div', { key: 'reasoningEffort', style: fieldStyle },
        h('span', { style: styles.label }, t('field.effortShort')),
        h(Picker, {
          value: effortLabel,
          disabled: disabled || entry?.reasoning === undefined,
          options: effortOptions(entry, draft.reasoningEffort),
          onSelect: (patch) => setDraft({ ...draft, ...patch }),
        }),
        h('small', { style: styles.hint }, entry === undefined
          ? t('hint.effortNeedsModel')
          : entry.reasoning === undefined ? t('hint.effortUnsupported') : t('hint.effortDefault')))

      const catalogNote = catalogState.status === 'error'
        ? h('div', { key: 'catalog-note', style: fieldStyle },
          h('p', { style: styles.warn }, t('catalog.modelError', { error: catalogState.error })),
          h('button', {
            type: 'button',
            disabled,
            style: { ...styles.button, alignSelf: 'flex-start' },
            onClick: () => {
              loadCatalog({ force: true })
            },
          }, t('catalog.reloadModels')))
        : h('p', { key: 'catalog-note', style: styles.note }, t('catalog.reloadingModels'))

      const submit = async (event) => {
        event.preventDefault()
        setStatus('saving')
        try {
          const ops = []
          for (const [field] of FIELDS) {
            const value = String(draft[field] ?? '').trim()
            ops.push(value === '' ? { op: 'unset', path: [field] } : { op: 'set', path: [field], value })
          }
          const acceptedWrite = await mutate(ops, state.revision)
          // One revision for both switches: two sequential writes would race
          // each other whenever the second one starts from the stale revision.
          const groupWrite = group === undefined
            ? true
            : await group.mutate([
              { op: 'set', path: ['allowGroup'], value: groupAllowed },
              { op: 'set', path: ['hideNativeSchedule'], value: hideNativeSchedule },
            ], group.state.revision)
          setStatus(acceptedWrite && groupWrite ? 'saved' : 'failed')
        } catch {
          setStatus('failed')
        }
      }

      const [, permissionLabelKey, permissionHintKey] = fieldByName.get('permissionPreset')

      return h('form', { onSubmit: submit, style: styles.form },
        showHeading ? h('h3', { style: styles.title }, t('settings.section')) : null,
        h('p', { style: styles.note }, t('settings.intro')),
        textField('cwd'),
        h('div', { key: 'permissionPreset', style: fieldStyle },
          h('span', { style: styles.label }, t(permissionLabelKey)),
          h(Picker, {
            value: permissionLabel(permissionState.value, draft.permissionPreset),
            disabled,
            options: permissionOptions(permissionState.value, draft.permissionPreset),
            onSelect: (patch) => setDraft({ ...draft, ...patch }),
          }),
          h('small', { style: styles.hint }, permissionState.error === null
            ? t(permissionHintKey)
            : t('catalog.permissionError', { error: permissionState.error }))),
        textField('agentPreset'),
        catalogReady ? modelField() : catalogNote,
        catalogReady ? null : textField('provider'),
        catalogReady ? null : textField('model'),
        catalogReady ? effortField() : textField('reasoningEffort'),
        warnings.length === 0
          ? null
          : h('div', { key: 'warnings', style: fieldStyle },
            ...warnings.map((warning, index) => h('p', { key: `warning:${index}`, style: styles.warn }, warning))),
        group === undefined ? null : h('div', { style: styles.groupBox },
          h('label', { style: styles.checkboxLabel },
            h('input', {
              type: 'checkbox',
              checked: groupAllowed,
              disabled: groupDisabled,
              onChange: (event) => setGroupAllowed(event.target.checked),
            }),
            t('settings.groupSwitch')),
          h('small', { style: styles.hint }, t('settings.groupSwitchHint')),
          h('label', { style: { ...styles.checkboxLabel, marginTop: '10px' } },
            h('input', {
              type: 'checkbox',
              checked: hideNativeSchedule,
              disabled: groupDisabled,
              onChange: (event) => setHideNativeSchedule(event.target.checked),
            }),
            t('settings.hideNativeSchedule')),
          h('small', { style: styles.hint }, t('settings.hideNativeScheduleHint'))),
        h('div', { style: styles.wrapRow },
          h('button', { type: 'submit', disabled, style: { ...styles.button, flex: 'none', whiteSpace: 'nowrap' } }, status === 'saving' ? t('common.saving') : t('common.save')),
          status === 'saved' ? h('span', { style: styles.hint }, t('settings.saved')) : null,
          status === 'failed' ? h('span', { style: styles.hint }, t('common.saveFailed')) : null))
    }

    /** Row page: the one-line summary plus the shared form. */
    function AgentSettings(props) {
      const { view, form } = props
      const state = form?.state
      if (view === 'summary') return h('span', null, describe(valuesOf(state)))
      if (form === undefined || state === undefined) return h('p', null, t('settings.noEditableConfig'))
      return h(AgentSettingsForm, { state, mutate: (ops, revision) => form.mutate(ops, revision) })
    }

    /** Page head: a button that opens the settings dialog. */
    function SettingsAction({ subject }) {
      const [open, setOpen] = React.useState(false)
      const controller = open ? agentFormController() : undefined
      const snapshot = useFormSnapshot(controller)
      const pluginController = open ? pluginFormController() : undefined
      const pluginSnapshot = useFormSnapshot(pluginController)

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [open])

      if (subject?.pkg?.name !== PACKAGE_NAME) return null

      const group = pluginController === undefined || pluginSnapshot?.status !== 'ready'
        ? undefined
        : { state: pluginSnapshot, mutate: (ops, revision) => pluginController.mutate(ops, revision) }

      let body
      if (controller === undefined) {
        body = h('p', { style: styles.note }, t('settings.notReady'))
      } else if (snapshot === undefined || snapshot.status === 'loading') {
        body = h('p', { style: styles.note }, t('common.loading'))
      } else if (snapshot.status === 'unavailable') {
        body = h('p', { style: styles.note }, t('settings.rowNotExposed'))
      } else {
        body = h(AgentSettingsForm, {
          state: snapshot,
          showHeading: false,
          group,
          mutate: (ops, revision) => controller.mutate(ops, revision),
        })
      }

      return h(React.Fragment, null,
        h('button', { type: 'button', style: styles.actionButton, onClick: () => setOpen(true) }, t('settings.button')),
        open
          ? h('div', { style: styles.overlay, onClick: () => setOpen(false) },
            h('div', {
              style: styles.dialog,
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': t('settings.dialogTitle'),
              onClick: (event) => event.stopPropagation(),
            },
            h('div', { style: styles.dialogHead },
              h('h3', { style: styles.title }, t('settings.pageTitle')),
              h('button', {
                type: 'button', 'aria-label': t('common.close'), title: t('common.close'), style: styles.close, onClick: () => setOpen(false),
              }, '×')),
            body))
          : null)
    }

    // ---- jobs page --------------------------------------------------------
    // The button lists every target's jobs through the owner-only Web routes;
    // grouping and the status→action rule stay here so they can be tested.

    const JOBS_PATH = '/imcron/jobs'
    const JOBS_ACTION_PATH = '/imcron/jobs/action'

    const JOB_STATUS_ORDER = Object.freeze(['active', 'paused', 'ended', 'failed'])
    const JOB_STATUS_LABELS = Object.freeze({
      active: 'jobs.status.running', paused: 'jobs.status.paused', ended: 'jobs.status.ended', failed: 'jobs.status.broken',
    })
    const JOB_STATUS_ACTIONS = Object.freeze({
      active: ['pause', 'delete'],
      paused: ['resume', 'delete'],
      ended: ['delete'],
      failed: ['delete'],
    })
    const JOB_ACTION_LABELS = Object.freeze({ pause: 'common.pause', resume: 'common.run', delete: 'common.delete' })
    const JOB_PAYLOAD_LABELS = Object.freeze({ notify: 'jobs.mode.notify', command: 'jobs.mode.command', agent: 'common.model' })

    function jobStatusOf(job) {
      if (job?.ended === true) return 'ended'
      if (job?.state === 'needs-rebind' || job?.state === 'invalid') return 'failed'
      return job?.enabled === false ? 'paused' : 'active'
    }

    function jobActions(status) {
      return JOB_STATUS_ACTIONS[status] ?? ['delete']
    }

    function createdAtOf(job) {
      const at = Date.parse(job?.createdAt ?? '')
      return Number.isFinite(at) ? at : 0
    }

    /** Targets → statuses → rows, newest first; pure, so the dialog stays thin. */
    function groupJobs(jobs) {
      const targets = new Map()
      for (const job of Array.isArray(jobs) ? jobs : []) {
        const target = job?.target ?? {}
        const key = `${target.channel ?? ''}:${target.targetId ?? ''}`
        let group = targets.get(key)
        if (group === undefined) {
          group = {
            key,
            channel: target.channel ?? '',
            targetId: target.targetId ?? '',
            botChatUid: target.botChatUid ?? '',
            label: target.label ?? '',
            jobs: [],
          }
          targets.set(key, group)
        }
        group.jobs.push(job)
      }
      return [...targets.values()].map((group) => {
        const byStatus = new Map()
        for (const job of group.jobs) {
          const status = jobStatusOf(job)
          const bucket = byStatus.get(status) ?? []
          bucket.push(job)
          byStatus.set(status, bucket)
        }
        return {
          key: group.key,
          channel: group.channel,
          targetId: group.targetId,
          botChatUid: group.botChatUid,
          label: group.label,
          total: group.jobs.length,
          statuses: JOB_STATUS_ORDER
            .filter((status) => byStatus.has(status))
            .map((status) => ({
              status,
              label: t(JOB_STATUS_LABELS[status]),
              jobs: (byStatus.get(status) ?? []).sort((left, right) =>
                createdAtOf(right) - createdAtOf(left)
                || String(left.id ?? '').localeCompare(String(right.id ?? ''))),
            })),
        }
      }).sort((left, right) =>
        String(left.label).localeCompare(String(right.label))
        || String(left.targetId).localeCompare(String(right.targetId)))
    }

    function jobActionErrorText(code) {
      if (code === 'unauthorized') return t('jobs.error.unauthorized')
      if (code === 'forbidden') return t('jobs.error.forbidden')
      if (code === 'not-found') return t('jobs.error.notFound')
      if (code === 'job-ended') return t('jobs.error.ended')
      if (code === 'job-needs-chat-repair') return t('jobs.error.needsResume')
      if (code === 'method-not-allowed') return t('jobs.error.badRequest')
      if (code === 'unavailable') return t('jobs.error.unavailable')
      return undefined
    }

    async function fetchJobs() {
      const response = await fetch(JOBS_PATH, {
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
      })
      const payload = await response.json().catch(() => null)
      if (response.ok !== true || payload?.ok !== true) {
        throw new Error(jobActionErrorText(payload?.code)
          ?? payload?.message ?? `HTTP ${response.status}`)
      }
      return Array.isArray(payload.jobs) ? payload.jobs : []
    }

    async function runJobAction(id, action) {
      const response = await fetch(JOBS_ACTION_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ id, action }),
      })
      const payload = await response.json().catch(() => null)
      if (response.ok !== true || payload?.ok !== true) {
        throw new Error(jobActionErrorText(payload?.code)
          ?? payload?.message ?? `HTTP ${response.status}`)
      }
    }

    function formatWhen(value) {
      const at = Date.parse(typeof value === 'string' ? value : '')
      if (!Number.isFinite(at)) return ''
      return new Date(at).toLocaleString('zh-CN', { hour12: false })
    }

    /** "3 天后" / "12 分钟前"; empty when the moment is missing or now. */
    function formatRelative(value, now = Date.now()) {
      const at = Date.parse(typeof value === 'string' ? value : '')
      if (!Number.isFinite(at)) return ''
      const delta = at - now
      const absolute = Math.abs(delta)
      if (absolute < 60_000) return ''
      const minutes = Math.round(absolute / 60_000)
      const text = minutes < 60 ? t('relative.minutes', { count: minutes })
        : minutes < 1440 ? t('relative.hours', { count: Math.round(minutes / 60) })
          : t('relative.days', { count: Math.round(minutes / 1440) })
      return delta > 0 ? t('relative.after', { text }) : t('relative.before', { text })
    }

    function formatDuration(ms) {
      // A notify turn can legitimately take 0 ms; showing "0 ms" reads like a
      // missing value, so leave the field out instead.
      if (!Number.isFinite(ms) || ms <= 0) return ''
      if (ms < 1000) return `${Math.round(ms)} ms`
      if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
      return t('duration.minutes', { count: Math.round(ms / 60_000) })
    }

    /** "仅在 08–22 点（Asia/Shanghai）" for a job with an active-hours window. */
    function describeActiveHours(hours) {
      if (hours === null || typeof hours !== 'object') return ''
      const start = Number(hours.start)
      const end = Number(hours.end)
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > 24) return ''
      const zone = typeof hours.timezone === 'string' && hours.timezone !== '' ? `（${hours.timezone}）` : ''
      return t('activeHours.range', { start, end, zone })
    }

    /** The owner's job list, grouped by target then status. */
    function JobsDialog({ onClose }) {
      const [state, setState] = React.useState({ status: 'loading', jobs: [], error: null })
      const [busy, setBusy] = React.useState(null)
      const [pendingDelete, setPendingDelete] = React.useState(null)
      const [actionError, setActionError] = React.useState(null)

      const refresh = async () => {
        setState((current) => ({ ...current, status: 'loading', error: null }))
        try {
          setState({ status: 'ready', jobs: await fetchJobs(), error: null })
        } catch (error) {
          setState({ status: 'error', jobs: [], error: String(error?.message ?? error) })
        }
      }

      React.useEffect(() => {
        let alive = true
        fetchJobs()
          .then((jobs) => {
            if (alive) setState({ status: 'ready', jobs, error: null })
          })
          .catch((error) => {
            if (alive) setState({ status: 'error', jobs: [], error: String(error?.message ?? error) })
          })
        return () => {
          alive = false
        }
      }, [])

      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [onClose])

      const act = async (job, action) => {
        setActionError(null)
        setBusy(`${job.id}:${action}`)
        try {
          await runJobAction(job.id, action)
          setPendingDelete(null)
          await refresh()
        } catch (error) {
          setActionError(String(error?.message ?? error))
        } finally {
          setBusy(null)
        }
      }

      const actionButtons = (job, status) => jobActions(status).map((action) => {
        if (action === 'delete' && pendingDelete === job.id) {
          return h(React.Fragment, { key: action },
            h('button', {
              type: 'button',
              style: styles.dangerButton,
              disabled: busy !== null,
              onClick: () => act(job, 'delete'),
            }, t('common.confirmDelete')),
            h('button', {
              type: 'button',
              style: styles.smallButton,
              disabled: busy !== null,
              onClick: () => setPendingDelete(null),
            }, t('common.cancel')))
        }
        return h('button', {
          key: action,
          type: 'button',
          style: action === 'delete' ? styles.dangerButton : styles.smallButton,
          disabled: busy !== null,
          onClick: () => {
            setActionError(null)
            if (action === 'delete') setPendingDelete(job.id)
            else act(job, action)
          },
        }, busy === `${job.id}:${action}` ? t('common.working') : t(JOB_ACTION_LABELS[action]))
      })

      const row = (job, status) => {
        const preview = typeof job.payloadPreview === 'string' ? job.payloadPreview.trim() : ''
        const previewText = preview === '' ? ''
          : job.payloadKind === 'notify' ? `“${preview}”`
            : job.payloadKind === 'command' ? t('jobs.previewScript', { preview })
              : t('jobs.previewPrompt', { preview })
        const nextRelative = job.nextRunAt === undefined ? '' : formatRelative(job.nextRunAt)
        const metaLine = [
          job.schedule,
          job.nextRunAt === undefined ? '' : t('jobs.next', { when: formatWhen(job.nextRunAt), relative: nextRelative === '' ? '' : t('common.inParens', { text: nextRelative }) }),
          job.maxRuns === undefined ? '' : t('jobs.budget', { done: job.runsDone ?? 0, max: job.maxRuns }),
        ].filter((part) => part !== '').join(' · ')
        const lastLine = job.lastRunAt === undefined
          ? t('jobs.neverRan')
          : [
            t('jobs.last', { when: formatWhen(job.lastRunAt) }),
            job.lastResult === undefined ? '' : job.lastResult,
            job.lastDurationMs === undefined ? '' : formatDuration(job.lastDurationMs),
            job.lastDeliver === undefined ? '' : t('jobs.lastDeliver', { status: job.lastDeliver }),
            job.lastError === undefined ? '' : t('jobs.lastError', { error: job.lastError }),
          ].filter((part) => part !== '').join(' · ')
        const contextLine = [
          t('jobs.policy', { policy: job.deliver ?? 'always' }),
          describeActiveHours(job.activeHours),
          job.createdAt === undefined ? '' : t('jobs.created', { when: formatWhen(job.createdAt) }),
          job.endedAt === undefined ? '' : t('jobs.ended', { when: formatWhen(job.endedAt) }),
        ].filter((part) => part !== '').join(' · ')
        return h('div', { key: job.id, style: styles.jobRow },
          h('div', { style: styles.jobMain },
            h('div', { style: styles.jobTitle },
              h('span', null, `⏰ ${job.name || job.id}`),
              h('span', { style: styles.badge }, JOB_PAYLOAD_LABELS[job.payloadKind] === undefined
                ? (job.payloadKind ?? t('common.unknown'))
                : t(JOB_PAYLOAD_LABELS[job.payloadKind])),
              job.inflight === true ? h('span', { style: styles.badge }, t('jobs.status.executing')) : null,
              status === 'failed' && job.state !== undefined
                ? h('span', { style: styles.badge }, job.state === 'needs-rebind' ? t('jobs.state.needsRebind') : t('jobs.state.invalid'))
                : null),
            previewText === '' ? null : h('div', { style: styles.jobPreview, title: previewText }, previewText),
            h('div', { style: styles.jobMeta }, metaLine),
            h('div', { style: styles.jobMeta }, lastLine),
            h('div', { style: styles.jobMeta }, contextLine),
            h('div', { style: styles.jobMeta }, job.id)),
          h('div', { style: styles.jobActions }, ...actionButtons(job, status)))
      }

      const groups = groupJobs(state.jobs)
      return h('div', { style: styles.overlay, onClick: onClose },
        h('div', {
          style: styles.dialog,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('jobs.title'),
          onClick: (event) => event.stopPropagation(),
        },
        h('div', { style: styles.dialogHead },
          h('div', { style: styles.row },
            h('h3', { style: styles.title }, t('jobs.title')),
            h('button', {
              type: 'button',
              style: styles.smallButton,
              disabled: state.status === 'loading',
              onClick: refresh,
            }, state.status === 'loading' ? t('common.refreshing') : t('common.refresh'))),
          h('button', {
            type: 'button', 'aria-label': t('common.close'), title: t('common.close'), style: styles.close, onClick: onClose,
          }, '×')),
        h('p', { style: styles.note }, t('jobs.intro')),
        state.status === 'error' ? h('p', { style: styles.warn }, t('common.readFailed', { error: state.error })) : null,
        actionError === null ? null : h('p', { style: styles.warn }, actionError),
        state.status === 'ready' && groups.length === 0 ? h('p', { style: styles.note }, t('jobs.empty')) : null,
        ...groups.map((group) => h('section', { key: group.key, style: styles.targetGroup },
          h('div', { style: styles.targetHead },
            t('jobs.groupTitle', { channel: group.channel || t('common.unknownChannel'), label: group.label || group.targetId || t('common.unknownTarget') }),
            h('span', { style: styles.hint }, t(group.total === 1 ? 'jobs.groupCountOne' : 'jobs.groupCount', { count: group.total }))),
          h('div', { style: styles.jobMeta }, t('jobs.botChatUid', { id: group.botChatUid || group.targetId || t('common.unknownValue') })),
          ...group.statuses.map((bucket) => h('div', { key: bucket.status, style: styles.statusGroup },
            h('div', { style: styles.statusHead }, `${bucket.label}（${bucket.jobs.length}）`),
            ...bucket.jobs.map((job) => row(job, bucket.status))))))))
    }

    const TARGETS_PATH = '/imcron/targets'
    const TARGET_ACTION_PATH = '/imcron/targets/settings'

    const TARGET_FIELD_LABELS = Object.freeze({
      cwd: 'field.cwd',
      agentPreset: 'agentPreset',
      provider: 'field.provider',
      model: 'common.model',
      reasoningEffort: 'field.effortShort',
      permissionPreset: 'permission.label',
    })

    const TARGET_ERRORS = Object.freeze({
      'bad-target': 'error.missingTarget',
      'bad-settings': 'error.badTarget',
      'unknown-setting': 'error.unknownSetting',
      'setting-too-long': 'error.settingTooLong',
      'label-too-long': 'error.labelTooLong',
      'dir-conflict': 'error.dirClaimed',
      'marker-invalid': 'error.markerCorrupt',
      'marker-unreadable': 'error.markerUnreadable',
      'script-dir-unavailable': 'error.scriptDirUnavailable',
      'bad-action': 'error.badAction',
    })

    function targetErrorText(code) {
      const key = typeof code === 'string' ? TARGET_ERRORS[code] : undefined
      return key === undefined ? null : t(key)
    }

    async function readTargetPayload(response) {
      const payload = await response.json().catch(() => null)
      if (response.ok !== true || payload?.ok !== true) {
        throw new Error(targetErrorText(payload?.code) ?? payload?.detail ?? payload?.message ?? `HTTP ${response.status}`)
      }
      return payload
    }

    async function fetchTargets() {
      const response = await fetch(TARGETS_PATH, {
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
      })
      const payload = await readTargetPayload(response)
      return Array.isArray(payload.targets) ? payload.targets : []
    }

    async function runTargetAction(body) {
      const response = await fetch(TARGET_ACTION_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
      return await readTargetPayload(response)
    }

    /** One line that identifies the chat behind a target. */
    function sourceSummary(info) {
      if (info === null || typeof info !== 'object') return ''
      const chatType = info.chatType === 'dm' ? t('chat.dm') : info.chatType === 'group' ? t('chat.group') : info.chatType
      return [info.channel, info.conversationKey, chatType, info.senderName]
        .filter((part) => typeof part === 'string' && part !== '')
        .join(' · ')
    }

    function inheritedHint(effective, name) {
      const value = effective?.[name]
      return t('targets.inheritedHint', { value: typeof value === 'string' && value !== '' ? value : t('common.notSet') })
    }

    /** Editor for one initialised target. Opens in its own window. */
    function TargetEditor({ row, onChanged, onClose }) {
      const [draft, setDraft] = React.useState(() => ({ ...row.settings, label: row.label }))
      const [allowGroup, setAllowGroup] = React.useState(row.settings.allowGroup === true)
      const [allowGroupScript, setAllowGroupScript] = React.useState(row.settings.allowGroupScript === true)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [notice, setNotice] = React.useState('')
      const catalogState = useModelCatalog()
      const permissionState = usePermissionCatalog()

      // Only switching to another target resets the form: saving, and toggling
      // the script directory, must leave whatever the user is typing alone.
      React.useEffect(() => {
        setDraft({ ...row.settings, label: row.label })
        setAllowGroup(row.settings.allowGroup === true)
        setAllowGroupScript(row.settings.allowGroupScript === true)
      }, [row.key])

      // The switch only means something in a group: a DM has no other members to
      // protect. Entries saved before `chatSourceInfo` existed keep showing it
      // rather than silently hide a value someone may have set through the API.
      const groupScriptVisible = row.sourceInfo?.chatType == null || row.sourceInfo.chatType === 'group'

      const effective = row.effective ?? {}
      const catalogReady = catalogState.status === 'ready' && catalogState.value !== null
      const entry = catalogReady ? modelEntry(catalogState.value, draft.provider, draft.model) : undefined
      const providerSet = cleanId(draft.provider) !== ''
      const modelSet = cleanId(draft.model) !== ''
      const modelLabel = providerSet && modelSet
        ? entry?.name ?? `${draft.provider}/${draft.model}`
        : providerSet ? t('catalog.providerNoModel', { provider: draft.provider })
          : modelSet ? t('catalog.noProviderModel', { model: draft.model })
            : t('targets.followGeneral')

      const run = async (body, message) => {
        setBusy(true)
        setError(null)
        setNotice('')
        try {
          await runTargetAction({ botId: row.botId, targetId: row.targetId, channel: row.channel, botChatUid: row.botChatUid, ...body })
          // Refresh the list underneath but keep this window open.
          await onChanged()
          setNotice(message)
          return true
        } catch (failure) {
          setError(String(failure?.message ?? failure))
          return false
        } finally {
          setBusy(false)
        }
      }

      const submit = async (event) => {
        event.preventDefault()
        const settings = {}
        for (const name of Object.keys(TARGET_FIELD_LABELS)) settings[name] = String(draft[name] ?? '').trim()
        await run({ action: 'save', label: String(draft.label ?? ''), allowGroup, allowGroupScript, settings }, t('targets.saved'))
      }

      const textField = (name, hint) => h('label', { key: name, style: styles.field },
        h('span', { style: styles.label }, TARGET_FIELD_LABELS[name] === 'agentPreset' ? 'Agent preset' : t(TARGET_FIELD_LABELS[name])),
        h('input', {
          value: draft[name] ?? '',
          disabled: busy,
          placeholder: inheritedHint(effective, name),
          style: styles.input,
          onChange: (event) => setDraft({ ...draft, [name]: event.target.value }),
        }),
        hint === undefined ? null : h('small', { style: styles.hint }, hint))

      return h('form', { onSubmit: submit, style: styles.form },
        h('label', { style: styles.field },
          h('span', { style: styles.label }, 'label'),
          h('input', {
            value: draft.label ?? '',
            disabled: busy,
            style: styles.input,
            onChange: (event) => setDraft({ ...draft, label: event.target.value }),
          }),
          h('small', { style: styles.hint }, t('targets.labelHint'))),
        textField('cwd', t('targets.cwdHint')),
        h('div', { key: 'permission', style: styles.field },
          h('span', { style: styles.label }, t('field.permission')),
          h(Picker, {
            value: permissionLabel(permissionState.value, draft.permissionPreset, t('targets.followGeneral')),
            disabled: busy,
            options: permissionOptions(permissionState.value, draft.permissionPreset, t('targets.followGeneral')),
            onSelect: (patch) => setDraft({ ...draft, ...patch }),
          }),
          h('small', { style: styles.hint }, inheritedHint(effective, 'permissionPreset'))),
        textField('agentPreset', t('targets.presetHint')),
        catalogReady
          ? h('div', { key: 'model', style: styles.field },
            h('span', { style: styles.label }, t('common.model')),
            h(Picker, {
              value: modelLabel,
              disabled: busy,
              options: modelOptions(catalogState.value, draft, t('targets.followGeneral')),
              onSelect: (patch) => setDraft({ ...draft, ...patch }),
            }),
            h('small', { style: styles.hint }, inheritedHint(effective, 'provider')))
          : h(React.Fragment, null, textField('provider'), textField('model')),
        catalogReady
          ? h('div', { key: 'effort', style: styles.field },
            h('span', { style: styles.label }, t('field.effortShort')),
            h(Picker, {
              value: cleanId(draft.reasoningEffort) === ''
                ? t('targets.followGeneralModel')
                : effortName(entry, draft.reasoningEffort),
              disabled: busy || entry?.reasoning === undefined,
              options: effortOptions(entry, draft.reasoningEffort, t('targets.followGeneralModel')),
              onSelect: (patch) => setDraft({ ...draft, ...patch }),
            }))
          : textField('reasoningEffort'),
        h('div', { key: 'allowGroup', style: styles.field },
          h('label', { style: styles.checkboxLabel },
            h('input', {
              type: 'checkbox',
              checked: allowGroup,
              disabled: busy,
              onChange: (event) => setAllowGroup(event.target.checked),
            }),
            t('targets.allowGroup')),
          h('small', { style: styles.hint }, t('targets.allowGroupHint'))),
        groupScriptVisible
          ? h('div', { key: 'allowGroupScript', style: styles.field },
            h('label', { style: styles.checkboxLabel },
              h('input', {
                type: 'checkbox',
                checked: allowGroupScript,
                disabled: busy,
                onChange: (event) => setAllowGroupScript(event.target.checked),
              }),
              t('targets.allowGroupScript')),
            h('small', { style: styles.hint }, t('targets.allowGroupScriptHint')))
          : null,
        h('div', { key: 'scriptDir', style: styles.field },
          h('span', { style: styles.label }, t('targets.scriptDir')),
          h('small', { style: styles.hint }, row.hasOwnScriptDir
            ? t('targets.scriptDirOwnLong', { dir: row.scriptDir, missing: row.scriptDirMissing === true ? t('targets.scriptDirMissing') : '' })
            : t('targets.scriptDirSharedHint')),
          h('div', { style: styles.wrapRow },
            h('button', {
              type: 'button',
              style: { ...styles.smallButton, flex: 'none', whiteSpace: 'nowrap' },
              disabled: busy,
              onClick: () => { void run({ action: 'save', enableScriptDir: true }, t('targets.scriptDirEnabled')) },
            }, row.hasOwnScriptDir ? (row.scriptDirMissing === true ? t('targets.scriptDirRebuild') : t('targets.scriptDirRebuildOrEnabled')) : t('targets.scriptDirEnable')),
            row.hasOwnScriptDir
              ? h('button', {
                type: 'button',
                style: { ...styles.smallButton, flex: 'none', whiteSpace: 'nowrap' },
                disabled: busy,
                onClick: () => { void run({ action: 'save', enableScriptDir: false }, t('targets.scriptDirRestored')) },
              }, t('targets.scriptDirRestore'))
              : null),
          h('small', { style: styles.hint }, t('targets.scriptDirWarning'))),
        error === null ? null : h('p', { style: styles.warn }, t('common.saveFailedDetail', { error })),
        notice === '' ? null : h('p', { style: styles.hint }, notice),
        h('div', { style: styles.wrapRow },
          h('button', { type: 'submit', style: { ...styles.button, flex: 'none', whiteSpace: 'nowrap' }, disabled: busy }, busy ? t('common.saving') : t('common.save')),
          h('button', {
            type: 'button',
            style: { ...styles.dangerButton, padding: '6px 14px', fontSize: '13px', flex: 'none', whiteSpace: 'nowrap' },
            disabled: busy,
            // Restoring deletes the entry, so there is nothing left to edit: close
            // the window instead of leaving the old draft in place. Without this a
            // chat that still has tasks keeps its row (read-only) and a stray
            // "save" would write the deleted settings back.
            onClick: () => { void run({ action: 'restore' }, '').then((ok) => { if (ok) onClose?.() }) },
          }, t('targets.restore')),
          h('small', { style: styles.wrapHint }, t('targets.restoreHint'))))
    }

    function TargetsDialog({ onClose }) {
      const [state, setState] = React.useState({ status: 'loading', targets: [], error: null })
      const [refreshing, setRefreshing] = React.useState(false)
      const [editingKey, setEditingKey] = React.useState(null)

      const refresh = async () => {
        setRefreshing(true)
        try {
          const targets = await fetchTargets()
          setState({ status: 'ready', targets, error: null })
          return targets
        } catch (error) {
          setState({ status: 'error', targets: [], error: String(error?.message ?? error) })
          return []
        } finally {
          setRefreshing(false)
        }
      }

      React.useEffect(() => {
        let alive = true
        fetchTargets()
          .then((targets) => { if (alive) setState({ status: 'ready', targets, error: null }) })
          .catch((error) => { if (alive) setState({ status: 'error', targets: [], error: String(error?.message ?? error) }) })
        return () => { alive = false }
      }, [])

      // Escape closes the inner window first, then the list.
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          if (editingKey !== null) {
            setEditingKey(null)
            return
          }
          onClose()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [editingKey, onClose])

      // "Restore inheritance" removes the row: close the window it was in.
      React.useEffect(() => {
        if (editingKey === null) return
        if (!state.targets.some((row) => row.key === editingKey)) setEditingKey(null)
      }, [state.targets, editingKey])

      const editingRow = editingKey === null
        ? null
        : state.targets.find((row) => row.key === editingKey) ?? null

      return h(React.Fragment, null,
        h('div', { style: styles.overlay, onClick: onClose },
          h('div', {
            style: styles.dialog,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('targets.title'),
            onClick: (event) => event.stopPropagation(),
          },
          h('div', { style: styles.dialogHead },
            h('div', { style: styles.row },
              h('h3', { style: styles.title }, t('targets.title')),
              h('button', {
                type: 'button',
                style: styles.smallButton,
                disabled: refreshing,
                onClick: refresh,
              }, refreshing ? t('common.refreshing') : t('common.refresh'))),
            h('button', { type: 'button', 'aria-label': t('common.close'), title: t('common.close'), style: styles.close, onClick: onClose }, '×')),
          h('p', { style: styles.note }, t('targets.intro')),
          state.status === 'error' ? h('p', { style: styles.warn }, t('common.readFailed', { error: state.error })) : null,
          state.status === 'ready' && state.targets.length === 0
            ? h('p', { style: styles.note }, t('targets.empty'))
            : null,
          ...state.targets.map((row) => h('section', { key: row.key, style: styles.targetGroup },
            h('div', { style: styles.targetHead },
              t('targets.rowTitle', { channel: row.channel || t('common.unknownChannel'), label: row.label }),
              h('span', { style: styles.badge }, row.initialized ? t('targets.badge.own') : t('targets.badge.inherit')),
              h('span', { style: styles.hint }, t(row.jobCount === 1 ? 'targets.countOne' : 'targets.count', { count: row.jobCount }))),
            h('div', { style: styles.jobMeta }, `botChatUid：${row.botChatUid || row.targetId}`),
            row.sourceInfo === null
              ? null
              : h('div', { style: styles.jobMeta }, sourceSummary(row.sourceInfo)),
            row.initialized === false
              ? h('p', { style: styles.note }, t('targets.noOwnConfig'))
              : h('div', { style: styles.wrapRow },
                h('button', {
                  type: 'button',
                  style: { ...styles.smallButton, flex: 'none', whiteSpace: 'nowrap' },
                  onClick: () => setEditingKey(row.key),
                }, t('targets.edit')),
                h('span', { style: styles.wrapHint }, row.hasOwnScriptDir ? t('targets.scriptDirOwn', { dir: row.scriptDir }) : t('targets.scriptDirShared'))))))),
        editingRow === null ? null : h('div', {
          style: { ...styles.overlay, zIndex: 1010 },
          onClick: () => setEditingKey(null),
        },
        h('div', {
          style: styles.dialog,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('targets.dialogTitle', { label: editingRow.label }),
          onClick: (event) => event.stopPropagation(),
        },
        h('div', { style: styles.dialogHead },
          h('div', { style: styles.dialogHeadMain },
            h('h3', { style: styles.title }, editingRow.label || editingRow.targetId),
            h('div', { style: styles.dialogMeta }, editingRow.botChatUid || editingRow.targetId)),
          h('button', {
            type: 'button', 'aria-label': t('common.close'), title: t('common.close'), style: styles.close, onClick: () => setEditingKey(null),
          }, '×')),
        h(TargetEditor, { row: editingRow, onChanged: refresh, onClose: () => setEditingKey(null) }))))
    }

    /** Page head: a button that opens the per-chat settings dialog. */
    function TargetsAction({ subject }) {
      const [open, setOpen] = React.useState(false)
      if (subject?.pkg?.name !== PACKAGE_NAME) return null
      return h(React.Fragment, null,
        h('button', { type: 'button', style: styles.actionButton, onClick: () => setOpen(true) }, t('targets.title')),
        open ? h(TargetsDialog, { onClose: () => setOpen(false) }) : null)
    }

    /** Page head: a button that opens the job list. */
    function JobsAction({ subject }) {
      const [open, setOpen] = React.useState(false)
      if (subject?.pkg?.name !== PACKAGE_NAME) return null
      return h(React.Fragment, null,
        h('button', { type: 'button', style: styles.actionButton, onClick: () => setOpen(true) }, t('jobs.button')),
        open ? h(JobsDialog, { onClose: () => setOpen(false) }) : null)
    }

    return {
      inject: ['slots', 'remote'],
      apply(ctx) {
        clientCtx = ctx
        // Follow the GUI language: register our copy with the host locale service.
        // It may load after this plugin, and a profile without it keeps Chinese.
        if (typeof ctx.inject === 'function') {
          ctx.inject(['locale'], (scope) => {
            try {
              localeService = scope.locale
              const register = () => scope.locale.register('imcron', STRINGS)
              if (typeof scope.effect === 'function') {
                scope.effect(() => {
                  const dispose = register()
                  return () => { localeService = null; dispose() }
                })
              } else {
                register()
              }
            } catch {
              localeService = null
            }
          })
        }
        followCatalogEvents(ctx)
        ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
          name: 'plugins.detail.actions',
          id: 'dsh-im-cron-settings',
          order: 20,
        }, SettingsAction))
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'dsh-im-cron#im-cron-agent',
        }, AgentSettings))
        ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
          name: 'plugins.detail.actions',
          id: 'dsh-im-cron-targets',
          order: 25,
        }, TargetsAction))
        ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
          name: 'plugins.detail.actions',
          id: 'dsh-im-cron-jobs',
          order: 30,
        }, JobsAction))
      },
      /** Test seam: the pure catalog helpers, exercised by test/client.test.js. */
      internals: Object.freeze({
        FIELDS,
        STRINGS,
        t,
        remoteService,
        fetchCatalog,
        fetchPermissionCatalog,
        normalizeCatalog,
        modelEntry,
        effortEntry,
        effortName,
        modelOptions,
        effortOptions,
        normalizePermissionCatalog,
        permissionOptions,
        permissionLabel,
        permissionUnknown,
        jobStatusOf,
        jobActions,
        groupJobs,
        formatRelative,
        formatDuration,
        describeActiveHours,
        sourceSummary,
        targetErrorText,
        TARGET_FIELD_LABELS,
        optionStyle,
      }),
    }
  },
})
