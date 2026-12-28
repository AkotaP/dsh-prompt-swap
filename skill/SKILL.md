---
name: dsh-prompt-swap
description: 维护 DSH 系统提示词替换包：查看段落与块指纹、写或改 packs/ 下的替换包、选择起效的包并勾选它生效的预设、导入导出与对照导出、排查指纹漂移与覆盖率。
---

# 提示词替换（dsh-prompt-swap）

插件只提供机制，不预置任何替换包；没有起效包时正文与宿主原样一致。

## 文件位置

`${DSH_HOME:-~/.dsh}/dsh-prompt-swap/`

- `packs/<id>.json`：替换包，一个文件就是一份完整预设。
- `bindings.json`：当前起效的包，`{ "active": "zh-ptc" }`；`null` 表示停用。

插件只把配置放在磁盘上：命中统计（含未命中块详情）只保存在宿主进程内存里，不落盘。DSH 重启或插件重载后状态从空开始，发一轮真实请求后恢复；旧版本遗留的 `status.json` 会在插件加载时清掉。块级详情只能走 `GET /dsh-prompt-swap/section`、`GET /dsh-prompt-swap/missed`、`/export`，或直接对比当前 DSH 源码。

改完文件下一轮请求即生效，不需要重载；写入用临时文件加原子改名。

## 包格式

```json
{
  "schemaVersion": 1,
  "id": "zh-ptc",
  "kind": "localize",
  "dshVersion": "0.4.0-alpha.2",
  "presets": ["ptc", "standard"],
  "entries": {
    "tools:sdk": {
      "strategy": "merge",
      "blockRule": "jsdoc",
      "blocks": [{ "key": "tool:read/desc", "sourceHash": "3f9a1c7e42b0d8e5", "text": "……" }]
    }
  }
}
```

- `id` 必须等于文件名（不含 `.json`），只允许 `[A-Za-z0-9._-]`，长度 1–64；`presets` 是本包生效的预设，`["*"]` 表示全部，空数组表示不生效；旧 `label` 忽略。
- `kind` 只用于展示：`localize` / `compact` / `restyle` / `augment` / `fallback`。
- `entries` 的键是宿主段落名（如 `tools:sdk`、`tool:read`）；包内不存原文，原文每轮从组装结果读取。状态按会话记录在内存里，通过 `/status?session=<会话 id>` 查看；预设维度的最近一轮用 `/status?mode=<预设>` 或 `/missed?mode=<预设>`。
- 一个段落可以有多个块：例如 `tools:sdk` 通常有 200 个以上块（工具说明、参数、输出字段各占一块），不是「一节一个块」。

同一段落有多种固定原文时（如 `plan:status` 开/关文案），给块加 `variants: [{ sourceHash, text }]`；面板里可以展开变体区直接增删改，不必手写 JSON。

原文会随环境变化时（如 `mcp-resource-servers` 的服务器名列表），不要穷举变体：给块加 `match` 正则，译文里用占位符引用捕获组，一条规则覆盖所有组合：

```json
{
  "key": "whole",
  "match": { "pattern": "^## MCP resource servers\\n\\nUse list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names as the server argument: (\\[.*\\])\\.$", "flags": "s" },
  "text": "## MCP 资源服务器\\n\\n使用 list_mcp_resources、list_mcp_resource_templates 或 read_mcp_resource，并将下列名称之一作为 server 参数：{{1}}。"
}
```

- `match` 接受 `{ pattern, flags }` 或纯字符串；flags 里的 `g`/`y` 会被忽略。
- 正则必须**整段匹配**块正文，不匹配仍按 `drift` 回退原文；宿主改了模板文字时也会失效。
- 译文模板：`{{0}}` 是整块原文，`{{1}}`/`{{2}}`… 是数字捕获组，`{{name}}` 是命名捕获组；只有正则命中时才渲染，主指纹/变体命中时译文按字面使用。数字组越界记未命中（`template`）；未匹配到的命名占位符原样保留（可能是宿主插值变量）。
- 命中优先级：主指纹 → `variants` → `match`。面板里块的「正则匹配」按钮可以编辑表达式与 flags。

## 块键与指纹

块级详情从 `GET /dsh-prompt-swap/section?session=<id>&mode=<预设>&name=<段落>` 的 `blocks[]` 读取，每项含 `{ key, hash, length, preview, hit, sourceHash, ... }`；或读 `/export` 的逐块对照。状态只在内存中，不保存段落或块清单。

