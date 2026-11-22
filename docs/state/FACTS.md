# 事实真值（唯一来源）

> **本文件由 `scripts/check-facts.mjs` 整份生成，不要手改。**
> 改数字的唯一方式是跑 `npm run docs:facts:fix`：脚本现场采集后覆盖本文件。
> 其它文档不写这些数字，只链接到本页——同一个数字曾经同时写在 README / INDEX /
> CURRENT / known-limits / verification 五处，每加一批用例就要改五处，合并必撞
> （统计见 [MERGE-HOTSPOTS](MERGE-HOTSPOTS.md)）。

| 事实 | 真值 | 采集方式（脚本自动，不手填） |
|---|---|---|
| 当前版本 | `0.9.399` | `package.json` 的 `version`，发布闸门领号时改 |
| 单元测试 | **3813 例 / 331 文件** | `npx vitest list --json`（只枚举、不执行） |
| smoke 自检 | **85 项** | `tools/smoke.py` 里 `check(` 调用数 |
| Core 顶层文件 | 48 个 | `src/core/*.ts` 计数（不含子目录） |

> 文档份数、README 行数刻意**不收录**：前者每写一篇 journal 就变（噪音），
> 后者已由 `check-docs.mjs` 守 100 行硬上限。

## 怎么用

- 文档要说规模：写「见 [`FACTS.md`](FACTS.md)」并给出链接，不要把数字抄过去。
- 数字看着不对：跑 `npm run docs:facts:fix`，它重新采集并覆盖本页。
- 本页只有生成器能写：`check-facts.mjs` 逐字比对，少一个字符都算漂移。
