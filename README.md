# dsh-prompt-swap

DSH 插件：在系统提示词正文发出前，按「替换包」把段落换成另一份文本。同一时间只有一个替换包起效，由该包决定它对哪些 agent 预设生效；包可导入导出，宿主升级导致原文变化时按块指纹检出并回退原文，不会静默输出错误内容。

插件只提供机制，**不预置任何替换包**。安装后包列表为空，正文与宿主原样一致；覆盖哪些段落、包内放什么内容，全部由使用者导入或编辑时决定。

## 安装

> 安装会改 `%USERPROFILE%\.dsh` 下的 profile 配置。装完通常由 HMR 自动重组，不需要重启 DSH，也不要打断正在运行的会话。

仓库：<https://github.com/AkotaP/dsh-prompt-swap>

**插件页安装**：侧边栏「设置 → 插件 → 添加插件」，填入仓库地址 `https://github.com/AkotaP/dsh-prompt-swap`（同一入口也接受 npm 包名、本地目录绝对路径和 tarball）。装完确认列表里它是启用状态。

**一条命令**（非 Desktop profile；Desktop profile 由 Electron 独占，CLI 会拒绝）：

```powershell
dsh plugin --profile <profile> add https://github.com/AkotaP/dsh-prompt-swap
```

**让 agent 装**（把下面这段发给 DSH 里的 agent）：

> 把这个仓库装进当前 DSH 的 profile：`https://github.com/AkotaP/dsh-prompt-swap`。用设置 → 插件 → 添加插件，或 `dsh plugin --profile <profile> add https://github.com/AkotaP/dsh-prompt-swap`。装完确认 profile 的 `dsh.profile.bundles` 里有 `dsh-prompt-swap`，并确认插件详情页出现「提示词替换」的编辑面板；仅在宿主明确报告需要重启时才另行询问，不自动重启。

**本地开发**：把仓库目录 link 进 profile——`dependencies` 写 `"dsh-prompt-swap": "link:<仓库目录>"`，`dsh.profile.bundles` 加 `dsh-prompt-swap`，在 profile 目录执行 `pnpm install`（包内 `cordis.patch.yml` 已带 insert 行，不要再往 profile patch 里重复加）。`pnpm install` 被无关依赖卡住时，可以直接建目录联接：

```powershell
New-Item -ItemType Junction -Path "$env:DSH_PROFILE_DIR\node_modules\dsh-prompt-swap" -Target "<仓库目录>"
```

改完宿主半在 profile patch 里改一下 HMR 标记注释触发热重组，刷新页面即可。

`engines.dsh` 要求 `>=0.2.3-alpha.4`，版本不满足时宿主会禁用插件。

## 数据布局

`${DSH_HOME:-~/.dsh}/dsh-prompt-swap/`

| 文件 | 作用 |
| --- | --- |
| `packs/<id>.json` | 替换包，一个文件就是一份完整预设 |
| `bindings.json` | 当前起效的替换包，`{"active":"zh-ptc"}`；`null` 表示停用 |

原文与状态都不落盘：每会话最近一轮的命中统计（含未命中块详情）只放在内存里，DSH 重启或插件重载后从空开始，下一轮真实请求到达后恢复。面板、段落详情与对照导出每次都按当前会话实时组装一次（带预览标记，不替换、不记账），结果只在内存里缓存 1.5 秒。旧版本留下的 `cache/` 目录与 `status.json` 会在插件加载时清掉。