- `whole`：没有内部结构的段落，整段一块。
- `intro`：段落里第一个 JSDoc 之前的散段落。
- `tool:<工具名>/desc`：工具说明。
- `tool:<工具名>/param:<路径>`、`tool:<工具名>/output:<路径>`：工具参数与输出字段的说明。顶层字段用字段名，嵌套字段用 `父字段.子字段`（例如 `tool:ask_user_question/param:questions.options.label`、`tool:timeline_tasks/param:tasks.status`），不随前面的字段插入或删减而位移。
- `raw:<序号>`：极少数无法识别归属的注释块兜底，不一定在核心包里。

DSH 0.4 的 `tools:sdk` 把工具渲染为 ``Available `run_code` tool `<名>`:`` 加独立签名代码块，工具说明是纯文本、参数和输出字段是 JSDoc；插件同时兼容旧的 `interface ToolArgsMap` / `ToolOutputMap` 格式。

`sourceHash` 直接复制 `hash`（块正文去掉注释符号与行首缩进、首尾空白后的 sha256 十六进制前 16 位）。原文变了指纹就不再匹配，该块自动回退原文。

## 起效与生效范围

`bindings.json` 只有一个 `active`：同一时间只有一个替换包起效。请求时取会话当前预设（优先会话投影 `agentPresets.presetForSession`，空白会话里切换预设也生效；不是创建时的 header），只有起效包的 `presets` 含该值或 `*` 时才改写，否则正文保持原文。不同的包可以声明同一批预设，切换 `active` 即换包。

## 策略

- `replace`：整体替换块正文。
- `merge`：只替换自然语言，保留 `@tag` 行。
- `append`：保留原注释，在其后追加译文。

只改块正文：JSDoc 块保留 `/** */`、行首 `*`、缩进与代码；纯文本块（`intro`、工具说明、`whole`）只替换文字并保留周围换行。译文里不要留下未渲染的 `{{`，否则整段回退原文；`match` 的 `{{...}}` 占位符会在正则命中时先渲染。译文为空视为未配置；原文里没有的块（如未开对应能力）视为不适用；这两者都不替换、不计未命中。只有指纹与变体不符且正则未匹配或模板出错、译文超过原文三倍或替换异常才算未命中。

## 计数口径

- `hit`：主指纹、变体指纹或 `match` 正则命中、且实际替换的块。
- `missed`：主指纹与全部变体都不匹配且没有可用的 `match` 正则命中（`drift`）、模板占位符越界（`template`）、正则无效（`invalid-match`）、译文超过原文三倍（`too-long`）、或整段替换异常（`error`）。`missedBlocks` 记录这些块的 `section / key / reason / declaredHash / currentHash`。
- `absent`：不算未命中，不拉低覆盖率。包含两类：
  - 空段落里包声明的块（如 `plan:policy`、`plan:status`、`team:policy`、`mcp-resource-servers` 在当前会话为空）；
  - 当前会话原文里没有出现的块（如团队关闭时包内声明的 23 个 `team_task_*` 块）。
- 包内未声明的源块（导出里显示「包内未声明」）既不计命中也不计未命中。
- 译文为空的块不参与任何计数。

例子：`hit 223 + missed 1 + absent 27` 可拆成：`tools:sdk` 的 223 块里 222 命中、1 块漂移（某个工具说明变化）；`tools:ptc-only` 1 块命中；`absent 27` = 23 个 `team_task_*` 块 + 4 个空段落各 1 块（`plan:policy`、`plan:status`、`team:policy`、`mcp-resource-servers`）。覆盖率 `0.978` = 命中块原文字符数 / 包内声明且本轮在原文里找到的块字符数。

## 面板与接口

