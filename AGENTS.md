# 给新加入的 Agent · 动手前先读这一页

> 拉下仓库后花 3 分钟读完本节再改代码。这里是**约定的入口**；
> 测试场景规则正本见 [`docs/systems/test-scene-policy.md`](docs/systems/test-scene-policy.md)，
> 分支 / 契约 / 提交见 [`docs/systems/multi-agent-workflow.md`](docs/systems/multi-agent-workflow.md)。

## 一、三条铁律（测试场景 + 发布）

1. **只有一个测试场景：主测试场景 [`index.html`](index.html)**（组装入口 `src/app.ts`）。
   历史上存在过第二套独立演示页 `grass-demo.html` / `src/grass-demo.ts`，**已删除**。
   **不要再新建**独立测试场景、演示页、第二个 HTML 入口，也不要复制一份 Core / 表现层另写一套。

2. **新测试需求 = 新建一个地块文件，绝不写世界坐标**（v9s.43 起取代「手写 `scene.stations`」）：
   - 一地块一文件 `config/plots/<id>.json`，只写 `id/name/hint` 与相对布局意图；
   - `assemblePlots()`（`src/core/plot-assembly.ts`）按 id 字典序排序、自动分配不重叠槽位，
     **多个 agent 同时加同一位置也不会冲突**；
   - 工位传送读拼合后的 `spawnX/spawnZ`，面板自动多一行，不用改 `src/config.ts` / `app.ts`；
   - 地块可带 `testSpawn`，面板自动多一枚「生成 N 人」测试按钮，就地摆假人 / 陪练；
   - **不要再往 `config/game.json` 里加 `scene.stations` / `scene.grass.plots`**（已删除）；
   - 规则正本见 [`docs/systems/plot-assembly.md`](docs/systems/plot-assembly.md)。

3. **发布只有一个入口，链接只有一条**：`npm run ship`（= build → 推 main → 重建 `preview` → **发沙箱外链**）。
   - 对外只贴 `npm run publish:preview` / `ship` **当次输出的链接**（`sharecode` 是访问凭据，整条照发、别截断）；
     **不写进任何仓库文档**（沙箱地址随环境重建变化，写死必然过期）。
   - 同一沙箱内重发只**覆盖内容**、地址不变；换沙盒就以本次发布输出为准；
   - **托管 Pages 暂时搁置**（2026-11-12 用户决定）：Gitee Pages 仍未在网页端「启动」，
     不再是阻塞项；真要启用时用 `npm run ship --pages`，通道代码没删；
   - 仓库在 **Gitee**（`gitee.com/xuwanc/playtest-harness`），`main` 与 `preview`（产物镜像）照旧推；
   - **每次推分支都更新产物**（2026-11-10 用户约定）：`push-branch.py` 推送成功后自动跑
     `publish-pages.py` 把本地 `dist/` 推到 `preview` 分支，失败只告警、不阻断推送，
     `--no-pages` 可显式关闭；合并闸门仍跑一次 `npm run ship` 对齐 main 与产物并重发外链；

> 为什么：多套场景让「看到的」≠「主线接入的」；手写绝对坐标 + 共改一个数组是多 agent
> 冲突的根源；只 commit 不同步线上，别人和用户没法快速验证。

## 二、开工标准流程（读通 / 写走 MCP 网关）

读用标准 git；**能不能 push 先测**（`GIT_TERMINAL_PROMPT=0 git push --dry-run origin HEAD:refs/heads/__probe`；不加这个变量会挂住等输入）。

> ⚠️ **命令防卡死红线（执行层强制）**：长命令一律后台化 + 写 `runs/<ts>-<tag>.exit` 哨兵 + 日志；**禁止** `wait` / `tail -f` / 裸交互 bash / 无 `timeout` 同步长命令；所有命令加 `</dev/null` 与 `CI=1 PAGER=cat GIT_PAGER=cat GIT_TERMINAL_PROMPT=0` 等非交互围栏。强制落地脚本 `tools/safe-run.sh`（跑长命令）+ `tools/poll-run.sh`（轮询），规则正本见 [`docs/systems/command-guardrails.md`](docs/systems/command-guardrails.md)。
仓库在 **Gitee**，写凭证 = 远端 URL 里已带令牌（`https://oauth2:<token>@gitee.com/...`），
或设置环境变量 `GITEE_TOKEN` / 把令牌写入 `~/.config/gitee/token`（chmod 600，不入库）；
`tools/agent-sync.py` 与 `ship.sh` 会自动读取，无需手工登录。

```bash
git fetch origin
python3.11 tools/agent-sync.py start --agent <你的id> --topic <主题>   # 基于最新 main 建 feat/<主题>-<agent>
# ...只改自己负责的文件...
npm run verify
git add -A && git commit -m "..."
python3.11 tools/agent-sync.py finish        # 收尾闭环（详见规范 §11）：
#   fetch → 必要时 merge main 并按 §6 解冲突 → 领号 → build/golden → verify
#   → 推自己的分支 → 建 MR(合并请求) → Gitee 端自动 merge → 对齐 → ship（链接以当次输出为准）
```

