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
- `status.json`：每会话最近一轮的命中统计。插件写，外部只读。原文不落盘，面板与导出每次都实时组装一次。

改完文件下一轮请求即生效，不需要重载；写入用临时文件加原子改名。

## 包格式

```json
{
  "schemaVersion": 1,
  "id": "zh-ptc",
  "kind": "localize",
  "dshVersion": "0.2.3-alpha.4",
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
- `entries` 的键是宿主段落名（如 `tools:sdk`、`tool:read`）；包内不存原文，原文每轮从组装结果读取。状态按会话记录：`sessions.<会话 id>` 是各会话自己的最近一轮，`modes.<预设>.lastRun` 只是预设维度的最后一条；排查「标签突然变黄又消失」时先看 `sessions.<会话>`。

同一段落有多种固定原文时（如 `plan:status` 开/关文案），给块加 `variants: [{ sourceHash, text }]`；面板里可以展开变体区直接增删改，不必手写 JSON。

## 块键与指纹

先读 `status.json` 的 `modes.<预设>.sections.<段落名>.blocks[]`，每项是 `{ key, hash, length, preview }`。

- `whole`：没有内部结构的段落，整段一块。
- `intro`：段落里第一个 JSDoc 之前的散段落。
- `tool:<工具名>/desc`：工具说明。
- `tool:<工具名>/param:<参数名>`、`tool:<工具名>/output:<字段名>`：工具参数与输出字段的说明。
- `raw:<序号>`：无法归类的注释块。

`sourceHash` 直接复制 `hash`。原文变了指纹就不再匹配，该块自动回退原文。

## 起效与生效范围

`bindings.json` 只有一个 `active`：同一时间只有一个替换包起效。请求时取会话预设，只有起效包的 `presets` 含该值或 `*` 时才改写，否则正文保持原文。不同的包可以声明同一批预设，切换 `active` 即换包。

## 策略

- `replace`：整体替换块正文。
- `merge`：只替换自然语言，保留 `@tag` 行。
- `append`：保留原注释，在其后追加译文。

只改注释正文，保留 `/** */`、行首 `*`、缩进与代码。译文里不要出现 `{{`，否则整段回退原文。译文为空视为未配置；原文里没有的块（如未开对应能力）视为不适用；这两者都不替换、不计未命中。只有指纹不符或译文超过原文三倍才算未命中。

## 面板与接口

- `GET /dsh-prompt-swap/status?session=<id>`：`{ mode, packId, state, coverage, hit, missed }`，`state` 为 `none|ok|warn|error`。
- `GET /dsh-prompt-swap/export?id=<包>&mode=<预设>&session=<会话>`：Markdown 对照（块键、指纹、命中、原文、现有译文），原文来自实时组装。
- `GET /dsh-prompt-swap/packs`、`/presets?session=`、`/sections?session=&mode=`、`/section?session=&mode=&name=`：包列表、全部 agent 预设、段落清单、单段块详情。
- `PUT /dsh-prompt-swap/pack?id=<包>`：导入；`DELETE` 同路径：删除；`POST /rename` `{ from, to }`：改名；`POST /active` `{ packId }`：切换起效包；`POST /probe` `{ mode }`：实时组装一次并返回段落数。

导入导出的单位就是那个 JSON 文件，复制到另一台机器即可用。

## 常见异常

- 段落的块清单不对：面板是按当前会话实时组装的，带 `session` 时会用该会话的 agent；看不到某个段落说明这一轮组装里确实没有它。
- 面板黄色或红色：覆盖率低，多半是宿主升级后原文变了，按新 `hash` 重建块。
- 包结构不合法或旧格式 `bindings.json`（预设 → 包）：前者整包不加载、后者被忽略，正文保持原文，不影响请求，重新选一次起效包即可。