- `GET /dsh-prompt-swap/status?session=<id>`：`{ mode, packId, state, coverage, hit, missed, absent, missedBlocks }`，`state` 为 `none|ok|warn|error`。状态只在内存中；未命中时才有 `missedBlocks`（最多 100 条），重启或重载后需要发一轮请求才有记录。
- `GET /dsh-prompt-swap/missed?session=<id>&mode=<预设>`：未命中块定位列表 `{ sessionId, mode, packId, state, hit, missed, absent, coverage, stale, source, blocks, emptySections }`。`source` 为 `status` 时来自内存里最近一轮记录；缺失或没有块级详情时实时对照一次（`source: "live"`）。`emptySections` 列出包内有声明但预览为空的段落。
- `GET /dsh-prompt-swap/export?id=<包>&mode=<预设>&session=<会话>`：Markdown 逐块对照（块键、指纹、命中、原文、现有译文）。顶部带最近一轮未命中摘要；预览为空段落时附提示。`format=json` 导出包。
- `GET /dsh-prompt-swap/packs`、`/presets?session=`、`/sections?session=&mode=`、`/section?session=&mode=&name=`：包列表、全部 agent 预设、段落清单、单段块详情。
- `PUT /dsh-prompt-swap/pack?id=<包>`：导入；`DELETE` 同路径：删除；`POST /rename` `{ from, to }`：改名；`POST /active` `{ packId }`：切换起效包；`POST /probe` `{ mode }`：实时组装一次并返回段落数。
- 面板顶部有「未命中块」条：`missed > 0` 时列出 `section › key` chip，点击即切到对应段落、滚动到该块并展开变体区；段落列表也会标出各段的未命中数量。

导入导出的单位就是那个 JSON 文件，复制到另一台机器即可用。

面板里点预设胶囊只切换预览：预设不在包的生效清单里时，块显示「未生效」且不判命中/未命中，导出对照同样标「未生效」；真实请求在该预设下不替换正文，状态为 `none`。

## 排查指纹漂移

1. 先看面板或 `GET /dsh-prompt-swap/status?session=<id>` 的 `hit / missed / absent / coverage`。状态只在内存中，重启或插件重载后需要先发一轮真实请求。不要因为导出里没有看到「未命中」就认为没有漂移。
2. 取块级定位：
   - 调 `GET /dsh-prompt-swap/missed?session=<id>&mode=<预设>`，直接拿 `section / key / reason / declaredHash / currentHash`；
   - 或在面板顶部「未命中块」条点击 chip，直接跳到段落与块；
   - 或打开「导出对照」，Markdown 顶部有未命中摘要。
3. 若预览里某段落 `length === 0` 但真实提示词里存在（典型是 PTC 的 `tools:sdk`、`tools:ptc-only`），说明预览组装没有带出该段正文。此时导出里该段全部显示「不适用（当前为空段落）」，看起来全部命中，不能据此判断没有漂移。插件会尝试复用真实轮次的工具步上下文（`toolStep`）重新捕获；仍为空时以 `/status` 的 `missed` 和 `/missed` 为准。
4. 直接对比当前安装版本的 DSH 源码：
   - 核心工具源码在 `node_modules/@deepseek-ai/dsh-tool-*`（例如 `dsh-tool-fs-search` 中 `glob` 的 `pattern` 参数描述），插件工具在 profile 的插件目录（如 `dsh-codex-subscription`）；
   - 按块键取对应注释正文，计算 sha256 十六进制前 16 位，与包内 `sourceHash` 对比；
   - 不一致即漂移：把 `sourceHash` 更新为新指纹，并核对译文是否仍覆盖新原文。嵌套字段的键是结构路径，不是位置序号。
   - 指纹必须对 `tools:sdk` 里**渲染后的注释正文**计算：SDK 渲染会把描述中的 `*/` 转义成 `*\/`（避免提前闭合 JSDoc），例如 `glob` 的 `**/*.ts` 在块正文里是 `**\/*.ts`；直接对工具原始 `description` 算 hash 会得到错误指纹。译文里出现 `*/` 时也要保留 `*\/` 转义。
5. 写回 `packs/<id>.json` 后下一轮请求生效；最近一轮统计会在下一轮真实请求后刷新。

## 常见异常

- 段落的块清单不对：面板按当前会话实时组装，带 `session` 时会用该会话的 agent；看不到某个段落说明这一轮的组装里确实没有它。
- 面板黄色或红色：覆盖率低，多半是宿主升级后原文变了，按新 hash 重建块或修正 `sourceHash`。
- 重启或插件重载后状态点变灰、面板显示未绑定：状态只在内存中，发一轮真实请求即可恢复。
- 包结构不合法或旧格式 `bindings.json`（预设 → 包）：前者整包不加载、后者被忽略，正文保持原文，不影响请求，重新选一次起效包即可。