文件改动下一轮请求即生效。写入一律「临时文件 + 原子改名」。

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
      "blocks": [
        { "key": "tool:read/desc", "sourceHash": "3f9a1c7e42b0d8e5", "text": "……" }
      ]
    }
  }
}
```

- `id` 必须等于文件名（不含 `.json`），只允许 `[A-Za-z0-9._-]`，长度 1–64。
- 包名（文件名）即标识；旧文件里的 `label` 字段保留但不再使用。
- `presets` 是这个包生效的预设清单，写 `["*"]` 表示所有预设；空数组表示配置了但不对任何预设生效。
- `kind` 仅用于筛选与展示：`localize` / `compact` / `restyle` / `augment` / `fallback`，不参与匹配。
- `entries` 的键是宿主段落名（`tools:sdk`、`tool:read` 等），同一段落只允许一个条目。
- 包内不存原文：替换文本只与块指纹绑定，原文每轮从组装结果读取。
- 一个块可以带 `variants` 数组，为同一位置的另一种固定原文提供译文，例如 `plan:status` 的开启/关闭两种文案；匹配任一指纹即可命中。
- 一个块可以带 `match` 正则（`{ "pattern": "...", "flags": "" }`，也接受纯字符串），用于原文随环境变化的动态段落（例如 `mcp-resource-servers` 里的服务器名列表）：主指纹与 `variants` 都不匹配时，如果正则**整段匹配**当前块正文就命中，并把译文里的 `{{0}}`（整块原文）、`{{1}}`/`{{2}}`…（数字捕获组）、`{{name}}`（命名捕获组）渲染成对应内容。正则不匹配仍按漂移回退原文；正则本身无效时包校验会拒绝加载。

## 起效与生效范围

`bindings.json` 只有一个 `active` 字段：当前起效的替换包 id，`null` 表示停用。请求进来时取会话当前预设（优先 `agentPresets.presetForSession(session)` 的会话投影，空白会话里切换预设也生效；读不到时退回 `session.header.agentPreset`，都取不到视为空字符串），只有当前起效包的 `presets` 包含该值（或包含 `*`）时才改写；否则正文与宿主原样一致。

同一时间只有一个包起效；不同的包可以声明同一批预设，切换 `active` 即切换生效的包。切换发生在下一轮请求，不改历史消息。

## 分块与指纹

分块规则对所有段落通用：

| 段落形态 | 块键 |
| --- | --- |
| 无内部结构的小段落 | `whole` |
| 段首散段落 | `intro` |
| 工具说明（纯文本或 JSDoc） | `tool:<工具名>/desc` |
| 工具参数与输出字段的注释 | `tool:<工具名>/param:<路径>`、`tool:<工具名>/output:<路径>` |
| 无法识别归属的注释块 | `raw:<序号>`（兜底） |

DSH 0.4 的 `tools:sdk` 渲染为每个工具一段 ``Available `run_code` tool `<名>`:`` 加独立签名代码块；旧的 `interface ToolArgsMap` / `ToolOutputMap` 格式也仍兼容。顶层字段路径是字段名，嵌套字段用 `父字段.子字段`，例如 `tool:ask_user_question/param:questions.options.label`、`tool:timeline_tasks/param:tasks.status`；路径不随前面插入或删减字段而位移。

块指纹 = 块正文（去掉注释符号与行首缩进、首尾空白）的 sha256 前 16 位。因此缩进或注释排版变化不会让指纹失效，只有文字本身变了才算漂移。

替换只改块正文：JSDoc 块保留 `/** */`、行首 `*` 与缩进；纯文本块（`intro`、工具说明、`whole`）只替换对应文字，周围换行保持不变。代码、类型声明与签名原样保留。

## 策略与回退

| 策略 | 行为 |
| --- | --- |
| `replace` | 用译文整体替换该块 |
| `merge` | 只替换自然语言，保留 `@tag` 行 |
| `append` | 保留原文，在其后追加译文 |

逐块判定，任何一条都只影响自己，不向上抛错：

- 指纹一致：使用译文。
- 指纹与变体都不一致，且没有 `match` 或正则未整段匹配：保留原文，计入未命中（`drift`）；`missedBlocks` 记录段落名、块键、原因、包内指纹与当前指纹。
- `match` 正则命中：使用渲染后的模板译文；数字捕获组越界（`{{2}}` 但只有 1 个捕获组）计为未命中（`template`），保留原文。
- 运行期遇到无效 `match`（正常会被包校验拦截）：计为未命中（`invalid-match`），保留原文。
- 块在原文中不存在（例如该会话没开对应能力）：跳过并单独计为「不适用」（`absent`），不算未命中、不拉低覆盖率。
- 段落本身为空（例如 plan 模式未开启、MCP 没有资源服务器）：该段所有块都视为「不适用」，包里可以预先存着功能开启时的译文。
- 译文为空：视为「这一块还没配置」，不替换、也不计入未命中，因此不会把状态染红或拉低覆盖率。
- 译文超过原文三倍（`too-long`，原文短于 16 字符时按 16 字符计）：保留原文并计入未命中。
- 替换后段落里仍有未渲染的 `{{`（例如模板占位符组名写错，或宿主插值变量未注册）：整段回退原文，避免打断宿主的变量插值。
- 包读取或解析失败：该包视为未加载，该预设整体用原文。
- 任何未预期异常：最外层捕获，返回未修改的汇编结果。

原则是宁可少替换，不可中断请求。

## 覆盖率与状态

覆盖率 = 命中块原文字符数 / 包内声明且在本轮原文里找到的块字符数。只统计包里声明过的块，不把代码与未声明内容计入分母，因此一个只翻译注释的包也能得到有意义的分值。

命中统计按「轮」记录在内存里：每个会话留一条最近一轮（`hit / missed / absent / coverage` 与未命中块详情 `missedBlocks`：`section / key / reason / declaredHash / currentHash`，最多 100 条），外加预设维度的最后一条。状态不落盘，重启或插件重载后清空；块级详情缺失时由 `/missed` 实时对照兜底。

| 状态 | 条件 | 颜色 |
| --- | --- | --- |
| `none` | 当前起效包不覆盖该预设 | 灰 |
| `ok` | 全部块命中 | 无高亮 |
| `warn` | 有未命中块，覆盖率不低于阈值 | 黄 |
| `error` | 覆盖率低于阈值（默认 0.6） | 红 |

同一套状态同时用于 View tab、头部指示点与编辑面板。

## HTTP 接口

只允许 loopback 访问（`127.0.0.1` / `::1` / `localhost`），`auth: 'anonymous'`，返回统一 JSON 外壳 `{ ok, value }` 或 `{ ok: false, error }`。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/dsh-prompt-swap/status?session=<id>` | 该会话自己最近一轮的状态、覆盖率与 `missedBlocks` 详情（不带 `session` 时按 `mode` 取预设维度） |
| GET | `/dsh-prompt-swap/missed?session=<id>&mode=<预设>` | 未命中块定位列表；状态里没有块级详情时实时对照预览原文（`source: "live"`） |
| GET | `/dsh-prompt-swap/packs` | 包列表与当前起效包 |
| GET | `/dsh-prompt-swap/presets?session=<id>` | 全部 agent 预设（含默认标记）、当前起效包与当前会话预设 |
| GET | `/dsh-prompt-swap/pack?id=<包>` | 单个包 |
| PUT | `/dsh-prompt-swap/pack?id=<包>` | 导入/保存 |
| POST | `/dsh-prompt-swap/rename` | `{ from, to }` 改名：写新文件、改起效指针、删除旧文件 |
| DELETE | `/dsh-prompt-swap/pack?id=<包>` | 删除；若它正起效则同时停用 |
| POST | `/dsh-prompt-swap/active` | `{ packId }` 切换当前起效的包；`null` 停用 |
| POST | `/dsh-prompt-swap/probe` | `{ mode }` 实时组装一次并返回段落数，用于「探测」按钮 |
| GET | `/dsh-prompt-swap/sections?session=&mode=` | 实时组装得到的段落清单（带会话时按该会话的 agent 组装） |
| GET | `/dsh-prompt-swap/section?session=&mode=&name=` | 单段的块清单与命中状态 |
| GET | `/dsh-prompt-swap/export?id=&mode=&session=` | Markdown 逐块对照导出，带未命中摘要与空段落提示；`format=json` 导出包 |
| GET | `/dsh-prompt-swap/health` | 探活 |

段落原文来自实时组装而不是磁盘：带 `session` 时用该会话的 agent 组装，拿不到 agent（会话未激活）时退回预设 scope，响应里的 `scope` 字段会说明用的是哪一种。预览组装带 `PREVIEW` 标记，宿主侧不替换正文、不写统计。预览会带上工具步上下文（优先现场捕获，其次复用 30 秒内真实轮次的 `toolStep` 预设快照），因此 PTC 的 `tools:sdk`、`tools:ptc-only` 也能在面板与导出里拿到正文；仍为空时导出会给出提示。

命中统计按「轮」记录在内存里：每个会话只看自己的最近一轮，预设维度另留最后一条供刚打开的面板借用（带 `stale` 标记）。重启或插件重载后状态为空，发一轮请求后恢复。

## 界面

同一个面板挂在三处，共用一套数据和颜色规则：

| 位置 | 作用 |
| --- | --- |
| 会话头部的「提示词替换」View | 编辑当前会话预设用的包，显示该会话的覆盖率与漂移 |
| 会话头部的状态点 | 常驻指示，按 none/ok/warn/error 变色；漂移时给会话标题着色 |
| 设置 → 插件 → 本插件页面 | 不依赖会话，直接管理包、段落与生效预设 |

面板能力：

- 左侧上半部是替换包列表，下半部是「可添加的段落（来自宿主）」——点一下就把该段落加进当前替换包，不用手敲段落名；列表旁的「探测」按钮会主动调用宿主组装一次，补全静态段落名。
- 左侧是替换包列表：点一行只是选中它来编辑；顶部标题旁有明确的「启用此替换包」按钮，已起效时变成「已启用 + 停用」。启用/停用立即写入并生效，不需要保存；左栏顶部显示当前起效包。
- 有未命中块时，右栏顶部出现「未命中块」条：每个 chip 显示 `段落 › 块键`，悬停可看原因与包内/当前指纹；点击切到对应段落、滚动到该块并展开变体区。左栏段落行也标出该段的未命中数量。
- 在面板里点预设胶囊只切换预览；如果该预设不在包的生效清单里（未勾选），块状态显示「未生效」并提示不会替换正文，不判命中/未命中，导出对照里也标注「未生效」。
- 预设以胶囊列出，勾选表示「这个替换包在这些预设下生效」，点右上角「保存」写入包内 `presets`（启用状态是单独的、即时的）；点预设 id 切换预览。
- 在左侧替换包列表的行内可直接改名（id 等于文件名，会同步改写起效指针）。
- 包行徽章：「本会话」表示当前会话的预设正用这个包，「起效中」表示它是当前起效的包。同一时间只有一个包起效。
- 块列表逐块编辑，命中状态实时显示：主指纹对不上时可「取当前指纹」，或把译文另存为变体；靠变体命中的块额外显示「变体命中」。原文区显示完整正文（可滚动），不是 40 字预览。
- 每个块都能展开「变体」区：列出该块的变体指纹与译文，可编辑、删除、把某条变体「设为主译文」（与主译文互换），主指纹已过期时还能把当前译文「存为变体」。同一个块因此在两种固定原文（如 plan 开启/关闭）下都能命中。
- 头部动作按「保存 → 删除替换包 → 导入 → 导出对照 → 导出 JSON」排列；导出对照会下载一份逐块列出原文与译文的 Markdown，导出 JSON 直接下载替换包文件。
- 未保存有提示；切换包或删除前会确认。

## 与 preset-enhance 的协作

如果安装了 `dsh-preset-enhance`，并且它把某个段落设成 `custom` / `disabled`（或整段模板替换），本插件会跳过该段：不替换、不计未命中。原因是它已经在编译预设阶段改写了正文，再叠一层只会互相覆盖。没装、或读不到它的状态文件时，这个检测不生效。

## 不做什么

- 不注册任何 AI 工具：包是纯 JSON、状态只在内存中；AI 用现有 read / write / edit 维护替换包，用 `/status`、`/missed` 或面板查看状态。
- 不改工具 schema、权限与行为。
- 不占用 `conversation.session.header`（`single` 槽位），只在 list 槽位里增补。
- 不在会话里插入提醒消息：漂移只用颜色表达。

## 配置

`cordis.patch.yml` 的行 id 是 `prompt-swap`：

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `dataDir` | `$DSH_HOME/dsh-prompt-swap` | 数据目录 |
| `coverageThreshold` | `0.6` | 低于该覆盖率标红 |
| `blockRule` | `jsdoc` | 默认分块规则，`whole` 表示整段一块 |
| `skipPresetEnhance` | `true` | 是否跳过 preset-enhance 接管的段落 |

## 兼容性

- Node.js `>=20`；`engines.dsh` 要求 `>=0.2.3-alpha.4`，不满足时宿主会禁用插件。
- 只用宿主公开能力：`system-prompt/assemble` 事件、`webServer` 路由、`skills` 注册，以及可选的 `agentPresets` 清单；不改 DSH 源码。
- 客户端半只依赖基线模块（react、`@deepseek-ai/dsh-client-ui-primitives`），不需要额外安装。

## 开发

```sh
node --test --test-isolation=none test/*.test.mjs
```

沙箱下必须带 `--test-isolation=none`：默认每个测试文件 spawn 子进程并走管道，会触发 `EPERM spawn`。

## License

MIT，见 [LICENSE](LICENSE)。