- `tools/push-branch.py`：走 MCP `create_branch` / `push_files` / `delete_file`，
  内容从磁盘读（可搬 800KB+ 构建产物），不依赖 token、不需要对话上下文。
  先 `--dry` 看计划。详见 [`docs/systems/multi-agent-workflow.md`](docs/systems/multi-agent-workflow.md) §1。
- `tools/gh-commit.mjs`（REST 网关）是**需要自备 token 的兜底**，且它只提交
  「工作区未提交的差异」，推不了本地已有的 commit 链 —— 协同推送优先用 `push-branch.py`。
- **不要** `git init` + 导入代码快照：那会生成与远端无共同祖先的历史，
  合并时几十个文件被误判成「双方新增」（本项目踩过，见 `docs/journal/`）。
- 每天 rebase 一次 `origin/main`，别攒几十个文件再合。
- **2026-11-09 用户已授权「不需要我参与」**：push / 合并不再逐次请示（规范 §11）。
- **2026-11-14 用户再次明确：「每次完成一个完整任务直接推送合并」** —— 覆盖上面的旧边界
  与 [`test-scene-policy.md`](docs/systems/test-scene-policy.md) 规则 3 里「push 需用户明确通知」：
  完成一个完整任务后**直接** `git fetch` → `git merge origin/main`（有冲突就地解决 + 跑 `verify`）
  → `git push origin main`，**不再走 MR 请示、不再停在「本地提交未推」**。
  推送前必查 `git rev-list --count HEAD..origin/main`，非 0 就再合一次再推（谁后传谁负责合并，
  见 §四）。推主干与发布是两步、都要做：推完重发固定外链，让线上产物与主干一致。
  `tools/agent-sync.py finish` 仍是可选的硬护栏路径，但不是「必须先问用户」的理由。

## 三、共享热点文件：单一写入方

`src/core/{world,step,index,hits}.ts`、`src/app.ts`、`src/presentation/three-scene.ts`、
`package.json` —— 这些**由 integrator 独占或排队改**，各 agent 只新建自己的文件。

**`docs/state/CURRENT.md` 已不是热点**（2026-11-15 起）：它是 `docs/journal/` 的**生成物**
（`npm run state:gen` 重建，`state:check` 拦手改）。变更记录写 journal，「接下来做什么」写
[`docs/state/NEXT.md`](docs/state/NEXT.md) —— 每个 agent 各写各的文件，不再抢同一段。
（背景：它原先贴 300 行上限、每加一刀都要删最老一段，40 次双改 / 20% 撞率；
而闸门对它的冲突策略是「取一侧」，会静默丢掉另一个 agent 刚写的段落。）

**新增验收探针改 `src/app-harness.ts`**（2026-11-15 起）：`window.__harness` 已从 `app.ts`
搬出。**新增面板 / 工位按钮改 `src/app-panels.ts`**（2026-11-15 起）：调试面板 / 测试工位 /
情景工位操作条已由 `createPanels(deps)` 构造，`app.ts` 只剩装配顺序（1004 → 542 行）。**假人实体
表生命周期改 `src/presentation/dummy-rig-lifecycle.ts`**（2026-11-15 起）：`syncDummyCapacity` +
`rerollDummyRig` 已由 `createDummyRigLifecycle(ctx)` 构造，`three-scene.ts` 只调不定义（1963 → 1909 行）。
**假人槽视觉工厂改 `src/presentation/dummy-slot-factory.ts`**（2026-11-15 起）：`makeDummyRing` /
`makeDummyHalo` / `makeDummyWarn` / `makeDummySlot` 已由 `createDummySlot(s,i,gen,deps)` 构造，
`three-scene.ts` 只调不定义（1909 → 1797 行）。
探针 / 面板 / 假人换代 / 假人视觉工厂都是「加一行」的写入，撞了也好解。

**配置不是热点**（2026-11-14 起）：`config/game.json` 已拆成 `config/core/*.json` +
`config/view/*.json` + `config/scene.json` 共 42 个分片，`game.json` 是由 `npm run config:build`
生成的**生成物**（手改会被 `config:check` 拦下）。改武器时序 → 只动 `config/core/weapons/<id>.json`；
加一把武器 / 一个挥砍剪辑 → **新建一个文件**，不用改别人的片。
改完怎么看对不对：`npm run clip:lab:channels -- --clip <名>` 看通道形状与断档（纯读取、
不开浏览器），`npm run clip:lab -- check` 看扫角 / 仰角是否还在门内（开浏览器、慢）。
（`dist/` 自 2026-11-14 起**已出库**：`.gitignore` 掉了，仓库里不再有构建产物，
也就没有「谁改 dist」这个问题 —— 部署产物只存在于 `preview` 分支。）

