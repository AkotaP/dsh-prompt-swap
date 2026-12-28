import assert from 'node:assert/strict'
import test from 'node:test'

test('客户端 bundle 注册 View、状态点与插件配置面板，并注入样式', async () => {
  let loaded
  let styles = 0
  let styleNode = null
  globalThis.window = { __ModuleLoader__: { load: (config) => { loaded = config } } }
  globalThis.document = {
    documentElement: { dataset: {} },
    body: {},
    querySelectorAll: () => ({ forEach: () => {} }),
    createElement: () => { const node = { dataset: {}, remove () {}, textContent: '' }; styleNode = node; return node },
    head: { appendChild: () => { styles += 1 } },
    addEventListener: () => {},
    removeEventListener: () => {},
    hidden: false,
  }
  await import('../lib/client.js')
  assert.equal(loaded.id, 'dsh-prompt-swap')

  const React = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
  }
  const primitives = { Button: () => null, StateDot: () => null, MenuItemButton: () => null }
  const module = loaded.factory((name) => name === 'react' ? React : primitives)
  assert.deepEqual(module.inject, ['slots', 'locale'])

  const slots = []
  const dictionaries = {}
  const ctx = {
    effect: (execute) => execute(),
    locale: {
      register: (namespace, value) => { dictionaries[namespace] = value; return () => {} },
      bind: () => (key) => key,
    },
    slots: {
      inject: (owner, callback) => callback(),
      register: (options, component) => { slots.push({ options, component }); return () => {} },
    },
  }
  module.apply(ctx)
  assert.deepEqual(slots.map(slot => slot.options.name), [
    'conversation.view',
    'conversation.session.header.utilities',
    'plugins.bundle.config',
  ])
  assert.equal(slots[0].options.id, 'prompt-swap-editor')
  assert.equal(slots[1].options.id, 'prompt-swap-status')
  assert.equal(slots[2].options.key, 'dsh-prompt-swap')
  assert.ok(dictionaries['prompt-swap'].zh['view.title'])
  assert.ok(dictionaries['prompt-swap'].en['view.title'])
  assert.ok(dictionaries['prompt-swap'].zh['ui.variants'], '中文要有变体文案')
  assert.ok(dictionaries['prompt-swap'].zh['ui.match'], '中文要有正则匹配文案')
  assert.ok(dictionaries['prompt-swap'].en['ui.match'], '英文要有正则匹配文案')
  assert.ok(styleNode !== null && styleNode.textContent.includes('.pswp-match'), '正则编辑区样式应当注入')
  assert.ok(dictionaries['prompt-swap'].zh['ui.chooseFile'], '导入要有文件选择文案')
  assert.ok(dictionaries['prompt-swap'].en['ui.variants'], '英文要有变体文案')
  assert.ok(dictionaries['prompt-swap'].zh['ui.missBar'], '中文要有未命中定位文案')
  assert.ok(dictionaries['prompt-swap'].en['ui.missLocateHint'], '英文要有未命中定位文案')
  assert.ok(dictionaries['prompt-swap'].zh['ui.notEffective'], '中文要有未生效文案')
  assert.equal(styles, 1)
  assert.ok(styleNode !== null && styleNode.textContent.includes('.pswp-variant'), '变体样式应当注入')
  assert.ok(styleNode !== null && styleNode.textContent.includes('.pswp-misschip'), '未命中跳转样式应当注入')
  assert.ok(styleNode !== null && styleNode.textContent.includes('.pswp-note'), '未生效提示样式应当注入')
})

/** 把一层组件调用展开成元素树，用来抓组件里的运行期错误。 */
function render (component, props) {
  const node = component(props)
  if (typeof node === 'function') return render(node, props)
  if (node !== null && typeof node === 'object' && typeof node.type === 'function') return render(node.type, node.props)
  return node
}

test('三个面板入口都能渲染出元素树', async () => {
  let loaded
  globalThis.window = { __ModuleLoader__: { load: (config) => { loaded = config } } }
  globalThis.document = {
    documentElement: { dataset: {} },
    body: {},
    querySelectorAll: () => ({ forEach: () => {} }),
    createElement: () => ({ dataset: {}, remove () {}, textContent: '' }),
    head: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    hidden: true,
  }
  await import('../lib/client.js?render-smoke')
  const React = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial }),
  }
  const primitives = {
    Button: (props) => ({ type: 'button', props }),
    StateDot: () => ({ type: 'span', props: {} }),
    MenuItemButton: (props) => ({ type: 'button', props }),
  }
  const module = loaded.factory((name) => name === 'react' ? React : primitives)
  const slots = []
  const ctx = {
    effect: (execute) => execute(),
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject: (owner, callback) => callback(),
      register: (options, component) => { slots.push({ options, component }); return () => {} },
    },
  }
  module.apply(ctx)
  const t = (key) => key
  for (const slot of slots) {
    const tree = render(slot.component, { sessionId: 's1', t, view: 'page' })
    assert.ok(tree !== null && typeof tree === 'object', slot.options.name + ' 应当渲染出元素')
  }
})
