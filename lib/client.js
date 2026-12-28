/**
 * dsh-prompt-swap 客户端半：会话头部的状态指示点、替换包编辑 View 与标题着色。
 *
 * 手写 bundle（无 JSX、无构建）：所有注册放 apply(ctx)，组件只读宿主路由
 * /dsh-prompt-swap/*；状态 5 秒轮询一次，页面隐藏时跳过。
 */
window.__ModuleLoader__.load({
  id: 'dsh-prompt-swap',
  factory: (require) => {
    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement

    const API = '/dsh-prompt-swap'
    /** 段落详情缓存：同一轮内切回来无需等待。 */
    const DETAIL_CACHE = new Map()
    const NS = 'prompt-swap'
    const VIEW_ID = 'prompt-swap-editor'
    // 单个组件抛异常会打崩整个槽位条目，缺少的原语一律降级成空组件。
    const Button = primitives.Button || ((props) => h('button', props))
    const StateDot = primitives.StateDot || (() => null)

    const CSS = ''

    /** 统一解析 { ok, value } 外壳。 */
    async function fetchJson (url, init) {
      const response = await fetch(url, init)
      let data
      try { data = await response.json() } catch { data = undefined }
      if (data === undefined || data.ok !== true) {
        const message = data && data.error && data.error.message ? data.error.message : 'HTTP ' + response.status
        throw new Error(message)
      }
      return data.value
    }

    function identity (key) { return key }

    /** 轮询当前会话的替换状态。 */
    function useSwapStatus (sessionId) {
      const [status, setStatus] = React.useState({ state: 'idle', mode: '', packId: null, coverage: 0, hit: 0, missed: 0 })
      React.useEffect(() => {
        if (!sessionId) return undefined
        let alive = true
        let timer = 0
        const load = () => {
          if (typeof document !== 'undefined' && document.hidden) return
          fetchJson(API + '/status?session=' + encodeURIComponent(sessionId))
            .then((value) => { if (alive) setStatus(value) })
            .catch(() => {})
        }
        load()
        timer = window.setInterval(load, 5000)
        document.addEventListener('visibilitychange', load)
        return () => {
          alive = false
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', load)
        }
      }, [sessionId])
      return status
    }

    /** 头部常驻状态点；data-* 同时供 CSS 给会话标题着色。 */
    function StatusDot (props) {
      const t = props.t || identity
      const status = useSwapStatus(props.sessionId)
      const nothing = status.state === 'ok' && ((status.hit || 0) + (status.missed || 0) === 0)
      const dot = nothing ? 'idle' : status.state === 'error' ? 'error' : status.state === 'warn' ? 'warning' : status.state === 'ok' ? 'done' : 'idle'
      const percent = !nothing && typeof status.coverage === 'number' && status.coverage > 0 ? Math.round(status.coverage * 100) + '%' : ''
      const label = nothing ? t('status.empty') : t('status.' + (status.state || 'none')) + (percent ? ' ' + percent : '') + (status.stale === true ? t('status.staleSuffix') : '')
      React.useEffect(() => {
        if (typeof document === 'undefined') return
        // stale：这个会话还没跑过一轮，数值是借预设维度的，只显示不染色。
        const state = status.stale === true ? 'none' : (status.state || 'none')
        document.documentElement.dataset.promptSwapState = state
        document.querySelectorAll('button[data-prompt-swap-tab]').forEach((node) => {
          node.setAttribute('data-prompt-swap-tab', state)
        })
      }, [status.state])
      return h('span', {
        className: 'pswp-dot',
        'data-prompt-swap-status': status.state || 'none',
        title: label,
        role: 'status',
        'aria-label': label,
      }, h(StateDot, { state: dot, size: 10 }))
    }

    /** 预设清单的默认项，否则第一项。 */
    function defaultPresetOf (list) {
      if (!Array.isArray(list) || list.length === 0) return ''
      const found = list.find((row) => row.isDefault === true)
      return found ? found.id : list[0].id
    }

    /** 该替换包是否对某个预设生效。 */
    function packApplies (pack, mode) {
      if (pack === null || pack === undefined || !Array.isArray(pack.presets)) return false
      return pack.presets.includes('*') || pack.presets.includes(mode)
    }

    /** 编辑面板：包/段落列表 + 预设绑定 + 块编辑。 */
    function Editor (props) {
      const t = props.t || identity
      const standalone = props.standalone === true
      const sessionId = props.sessionId || ''
      const status = useSwapStatus(sessionId)
      const [packs, setPacks] = React.useState([])
      const [activePack, setActivePack] = React.useState('')
      const [serverActive, setServerActive] = React.useState('')
      const [presets, setPresets] = React.useState([])
      const [presetNote, setPresetNote] = React.useState('')
      const [mode, setMode] = React.useState('')
      const [modeTouched, setModeTouched] = React.useState(false)
      const [packId, setPackId] = React.useState('')
      const [pack, setPack] = React.useState(null)
      const [dirty, setDirty] = React.useState(false)
      const [section, setSection] = React.useState('')
      const [filter, setFilter] = React.useState('')
      const [detail, setDetail] = React.useState(null)
      const [detailLoading, setDetailLoading] = React.useState(false)
      const [message, setMessage] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [importText, setImportText] = React.useState('')
      const [showImport, setShowImport] = React.useState(false)
      const [renamingId, setRenamingId] = React.useState('')
      const [renameDraft, setRenameDraft] = React.useState('')
      const [sectionDraft, setSectionDraft] = React.useState('')
      const [available, setAvailable] = React.useState([])
      const [refreshTick, setRefreshTick] = React.useState(0)
      // 变体折叠状态：块键 → 是否展开；默认全部收起，避免块列表被译文撑得过长。
      const [openVariants, setOpenVariants] = React.useState({})
      const [openMatch, setOpenMatch] = React.useState({})
      // 未命中块：状态统计里有 missed 时拉取块级详情，用于一键跳转定位。
      const [missedList, setMissedList] = React.useState([])
      const [missedNote, setMissedNote] = React.useState('')
      const [focusBlock, setFocusBlock] = React.useState(null)
      const rootRef = React.useRef(null)

      // 面板占满会话内容区时，两侧的拖宽手势条会压在面板边缘上；
      // 直接隐藏它们，切走时恢复（与 dsh-preset-enhance 的 resize lock 同一目的）。
      React.useEffect(() => {
        if (standalone) return undefined
        const root = rootRef.current
        if (root === null || typeof root.closest !== 'function') return undefined
        const content = root.closest('[data-conversation-content]')
        if (content === null) return undefined
        const hide = () => {
          content.querySelectorAll('[data-width-handle]').forEach((node) => {
            if (node.style.display !== 'none') {
              node.style.display = 'none'
              node.setAttribute('data-prompt-swap-hidden', 'true')
            }
          })
        }
        hide()
        const observer = typeof MutationObserver === 'function' ? new MutationObserver(hide) : undefined
        observer?.observe(content, { childList: true })
        return () => {
          observer?.disconnect()
          content.querySelectorAll('[data-width-handle][data-prompt-swap-hidden]').forEach((node) => {
            node.style.removeProperty('display')
            node.removeAttribute('data-prompt-swap-hidden')
          })
        }
      }, [standalone])

      const reload = React.useCallback(async () => {
        const value = await fetchJson(API + '/packs')
        setPacks(value.packs)
        setActivePack(value.active || '')
        setServerActive(value.active || '')
        return value
      }, [])

      // 预设清单由宿主的 agentPresets 服务给出；取不到时仍可手填。
      React.useEffect(() => {
        let alive = true
        const query = sessionId.length > 0 ? '?session=' + encodeURIComponent(sessionId) : ''
        fetchJson(API + '/presets' + query).then((value) => {
          if (!alive) return
          const list = Array.isArray(value.presets) ? value.presets : []
          setPresets(list)
          if (value.unavailable) setPresetNote(value.unavailable)
          const initial = typeof value.mode === 'string' && value.mode.length > 0 ? value.mode : defaultPresetOf(list)
          if (initial.length > 0) {
            setMode((current) => current.length > 0 || modeTouched ? current : initial)
          }
        }).catch(() => { if (alive) setPresetNote(t('ui.noPresets')) })
        return () => { alive = false }
      }, [sessionId])

      React.useEffect(() => {
        let alive = true
        reload().catch((error) => { if (alive) setMessage(String(error.message || error)) })
        if (sessionId.length > 0) {
          fetchJson(API + '/status?session=' + encodeURIComponent(sessionId)).then((value) => {
            if (!alive || modeTouched) return
            if (value.mode) {
              setMode(value.mode)
            }
            if (value.packId) setPackId(value.packId)
          }).catch(() => {})
        }
        return () => { alive = false }
      }, [sessionId])

      React.useEffect(() => {
        if (packId.length > 0) return
        if (packs.length === 0) return
        const preferred = activePack.length > 0 && packs.some((item) => item.id === activePack) ? activePack : packs[0].id
        setPackId(preferred)
      }, [packs, activePack, packId])

      React.useEffect(() => {
        if (packId.length === 0) { setPack(null); setDirty(false); return undefined }
        let alive = true
        fetchJson(API + '/pack?id=' + encodeURIComponent(packId)).then((value) => {
          if (!alive) return
          setPack(value)
          setDirty(false)
          setRenamingId('')
          setSection((current) => current && value.entries[current] ? current : Object.keys(value.entries)[0] || '')
        }).catch((error) => { if (alive) setMessage(String(error.message || error)) })
        return () => { alive = false }
      }, [packId])

      React.useEffect(() => {
        if (mode.length === 0) { setAvailable([]); return undefined }
        let alive = true
        fetchJson(API + '/sections?mode=' + encodeURIComponent(mode)).then((value) => {
          if (alive) setAvailable(Array.isArray(value.sections) ? value.sections : [])
        }).catch(() => { if (alive) setAvailable([]) })
        return () => { alive = false }
      }, [mode, pack === null ? '' : pack.id, status.updatedAt, refreshTick])

      React.useEffect(() => {
        if (section.length === 0 || mode.length === 0) { setDetail(null); setDetailLoading(false); return undefined }
        let alive = true
        const key = [mode, section, status.updatedAt || '', packId, sessionId].join('\u0000')
        const cached = DETAIL_CACHE.get(key)
        if (cached !== undefined) { setDetail(cached); setDetailLoading(false) } else setDetailLoading(true)
        fetchJson(API + '/section?mode=' + encodeURIComponent(mode) + '&name=' + encodeURIComponent(section) + (sessionId.length > 0 ? '&session=' + encodeURIComponent(sessionId) : ''))
          .then((value) => {
            DETAIL_CACHE.set(key, value)
            if (DETAIL_CACHE.size > 200) DETAIL_CACHE.delete(DETAIL_CACHE.keys().next().value)
            if (alive) { setDetail(value); setDetailLoading(false) }
          })
          .catch(() => { if (alive) { setDetail(null); setDetailLoading(false) } })
        return () => { alive = false }
      }, [section, mode, packId, status.updatedAt, refreshTick])

      // 有未命中时拉取块级详情；会话统计还没有块详情时服务端会实时对照一次。
      React.useEffect(() => {
        if (!((status.missed || 0) > 0)) { setMissedList([]); setMissedNote(''); return undefined }
        let alive = true
        const query = '?mode=' + encodeURIComponent(mode) + (sessionId.length > 0 ? '&session=' + encodeURIComponent(sessionId) : '')
        fetchJson(API + '/missed' + query).then((value) => {
          if (!alive) return
          const blocks = Array.isArray(value.blocks) ? value.blocks : []
          setMissedList(blocks)
          const empty = Array.isArray(value.emptySections) && value.emptySections.length > 0
          if (value.source === 'live' && blocks.length === 0) {
            setMissedNote(empty ? t('ui.missedPreviewEmpty') + ' ' + value.emptySections.join('、') : t('ui.missedLiveClean'))
          } else {
            setMissedNote('')
          }
        }).catch(() => { if (alive) { setMissedList([]); setMissedNote('') } })
        return () => { alive = false }
      }, [status.missed, status.updatedAt, mode, packId, sessionId, refreshTick])

      const entry = pack !== null && section.length > 0 ? pack.entries[section] : undefined
      const detailReady = detail !== null && (typeof detail.name !== 'string' || detail.name === section)
      const sourceBlocks = detailReady && Array.isArray(detail.blocks) ? detail.blocks : []
      const sourceByKey = new Map(sourceBlocks.map((block) => [block.key, block]))
      const packBlocks = entry !== undefined && Array.isArray(entry.blocks) ? entry.blocks : []
      const packKeys = new Set(packBlocks.map((block) => block.key))
      const missing = sourceBlocks.filter((block) => !packKeys.has(block.key))
      const sectionMissCounts = new Map()
      for (const item of missedList) {
        if (item !== null && typeof item === 'object' && typeof item.section === 'string') {
          sectionMissCounts.set(item.section, (sectionMissCounts.get(item.section) || 0) + 1)
        }
      }
      const entryNames = pack === null ? [] : Object.keys(pack.entries)
      const visibleNames = entryNames.filter((name) => filter.length === 0 || name.toLowerCase().includes(filter.toLowerCase()))
      const availableNames = available.filter((item) => pack === null || pack.entries[item.name] === undefined)
      // 当前预览的预设不在包的生效清单里：只做编辑预览，不判定命中/未命中。
      const notApplied = pack !== null && mode.length > 0 && !packApplies(pack, mode)
      const hasBlocks = (status.hit || 0) + (status.missed || 0) > 0
      const coverage = hasBlocks && typeof status.coverage === 'number' ? Math.max(0, Math.min(1, status.coverage)) : 0
      const stateKey = status.state || 'none'
      const presetRows = presets

      /** 点击未命中块：切到它所在的段落，并把该块滚动到视野内、展开变体区。 */
      function locateMiss (item) {
        if (item === null || typeof item !== 'object' || typeof item.section !== 'string') return
        if (pack === null || pack.entries[item.section] === undefined) {
          setMessage(t('msg.missOtherPack') + ' ' + item.section)
          return
        }
        setMessage('')
        setSection(item.section)
        if (typeof item.key === 'string' && item.key.length > 0) {
          setOpenVariants((current) => Object.assign({}, current, { [item.key]: true }))
        }
        setFocusBlock({ section: item.section, key: typeof item.key === 'string' ? item.key : '', tick: Date.now() })
      }

      // 详情加载完成或切换段落之后，把目标块滚动到中间。
      React.useEffect(() => {
        if (focusBlock === null) return
        if (section !== focusBlock.section || !detailReady) return
        const root = rootRef.current
        if (root === null || typeof root.querySelectorAll !== 'function') return
        let node = null
        root.querySelectorAll('[data-block-key]').forEach((candidate) => {
          if (candidate.getAttribute && candidate.getAttribute('data-block-key') === focusBlock.key) node = candidate
        })
        if (node !== null && typeof node.scrollIntoView === 'function') {
          node.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
      }, [focusBlock, section, detailReady])

      function mutatePack (mutate) {
        setPack((current) => {
          if (current === null) return current
          const next = JSON.parse(JSON.stringify(current))
          mutate(next)
          return next
        })
        setDirty(true)
      }

      function mutateEntry (mutate) {
        if (section.length === 0) return
        mutatePack((next) => {
          const existing = next.entries[section] || { strategy: 'replace', blockRule: 'jsdoc', blocks: [] }
          next.entries[section] = mutate(Object.assign({}, existing, { blocks: existing.blocks.slice() }))
        })
      }

      function addBlock (block) {
        mutateEntry((next) => {
          if (next.blocks.some((item) => item.key === block.key)) return next
          next.blocks.push({ key: block.key, sourceHash: block.hash, text: '' })
          return next
        })
      }

      function updateBlock (key, text) {
        mutateEntry((next) => {
          next.blocks = next.blocks.map((item) => {
            if (item.key !== key) return item
            const source = sourceByKey.get(key)
            // 保留 variants 等未知字段：只覆盖译文，避免编辑一次就把变体抹掉。
            return Object.assign({}, item, { sourceHash: item.sourceHash || (source ? source.hash : ''), text: text })
          })
          return next
        })
      }

      function adoptHash (key) {
        const source = sourceByKey.get(key)
        if (source === undefined) return
        mutateEntry((next) => {
          next.blocks = next.blocks.map((item) => item.key === key ? Object.assign({}, item, { sourceHash: source.hash }) : item)
          return next
        })
      }

      /** 把一个块的变体列表读成数组（包里可能没有这个字段）。 */
      function variantsOf (block) {
        return Array.isArray(block && block.variants) ? block.variants : []
      }

      /** 改块内容时保留变体字段；变体清空后连字段一起删掉。 */
      function withVariants (item, list) {
        const next = Object.assign({}, item)
        if (list.length === 0) delete next.variants
        else next.variants = list
        return next
      }

      /** 把当前译文按原文指纹存成变体：原主译文保留，同一指纹的旧变体被覆盖。 */
      function saveVariant (key) {
        const source = sourceByKey.get(key)
        if (source === undefined) return
        mutateEntry((next) => {
          next.blocks = next.blocks.map((item) => {
            if (item.key !== key) return item
            const text = typeof item.text === 'string' ? item.text : ''
            if (text.trim().length === 0) return item
            const rest = variantsOf(item).filter((variant) => variant.sourceHash !== source.hash)
            return withVariants(item, rest.concat([{ sourceHash: source.hash, text: text }]))
          })
          return next
        })
      }

      function updateVariant (key, sourceHash, text) {
        mutateEntry((next) => {
          next.blocks = next.blocks.map((item) => {
            if (item.key !== key) return item
            return withVariants(item, variantsOf(item).map((variant) => variant.sourceHash === sourceHash
              ? Object.assign({}, variant, { text: text })
              : variant))
          })
          return next
        })
      }

      function removeVariant (key, sourceHash) {
        mutateEntry((next) => {
          next.blocks = next.blocks.map((item) => {
            if (item.key !== key) return item
            return withVariants(item, variantsOf(item).filter((variant) => variant.sourceHash !== sourceHash))
          })
          return next
        })
      }

      /** 变体与主译文互换：主指纹切到变体指纹，旧主译文变成一条变体。 */
      function swapVariant (key, sourceHash) {
        mutateEntry((next) => {
          next.blocks = next.blocks.map((item) => {
            if (item.key !== key) return item
            const variants = variantsOf(item)
            const target = variants.find((variant) => variant.sourceHash === sourceHash)
            if (target === undefined) return item
            const rest = variants.filter((variant) => variant.sourceHash !== sourceHash)
            if (typeof item.sourceHash === 'string' && item.sourceHash.length > 0 && typeof item.text === 'string' && item.text.length > 0) {
              rest.push({ sourceHash: item.sourceHash, text: item.text })
            }
            return Object.assign(withVariants(item, rest), { sourceHash: target.sourceHash, text: target.text })
          })
          return next
        })
      }

      function addAllBlocks (list) {
      /** 改块的正则匹配配置：pattern 为空时删除 match 字段；清空 flags 时省略 flags。 */
      function setBlockMatch (key, field, value) {
        mutateEntry((next) => {
          next.blocks = next.blocks.map((item) => {
            if (item.key !== key) return item
            const current = item.match !== null && typeof item.match === 'object'
              ? item.match
              : (typeof item.match === 'string' ? { pattern: item.match } : {})
            const match = Object.assign({}, current)
            if (field === 'pattern') match.pattern = value
            else if (value.length === 0) delete match.flags
            else match.flags = value
            const copy = Object.assign({}, item)
            if (typeof match.pattern !== 'string' || match.pattern.length === 0) delete copy.match
            else copy.match = match
            return copy
          })
          return next
        })
      }

        if (list.length === 0) return
        mutateEntry((next) => {
          const known = new Set(next.blocks.map((block) => block.key))
          for (const block of list) {
            if (known.has(block.key)) continue
            next.blocks.push({ key: block.key, sourceHash: block.hash, text: '' })
            known.add(block.key)
          }
          return next
        })
      }

      function removeBlock (key) {
        mutateEntry((next) => {
          next.blocks = next.blocks.filter((item) => item.key !== key)
          return next
        })
      }

      function setStrategy (value) {
        mutateEntry((next) => Object.assign(next, { strategy: value }))
      }

      function addSection (name) {
        const value = name.trim()
        if (value.length === 0) return
        mutatePack((next) => {
          if (next.entries[value] === undefined) next.entries[value] = { strategy: 'replace', blockRule: 'jsdoc', blocks: [] }
        })
        setSection(value)
        setSectionDraft('')
        setFilter('')
      }

      function removeSection (name) {
        if (!window.confirm(t('msg.confirmRemoveSection'))) return
        mutatePack((next) => { delete next.entries[name] })
        if (section === name) setSection('')
      }

      async function applyActive (id) {
        setBusy(true)
        try {
          await fetchJson(API + '/active', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ packId: id === null || id.length === 0 ? null : id }),
          })
          setActivePack(id === null ? '' : id)
          setServerActive(id === null ? '' : id)
          await reload()
          setMessage(id === null ? t('msg.deactivated') : (dirty ? t('msg.activatedDirty') : t('msg.activated')))
        } catch (error) {
          setMessage(String(error.message || error))
        } finally {
          setBusy(false)
        }
      }

      async function probeSections () {
        if (mode.length === 0) { setMessage(t('ui.needMode')); return }
        setBusy(true)
        try {
          const value = await fetchJson(API + '/probe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ mode: mode }),
          })
          const partial = value.withText < value.sections ? t('msg.probePartial') : ''
          setMessage(t('msg.probed') + ' ' + value.sections + partial)
          const list = await fetchJson(API + '/sections?mode=' + encodeURIComponent(mode))
          setAvailable(Array.isArray(list.sections) ? list.sections : [])
        } catch (error) {
          setMessage(String(error.message || error))
        } finally {
          setBusy(false)
        }
      }

      async function save () {
        if (pack === null) return
        setBusy(true)
        setMessage('')
        try {
          const next = JSON.parse(JSON.stringify(pack))
          for (const name of Object.keys(next.entries)) {
            const current = next.entries[name]
            current.blocks = (current.blocks || []).filter((block) => typeof block.key === 'string' && block.key.length > 0)
            for (const block of current.blocks) {
              if (block.sourceHash) continue
              const source = name === section ? sourceByKey.get(block.key) : undefined
              if (source !== undefined) block.sourceHash = source.hash
            }
          }
          await fetchJson(API + '/pack?id=' + encodeURIComponent(next.id), {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(next),
          })
          setPack(next)
          setDirty(false)
          await reload()
          setMessage(t('msg.saved'))
        } catch (error) {
          setMessage(String(error.message || error))
        } finally {
          setBusy(false)
        }
      }

      async function commitRename (from) {
        const to = renameDraft.trim()
        if (to.length === 0 || to === from) { setRenamingId(''); return }
        setBusy(true)
        try {
          await fetchJson(API + '/rename', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ from: from, to: to }),
          })
          setRenamingId('')
          if (packId === from) setPackId(to)
          await reload()
          setMessage(t('msg.renamed'))
        } catch (error) {
          setMessage(String(error.message || error))
        } finally {
          setBusy(false)
        }
      }

      function togglePreset (id) {
        if (pack === null) return
        mutatePack((next) => {
          const list = Array.isArray(next.presets) ? next.presets.slice() : []
          const index = list.indexOf(id)
          if (index >= 0) list.splice(index, 1)
          else list.push(id)
          next.presets = list
        })
      }

      function selectPack (id) {
        if (id === packId) return
        if (dirty && typeof window.confirm === 'function' && !window.confirm(t('msg.discard'))) return
        setPackId(id)
        setDirty(false)
        setRenamingId('')
      }

      async function createPack () {
        const id = 'pack-' + Date.now().toString(36)
        const value = { schemaVersion: 1, id: id, kind: 'localize', dshVersion: '', entries: {} }
        setBusy(true)
        try {
          await fetchJson(API + '/pack?id=' + encodeURIComponent(id), {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(value),
          })
          await reload()
          setPackId(id)
          setMessage(t('msg.created'))
        } catch (error) {
          setMessage(String(error.message || error))
        } finally {
          setBusy(false)
        }
      }

      /** 导入一段包 JSON：解析、写盘、切到新包；失败时把原文留在文本框里方便改。 */
      async function importValue (raw, sourceName) {
        setBusy(true)
        try {
          const value = JSON.parse(raw)
          const id = typeof value.id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value.id) ? value.id : 'import-' + Date.now().toString(36)
          value.id = id
          await fetchJson(API + '/pack?id=' + encodeURIComponent(id), {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(value),
          })
          await reload()
          setPackId(id)
          setImportText('')
          setShowImport(false)
          setMessage(t('msg.imported') + (sourceName ? ' ' + sourceName : ''))
        } catch (error) {
          setImportText(raw)
          setShowImport(true)
          setMessage(String(error.message || error))
        } finally {
          setBusy(false)
        }
      }

      async function importPack () {
        await importValue(importText)
      }

      /** 读一个本地文件：优先用 File.text()，老浏览器退回 FileReader。 */
      function readFileText (file) {
        if (typeof file.text === 'function') return file.text()
        return new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(reader.error instanceof Error ? reader.error : new Error(t('msg.readFailed')))
          reader.readAsText(file)
        })
      }

      async function importFile (file) {
        if (file === null || file === undefined) return
        try {
          await importValue(await readFileText(file), file.name)
        } catch (error) {
          setMessage(t('msg.readFailed') + ' ' + String(error.message || error))
        }
      }

      /** 文件选择框：选完清空 value，同一个文件能再选一次。 */
      async function pickFile (event) {
        const input = event && event.target
        const file = input && input.files && input.files[0]
        try {
          await importFile(file)
        } finally {
          if (input && typeof input.value === 'string') input.value = ''
        }
      }

      /** 拖一个 .json 到导入区也能导入。 */
      function dropFile (event) {
        event.preventDefault()
        const file = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : undefined
        if (file !== undefined) importFile(file)
      }

      async function removePack () {
        if (pack === null) return
        if (!window.confirm(t('msg.confirmDelete'))) return
        setBusy(true)
        try {
          await fetchJson(API + '/pack?id=' + encodeURIComponent(pack.id), { method: 'DELETE' })
          setPackId('')
          await reload()
          setMessage(t('msg.deleted'))
        } catch (error) {
          setMessage(String(error.message || error))
        } finally {
          setBusy(false)
        }
      }

      return h('div', { ref: rootRef, className: 'pswp-root', 'data-standalone': standalone ? 'true' : 'false', 'data-prompt-swap-view': standalone ? undefined : 'true' },
        h('div', { className: 'pswp-head' },
          h('div', { className: 'pswp-title' },
            h('span', { className: pack === null ? 'pswp-muted' : 'pswp-current-id' }, pack === null ? t('ui.noPack') : pack.id),
            pack === null
              ? null
              : (activePack === pack.id
                  ? h(React.Fragment, null,
                      h('span', { className: 'pswp-chip', 'data-state': 'ok' }, t('ui.enabled')),
                      h(Button, { size: 'sm', variant: 'ghost', onClick: () => applyActive(null), disabled: busy }, t('ui.disableActive'))
                    )
                  : h(Button, { size: 'sm', variant: 'primary', onClick: () => applyActive(pack.id), disabled: busy }, t('ui.setActive'))
                ),
            dirty ? h('span', { className: 'pswp-chip', 'data-state': 'warn' }, t('ui.unsaved')) : null
          ),
          h('div', { className: 'pswp-actions' },
            h('span', { className: 'pswp-chip', 'data-state': stateKey, title: (status.absent || 0) > 0 ? t('ui.absentHint') + ' ' + status.absent : undefined }, stateKey === 'ok' && !hasBlocks ? t('status.empty') : t('status.' + stateKey) + (coverage > 0 ? ' ' + Math.round(coverage * 100) + '%' : '')),
            h(Button, { size: 'sm', variant: 'primary', onClick: save, disabled: busy || pack === null || !dirty }, t('ui.save')),
            pack === null
              ? null
              : h(Button, { size: 'sm', variant: 'ghost', onClick: removePack, disabled: busy }, t('ui.delete')),
            h(Button, { size: 'sm', variant: 'ghost', onClick: () => setShowImport((value) => !value), disabled: busy }, t('ui.import')),
            pack === null ? null : h('a', {
              className: 'pswp-export',
              title: t('ui.exportMdHint'),
              href: API + '/export?id=' + encodeURIComponent(pack.id) + '&mode=' + encodeURIComponent(mode) + (sessionId.length > 0 ? '&session=' + encodeURIComponent(sessionId) : ''),
              download: pack.id + '-对照.md',
            }, t('ui.exportMd')),
            pack === null ? null : h('a', {
              className: 'pswp-export',
              href: API + '/export?id=' + encodeURIComponent(pack.id) + '&format=json',
              download: pack.id + '.json',
            }, t('ui.exportJson'))
          )
        ),
        showImport
          ? h('div', { className: 'pswp-import', onDragOver: (event) => event.preventDefault(), onDrop: dropFile },
              h('div', { className: 'pswp-import-file' },
                h('label', { className: 'pswp-file', title: t('ui.chooseFileHint') },
                  h('input', { type: 'file', accept: '.json,application/json', onChange: pickFile }),
                  t('ui.chooseFile')
                ),
                h('span', { className: 'pswp-muted' }, t('ui.chooseFileHint'))
              ),
              h('textarea', { className: 'pswp-text', placeholder: t('ui.importHint'), value: importText, onChange: (event) => setImportText(event.target.value) }),
              h('div', { className: 'pswp-toolbar' },
                h(Button, { size: 'sm', onClick: importPack, disabled: busy || importText.trim().length === 0 }, t('ui.importRun')),
                h(Button, { size: 'sm', variant: 'ghost', onClick: () => { setShowImport(false); setImportText('') } }, t('ui.cancel'))
              )
            )
          : null,
        h('div', { className: 'pswp-body' },
          h('aside', { className: 'pswp-side' },
            h('div', { className: 'pswp-side-head' },
              h('span', { className: 'pswp-side-title', title: t('ui.packsHint') }, t('ui.packs')),
              h('span', { className: 'pswp-grow' }),
              h(Button, { size: 'sm', variant: 'ghost', onClick: createPack, disabled: busy }, t('ui.newPack'))
            ),
            h('div', { className: 'pswp-active-row' },
              h('span', { className: 'pswp-muted' }, t('ui.activePack')),
              h('span', { className: activePack.length > 0 ? 'pswp-mono' : 'pswp-muted' }, activePack.length > 0 ? activePack : t('ui.activeNone'))
            ),
            h('div', { className: 'pswp-list pswp-packs' },
              packs.length === 0
                ? h('div', { className: 'pswp-empty' }, t('ui.empty'))
                : packs.map((item) => h('div', {
                    key: item.id,
                    className: 'pswp-row',
                    'data-active': item.id === packId ? 'true' : 'false',
                    onClick: () => selectPack(item.id),
                  },
                    renamingId === item.id
                      ? h(React.Fragment, null,
                          h('input', {
                            className: 'pswp-row-rename',
                            autoFocus: true,
                            value: renameDraft,
                            placeholder: t('ui.renameHint'),
                            onChange: (event) => setRenameDraft(event.target.value),
                            onKeyDown: (event) => {
                              if (event.key === 'Enter') commitRename(item.id)
                              if (event.key === 'Escape') setRenamingId('')
                            },
                          }),
                          h('span', { className: 'pswp-row-actions', onClick: (event) => event.stopPropagation() },
                            h(Button, { size: 'sm', onClick: () => commitRename(item.id), disabled: busy || renameDraft.trim().length === 0 }, '✓'),
                            h(Button, { size: 'sm', variant: 'ghost', onClick: () => setRenamingId('') }, '✕')
                          )
                        )
                      : h(React.Fragment, null,
                          h('div', { className: 'pswp-row-main' },
                            h('div', { className: 'pswp-row-title' }, item.id),
                            h('div', { className: 'pswp-row-sub' }, item.blocks + t('ui.blocksUnit') + (Array.isArray(item.presets) && item.presets.length > 0 ? ' · ' + item.presets.length + t('ui.presetsUnit') : ''))
                          ),
                          (() => {
                            if (item.id !== activePack) return null
                            const here = Array.isArray(item.presets) && (item.presets.includes('*') || item.presets.includes(mode))
                            return h('span', {
                              className: 'pswp-chip',
                              'data-state': 'ok',
                              title: here ? t('ui.thisSessionHint') : t('ui.inEffectHint'),
                            }, here ? t('ui.thisSession') : t('ui.inEffect'))
                          })(),
                          h('span', { className: 'pswp-row-actions', onClick: (event) => event.stopPropagation() },
                            h(Button, {
                              size: 'sm',
                              variant: 'ghost',
                              title: dirty && item.id === packId ? t('ui.saveFirst') : t('ui.rename'),
                              disabled: busy || (dirty && item.id === packId),
                              onClick: () => { setRenameDraft(item.id); setRenamingId(item.id) },
                            }, t('ui.renameIcon'))
                          )
                        )
                  ))
            ),
            h('div', { className: 'pswp-side-head' },
              h('span', { className: 'pswp-side-title' }, t('ui.sections')),
              h('span', { className: 'pswp-grow' }),
              h('input', {
                className: 'pswp-filter',
                placeholder: t('ui.filter'),
                value: filter,
                onChange: (event) => setFilter(event.target.value),
              })
            ),
            h('div', { className: 'pswp-list pswp-sections' },
              pack === null
                ? h('div', { className: 'pswp-empty' }, t('ui.pickPack'))
                : visibleNames.length === 0
                  ? h('div', { className: 'pswp-empty' }, t('ui.noEntries'))
                  : visibleNames.map((name) => h('div', {
                      key: name,
                      className: 'pswp-row',
                      'data-active': name === section ? 'true' : 'false',
                      onClick: () => setSection(name),
                    },
                      h('div', { className: 'pswp-row-main' },
                        h('div', { className: 'pswp-row-title pswp-mono' }, name),
                        h('div', { className: 'pswp-row-sub' },
                          pack.entries[name].blocks.length + t('ui.blocksUnit'),
                          (sectionMissCounts.get(name) || 0) > 0
                            ? h('span', { className: 'pswp-chip pswp-chip-sm pswp-row-miss', 'data-state': 'warn' }, t('ui.miss') + ' ' + sectionMissCounts.get(name))
                            : null
                        )
                      )
                    ))
            ),
            h('div', { className: 'pswp-side-head' },
              h('span', { className: 'pswp-side-title' }, t('ui.availableSections')),
              h('span', { className: 'pswp-grow' }),
              h(Button, { size: 'sm', variant: 'ghost', onClick: probeSections, disabled: busy || mode.length === 0 }, t('ui.probe')),
              h('span', { className: 'pswp-muted' }, String(availableNames.length))
            ),
            h('div', { className: 'pswp-list pswp-available' },
              availableNames.length === 0
                ? h('div', { className: 'pswp-empty' }, mode.length === 0 ? t('ui.needMode') : t('ui.noAvailable'))
                : availableNames.map((item) => h('div', {
                    key: item.name,
                    className: 'pswp-row',
                    onClick: () => addSection(item.name),
                    title: t('ui.addSectionHint'),
                  },
                    h('div', { className: 'pswp-row-main' },
                      h('div', { className: 'pswp-row-title pswp-mono' }, item.name),
                      h('div', { className: 'pswp-row-sub' }, item.blocks + t('ui.blocksUnit'))
                    ),
                    h('span', { className: 'pswp-add-icon' }, '+')
                  ))
            ),
            h('div', { className: 'pswp-add' },
              h('span', { className: 'pswp-add-icon' }, '+'),
              h('input', {
                className: 'pswp-add-input',
                placeholder: t('ui.addSection'),
                value: sectionDraft,
                onChange: (event) => setSectionDraft(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') addSection(sectionDraft) },
              }),
              h(Button, { size: 'sm', onClick: () => addSection(sectionDraft), disabled: sectionDraft.trim().length === 0 }, t('ui.add'))
            )
          ),
          h('main', { className: 'pswp-main' },
            h('section', { className: 'pswp-panel' },
              h('div', { className: 'pswp-panel-head' },
                h('span', { className: 'pswp-side-title' }, t('ui.presetsFor')),
                h('span', { className: 'pswp-mono' }, pack === null ? '—' : pack.id),
                h('span', { className: 'pswp-grow' }),
                h('span', { className: 'pswp-muted' }, t('ui.bindHint'))
              ),
              h('div', { className: 'pswp-chips' },
                presets.length === 0
                  ? h('span', { className: 'pswp-muted' }, presetNote || t('ui.noPresets'))
                  : presetRows.map((row) => {
                      const applies = pack !== null && packApplies(pack, row.id)
                      return h('span', {
                        key: row.id,
                        className: 'pswp-chip pswp-toggle',
                        'data-state': row.id === mode ? 'ok' : 'none',
                        title: row.description || row.id,
                      },
                        h('input', { type: 'checkbox', checked: applies, onChange: () => togglePreset(row.id) }),
                        h('span', {
                          className: 'pswp-link',
                          role: 'button',
                          tabIndex: 0,
                          onClick: () => { setModeTouched(true); setMode(row.id) },
                          onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setModeTouched(true); setMode(row.id) } },
                          title: t('ui.previewPreset'),
                        }, row.id),
                        row.name ? h('span', { className: 'pswp-subchip' }, row.name) : null,
                        row.isDefault ? h('span', { className: 'pswp-subchip' }, t('ui.default')) : null
                      )
                    })
              ),
              notApplied
                ? h('div', { className: 'pswp-note' }, t('ui.notEffectiveHint') + ' ' + mode)
                : null,
            ),
            (status.missed || 0) > 0
              ? h('section', { className: 'pswp-panel pswp-missbar' },
                  h('div', { className: 'pswp-panel-head' },
                    h('span', { className: 'pswp-side-title' }, t('ui.missBar')),
                    h('span', { className: 'pswp-chip', 'data-state': stateKey === 'error' ? 'error' : 'warn' }, String(status.missed || 0)),
                    h('span', { className: 'pswp-grow' }),
                    missedNote.length > 0 ? h('span', { className: 'pswp-muted' }, missedNote) : null
                  ),
                  missedList.length === 0
                    ? h('div', { className: 'pswp-muted pswp-miss-empty' }, missedNote.length > 0 ? missedNote : t('ui.missedUnavailable'))
                    : h('div', { className: 'pswp-misschips' },
                        missedList.map((item, index) => {
                          const label = String(item.section || '') + (item.key ? ' › ' + item.key : '')
                          const title = t('ui.missLocateHint')
                            + (item.reason ? ' · ' + item.reason : '')
                            + (item.declaredHash ? ' · ' + t('ui.packHash') + ' ' + item.declaredHash : '')
                            + (item.currentHash ? ' · ' + t('ui.currentHash') + ' ' + item.currentHash : '')
                          return h('button', {
                            key: String(item.section || '') + ':' + String(item.key || '') + ':' + index,
                            className: 'pswp-misschip',
                            title: title,
                            onClick: () => locateMiss(item),
                          }, label)
                        })
                      )
                )
              : null,
            h('section', { className: 'pswp-panel pswp-detail' },
              h('div', { className: 'pswp-panel-head' },
                h('span', { className: 'pswp-mono pswp-detail-name' }, section.length > 0 ? section : t('ui.pickSection')),
                section.length > 0 && entry !== undefined
                  ? h(React.Fragment, null,
                      h('span', { className: 'pswp-muted' }, t('ui.strategy')),
                      h('select', {
                        className: 'pswp-select',
                        value: entry.strategy,
                        onChange: (event) => setStrategy(event.target.value),
                      }, ['replace', 'merge', 'append'].map((value) => h('option', { key: value, value: value }, value))),
                      h(Button, { size: 'sm', variant: 'ghost', onClick: () => removeSection(section), disabled: busy }, t('ui.removeSection'))
                    )
                  : null,
                h('span', { className: 'pswp-grow' }),
                h('span', { className: 'pswp-muted' },
                  !detailReady
                    ? (mode.length === 0 ? t('ui.needMode') : ((detailLoading || detail === null) ? t('ui.loading') : t('ui.noSource')))
                    : detail.sourceAvailable
                      ? t('ui.sourceReady')
                      : (Array.isArray(detail.blocks) && detail.blocks.length > 0 ? t('ui.sourceStatus') : t('ui.noSource'))
                ),
                h(Button, { size: 'sm', variant: 'ghost', onClick: () => setRefreshTick((value) => value + 1), disabled: busy }, t('ui.refresh'))
              ),
              h('div', { className: 'pswp-bar' }, h('i', { style: { width: (coverage * 100).toFixed(1) + '%' } })),
              h('div', { className: 'pswp-message' }, message),
              pack === null
                ? h('div', { className: 'pswp-empty' }, t('ui.pickPack'))
                : section.length === 0
                  ? h('div', { className: 'pswp-empty' }, t('ui.pickSection'))
                  : h('div', { className: 'pswp-blocks' },
                      missing.length > 0
                        ? h('div', { className: 'pswp-missing' },
                            h('span', { className: 'pswp-muted' }, t('ui.missing') + ':'),
                            h(Button, {
                              size: 'sm',
                              variant: 'primary',
                              onClick: () => addAllBlocks(missing),
                              title: t('ui.addAllHint'),
                            }, t('ui.addAll') + ' (' + missing.length + ')'),
                            missing.map((block) => h('button', {
                              key: block.key,
                              className: 'pswp-missing-chip',
                              onClick: () => addBlock(block),
                              title: block.preview,
                            }, block.key))
                          )
                        : null,
                      packBlocks.length === 0
                        ? h('div', { className: 'pswp-empty' }, sourceBlocks.length > 0 ? t('ui.addBlocksHint') : t('ui.noBlocks'))
                        : packBlocks.map((block) => {
                            const source = sourceByKey.get(block.key)
                            const variants = variantsOf(block)
                            const variantHit = source !== undefined && block.sourceHash !== source.hash && variants.some((variant) => variant.sourceHash === source.hash)
                            const matchInfo = block.match === null || block.match === undefined
                              ? null
                              : (typeof block.match === 'string' ? { pattern: block.match } : block.match)
                            const patternHit = source !== undefined && source.hit === true && source.matchedBy === 'pattern'
                            // 命中判定与宿主一致：主指纹或变体指纹任一对上当前原文都算命中。
                            const hit = source !== undefined && (source.hit === true || block.sourceHash === source.hash || variantHit)
                            const sourceEmpty = source !== undefined && (source.content ?? '').trim().length === 0
                            const applicable = !notApplied && source !== undefined && !sourceEmpty
                            const canSaveVariant = applicable && !hit && typeof block.text === 'string' && block.text.trim().length > 0
                            const open = openVariants[block.key] === true
                            const chipState = !detailReady ? 'none' : (applicable ? (hit ? 'ok' : 'warn') : 'none')
                            const chipText = !detailReady
                              ? t('ui.loading')
                              : notApplied
                                ? t('ui.notEffective')
                                : (applicable ? (hit ? t('ui.hit') : t('ui.miss')) : t('ui.notApplicable'))
                            return h('div', {
                              key: block.key,
                              className: 'pswp-block' + (focusBlock !== null && focusBlock.section === section && focusBlock.key === block.key ? ' pswp-block-focus' : ''),
                              'data-block-key': block.key,
                            },
                              h('div', { className: 'pswp-block-head' },
                                h('span', { className: 'pswp-key' }, block.key),
                                h('span', { className: 'pswp-chip', 'data-state': chipState }, chipText),
                                variantHit && !notApplied ? h('span', { className: 'pswp-chip pswp-chip-sm', 'data-state': 'ok', title: t('ui.variantHitHint') }, t('ui.variantHit')) : null,
                                patternHit && !notApplied ? h('span', { className: 'pswp-chip pswp-chip-sm', 'data-state': 'ok', title: t('ui.matchHitHint') }, t('ui.matchHit')) : null,
                                source === undefined ? (detailReady ? h('span', { className: 'pswp-muted' }, t('ui.absent')) : null) : (sourceEmpty ? h('span', { className: 'pswp-muted' }, t('ui.emptySection')) : null),
                                h('span', { className: 'pswp-grow' }),
                                h(Button, { size: 'sm', variant: 'ghost', onClick: () => setOpenMatch((current) => Object.assign({}, current, { [block.key]: !openMatch[block.key] })) }, t('ui.match') + (matchInfo !== null ? ' ✓' : '')),
                                variants.length > 0 || canSaveVariant
                                  ? h(Button, { size: 'sm', variant: 'ghost', onClick: () => setOpenVariants((current) => Object.assign({}, current, { [block.key]: !open })) }, t('ui.variants') + ' (' + variants.length + ')')
                                  : null,
                                source === undefined || variantHit || patternHit || notApplied
                                  ? null
                                  : h(Button, { size: 'sm', variant: 'ghost', onClick: () => adoptHash(block.key), title: t('ui.adoptHashHint') }, t('ui.adoptHash')),
                                h(Button, { size: 'sm', variant: 'ghost', onClick: () => removeBlock(block.key) }, t('ui.removeBlock'))
                              ),
                              source === undefined ? null : h('div', { className: 'pswp-preview' }, source.content || source.preview),
                              h('textarea', {
                                className: 'pswp-text pswp-translation',
                                value: block.text,
                                placeholder: t('ui.translationHint'),
                                onChange: (event) => updateBlock(block.key, event.target.value),
                              }),
                              openMatch[block.key] === true
                                ? h('div', { className: 'pswp-match' },
                                    h('div', { className: 'pswp-variants-head' },
                                      h('span', { className: 'pswp-muted' }, t('ui.matchHint'))
                                    ),
                                    h('div', { className: 'pswp-match-row' },
                                      h('input', {
                                        className: 'pswp-filter',
                                        value: matchInfo !== null && typeof matchInfo.pattern === 'string' ? matchInfo.pattern : '',
                                        placeholder: t('ui.matchPattern'),
                                        onChange: (event) => setBlockMatch(block.key, 'pattern', event.target.value),
                                      }),
                                      h('input', {
                                        className: 'pswp-filter pswp-match-flags',
                                        value: matchInfo !== null && typeof matchInfo.flags === 'string' ? matchInfo.flags : '',
                                        placeholder: t('ui.matchFlags'),
                                        onChange: (event) => setBlockMatch(block.key, 'flags', event.target.value),
                                      })
                                    ),
                                    h('div', { className: 'pswp-muted pswp-match-hint' }, t('ui.templateHint'))
                                  )
                                : null,
                              open
                                ? h('div', { className: 'pswp-variants' },
                                    h('div', { className: 'pswp-variants-head' },
                                      h('span', { className: 'pswp-muted' }, t('ui.variantHint')),
                                      h('span', { className: 'pswp-grow' }),
                                      canSaveVariant
                                        ? h(Button, { size: 'sm', variant: 'primary', onClick: () => saveVariant(block.key), title: t('ui.saveVariantHint') }, t('ui.saveVariant'))
                                        : null
                                    ),
                                    variants.length === 0
                                      ? h('div', { className: 'pswp-empty' }, t('ui.noVariants'))
                                      : variants.map((variant) => {
                                          const matched = source !== undefined && variant.sourceHash === source.hash
                                          return h('div', { key: variant.sourceHash, className: 'pswp-variant', 'data-state': matched ? 'ok' : 'none' },
                                            h('div', { className: 'pswp-variant-row' },
                                              h('span', { className: 'pswp-key pswp-mono', title: variant.sourceHash }, variant.sourceHash.slice(0, 8)),
                                              matched ? h('span', { className: 'pswp-chip pswp-chip-sm', 'data-state': 'ok' }, t('ui.variantMatched')) : h('span', { className: 'pswp-muted' }, t('ui.variantIdle')),
                                              h('span', { className: 'pswp-grow' }),
                                              h(Button, { size: 'sm', variant: 'ghost', onClick: () => swapVariant(block.key, variant.sourceHash), title: t('ui.variantSwapHint') }, t('ui.variantSwap')),
                                              h(Button, { size: 'sm', variant: 'ghost', onClick: () => removeVariant(block.key, variant.sourceHash) }, t('ui.removeVariant'))
                                            ),
                                            h('textarea', {
                                              className: 'pswp-text pswp-translation',
                                              value: variant.text,
                                              onChange: (event) => updateVariant(block.key, variant.sourceHash, event.target.value),
                                            })
                                          )
                                        })
                                  )
                                : null
                            )
                          })
                    )
            )
          )
        )
      )
    }

    /** View 内的会话包装：拿不到会话 id 时直接说明。 */
    function SessionView (props) {
      const t = props.t || identity
      const sessionId = props.sessionId || ''
      if (sessionId.length === 0) return h('p', { className: 'pswp-muted', style: { padding: '12px' } }, t('ui.noSession'))
      return h(Editor, { key: sessionId, sessionId: sessionId, t: t })
    }

    const dictionaries = {
      zh: {
            "view.title": "提示词替换",
            "status.none": "未绑定替换包",
            "status.ok": "全部命中",
            "status.warn": "有块未命中",
            "status.error": "覆盖率过低",
            "status.empty": "无替换块",
            "status.staleSuffix": "（上一轮，本会话还没跑过）",
            "ui.newPack": "新建替换包",
            "ui.import": "导入",
            "ui.importHint": "粘贴替换包 JSON",
            "ui.chooseFile": "选择文件…",
            "ui.chooseFileHint": "或把 .json 拖进来；也可以直接粘贴",
            "msg.readFailed": "读取文件失败:",
            "ui.importRun": "导入",
            "ui.empty": "还没有替换包",
            "ui.noEntries": "这个替换包还没有条目",
            "ui.bound": "已绑定",
            "ui.preset": "预设",
            "ui.bindHint": "勾选生效的预设，点右上角保存",
            "ui.presets": "预设绑定",
            "ui.noPresets": "没有读到预设，可在下方手填",
            "ui.default": "默认",
            "ui.inEffect": "生效中",
            "ui.thisSession": "本会话",
            "ui.inEffectHint": "当前起效的替换包",
            "ui.thisSessionHint": "当前会话的预设正使用这个替换包",
            "ui.presetsUnit": " 个预设",
            "ui.packsHint": "选择一个替换包来编辑它的生效预设",
            "ui.presetsFor": "该替换包对哪些预设生效",
            "ui.noPack": "未选择替换包",
            "ui.rename": "改名",
            "ui.renameIcon": "✎ 改名",
            "ui.previewPreset": "切换到该预设预览",
            "ui.saveFirst": "先保存当前改动再改名",
            "ui.renameHint": "新的包 id（等于文件名）",
            "ui.confirm": "确定",
            "ui.cancel": "取消",
            "ui.unsaved": "未保存",
            "ui.packs": "替换包",
            "ui.activePack": "起效包",
            "ui.activeNone": "未启用",
            "ui.disableActive": "停用",
            "ui.setActive": "启用此替换包",
            "ui.enabled": "已启用",
            "ui.sections": "段落",
            "ui.availableSections": "可添加的段落（来自宿主）",
            "ui.probe": "探测",
            "msg.probed": "已探测到段落：",
            "msg.probePartial": "（空正文的动态段落需真实请求后才有块）",
            "ui.noAvailable": "没有可添加的段落",
            "ui.addSectionHint": "点击把这个段落加进替换包",
            "ui.addBlocksHint": "原文有可替换的块：点虚线块键逐个加入，或直接「全部加入」",
            "ui.filter": "过滤",
            "ui.addSection": "输入段落名后回车新建",
            "ui.add": "新建",
            "ui.removeSection": "移除段落",
            "ui.needMode": "先选一个预设",
            "ui.blocksUnit": " 块",
            "msg.renamed": "已改名",
            "msg.activated": "已启用",
            "msg.deactivated": "已停用",
            "msg.activatedDirty": "已启用；勾选的预设要先保存才生效",
            "msg.discard": "有未保存的改动，仍要切换吗？",
            "msg.confirmRemoveSection": "确认从这个包里移除该段落？",
            "ui.bind": "绑定到预设",
            "ui.unbind": "取消绑定",
            "ui.save": "保存",
            "ui.exportMd": "导出对照",
            "ui.exportMdHint": "下载 Markdown：逐块列出原文与译文，便于校对",
            "ui.exportJson": "导出 JSON",
            "ui.delete": "删除替换包",
            "ui.state": "状态",
            "ui.pickPack": "选择左侧的替换包",
            "ui.pickSection": "选择段落",
            "ui.strategy": "策略",
            "ui.noSource": "尚未拿到原文（发一轮请求或点「刷新」）",
            "ui.refresh": "刷新",
            "ui.absentHint": "另有块在本会话不适用（不计入未命中）：",
            "ui.sourceReady": "原文就绪",
            "ui.sourceStatus": "原文不可用；点「刷新」或发送一轮请求后再试",
            "ui.noBlocks": "这个段落没有可替换的块",
            "ui.missing": "原文中尚未加入的块",
            "ui.addAll": "全部加入",
            "ui.addAllHint": "把这一个段落里所有原文块一次性加入当前替换包",
            "ui.hit": "命中",
            "ui.miss": "未命中",
            "ui.variants": "变体",
            "ui.match": "正则匹配",
            "ui.matchHint": "整段匹配当前原文后替换；主指纹与变体都不符时才会尝试。清空表达式即关闭。",
            "ui.matchPattern": "整段正则表达式（自动要求匹配整段原文）",
            "ui.matchFlags": "flags",
            "ui.matchHit": "正则命中",
            "ui.matchHitHint": "主指纹和变体都没对上，但有 match 正则整段匹配当前原文",
            "ui.templateHint": "译文里用 {{1}}、{{name}} 引用捕获组，{{0}} 引用整块原文（仅正则命中时渲染）",
            "ui.variantHit": "变体命中",
            "ui.variantHitHint": "主指纹已过期，靠同块的变体译文命中当前原文",
            "ui.variantHint": "同一块在不同状态下有两种原文时，把另一状态的译文存成变体；宿主会按当前原文自动挑用。",
            "ui.variantMatched": "匹配当前原文",
            "ui.variantIdle": "其他状态",
            "ui.saveVariant": "存为变体",
            "ui.saveVariantHint": "把上面的译文按当前原文的指纹另存为变体，原主译文保留",
            "ui.variantSwap": "设为主译文",
            "ui.variantSwapHint": "与主译文互换：主指纹切到这条变体，旧主译文变成变体",
            "ui.removeVariant": "删除",
            "ui.noVariants": "还没有变体",
            "ui.adoptHashHint": "把主指纹改成当前原文的指纹（旧指纹下的译文会失效；想两种状态都保留就用变体）",
            "ui.absent": "原文中不存在",
            "ui.loading": "加载中…",
            "ui.notApplicable": "不适用",
            "ui.notEffective": "未生效",
            "ui.notEffectiveHint": "该替换包不对当前预览预设生效，本页仅作编辑预览，不会替换正文：",
            "ui.emptySection": "当前为空段落",
            "ui.missBar": "未命中块",
            "ui.missLocateHint": "点击跳转到该段落并定位到未命中块",
            "ui.missedUnavailable": "暂时拿不到未命中块列表；可点「刷新」或发送一轮请求后再试",
            "ui.missedPreviewEmpty": "预览里这些段落为空，可能还有未记录的漂移：",
            "ui.missedLiveClean": "实时对照没有发现未命中块（上一轮统计可能已过期，发送一轮请求后会刷新）",
            "ui.packHash": "包内指纹",
            "ui.currentHash": "当前指纹",
            "msg.missOtherPack": "当前查看的包不包含这个段落，请先切换到起效包：",
            "ui.adoptHash": "取当前指纹",
            "ui.removeBlock": "移除",
            "ui.translationHint": "译文（留空表示保留原文）",
            "ui.noSession": "未检测到当前会话",
            "msg.saved": "已保存",
            "msg.deleted": "已删除",
            "msg.created": "已新建",
            "msg.imported": "已导入",
            "msg.confirmDelete": "确认删除这个替换包？"
      },
      en: {
            "view.title": "Prompt swap",
            "status.none": "No pack bound",
            "status.ok": "All blocks matched",
            "status.warn": "Some blocks missed",
            "status.error": "Coverage too low",
            "status.empty": "No blocks",
            "status.staleSuffix": " (last run, this session has not run yet)",
            "ui.newPack": "New pack",
            "ui.import": "Import",
            "ui.importHint": "Paste pack JSON",
            "ui.chooseFile": "Choose file…",
            "ui.chooseFileHint": "or drop a .json here; pasting also works",
            "msg.readFailed": "Read file failed:",
            "ui.importRun": "Import",
            "ui.empty": "No packs yet",
            "ui.noEntries": "No sections in this pack",
            "ui.bound": "Bound",
            "ui.preset": "Preset",
            "ui.bindHint": "Check presets, then Save (top right)",
            "ui.presets": "Preset bindings",
            "ui.noPresets": "No presets listed; type one below",
            "ui.default": "default",
            "ui.inEffect": "in effect",
            "ui.thisSession": "this session",
            "ui.inEffectHint": "The pack currently in effect",
            "ui.thisSessionHint": "The current session's preset uses this pack",
            "ui.presetsUnit": " presets",
            "ui.packsHint": "Pick a pack to edit the presets it applies to",
            "ui.presetsFor": "Presets this pack applies to",
            "ui.noPack": "No pack selected",
            "ui.rename": "Rename",
            "ui.renameIcon": "✎ Rename",
            "ui.previewPreset": "Preview this preset",
            "ui.saveFirst": "Save changes before renaming",
            "ui.renameHint": "New pack id (the file name)",
            "ui.confirm": "OK",
            "ui.cancel": "Cancel",
            "ui.unsaved": "unsaved",
            "ui.packs": "Packs",
            "ui.activePack": "Active pack",
            "ui.activeNone": "none",
            "ui.disableActive": "Disable",
            "ui.setActive": "Enable this pack",
            "ui.enabled": "Enabled",
            "ui.sections": "Sections",
            "ui.availableSections": "Available sections (from host)",
            "ui.probe": "Probe",
            "msg.probed": "Probed sections:",
            "msg.probePartial": " (dynamic sections need a real request for their text)",
            "ui.noAvailable": "No sections to add",
            "ui.addSectionHint": "Add this section to the pack",
            "ui.addBlocksHint": "The original text has blocks: click a dashed key, or Add all",
            "ui.filter": "Filter",
            "ui.addSection": "Type a section name, press Enter",
            "ui.add": "Add",
            "ui.removeSection": "Remove section",
            "ui.needMode": "Pick a preset first",
            "ui.blocksUnit": " blocks",
            "msg.renamed": "Renamed",
            "msg.activated": "Enabled",
            "msg.deactivated": "Disabled",
            "msg.activatedDirty": "Enabled; save the checked presets to apply them",
            "msg.discard": "Unsaved changes; switch anyway?",
            "msg.confirmRemoveSection": "Remove this section from the pack?",
            "ui.bind": "Bind",
            "ui.unbind": "Unbind",
            "ui.save": "Save",
            "ui.exportMd": "Export diff",
            "ui.exportMdHint": "Download Markdown listing source and translation per block",
            "ui.exportJson": "Export JSON",
            "ui.delete": "Delete pack",
            "ui.state": "State",
            "ui.pickPack": "Pick a pack on the left",
            "ui.pickSection": "Pick a section",
            "ui.strategy": "Strategy",
            "ui.noSource": "No source yet (send a turn or press Refresh)",
            "ui.refresh": "Refresh",
            "ui.absentHint": "Blocks not applicable in this session (not counted as misses):",
            "ui.sourceReady": "Source ready",
            "ui.sourceStatus": "Source unavailable; press Refresh or send a turn",
            "ui.noBlocks": "No blocks in this section",
            "ui.missing": "Blocks not in this pack",
            "ui.addAll": "Add all",
            "ui.addAllHint": "Add every source block of this section to the pack at once",
            "ui.hit": "hit",
            "ui.miss": "miss",
            "ui.variants": "variants",
            "ui.match": "Regex match",
            "ui.matchHint": "Replace when the whole block matches this regex; tried only after the primary hash and variants miss. Clear the pattern to turn it off.",
            "ui.matchPattern": "Full-block regex (the whole block must match)",
            "ui.matchFlags": "flags",
            "ui.matchHit": "regex hit",
            "ui.matchHitHint": "Primary hash and variants missed, but a match regex matched the whole current source",
            "ui.templateHint": "Use {{1}} or {{name}} in the translation to insert capture groups, and {{0}} for the whole source (rendered only on a regex hit)",
            "ui.variantHit": "variant hit",
            "ui.variantHitHint": "The primary hash is stale; a variant of the same block matched the current source",
            "ui.variantHint": "When one block has two source texts in different states, store the other state's translation as a variant; the host picks by current source hash.",
            "ui.variantMatched": "current source",
            "ui.variantIdle": "other state",
            "ui.saveVariant": "Save as variant",
            "ui.saveVariantHint": "Store the translation above under the current source hash, keeping the primary entry",
            "ui.variantSwap": "Make primary",
            "ui.variantSwapHint": "Swap with the primary entry; the primary hash moves to this variant",
            "ui.removeVariant": "Remove",
            "ui.noVariants": "No variants yet",
            "ui.adoptHashHint": "Rewrite the primary hash to the current source (the old hash becomes stale; use a variant to keep both states)",
            "ui.absent": "absent",
            "ui.loading": "Loading…",
            "ui.notApplicable": "n/a",
            "ui.notEffective": "not active",
            "ui.notEffectiveHint": "This pack is not enabled for the previewed preset; editing only, text is not replaced:",
            "ui.emptySection": "empty section",
            "ui.missBar": "Missed blocks",
            "ui.missLocateHint": "Jump to this block in its section",
            "ui.missedUnavailable": "Missed block list is not available yet; press Refresh or send a turn",
            "ui.missedPreviewEmpty": "Preview sections are empty; there may be unrecorded drift:",
            "ui.missedLiveClean": "Live check found no missed blocks (the last run may be stale; send a turn to refresh)",
            "ui.packHash": "pack hash",
            "ui.currentHash": "current hash",
            "msg.missOtherPack": "The selected pack does not contain this section; switch to the active pack:",
            "ui.adoptHash": "Adopt hash",
            "ui.removeBlock": "Remove",
            "ui.translationHint": "Translation (empty keeps original)",
            "ui.noSession": "No active session",
            "msg.saved": "Saved",
            "msg.deleted": "Deleted",
            "msg.created": "Created",
            "msg.imported": "Imported",
            "msg.confirmDelete": "Delete this pack?"
      },
    }

    const CSS_EXTRA = ".pswp-root{display:flex;flex-direction:column;height:100%;min-height:0;gap:10px;padding:12px;box-sizing:border-box;font-size:13px;color:var(--dsw-alias-label-primary,inherit)}\n.pswp-root[data-standalone=\"true\"]{height:auto;max-height:calc(100vh - 200px);padding:0}\n.pswp-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}\n.pswp-title{display:flex;align-items:center;gap:8px;min-width:0;flex:1;flex-wrap:wrap}\n.pswp-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}\n.pswp-chip{display:inline-flex;align-items:center;gap:4px;font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid currentColor;color:var(--dsw-alias-label-secondary,#999);white-space:nowrap}\n.pswp-chip[data-state=\"ok\"]{color:var(--dsw-alias-state-success-primary,#3fb950)}\n.pswp-chip[data-state=\"warn\"]{color:var(--dsw-alias-state-warn-primary,#e0a33a)}\n.pswp-chip[data-state=\"error\"]{color:var(--dsw-alias-state-error-primary,#ff6b6b)}\n.pswp-chip[data-state=\"none\"]{color:var(--dsw-alias-label-tertiary,#888)}\n.pswp-toggle{cursor:pointer;gap:5px}\n.pswp-subchip{font-size:10px;opacity:.85;border-left:1px solid currentColor;padding-left:5px}\n.pswp-mono{font-family:ui-monospace,monospace}\n.pswp-body{display:flex;gap:12px;flex:1;min-height:0;max-height:calc(100vh - 200px)}\n.pswp-side{width:250px;flex:none;display:flex;flex-direction:column;gap:6px;min-height:0;max-height:100%;overflow:hidden}\n.pswp-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:10px;min-height:0;max-height:100%}\n.pswp-side-head{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9))}\n.pswp-side-title{font-weight:600;color:var(--dsw-alias-label-primary,inherit)}\n.pswp-grow{flex:1}\n.pswp-filter{min-width:0;flex:1;padding:4px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.45));background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.16));color:var(--dsw-alias-label-primary,inherit);font-size:12px}\n.pswp-filter:focus{outline:none;border-color:var(--dsw-alias-brand-primary,#4c8dff)}\n.pswp-list{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:10px;overflow:auto;min-height:60px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.07))}\n.pswp-packs{max-height:160px}\n.pswp-sections{flex:1;min-height:110px;min-width:0}\n.pswp-import{display:flex;flex-direction:column;gap:6px}\n.pswp-import-file{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}\n.pswp-file{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.45));background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.16));cursor:pointer;color:var(--dsw-alias-label-primary,inherit)}\n.pswp-file:hover{border-color:var(--dsw-alias-brand-primary,#4c8dff)}\n.pswp-file input{display:none}\n.pswp-row{display:flex;align-items:center;gap:6px;padding:6px 9px;cursor:pointer;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}\n.pswp-row:last-child{border-bottom:none}\n.pswp-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}\n.pswp-row[data-active=\"true\"]{background:var(--dsw-alias-interactive-bg-active,rgba(128,128,128,.22))}\n.pswp-row-main{flex:1;min-width:0}\n.pswp-row-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.pswp-row-sub{font-size:11px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.pswp-panel{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:8px;min-height:0;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.07))}\n.pswp-detail{flex:1;overflow:auto}\n.pswp-panel-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}\n.pswp-detail-name{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:50%}\n.pswp-select{padding:2px 6px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.25));background:var(--dsw-alias-bg-base,transparent);color:inherit;font-size:12px}\n.pswp-chips{display:flex;flex-wrap:wrap;gap:6px;max-height:96px;overflow:auto}\n.pswp-bar{height:6px;border-radius:3px;background:rgba(128,128,128,.22);overflow:hidden}\n.pswp-bar > i{display:block;height:100%;background:var(--dsw-alias-state-success-primary,#3fb950);transition:width .2s}\n.pswp-message{font-size:12px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));min-height:16px}\n.pswp-empty{padding:10px;font-size:12px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9))}\n.pswp-blocks{display:flex;flex-direction:column;gap:8px;min-height:0}\n.pswp-block{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:6px;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12))}\n.pswp-block-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}\n.pswp-key{font-family:ui-monospace,monospace;font-size:12px}\n.pswp-chip-sm{font-size:10px;padding:0 6px}\n.pswp-variants{display:flex;flex-direction:column;gap:6px;border-top:1px dashed var(--dsw-alias-border-l2,rgba(128,128,128,.35));padding-top:7px}\n.pswp-variants-head{display:flex;align-items:center;gap:6px;font-size:11px;flex-wrap:wrap}\n.pswp-variant{display:flex;flex-direction:column;gap:4px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.25));padding:5px 6px}\n.pswp-variant[data-state=ok]{border-color:var(--dsw-alias-state-success-primary,#3fb950)}\n.pswp-variant-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}\n.pswp-variant .pswp-text{min-height:42px;font-size:11px}\n.pswp-preview{font-family:ui-monospace,monospace;font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:180px;overflow:auto;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.95));background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05));border-radius:6px;padding:4px 6px}\n.pswp-text{width:100%;box-sizing:border-box;min-height:56px;resize:vertical;padding:6px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.25));background:var(--dsw-alias-bg-base,transparent);color:inherit;font-family:inherit;font-size:12px}\n.pswp-translation{font-family:ui-monospace,monospace}\n.pswp-missing{display:flex;flex-wrap:wrap;gap:5px;align-items:center}\n.pswp-missing-chip{font-family:ui-monospace,monospace;font-size:11px;padding:2px 8px;border-radius:999px;border:1px dashed var(--dsw-alias-border-l2,rgba(128,128,128,.4));background:transparent;color:inherit;cursor:pointer}\n.pswp-missing-chip:hover{border-style:solid}\n.pswp-dot{display:inline-flex;align-items:center;padding:0 4px}\n.pswp-toggle{color:var(--dsw-alias-label-primary,inherit)}\n.pswp-toggle[data-state=\"ok\"]{border-color:var(--dsw-alias-state-success-primary,#3fb950)}\n.pswp-toggle[data-state=\"warn\"]{border-color:var(--dsw-alias-state-warn-primary,#e0a33a)}\n.pswp-toggle[data-state=\"none\"]{border-color:var(--dsw-alias-border-l2,rgba(128,128,128,.4))}\n.pswp-dotmark{width:7px;height:7px;border-radius:50%;display:inline-block;background:var(--dsw-alias-state-success-primary,#3fb950);flex:none}\n.pswp-add{display:flex;align-items:center;gap:6px;padding:4px 6px;border:1px dashed var(--dsw-alias-border-l2,rgba(128,128,128,.45));border-radius:10px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.05))}\n.pswp-add-icon{font-size:15px;line-height:1;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));padding:0 2px}\n.pswp-add-input{flex:1;min-width:0;padding:4px 6px;border:none;background:transparent;color:inherit;font-size:12px}\n.pswp-add-input:focus{outline:none}\n.pswp-link{color:var(--dsw-alias-label-primary,inherit);cursor:pointer;border-radius:4px}\n.pswp-link:hover{text-decoration:underline}\n.pswp-link:focus-visible{outline:1px solid var(--dsw-alias-brand-primary,#4c8dff);outline-offset:1px}\n[data-conversation-content]:has([data-prompt-swap-view]) > [data-width-handle]{display:none!important}\n.pswp-filter::placeholder{color:var(--dsw-alias-label-secondary,rgba(175,175,175,.95));opacity:1}\n.pswp-current-id{font-family:ui-monospace,monospace;font-size:15px;font-weight:600}\n.pswp-row-rename{flex:1;min-width:0;padding:3px 6px;border-radius:6px;border:1px solid var(--dsw-alias-brand-primary,#4c8dff);background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font-family:ui-monospace,monospace;font-size:12px}\n.pswp-row-actions{display:flex;gap:4px;align-items:center;flex:none}\n.pswp-active-row{display:flex;align-items:center;gap:6px;font-size:12px;padding:0 2px}\n.pswp-available{max-height:150px}\n.pswp-export{font-size:12px;color:var(--dsw-alias-link,#4c8dff);text-decoration:none;padding:2px 6px;border-radius:6px;white-space:nowrap}\n.pswp-export:hover{text-decoration:underline}\n[data-conversation-tabs] button[role=\"tab\"][data-prompt-swap-tab=\"warn\"]{color:var(--dsw-alias-state-warn-primary,#e0a33a)}\n[data-conversation-tabs] button[role=\"tab\"][data-prompt-swap-tab=\"error\"]{color:var(--dsw-alias-state-error-primary,#ff6b6b)}\n.pswp-match{display:flex;flex-direction:column;gap:6px;border-top:1px dashed var(--dsw-alias-border-l2,rgba(128,128,128,.35));padding-top:7px}\n.pswp-match-row{display:flex;align-items:center;gap:6px}\n.pswp-match-flags{flex:none;width:72px}\n.pswp-match-hint{font-size:11px}"

    const CSS_ATTR = 'dsh-prompt-swap'
    const CSS_MISS = ".pswp-missbar{border:1px solid var(--dsw-alias-state-warn-primary,#e0a33a);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08))}\n.pswp-misschips{display:flex;flex-wrap:wrap;gap:6px}\n.pswp-misschip{cursor:pointer;font-family:ui-monospace,monospace;font-size:11px;padding:2px 8px;border-radius:6px;border:1px solid var(--dsw-alias-state-warn-primary,#e0a33a);background:transparent;color:var(--dsw-alias-state-warn-primary,#e0a33a)}\n.pswp-misschip:hover{filter:brightness(1.15)}\n.pswp-block-focus{outline:2px solid var(--dsw-alias-state-warn-primary,#e0a33a);outline-offset:2px;border-radius:6px}\n.pswp-row-miss{margin-left:6px}\n.pswp-miss-empty{font-size:12px}\n.pswp-note{font-size:12px;color:var(--dsw-alias-state-warn-primary,#e0a33a);border:1px dashed var(--dsw-alias-state-warn-primary,#e0a33a);border-radius:8px;padding:6px 8px}"

    /** 注入全局样式：热更后先删同名旧标签再插，否则新规则不生效。 */
    function injectStyle () {
      if (typeof document === 'undefined') return () => {}
      document.querySelectorAll('style[data-plugin-css="' + CSS_ATTR + '"]').forEach((node) => node.remove())
      const style = document.createElement('style')
      style.dataset.pluginCss = CSS_ATTR
      style.textContent = CSS + '\n' + CSS_EXTRA + '\n' + CSS_MISS
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    /** 给本插件的 View tab 打上状态标记，供 CSS 着色（tab 上没有 id 属性，只能按文案认）。 */
    function installTabTagger (t) {
      if (typeof document === 'undefined') return () => {}
      const labels = new Set([t('view.title')])
      const tag = () => {
        const state = document.documentElement.dataset.promptSwapState || 'none'
        document.querySelectorAll('[data-conversation-tabs] button[role="tab"]').forEach((node) => {
          const text = (node.textContent || '').trim()
          if (labels.has(text)) node.setAttribute('data-prompt-swap-tab', state)
          else if (node.hasAttribute('data-prompt-swap-tab')) node.removeAttribute('data-prompt-swap-tab')
        })
      }
      let scheduled = false
      const schedule = () => {
        if (scheduled) return
        scheduled = true
        const run = () => { scheduled = false; tag() }
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(run)
        else setTimeout(run, 16)
      }
      const observer = typeof MutationObserver === 'function' ? new MutationObserver(schedule) : undefined
      observer?.observe(document.body, { childList: true, subtree: true, characterData: true })
      tag()
      return () => observer?.disconnect()
    }

    const inject = ['slots', 'locale']

    function apply (ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'prompt-swap: dictionaries')
      const t = ctx.locale.bind(NS)
      const withT = (Component) => (props) => h(Component, Object.assign({}, props, { t: props.t || t }))

      ctx.effect(() => injectStyle(), 'prompt-swap: styles')
      ctx.effect(() => installTabTagger(t), 'prompt-swap: tab status')

      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: VIEW_ID,
        order: 25,
        label: () => t('view.title'),
        locale: NS,
      }, withT(SessionView)))

      ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
        name: 'conversation.session.header.utilities',
        id: 'prompt-swap-status',
        order: 100,
        locale: NS,
      }, withT(StatusDot)))

      // 插件详情页（设置 → 插件 → 本插件）里的同一套编辑面板。
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: 'dsh-prompt-swap',
        locale: NS,
      }, withT((props) => h(Editor, { standalone: true, sessionId: '', t: props.t || t }))))

    }

    return { inject: inject, apply: apply }
  },
})