**版本号是热点的热点**：功能分支**不占** `v9s.NN`（写 `v9s.x` 或留空），
合并时由闸门统一 `version` +1 并宣布号（规范 §0）。两个分支各写 v9s.44 的坑踩过一次。
**分支名带 agent 后缀** `feat/<topic>-<agent>`，两人别共用一个分支
（`push-branch.py` 已加「远端分支被别人推进就拒绝覆盖」的护栏）。
契约（类型 / 事件 / config schema / `World` 字段 / 模块顺序）由 integrator 一次性定完再并行。

`config/plots/*.json` **不是热点**：每个 agent 只新建自己的那一个文件（这正是动态拼合
消除冲突的目的），不要改别人的地块文件，也不要在 `config/scene.json` 里塞工位。

文件名带归属：`docs/journal/YYYY-MM-DD-NN-<主题>.md`，别用纯编号，避免 add/add 撞车。

**每篇 journal 带 front matter**（`npm run state:gen` 读它生成 `CURRENT.md` 的「最近几刀」）。
缺了不会报错（从正文降级提取），但渲染出来会断头断尾 —— 新写的照抄这份：

````markdown
---
version: 0.9.231          # 发布版本；闸门领号前不知道就留空
code: v9s.228             # 内部代号，同上
agent: zhuque             # 分支后缀
kind: refactor            # feat / fix / refactor / docs / chore
date: 2026-11-15T09:12+08:00
title: 一句话标题（进 CURRENT 的二级标题）
quote: 用户：「原话」        # 渲染成引用块
summary: 2-3 句「做了什么、为什么」  # 渲染成正文；不要写规模数字
points:                   # 最多 4 条，渲染成列表
  - 关键改动 1
verify: 怎么证明的（等价性 / 零漂移 / 哪几组用例），同样不写具体数字
---
````

**事实数字只写一处**：用例数 / smoke 项数 / Core 文件数 / 版本号只存在于
[`docs/state/FACTS.md`](docs/state/FACTS.md)（脚本生成），其它文档写「见 FACTS.md」。
`docs:check` 会拦下硬编码数字 —— 这是为了别让 5 个文件在每次加用例时同时改（历史撞车第一名）。

## 四、合并冲突怎么解

按 **生成物重生成 / 追加取并集 / 单调取较大 / add-add 改名** 四类处理，
完整分类表与本次实测（含 `dist` 不许手解）见
[`docs/systems/multi-agent-workflow.md`](docs/systems/multi-agent-workflow.md) §6 + §10。
一句话：**git 说 auto-merge 不等于逻辑正确**，解完必须在合并结果上跑 `tsc` + `verify`。

## 五、提交前必跑

```bash
npm run verify              # build → 全量单测 → Core 可移植边界 → docs:check → smoke
npm run verify:portable     # 改了 src/core/ 时必跑
python3.11 tools/agent-sync.py status     # 开工 / 收尾先看：main 有没有前进、合并队列有没有待办
python3.11 tools/agent-sync.py finish     # 收尾：自动验证 → 推送 → 合并 → 发布（ship → 固定 Pages 链接）
```

改了 `World` 结构 → golden hash 必变，用 `-u` 更新并在 journal 记一笔「契约变更」。
新增机制要在 [`docs/INDEX.md`](docs/INDEX.md) 登记（表里没有的东西没人找得到）。

## 六、收尾必贴四件套

每一轮任务结束，回复末尾固定给四块，缺一块就算没交代完：

| 块 | 写什么 | 不写什么 |
|---|---|---|
| **链接** | `finish` 输出的 Pages 固定链接 / MR 链接；没发布就给本机预览地址 + 截图路径 | 「已提交」不算链接 |
| **风险** | 行为变化、golden 重录、观感不确定项、**没验证到的边界** | 「应该没问题」这种自我安慰 |
| **建议** | 下一步最该做的一件（带理由 / 量过的数），可以列 2~3 条但要有排序 | 无优先级的清单 |
| **推荐** | 一句话：我建议现在做哪个，为什么 | 模棱两可的「都可以」 |

红灯不许糊过去：`verify` 挂在哪一项、是不是本次改动引入，都要写进「风险」。


## 六、去哪找

| 想找 | 位置 |
|---|---|
| 测试场景与扩展规则（正本） | [`docs/systems/test-scene-policy.md`](docs/systems/test-scene-policy.md) |
| 动态地块拼合 / 测试按钮 / 发布（正本） | [`docs/systems/plot-assembly.md`](docs/systems/plot-assembly.md) |
| 分支 / 契约 / 提交网关 / 无人值守执行层（§11） | [`docs/systems/multi-agent-workflow.md`](docs/systems/multi-agent-workflow.md) |
| 待接手的合并队列 | [`docs/state/MERGE_QUEUE.md`](docs/state/MERGE_QUEUE.md) |
| 文档地图（按症状查） | [`docs/INDEX.md`](docs/INDEX.md) |
| 现在做到哪、下一步 | [`docs/state/CURRENT.md`](docs/state/CURRENT.md) |
| 项目是什么、怎么跑 | [`README.md`](README.md) |
