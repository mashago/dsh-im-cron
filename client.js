/**
 * Plugins-page controls for the `im-cron-agent` settings (Web → 插件 → dsh-im-cron).
 *
 * Hand-written client module. The bundle page renders the whole README above
 * its configuration section, so an inline form there would sit far down the
 * page. Instead a "配置任务会话" button joins the page head actions
 * (`plugins.detail.actions`) and opens the six fields in a dialog. The row page
 * (`plugins.row.config`) keeps the same form inline.
 *
 * Both surfaces read the row's client form controller through the
 * `configForms` service. Saves write the profile patch, and the Loader commits
 * volatile values in place, so the next agent task run sees the change without
 * a restart.
 *
 * The provider / model / reasoning-effort fields are chosen from the Host's
 * model catalog (`session/modelCatalog`) as one grouped menu plus an effort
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

    const FIELDS = [
      ['cwd', '工作目录', '默认 = 插件目录下的 agent/（通常 ~/.dsh/im-cron/agent）'],
      ['agentPreset', 'Agent preset', '默认 = 部署默认 preset（通常是 standard）'],
      ['provider', '模型提供方', '默认 = 部署默认模型路由'],
      ['model', '模型', '默认 = 部署默认模型'],
      ['reasoningEffort', '推理等级', '默认 = provider 默认档'],
      ['permissionPreset', '任务会话权限档', '默认 = 部署默认权限档'],
    ]

    /** Offered when the deployment's permission catalog cannot be read. */
    const FALLBACK_PERMISSION_OPTIONS = Object.freeze([
      { value: 'workspace-write', name: 'workspace-write（沙箱内，需审批）', description: '无人值守时会挂到超时' },
      { value: 'danger-full-access', name: 'danger-full-access（无沙箱，不审批）' },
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
      targetHead: { fontSize: '13px', fontWeight: 600 },
      statusGroup: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px' },
      statusHead: { fontSize: '12px', opacity: 0.7 },
      jobRow: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
        padding: '8px 10px', borderRadius: '8px',
        border: '1px solid color-mix(in srgb, CanvasText 10%, transparent)',
      },
      jobMain: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 },
      jobTitle: { fontSize: '13px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      jobMeta: { fontSize: '12px', opacity: 0.7 },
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
      button: { padding: '6px 14px', borderRadius: '6px', border: '1px solid var(--dsh-border, #c9ced6)', cursor: 'pointer' },
      title: { margin: 0, fontSize: '15px' },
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
      dialogHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginBottom: '6px' },
      groupBox: {
        marginTop: '18px', paddingTop: '16px', display: 'flex', flexDirection: 'column', gap: '6px',
        borderTop: '1px solid var(--dsh-border, #c9ced6)',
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
      if (value.permissionPreset) parts.push(`权限档=${value.permissionPreset}`)
      return parts.length === 0 ? '默认（跟随部署配置）' : parts.join(' · ')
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
    function modelOptions(catalog, draft) {
      const followDefault = {
        kind: 'option',
        key: 'model:default',
        label: '跟随部署默认',
        description: '由部署的默认模型决定',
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
          label: `${failure.name}（目录读取失败）`,
          ...(failure.message === '' ? {} : { description: failure.message }),
          disabled: true,
        })
      }
      return options
    }

    /** Menu rows for the effort picker; only the selected model's levels appear. */
    function effortOptions(entry, effort) {
      const current = cleanId(effort)
      const defaultName = effortName(entry, entry?.reasoning?.defaultEffort)
      const options = [{
        kind: 'option',
        key: 'effort:default',
        label: '跟随模型默认',
        description: defaultName === '' ? '使用模型或服务提供方的默认强度' : `当前模型默认：${defaultName}`,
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

    async function fetchCatalog(ctx) {
      // `remote` and `remote.session` are declared in this plugin's inject list:
      // Cordis rejects reading a service face off another service without it.
      const session = ctx?.remote?.session
      if (typeof session?.modelCatalog !== 'function') {
        throw new Error('当前 DSH 没有模型目录接口（session/modelCatalog）')
      }
      const response = await session.modelCatalog()
      if (response !== null && typeof response === 'object' && response.ok === false) {
        const code = response.error?.code ?? 'catalog-failed'
        const message = response.error?.message ?? '模型目录读取失败'
        throw new Error(`${code}: ${message}`)
      }
      const value = response !== null && typeof response === 'object' && response.ok === true
        ? response.value : response
      const catalog = normalizeCatalog(value)
      if (catalog.groups.length === 0) throw new Error('模型目录为空（没有可用的模型提供方）')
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
    function permissionOptions(catalog, current) {
      const source = Array.isArray(catalog?.options) && catalog.options.length > 0
        ? catalog.options : FALLBACK_PERMISSION_OPTIONS
      const currentId = cleanId(current)
      const defaultOption = source.find((option) => option.value === catalog?.defaultPreset)
      const options = [{
        kind: 'option',
        key: 'permission:default',
        label: '跟随部署默认',
        description: defaultOption === undefined ? '由部署的默认权限档决定' : `部署默认：${defaultOption.name}`,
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
    function permissionLabel(catalog, current) {
      const currentId = cleanId(current)
      if (currentId === '') return '跟随部署默认'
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
      const api = ctx?.get?.('remote.permissionPresets')
      if (typeof api?.catalog !== 'function') {
        throw new Error('当前 DSH 没有权限目录接口（permissionPresets.catalog）')
      }
      const result = await api.catalog()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const code = result.error?.code ?? 'catalog-failed'
        const message = result.error?.message ?? '权限目录读取失败'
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
      const groupKey = JSON.stringify(group?.state?.value?.allowGroup ?? null)
      const [draft, setDraft] = React.useState(accepted)
      const [groupAllowed, setGroupAllowed] = React.useState(() => group?.state?.value?.allowGroup === true)
      const [status, setStatus] = React.useState('idle')
      const catalogState = useModelCatalog()
      const permissionState = usePermissionCatalog()

      React.useEffect(() => {
        setDraft(valuesOf(state))
      }, [acceptedKey])

      React.useEffect(() => {
        if (group !== undefined) setGroupAllowed(group.state?.value?.allowGroup === true)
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
        : providerSet ? `${draft.provider}/（未选模型）`
          : modelSet ? `（未选提供方）/${draft.model}`
            : '跟随部署默认'
      const defaultEffortName = entry?.reasoning?.defaultEffort === undefined
        ? '' : effortName(entry, entry.reasoning.defaultEffort)
      const effortLabel = !effortSet
        ? (defaultEffortName === '' ? '跟随模型默认' : `跟随模型默认（${defaultEffortName}）`)
        : storedEffort?.name ?? draft.reasoningEffort

      const warnings = []
      if (catalogReady) {
        if (providerSet !== modelSet) {
          warnings.push('模型与提供方需成对设置；当前只填了一个，运行时会被忽略。')
        } else if (providerSet && entry === undefined) {
          warnings.push('当前保存的模型不在目录里（provider 可能已下线），请重选或改为跟随部署默认。')
        }
        if (effortSet && entry !== undefined && storedEffort === undefined) {
          warnings.push('当前保存的思考强度不在该模型的可选范围，请重选或留空。')
        }
      }
      if (permissionUnknown(permissionState.value, draft.permissionPreset)) {
        warnings.push('当前保存的权限档不在部署预设表里（可能改名或已移除），请重选。')
      }

      const fieldByName = new Map(FIELDS.map((item) => [item[0], item]))

      const textField = (name) => {
        const [, label, hint] = fieldByName.get(name)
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
        h('span', { style: styles.label }, '模型'),
        h(Picker, {
          value: modelLabel,
          disabled,
          options: modelOptions(catalogState.value, draft),
          onSelect: (patch) => setDraft({ ...draft, ...patch }),
        }),
        h('small', { style: styles.hint },
          '默认 = 跟随部署默认模型。换模型会把思考强度重置为「跟随模型默认」。'))

      const effortField = () => h('div', { key: 'reasoningEffort', style: fieldStyle },
        h('span', { style: styles.label }, '思考强度'),
        h(Picker, {
          value: effortLabel,
          disabled: disabled || entry?.reasoning === undefined,
          options: effortOptions(entry, draft.reasoningEffort),
          onSelect: (patch) => setDraft({ ...draft, ...patch }),
        }),
        h('small', { style: styles.hint }, entry === undefined
          ? '先选择模型，再设置思考强度。'
          : entry.reasoning === undefined ? '该模型未提供可调的思考强度。' : '默认 = 跟随模型默认强度。'))

      const catalogNote = catalogState.status === 'error'
        ? h('div', { key: 'catalog-note', style: fieldStyle },
          h('p', { style: styles.warn }, `模型目录读取失败：${catalogState.error}。可手填下方字段，或点重试。`),
          h('button', {
            type: 'button',
            disabled,
            style: { ...styles.button, alignSelf: 'flex-start' },
            onClick: () => {
              loadCatalog({ force: true })
            },
          }, '重新读取模型目录'))
        : h('p', { key: 'catalog-note', style: styles.note }, '正在读取模型目录…（可先手填）')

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
          const groupWrite = group === undefined
            ? true
            : await group.mutate([{ op: 'set', path: ['allowGroup'], value: groupAllowed }], group.state.revision)
          setStatus(acceptedWrite && groupWrite ? 'saved' : 'failed')
        } catch {
          setStatus('failed')
        }
      }

      const [, permissionFieldLabel, permissionHint] = fieldByName.get('permissionPreset')

      return h('form', { onSubmit: submit, style: styles.form },
        showHeading ? h('h3', { style: styles.title }, 'agent 任务会话') : null,
        h('p', { style: styles.note }, '保存后下一次任务执行即生效：模型 / 思考强度 / 权限档原地生效；只有 cwd、preset 或改回「跟随部署默认」会重建会话。任务模型不会改动部署默认模型。留空 = 使用下方标注的默认值。'),
        textField('cwd'),
        textField('agentPreset'),
        catalogReady ? modelField() : catalogNote,
        catalogReady ? null : textField('provider'),
        catalogReady ? null : textField('model'),
        catalogReady ? effortField() : textField('reasoningEffort'),
        warnings.length === 0
          ? null
          : h('div', { key: 'warnings', style: fieldStyle },
            ...warnings.map((warning, index) => h('p', { key: `warning:${index}`, style: styles.warn }, warning))),
        h('div', { key: 'permissionPreset', style: fieldStyle },
          h('span', { style: styles.label }, permissionFieldLabel),
          h(Picker, {
            value: permissionLabel(permissionState.value, draft.permissionPreset),
            disabled,
            options: permissionOptions(permissionState.value, draft.permissionPreset),
            onSelect: (patch) => setDraft({ ...draft, ...patch }),
          }),
          h('small', { style: styles.hint }, permissionState.error === null
            ? permissionHint
            : `权限目录读取失败：${permissionState.error}（显示的是内置回退列表）`)),
        group === undefined ? null : h('div', { style: styles.groupBox },
          h('label', { style: styles.checkboxLabel },
            h('input', {
              type: 'checkbox',
              checked: groupAllowed,
              disabled: groupDisabled,
              onChange: (event) => setGroupAllowed(event.target.checked),
            }),
            '允许在群聊里使用定时任务'),
          h('small', { style: styles.hint }, '随「保存」一起提交；关闭后群聊里无法创建任务（脚本任务在群聊里始终禁用）。拨动后需点保存。')),
        h('div', { style: styles.row },
          h('button', { type: 'submit', disabled, style: styles.button }, status === 'saving' ? '保存中…' : '保存'),
          status === 'saved' ? h('span', { style: styles.hint }, '已保存，下次任务执行时生效') : null,
          status === 'failed' ? h('span', { style: styles.hint }, '保存失败，请重试') : null))
    }

    /** Row page: the one-line summary plus the shared form. */
    function AgentSettings(props) {
      const { view, form } = props
      const state = form?.state
      if (view === 'summary') return h('span', null, describe(valuesOf(state)))
      if (form === undefined || state === undefined) return h('p', null, '这个插件还没有可编辑的配置。')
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
        body = h('p', { style: styles.note }, '设置服务尚未就绪；刷新页面后再试。')
      } else if (snapshot === undefined || snapshot.status === 'loading') {
        body = h('p', { style: styles.note }, '读取配置…')
      } else if (snapshot.status === 'unavailable') {
        body = h('p', { style: styles.note }, '当前版本没有把 im-cron-agent 的配置暴露给页面。')
      } else {
        body = h(AgentSettingsForm, {
          state: snapshot,
          showHeading: false,
          group,
          mutate: (ops, revision) => controller.mutate(ops, revision),
        })
      }

      return h(React.Fragment, null,
        h('button', { type: 'button', style: styles.button, onClick: () => setOpen(true) }, '配置任务会话'),
        open
          ? h('div', { style: styles.overlay, onClick: () => setOpen(false) },
            h('div', {
              style: styles.dialog,
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': '定时任务设置',
              onClick: (event) => event.stopPropagation(),
            },
            h('div', { style: styles.dialogHead },
              h('h3', { style: styles.title }, 'dsh-im-cron 设置'),
              h('button', {
                type: 'button', 'aria-label': '关闭', title: '关闭', style: styles.close, onClick: () => setOpen(false),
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
      active: '运行中', paused: '暂停中', ended: '已结束', failed: '异常',
    })
    const JOB_STATUS_ACTIONS = Object.freeze({
      active: ['pause', 'delete'],
      paused: ['resume', 'delete'],
      ended: ['delete'],
      failed: ['delete'],
    })
    const JOB_ACTION_LABELS = Object.freeze({ pause: '暂停', resume: '运行', delete: '删除' })
    const JOB_PAYLOAD_LABELS = Object.freeze({ notify: '提醒', command: '命令', agent: '模型' })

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
              label: JOB_STATUS_LABELS[status],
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
      if (code === 'unauthorized') return '未登录或登录已过期，请用带 token 的链接重新打开'
      if (code === 'forbidden') return '没有权限（需要 Web 所有者身份）'
      if (code === 'not-found') return '任务不存在，可能已被删除'
      if (code === 'job-ended') return '任务已结束，只能删除'
      if (code === 'job-needs-chat-repair') return '该任务需要在聊天里用 imcron_resume 修复'
      if (code === 'method-not-allowed') return '接口不接受这个请求'
      if (code === 'unavailable') return '宿主还没就绪（Web 服务或连接服务未挂载），稍后再试'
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
      const text = minutes < 60 ? `${minutes} 分钟`
        : minutes < 1440 ? `${Math.round(minutes / 60)} 小时`
          : `${Math.round(minutes / 1440)} 天`
      return delta > 0 ? `${text}后` : `${text}前`
    }

    function formatDuration(ms) {
      // A notify turn can legitimately take 0 ms; showing "0 ms" reads like a
      // missing value, so leave the field out instead.
      if (!Number.isFinite(ms) || ms <= 0) return ''
      if (ms < 1000) return `${Math.round(ms)} ms`
      if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
      return `${Math.round(ms / 60_000)} 分钟`
    }

    /** "仅在 08–22 点（Asia/Shanghai）" for a job with an active-hours window. */
    function describeActiveHours(hours) {
      if (hours === null || typeof hours !== 'object') return ''
      const start = Number(hours.start)
      const end = Number(hours.end)
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > 24) return ''
      const zone = typeof hours.timezone === 'string' && hours.timezone !== '' ? `（${hours.timezone}）` : ''
      return `仅在 ${start}–${end} 点${zone}`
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
            }, '确认删除'),
            h('button', {
              type: 'button',
              style: styles.smallButton,
              disabled: busy !== null,
              onClick: () => setPendingDelete(null),
            }, '取消'))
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
        }, busy === `${job.id}:${action}` ? '处理中…' : JOB_ACTION_LABELS[action])
      })

      const row = (job, status) => {
        const preview = typeof job.payloadPreview === 'string' ? job.payloadPreview.trim() : ''
        const previewText = preview === '' ? ''
          : job.payloadKind === 'notify' ? `“${preview}”`
            : job.payloadKind === 'command' ? `脚本：${preview}`
              : `提示词：${preview}`
        const nextRelative = job.nextRunAt === undefined ? '' : formatRelative(job.nextRunAt)
        const metaLine = [
          job.schedule,
          job.nextRunAt === undefined ? '' : `下次 ${formatWhen(job.nextRunAt)}${nextRelative === '' ? '' : `（${nextRelative}）`}`,
          job.maxRuns === undefined ? '' : `已跑 ${job.runsDone ?? 0}/${job.maxRuns}`,
        ].filter((part) => part !== '').join(' · ')
        const lastLine = job.lastRunAt === undefined
          ? '还没跑过'
          : [
            `上次 ${formatWhen(job.lastRunAt)}`,
            job.lastResult === undefined ? '' : job.lastResult,
            job.lastDurationMs === undefined ? '' : formatDuration(job.lastDurationMs),
            job.lastDeliver === undefined ? '' : `投递 ${job.lastDeliver}`,
            job.lastError === undefined ? '' : `错误 ${job.lastError}`,
          ].filter((part) => part !== '').join(' · ')
        const contextLine = [
          `投递 ${job.deliver ?? 'always'}`,
          describeActiveHours(job.activeHours),
          job.createdAt === undefined ? '' : `创建于 ${formatWhen(job.createdAt)}`,
          job.endedAt === undefined ? '' : `结束于 ${formatWhen(job.endedAt)}`,
        ].filter((part) => part !== '').join(' · ')
        return h('div', { key: job.id, style: styles.jobRow },
          h('div', { style: styles.jobMain },
            h('div', { style: styles.jobTitle },
              h('span', null, `⏰ ${job.name || job.id}`),
              h('span', { style: styles.badge }, JOB_PAYLOAD_LABELS[job.payloadKind] ?? job.payloadKind ?? '未知'),
              job.inflight === true ? h('span', { style: styles.badge }, '执行中') : null,
              status === 'failed' && job.state !== undefined
                ? h('span', { style: styles.badge }, job.state === 'needs-rebind' ? '投递目标失效' : '载荷无效')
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
          'aria-label': '定时任务',
          onClick: (event) => event.stopPropagation(),
        },
        h('div', { style: styles.dialogHead },
          h('div', { style: styles.row },
            h('h3', { style: styles.title }, '定时任务'),
            h('button', {
              type: 'button',
              style: styles.smallButton,
              disabled: state.status === 'loading',
              onClick: refresh,
            }, state.status === 'loading' ? '读取中…' : '刷新')),
          h('button', {
            type: 'button', 'aria-label': '关闭', title: '关闭', style: styles.close, onClick: onClose,
          }, '×')),
        h('p', { style: styles.note }, '全部投递目标的任务，按目标 → 状态分组，同状态内按创建时间倒序。修改后点刷新或重开本窗口。'),
        state.status === 'error' ? h('p', { style: styles.warn }, `读取失败：${state.error}`) : null,
        actionError === null ? null : h('p', { style: styles.warn }, actionError),
        state.status === 'ready' && groups.length === 0 ? h('p', { style: styles.note }, '还没有定时任务。') : null,
        ...groups.map((group) => h('section', { key: group.key, style: styles.targetGroup },
          h('div', { style: styles.targetHead },
            `${group.channel || '未知渠道'} · ${group.label || group.targetId || '未知目标'}`,
            h('span', { style: styles.hint }, ` · ${group.total} 个任务`)),
          h('div', { style: styles.jobMeta }, `botChatUid：${group.botChatUid || group.targetId || '（未知）'}`),
          ...group.statuses.map((bucket) => h('div', { key: bucket.status, style: styles.statusGroup },
            h('div', { style: styles.statusHead }, `${bucket.label}（${bucket.jobs.length}）`),
            ...bucket.jobs.map((job) => row(job, bucket.status))))))))
    }

    const TARGETS_PATH = '/imcron/targets'
    const TARGET_ACTION_PATH = '/imcron/targets/settings'

    const TARGET_FIELD_LABELS = Object.freeze({
      cwd: '工作目录',
      agentPreset: 'Agent preset',
      provider: '模型提供方',
      model: '模型',
      reasoningEffort: '思考强度',
      permissionPreset: '权限档',
    })

    const TARGET_ERRORS = Object.freeze({
      'bad-target': '缺少投递目标参数',
      'bad-settings': '设置格式不正确',
      'unknown-setting': '包含无法识别的设置项',
      'setting-too-long': '设置值过长',
      'label-too-long': 'label 最长 80 个字符',
      'dir-conflict': '该目录已经属于另一个聊天，请人工处理',
      'marker-invalid': '目录标记文件损坏，请人工处理',
      'marker-unreadable': '无法读取目录标记文件',
      'script-dir-unavailable': '当前没有可用的脚本目录',
      'bad-action': '无效的操作',
    })

    function targetErrorText(code) {
      return typeof code === 'string' ? TARGET_ERRORS[code] ?? null : null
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
      const chatType = info.chatType === 'dm' ? '私聊' : info.chatType === 'group' ? '群聊' : info.chatType
      return [info.channel, info.conversationKey, chatType, info.senderName]
        .filter((part) => typeof part === 'string' && part !== '')
        .join(' · ')
    }

    function inheritedHint(effective, name) {
      const value = effective?.[name]
      return `留空 = 继承全局：${typeof value === 'string' && value !== '' ? value : '（未设置）'}`
    }

    /** Editor for one initialised target. Opens in its own window. */
    function TargetEditor({ row, onChanged, onClose }) {
      const [draft, setDraft] = React.useState(() => ({ ...row.settings, label: row.label }))
      const [allowGroup, setAllowGroup] = React.useState(row.settings.allowGroup === true)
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
      }, [row.key])

      const effective = row.effective ?? {}
      const catalogReady = catalogState.status === 'ready' && catalogState.value !== null
      const entry = catalogReady ? modelEntry(catalogState.value, draft.provider, draft.model) : undefined
      const providerSet = cleanId(draft.provider) !== ''
      const modelSet = cleanId(draft.model) !== ''
      const modelLabel = providerSet && modelSet
        ? entry?.name ?? `${draft.provider}/${draft.model}`
        : providerSet ? `${draft.provider}/（未选模型）`
          : modelSet ? `（未选提供方）/${draft.model}`
            : '跟随全局 / 部署默认'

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
        await run({ action: 'save', label: String(draft.label ?? ''), allowGroup, settings }, '已保存，下一次任务运行生效')
      }

      const textField = (name, hint) => h('label', { key: name, style: styles.field },
        h('span', { style: styles.label }, TARGET_FIELD_LABELS[name]),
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
          h('small', { style: styles.hint }, '列表里显示的名字，留空则回退到自动生成的规则。')),
        textField('cwd', '影响这个聊天的 agent 任务：下一次运行会重建任务会话（上下文丢失，session 变新）；提醒和脚本任务不受影响。'),
        textField('agentPreset', '留空 = 跟随全局。改动同样会让下一次运行重建任务会话。'),
        catalogReady
          ? h('div', { key: 'model', style: styles.field },
            h('span', { style: styles.label }, '模型'),
            h(Picker, {
              value: modelLabel,
              disabled: busy,
              options: modelOptions(catalogState.value, draft),
              onSelect: (patch) => setDraft({ ...draft, ...patch }),
            }),
            h('small', { style: styles.hint }, inheritedHint(effective, 'provider')))
          : h(React.Fragment, null, textField('provider'), textField('model')),
        catalogReady
          ? h('div', { key: 'effort', style: styles.field },
            h('span', { style: styles.label }, '思考强度'),
            h(Picker, {
              value: cleanId(draft.reasoningEffort) === ''
                ? '跟随全局 / 模型默认'
                : effortName(entry, draft.reasoningEffort),
              disabled: busy || entry?.reasoning === undefined,
              options: effortOptions(entry, draft.reasoningEffort),
              onSelect: (patch) => setDraft({ ...draft, ...patch }),
            }))
          : textField('reasoningEffort'),
        h('div', { key: 'permission', style: styles.field },
          h('span', { style: styles.label }, '任务会话权限档'),
          h(Picker, {
            value: permissionLabel(permissionState.value, draft.permissionPreset),
            disabled: busy,
            options: permissionOptions(permissionState.value, draft.permissionPreset),
            onSelect: (patch) => setDraft({ ...draft, ...patch }),
          }),
          h('small', { style: styles.hint }, inheritedHint(effective, 'permissionPreset'))),
        h('div', { key: 'allowGroup', style: styles.field },
          h('label', { style: styles.checkboxLabel },
            h('input', {
              type: 'checkbox',
              checked: allowGroup,
              disabled: busy,
              onChange: (event) => setAllowGroup(event.target.checked),
            }),
            '允许在这个聊天里使用定时任务（allowGroup）'),
          h('small', { style: styles.hint }, '只对群聊有意义；这是初始化时快照下来的值，全局开关之后不再影响它。关掉后这个群的定时任务立即停止执行（槽位消费掉），重新打开从下一个排期点继续。')),
        h('div', { key: 'scriptDir', style: styles.field },
          h('span', { style: styles.label }, '脚本目录'),
          h('small', { style: styles.hint }, row.hasOwnScriptDir
            ? `独立目录：${row.scriptDir}${row.scriptDirMissing === true ? '（目录缺失，建议重建）' : ''}`
            : '共享目录：聊天只能读引用，脚本由 operator 放置'),
          h('div', { style: styles.row },
            h('button', {
              type: 'button',
              style: styles.smallButton,
              disabled: busy,
              onClick: () => { void run({ action: 'save', enableScriptDir: true }, '已启用独立脚本目录') },
            }, row.hasOwnScriptDir ? (row.scriptDirMissing === true ? '重建目录' : '重建 / 已启用') : '启用独立目录'),
            row.hasOwnScriptDir
              ? h('button', {
                type: 'button',
                style: styles.smallButton,
                disabled: busy,
                onClick: () => { void run({ action: 'save', enableScriptDir: false }, '已恢复共享脚本目录') },
              }, '恢复共享目录')
              : null),
          h('small', { style: styles.hint }, '启用后这个聊天可以直接往该目录写脚本，不再弹审批；里面的脚本会被无沙箱执行。')),
        error === null ? null : h('p', { style: styles.warn }, `保存失败：${error}`),
        notice === '' ? null : h('p', { style: styles.hint }, notice),
        h('div', { style: styles.row },
          h('button', { type: 'submit', style: styles.button, disabled: busy }, busy ? '保存中…' : '保存'),
          h('button', {
            type: 'button',
            style: styles.dangerButton,
            disabled: busy,
            // Restoring deletes the entry, so there is nothing left to edit: close
            // the window instead of leaving the old draft in place. Without this a
            // chat that still has tasks keeps its row (read-only) and a stray
            // "save" would write the deleted settings back.
            onClick: () => { void run({ action: 'restore' }, '').then((ok) => { if (ok) onClose?.() }) },
          }, '恢复继承全局'),
          h('small', { style: styles.hint }, '删除这个聊天的独立设置，之后跟随全局默认；脚本目录和已有任务都会保留。如果它还有任务，列表里会继续留一行（显示为“继承全局”）。')))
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
            'aria-label': '会话设置',
            onClick: (event) => event.stopPropagation(),
          },
          h('div', { style: styles.dialogHead },
            h('div', { style: styles.row },
              h('h3', { style: styles.title }, '会话设置'),
              h('button', {
                type: 'button',
                style: styles.smallButton,
                disabled: refreshing,
                onClick: refresh,
              }, refreshing ? '读取中…' : '刷新')),
            h('button', { type: 'button', 'aria-label': '关闭', title: '关闭', style: styles.close, onClick: onClose }, '×')),
          h('p', { style: styles.note }, '每个聊天一份设置，覆盖全局的 agent 任务会话默认值。保存后下一次任务运行生效；改工作目录或 preset 会重建该聊天的任务会话。首次配置需要在聊天里让助手调用 imcron_init。'),
          state.status === 'error' ? h('p', { style: styles.warn }, `读取失败：${state.error}`) : null,
          state.status === 'ready' && state.targets.length === 0
            ? h('p', { style: styles.note }, '还没有任何聊天用过定时任务。')
            : null,
          ...state.targets.map((row) => h('section', { key: row.key, style: styles.targetGroup },
            h('div', { style: styles.targetHead },
              `${row.channel || '未知渠道'} · ${row.label}`,
              h('span', { style: styles.badge }, row.initialized ? '独立配置' : '继承全局'),
              h('span', { style: styles.hint }, ` · ${row.jobCount} 个任务`)),
            h('div', { style: styles.jobMeta }, `botChatUid：${row.botChatUid || row.targetId}`),
            row.sourceInfo === null
              ? null
              : h('div', { style: styles.jobMeta }, sourceSummary(row.sourceInfo)),
            row.initialized === false
              ? h('p', { style: styles.note }, '这个聊天还没有独立配置：在它的聊天里让助手调用 imcron_init 之后才能在这里编辑。')
              : h('div', { style: styles.row },
                h('button', {
                  type: 'button',
                  style: styles.smallButton,
                  onClick: () => setEditingKey(row.key),
                }, '编辑设置'),
                h('span', { style: styles.hint }, row.hasOwnScriptDir ? `脚本目录：${row.scriptDir}` : '脚本目录：共享')))))),
        editingRow === null ? null : h('div', {
          style: { ...styles.overlay, zIndex: 1010 },
          onClick: () => setEditingKey(null),
        },
        h('div', {
          style: styles.dialog,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': `会话设置：${editingRow.label}`,
          onClick: (event) => event.stopPropagation(),
        },
        h('div', { style: styles.dialogHead },
          h('div', { style: styles.row },
            h('h3', { style: styles.title }, editingRow.label || editingRow.targetId),
            h('span', { style: styles.hint }, editingRow.botChatUid || editingRow.targetId)),
          h('button', {
            type: 'button', 'aria-label': '关闭', title: '关闭', style: styles.close, onClick: () => setEditingKey(null),
          }, '×')),
        h(TargetEditor, { row: editingRow, onChanged: refresh, onClose: () => setEditingKey(null) }))))
    }

    /** Page head: a button that opens the per-chat settings dialog. */
    function TargetsAction({ subject }) {
      const [open, setOpen] = React.useState(false)
      if (subject?.pkg?.name !== PACKAGE_NAME) return null
      return h(React.Fragment, null,
        h('button', { type: 'button', style: styles.button, onClick: () => setOpen(true) }, '会话设置'),
        open ? h(TargetsDialog, { onClose: () => setOpen(false) }) : null)
    }

    /** Page head: a button that opens the job list. */
    function JobsAction({ subject }) {
      const [open, setOpen] = React.useState(false)
      if (subject?.pkg?.name !== PACKAGE_NAME) return null
      return h(React.Fragment, null,
        h('button', { type: 'button', style: styles.button, onClick: () => setOpen(true) }, '查看定时任务'),
        open ? h(JobsDialog, { onClose: () => setOpen(false) }) : null)
    }

    return {
      inject: ['slots', 'remote', 'remote.session'],
      apply(ctx) {
        clientCtx = ctx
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
        fetchCatalog,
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