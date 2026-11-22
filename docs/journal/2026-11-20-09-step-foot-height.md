---
title: 停步后那只脚为什么浮着 —— 量错了一层，以及一个白屏回归
date: 2026-11-20T17:20:00+08:00
version: v0.9.374
quote: 两条腿的角度几乎一样、髋在同一个高度，一只脚底在 −11mm、另一只在 +36mm —— 这只能说明「等效腿长」不一样，而我量的是锚点
summary: 追停步右脚浮空 40mm，先把「脚底 / 踝 / 锚点 / 髋 / 收步进度」五个数一次全量出来。过程中发现 v0.9.373 的生产构建白屏（supportKnee 写进了类型和面板、没写进 config 分片，lil-gui 对 undefined 直接抛错，整个 app 起不来）。量测结论：IK 前后脚都不是「被锚点吊起来」，而是左右腿的等效长度不同 —— 下一步要量膝。
points:
  - v0.9.373 的白屏：`supportKnee` 只在 types 里可选、config 分片没写，`gui.add(obj, undefined)` 抛错 → app 初始化中断
  - 只有生产构建能发现：tsc 不看运行时对象、单测不构造 DOM、docs:check 不读 config 键
  - 面板守卫：`add` 前先给数值键兜底（诊断面板读到的每个键要么配置里有、要么现场补）
  - 停稳稳态（IK 开）：脚底 R −9.5mm / L +36.3mm；踝 R −0.0 / L +49.6；髋 366.0；两腿 pitch ∓0.048
  - 两腿角度几乎相同而脚高差 43mm → 不是 IK 拖的，是**等效腿长**不同（膝角没进读数）
  - 试过「把抬脚偏移的基准从基准 FK 换成真实 FK」：更糟（u=0 起点是**上一帧**脚位，脚被顶到 45cm），已回退
verify: 3699 例 / 313 文件全绿；config:build 重建分片；build / config / boundary 全过
---

## 1. 一个必须先说的回归

v0.9.373 交付的构建是**白屏**的。

`supportKnee` 加进了 `GaitViewConfig`（可选）、加进了手感面板（`ikF.add(view.gait, 'supportKnee', …)`）、
**但没有加进 `config/view/gait.json`**。lil-gui 的 `add(obj, prop)` 在 `obj[prop] === undefined` 时
直接抛 `gui.add failed`，而面板构造在 app 启动路径上 —— 一行 `throw` 让整个页面停在那里：

```
CONSOLE error gui.add failed  property: supportKnee
PAGEERROR Cannot read properties of undefined (reading 'name')
```

三层检查全都没拦住：`tsc` 只看类型（键是 `?:` 可选，合法）、单测不构造 DOM、`docs:check`
不读 config 的键。**只有生产构建 + 真开一次页面能发现。** 这一刀补两处：

1. 分片 `config/view/gait.json` 写 `"supportKnee": 0`（= 旧行为，逐位不变），`config:build` 重建生成物；
2. `debug-panel.ts` 在 `add` 之前给数值键兜底 —— 面板读到的每个键，要么配置里有值，
   要么现场补一个。加面板控件不再能拖垮启动。

## 2. 停步后脚浮空：这次把链上的数一次全量了

之前四轮 A/B 都在猜「是哪一段抬的」。这次把整条链一次打出来：

```
基准 FK 脚位 → 地板兜底 → 落脚点水平改写 → 可达性收缩 → 两骨解算 → 真实踝位 → 脚底
```

`legHeightDebug()` 返回 `tipY / hipY / footMinY / anchorY / fkY / ikY / legLen` 七个量
（`footDebug()` 补 `anchorY` / `targetY` / `settleU`）。

停稳稳态（直走 45 帧 → 松手 60 帧，60Hz）：

| | 脚底 | 踝（tip） | 髋 | pitch | 收步 u | targetY |
|---|---|---|---|---|---|---|
| 右 | **−9.5mm** | −0.0 | 366.0 | −0.048 | 1.00 | −23mm |
| 左 | **+36.3mm** | +49.6 | 366.0 | +0.048 | 1.00 | −72mm |

两腿的 pitch 几乎完全对称（∓0.048），髋在同一个高度，**脚底却差 46mm**。
同角度、同髋高、脚高不同 —— 几何上只有一种可能：**两条腿的等效长度不同**，
也就是膝角不同。而 `gaitDebug()` 里没有膝角（只有 `legRPitch/legRRoll`），
所以前四轮（混合权重 / 骨盆起伏 / crouchSmooth / 可达性钳制）全都量在错的地方。

## 3. 试过的修法与它的失败

**假设**：`foot-plant` 给的 `footTargets[i].y` 是「相对本帧真实脚位的偏移」，
而 `rig-ik` 把它加在**基准**变换下的 FK 脚位上（1) 先把 `pelvis/lower` 恢复基准再取锚点）。
两个坐标系差多少，脚就吊多高。

**做法**：在 `rig-ik` 里先取一次「IK 前的真实脚位」，用 `真实脚位 + 偏移` 覆盖锚点高度。

**结果**：更糟。收相段右脚被顶到 **452mm**。原因写在 `airS` 的定义里：

```ts
const foot = lastValid ? lastFoot[i] : feet[i];   // ← 上一帧的脚位
const airS = Math.max(0, foot.y - refY);          // ← 上一帧脚 vs 本帧双脚最低
```

`airS` 的起点是**上一帧**脚位，落点 `refY` 是本帧的 —— 它本来就是个「跨两帧」的量，
拿它去算绝对高度，收步启动那几帧就会把「上一帧在空中 20cm」当成目标。已全部回退。

## 4. 下一步（写清楚，别再猜）

量膝。`solveGait` 输出的 `kneeX` 没有进任何读数，而这一段恰恰是唯一还没被排除的变量：

1. 在 `legHeightDebug()` 里补 `kneeR/kneeL`（`solveGait` 的返回值已经带 `pose.kneeX`，只是没往上传）；
2. 若两腿膝角确实不同，去看 `mixIdleStance` 把 `idleStance.frontKnee` 混进来的那一段 ——
   它是唯一还会给单条腿写膝角的地方；
3. 若膝角相同，那就是「踝节点的局部基准高度左右不等」（构造期镜像时 y 没对齐），
   量 `legR.tip.position.y` 与 `legL.tip.position.y` 的差即可证伪。

## 5. 顺带回答一个历史问题

> 「重构动画模块之前某一次处理 IK 后，就变得到处开始拉腿，在那之前只是滑步」

是 **v9s.155（2026-11-13，`a3d957c5`）的落脚 IK**。那一刀之前脚只锁**朝向**
（v9s.66 的脚锁），脚的位置仍随步态 FK 摆 —— 身体走、脚跟着滑，就是「只是滑步」。
v9s.155 把支撑脚钉在世界锚点上：身体继续前进、脚不动，腿只能越拉越长，够不着就
被解成直棍 —— 这就是「拉腿」。

那一刀的 commit message 末尾自己写着：

> 遗留：急转仍滑 ~1cm/帧（**直腿顶在腿长球面边界**，根治要给步态留屈膝余量）

之后 11-14 / 11-15 的六刀全是在给这个新机制打补丁（修正上限 / 权重台阶 / 可达性收缩 /
骨盆下沉），每一刀的标题都带着「腿被拉平」「被拽」「被拉扯」。要回到「只滑步」的观感，
现成的旋钮有三个：`view.ik.pelvisDropM`（0 = 不沉髋）、`view.ik.maxCorrectionDeg`、
`view.gait.reachRatio`（步幅），逐个调比改代码快。
