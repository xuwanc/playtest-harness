# 文档索引（唯一入口）

> 先在这里找位置，再去读那一份（**别通读 `three-scene.ts` / `voxel-rig.ts` 这类组合根**：前者已拆出 `dummy-rig-lifecycle` / `dummy-slot-factory`，后者见文件头「结构地图」的 7 段索引）。维护约定：新增 / 改名 / 删除文档必须同步本页；**新增一个机制 = 在 §2 或 §3 加一行**，表里没有就是没人会找到。

## 1. 三条阅读路径

| 你的目的 | 走这条 |
|---|---|
| 新加入的 agent / 想知道项目是什么 | [`AGENTS.md`](../AGENTS.md)（3 分钟：三条铁律 + 流程）→ `README.md` → 本页 §2 挑一份系统文档 |
| 有个现象要查（看不见 / 抖 / 卡 / 滑）/ 要改某块代码 | 本页 §2「按症状查」→ §3「按模块查」 |
| 想知道「现在做到哪、下一步做什么」/ **会话中断后从哪继续** / 「为什么当初这么定」 | [`state/CURRENT.md`](state/CURRENT.md) → [`state/TASK-TRACKER.md`](state/TASK-TRACKER.md)（断点台账，SOP 在 §0/§2）；成因查 [`decisions/`](decisions/) 或 [`journal/`](journal/) |

## 2. 按症状查

| 现象 / 关键词 | 先看哪里 | 符号 | 详细文档 | 验收 |
|---|---|---|---|---|
| 拍特写总拍到腰以上 / 角色被推出画幅 / 截图带抖 | `presentation/shot-cam.ts`、`tools/shot.py` | `shotTake`、`shotFit`、`anchor` / `eye` / `look` | [systems/camera-targeting.md](systems/camera-targeting.md) §2、[journal/2026-11-11-06](journal/2026-11-11-06-shot-cam.md) | `tests/v9s77-shot-cam.test.ts`、`python3 tools/shot.py --fit footTipR --xray` |
| 胡子只会前后摆 / 转身时不甩 / 静止慢慢偏 | `presentation/beard.ts`、`voxel-rig.ts` 的 5.5 段 | `solveBeard`、`aF`/`aR`、`deadzone`、`beardAvoidAt` | [systems/character-style.md](systems/character-style.md) §3.1–3.2 | `tests/v9s54-beard-motion.test.ts` |
| 造型部件像浮着 / 某块完全看不见 | `presentation/voxel-rig.ts` 的 `style` 段 | `hairCap`、`pivot.position.z`、`torsoD` | [systems/character-style.md](systems/character-style.md) §2.1 | `__harness.view.heroGroup()` 遍历 mesh 打印世界坐标 |
| 特效在某些地块上看不见 / 被地面盖掉 | `presentation/fx-layer.ts`、`presentation/three-scene.ts` | `FX_ORDER`、`setCollidersVisible` | [systems/presentation-fx.md](systems/presentation-fx.md) §1 | `npm run smoke`「地块走不透明通道」 |
| 贴地特效埋进台阶 / 高台里 | `core/collision.ts`、`three-scene.ts` | `groundHeightAt()`、`groundFxY()` | [systems/presentation-fx.md](systems/presentation-fx.md) §2 | `npm run smoke`「特效层级单调」+ 截图 `shots/v9s38/02,03,10` |
| 两种特效谁压谁不确定 / 新特效给几号 | `presentation/fx-layer.ts`（唯一来源） | `FX_ORDER`、`setFxOrder()` | 同上 §1.3 / §1.4 | `__harness.fxDebug().orders` |
| 玩家被打不退 / 想要默认击退 | `config/game.json` → `core.hits.noDamageToPlayer`、`core/hits.ts` | `applyHit` | [decisions/ADR-007](decisions/ADR-007-knockback-default.md) | `npm run smoke`「玩家受击击退默认打开」 |
| 要三个（或更多）会和玩家一样挥刀的 AI | `core/dummies.ts`、`presentation/fighter-rig.ts` | `createDummies`、`syncFighterCombat`、`createFighterRig` | [systems/dummies-fighters.md](systems/dummies-fighters.md) | `npm run smoke`「三个持械陪练」 |
| 陪练不挥刀 / 挥刀没姿势 / 贴着玩家不动 | 同上 + `desiredDirection` | `s.mode === 'spar'`、`standoff`、`attackIntervalFor` | 同上「攻击欲望放低」 | `tests/v9s38-fighters.test.ts` |
| 陪练站在原点 / 画面里只有一个 | `presentation/fighter-rig.ts` | `group.position.set(s.position…)` | 同上「踩过的坑」1 | 截图 `shots/v9s38/01` |
| 陪练只会单发一刀 / 想加连击 | `core/dummies.ts` | `attackComboLeft`、`comboTotalFor`、`inComboRound` | [systems/dummies-fighters.md](systems/dummies-fighters.md)「连击」 | `tests/v9s39-fighter-combo.test.ts` |
| 连击接不上第二段 | 同上 + `desiredDirection` | `COMBO_CHASE`、`comboGap`、`hits.reach` | 同上「连击」四条规则 | `npm run smoke`「陪练一轮打出多段连击」 |
| 陪练「保持距离」时疯狂碎步 / 磨脚；挨打时腿抽风（步频翻倍） | `core/dummies.ts` / `presentation/fighter-rig.ts` | `strafeGate`、`SPAR_STRAFE`、`RADIAL_GAIN`；`cs.velocity` 不叠 knock | [systems/dummies-fighters.md](systems/dummies-fighters.md)「对峙时走走停停」「踩过的坑」8 | `tests/v9s40-standoff-gait.test.ts`、`npm run smoke`「对峙时走走停停」；`__harness.dummyRigDebug(id).gaitSpeed` |
| 手感面板想看相位 / 不知道哪只脚在踩地；手感面板相位是一条平线 | `presentation/motion-debug.ts`；`voxel-rig.gaitDebug().phase` | `stanceOf`、`PHASE_MOVING_EPS`、`STANCE_LINE`；别读 Core `gaitPhase`（攻击时冻住） | [systems/animation-notes-3.md](systems/animation-notes-3.md) §17；同上 §17 坑 1 | `tests/v9s42-motion-phase.test.ts`、`npm run smoke`「手感面板：走路时相位曲线左右脚交替」；`__harness.gaitDebug().phase` vs `world.character.gaitPhase` |
| 相位归谁 / 要改相位推进 / 慢放时腿越走越慢 / 「标签说踩地但脚离地」 | `presentation/anim/gait-phase.ts`、`rig/lower-stage.ts` 的 `gaitPhaseS`、`presentation/gait.ts` | `advanceGaitPhaseShadow`、`plantOffset`、`liftWeight`、`footIntents` | [systems/foot-ik.md](systems/foot-ik.md) §1.5–1.6、[journal/2026-11-20-14](journal/2026-11-20-14-gait-phase-owned.md) | `tests/anim-gait-phase.test.ts`（6 例；十段剧本 `devFrames` 恒 0）、`__harness.phaseDebug()` |
| 连打三下节奏一模一样 / 想让第 3 击更重 | `core/types.ts` 的 `comboTimings`、`config/game.json` → `core.combat.weapons` | `comboTimings`、`startSwordCombo`、`tools/sweep_sample.py` | [systems/animation.md](systems/animation.md) §3.1 | `npm run clip:lab -- combo`、`tests/v9s75-combo-rhythm.test.ts` |
| 走路脚像一块板 / 落地没重量感 / 脚掌不折 | `presentation/gait.ts` 的 `heelToeAngle`、`voxel-rig.ts` 的 `ball` 关节 | `heelToeAngle`、`HEEL_TOE`、`ballR/ballL`、`4.05 heel-toe lift` | [systems/anim-layers.md](systems/anim-layers.md) §3、[journal/2026-11-11-05](journal/2026-11-11-05-heel-toe.md) | `tests/v9s76-heel-toe.test.ts`、`__harness.gaitDebug().ballR/ballL` |
| 长臂角色的手插进地面 / 蛙人待机手在地下 / 下劈手擦地 / 「手该不该有位置通道」 | `presentation/rig/hand-floor.ts`、`voxel-rig.ts` 的 `4.9 hand floor`（帧尾） | `handCorners`、`lowestCornerY`、`solveHandFloor`、`ik.handFloor.marginM`（参考米）、`handFloorDebug()`（`engaged` / `lift*` / `lowest*`）；**臂长要用骨架真实链长**（`−joint.position.y×2`）、**不是 `hand.p`**（意图 ≠ 修正） | [systems/hand-reach-budget.md](systems/hand-reach-budget.md)（臂/肩 1.23 的几何账 + 四条踩过的坑）、[systems/pose-frames.md](systems/pose-frames.md) §2（`hand.p` 为什么还空着）、[journal/2026-11-17-02](journal/2026-11-17-02-hand-floor.md) | `tests/hand-floor.test.ts`（纯几何 3 + 蛙人 A/B 2 + 标准 0 触发 1）、`__harness.handFloorDebug()` |
| 站桩转身（技2 拖面朝向）：脚跟着原地打转 / 停步后再转身脚被「锁住」弹开 / 停住时脚位瞬移 / 只拖十几度却反复抬脚 / 身体没重心 / 快转时身体抖 / 膝盖不跟着脚偏 | `presentation/turn-feet.ts`、`voxel-rig.ts` 的 4.01 / 4.03 / 4.06 段、`foot-plant.ts` 的 `hold` 与 `recordActual`、`rig-ik.ts` 的膝盖偏转 | `updateTurnFeet`、`lag`、`stance`、`yieldTurn`、`startDeg/maxDeg`、`pivotDeg`、`shiftM/sinkM`、`shiftSmoothSec`、`kneeShare/kneeMaxDeg` | [systems/known-limits.md](systems/known-limits.md)、[systems/anim-layers.md](systems/anim-layers.md) §3、[journal/2026-11-14-28](journal/2026-11-14-28-turn-feet.md) | `tests/v9s167-turn-feet.test.ts`、`tests/turn-feet-rig.test.ts`、`tests/v9s158-stop-scuff.test.ts`、`__harness.gaitDebug().turnFeetErr / turnFeetShift / turnFeetKnee` |
| 移动 / 攻击时脚被「拖」或「闪一下」，**停步 / 转身时脚被弹开一下、两套 IK 抢同一只脚**、停步收相那一下「腿被拉平」（掉头、起步、侧移那一两帧；停步 / 轻推反向松手的瞬间；大剑前冲时整段平移；**反向轻推摇杆脚被拉直**） | `presentation/foot-plant.ts` 的权重、目标与接管判据；**直棍腿**在 `presentation/rig-ik.ts` 的 3.5 段（真实髋下可达性收缩）、3.4 段（骨盆下沉预算 `pelvisDropM`） | `plantW`（`fade × lvlHold`）、`speedTerm`（只做进入门）、`attackW`、`maxCorrectionM`、`maxTargetStepM`、`spNow`（真实位移速度）、`overReach` / `ikOverReach`、`pelvisDropM`（**默认 5cm**，有状态：上升 22ms / 回正 170ms）、`ikPelvisDrop`、`footTargetR/footTargetL`（目标瞬变）、**`footOwner` / `footContested`（这一帧脚归谁）**、`plantReachR/L`（锚点到髋 / 腿长 —— 声明钉住 vs 真钉住）、**`landDirX/Z`（落点方向，世界记忆量；不进 `gaitDebug()`）** | [systems/known-limits.md](systems/known-limits.md)（权重塌陷 / 目标限速 / 修正上限 / impulse 位移 / 跨步残留 / IK 可达性六类）、[journal/2026-11-14-33](journal/2026-11-14-33-foot-slip-cap.md)、[journal/2026-11-14-36](journal/2026-11-14-36-attack-foot-drag.md)、[journal/2026-11-14-37](journal/2026-11-14-37-stop-snap-foot-drag.md)、[journal/2026-11-14-39](journal/2026-11-14-39-stop-leg-clamp.md)、[journal/2026-11-15-06](journal/2026-11-15-06-attack-turn-foot-carry.md)（攻击**转身**腿被拧的历史；那两条规则 v0.9.320 已删，见 [foot-ik.md](systems/foot-ik.md) §5）、[systems/foot-ownership.md](systems/foot-ownership.md)（**脚归谁的仲裁**：`turn` > `plant`）、[systems/foot-ik.md](systems/foot-ik.md)（机制：相位 / 落点 / 收步 / 交接）、[systems/leg-reach-budget.md](systems/leg-reach-budget.md) §1（**站姿没有屈膝余量**：三种解算层方案 A/B 各坏一头）、§1.5（**离地被拽**：只 1~3 帧、两条局部补法都被否掉）、[journal/2026-11-15-13](journal/2026-11-15-13-foot-ik-no-knee-budget.md) | `tests/v9s-stop-snap.test.ts`、`tests/v9s-stop-leg-clamp.test.ts`、`tests/v9s173-foot-slip-cap.test.ts`、`tests/v9s-attack-foot-drag.test.ts`、`tests/v9s228-attack-turn-carry.test.ts`、`tests/voxel-rig-travel-trace.test.ts`（世界位移下的五个债数 × 标准 / 瘦高两副骨架，`TRAVEL_STATS=1` 打印）、调试面板「足部 IK → 骨盆下沉上限 / A-B 按钮」、`__harness.gaitDebug().plantWR/plantWL / footSlip / spNow / ikOverReach / ikPelvisDrop`、`python3 tools/stop-snap-shot.py`、`python3 tools/leg-clamp-shot.py`、`tests/foot-owner.test.ts`（裁决 8 例 + 源码守卫 4 例）、`tests/foot-plant-reach.test.ts`（锚点可达性 6 例）、`tests/voxel-rig-turn-trace.test.ts`（**转身通道唯一的逐帧覆盖**）、`tests/contact.test.ts`（接触状态机纯函数）、`tests/contact-probe.test.ts`（影子相位 vs Core 相位，`CONTACT_STATS=1` 打印）、`presentation/contact.ts`（第一版只观测）；**量这里的任何世界位移前先读 `tests/rig-stage.ts`** —— `rig.group` 不吃 `bodyYaw`（每帧被复位），只摆 `position` 会得到混合系，读数看着像模像样却少一半旋转分量（后退段 140 → 78mm，见 [journal/2026-11-17-07](journal/2026-11-17-07-rig-stage-frame.md)、[systems/foot-mode.md](systems/foot-mode.md) §5.2；守卫 `tests/rig-stage-guard.test.ts`）、[journal/2026-11-17-08](journal/2026-11-17-08-foot-veto-rejected.md)（**语义层的 veto 实测否掉**：松开 = 没有新落点，掉头段单帧 613mm） |
| 连击每一刀都迈同一条腿 / 换段时脚被拽回去 | `presentation/program-anim.ts`、`voxel-rig.ts` | `attackGaitDrive`、`attackPhaseBase`、`attackStepIndex` | [systems/animation.md](systems/animation.md) §1.4 | `tests/v9s41-attack-step-legs.test.ts`、`npm run smoke`「连击跨步左右换腿」 |
| 慢放看攻击起手「位置跳一下」/ 打中之后人又滑一段；连击换段时身体往回弹一下 | `core/combat.ts` 的跨步包络、`world.impulse` 换算；`voxel-rig.ts` | `lungeEase`、`lungeCurve`、`s(t)`、`mag = Δs / dt`；`applyStep`、`stepZ/stepX/stepDip` | [systems/combat.md](systems/combat.md)「跨步包络」、[journal/2026-11-12-05](journal/2026-11-12-05-lunge-ease.md)；同上 §1.4 末段 | `tests/v9s21-motion-blend.test.ts`「起手缓入」、`tests/hits.test.ts`「卡肉后位移仍等于 lunge」；`tests/v9s41-attack-step-legs.test.ts`「换段不推人」 |
| 朝向切换（锁定 / 拖拽 / 攻击锁朝向）时下盘晃一下 | `presentation/gait.ts` | `turnSpinGate`、`slewGate`、`slewHipTarget`、`hipFlipWeight` | [systems/animation-notes-4.md](systems/animation-notes-4.md) §19 | `tests/v9s44-hip-yaw-track.test.ts` |
| **慢放**回看时下盘还抖一下 / 贴着墙时下盘乱拧 | `presentation/gait.ts`、`voxel-rig.ts` | `slewGate`、`hipTrackRate`、`gameDt`、`hipSpeedFade` | [systems/animation-notes-4.md](systems/animation-notes-4.md) §20 | `tests/v9s45-slowmo-hip.test.ts`、`npm run smoke`「慢放转身下盘不抖」 |
| 前进切后退（或左右换向）时腿抽一下 | `presentation/gait.ts` | `slewDirSign`、`dirDrive`、`GaitInput.dirF` | [systems/animation-notes-4.md](systems/animation-notes-4.md) §18 | `tests/v9s43-reverse-blend.test.ts`、`npm run smoke`「换向不抽腿」 |
| 换向之后**腿迈的方向和实际移动方向不一致**（人在后退、腿在向前走） | `voxel-rig.ts` 的换向驱动段、`gait.ts` | `dirSignDebounce`、`slewDirSign`、`dirDrive` | [systems/animation.md](systems/animation.md) §1.6 | `tests/v9s149-reverse-direction.test.ts`、`__harness.gaitDebug().dirF` |
| 站住时手里空着 / 想区分「战斗姿态」和「平时」 | `core/readiness.ts`、`voxel-rig.ts` 的收纳层 | `combat.armed`、`drawSec`、`sheathAnchors`、`stanceEffW` | [systems/combat.md](systems/combat.md)「接敌状态与武器收放」、[journal/2026-11-12-08](journal/2026-11-12-08-out-of-combat.md) | `tests/v9s93-readiness.test.ts`、`__harness.view.sheathDebug()` |
| 想加肩骨 / 骨架该不该有位移 / drawcall 偏高 | `presentation/voxel-rig.ts` 骨架段、`skin-merge.ts`、`ik.ts` | `animation.skinMerge`、`boneU/boneL`、`clavicle`、`solveTwoBoneIKYXZ` | [systems/skeleton.md](systems/skeleton.md)、[journal/2026-11-12-10](journal/2026-11-12-10-skeleton-skin.md) | `tests/v9s95-skeleton-merge.test.ts`、`__harness.view.gpuDebug()` |
| **骨骼名「左右反了」**（实际左手的骨骼叫右手）/ 和其他 agent 对数据时手与盾认错边 / 想知道哪一侧才是 +X | `presentation/voxel-rig.ts` 与 `dummy-rig.ts` 的 `sx < 0 ? …` 构造、`config/game.json` 的 `armLYaw` / `elbowL` 等通道名 | `sx < 0 ? 'hipR' : 'hipL'`、`shoulderL/R`、`clavicleL/R`、`gripL/gripR`（L=+X=左手，R=−X=右手） | [systems/skeleton.md](systems/skeleton.md) §1.1、[journal/2026-11-15-05](journal/2026-11-15-05-lr-anatomical-naming.md) | `tests/v9s-anatomical-side.test.ts`、`python3 tools/lr-rename-audit.py` |
| 拉长骨头时手臂被「掰直」/ 头被拉大 / 关节一转就歪 | `voxel-rig.ts` 的 `applyStretchPose` | 控制骨 `scale=1`、`position.y=-segLen×s`、形变骨 `(girth,s,girth)` | [systems/skeleton.md](systems/skeleton.md) §2、[journal/2026-11-12-11](journal/2026-11-12-11-scale-shear.md) | `tests/v9s98-scale-shear.test.ts` |
| 手「握在武器旁边」/ 拔刀时手够不到握点 / 武器零件占 drawcall；取武器时人站着不动、剑被「吸」到手上 | `arm-grip.ts`（目标换算 + 解算）、`voxel-rig.ts` 的两个调用点、`skin-merge.ts`；`presentation/voxel-rig.ts` 的 `applyDrawGrab` / `transitW` | `style.handGripOffset`、`withPalm`、`armTargetOf`、`solveArmReach`、`weaponSkin`；`grabFrac`、`grabIK`、`grabMaxStretch`、`sheathDebug().grab / gap` | [systems/skeleton.md](systems/skeleton.md) §3.1 / §5、[systems/anim-layers.md](systems/anim-layers.md) §4.8、[journal/2026-11-13-23-rig-modules](journal/2026-11-13-23-rig-modules.md) §二；[systems/combat.md](systems/combat.md)「拔刀：手先去抓」、[journal/2026-11-12-09](journal/2026-11-12-09-draw-grab.md) | `tests/v9s101-rig-closeout.test.ts`、`tests/v9s157-grip-ik.test.ts`、`__harness.view.gpuDebug()`；`tests/v9s94-grab.test.ts` |
| 背后 / 腰上的武器走路不晃、像焊在身上 | `voxel-rig.ts` 的 `applySheath` / `swayStep` | `sheath.sway`、`maxDeg/gain/hz/damp/speedRef`、`sheathDebug().sway` | [systems/skeleton.md](systems/skeleton.md) §5.1、[journal/2026-11-12-13](journal/2026-11-12-13-weapon-sway-guard.md) | `tests/v9s106-sheath-sway.test.ts` |
| 持盾还被打出硬直 / 想给盾加格挡 | `core/hits.ts` 的 `guardBlocks`、`config/game.json` → `core.hits.guard` | `guard`、`stops`、`arcDeg`、`playerHurt.lastAt` | [systems/combat.md](systems/combat.md)「盾牌格挡」、[journal/2026-11-12-13](journal/2026-11-12-13-weapon-sway-guard.md) | `tests/v9s106-guard.test.ts` |
| 断肢后地上没有残块 / 断掉的那段还长在身上（合批之后） | `skin-merge.ts` 的 `setSkinSegmentHidden` / `bakeSkinSegment`、`sever-ragdoll.ts` 的 `applySever` | `segmentOf`、`skinWeight`、`bakeSkinSegment` 的蒙皮公式 | [systems/sever-ragdoll.md](systems/sever-ragdoll.md)、[journal/2026-11-12-16](journal/2026-11-12-16-sever-ragdoll.md) | `tests/v9s112-skin-segment.test.ts`、`__harness.deathDebug().pieces / pieceTilt` |
| 残块像木板一样整块翻 / 竖着站住 / 悬空十几厘米 / 贴地滑出去没有「被削飞」分量感 / 走过去纯穿模 | `presentation/sever-ragdoll.ts`（`createSeverRagdoll` 的物理段与初速段） | `p0/p1` 两粒子、`settled` 躺平判据、`baked.radius`、`sever.lift / liftPower / tumble / shove` | [systems/sever-ragdoll.md](systems/sever-ragdoll.md) §2 | `tests/sever-ragdoll.test.ts`、`__harness.deathDebug().pieceTilt / pieceY`、`python3 tools/sever-kick-shot.py` |
| 走过尸体被挡住 / 贴着尸体走掉速 | `core/separation.ts` 的 corpse 段、`crowdResistance` | `corpse.blocking`（缺省 false）、`crowdResistance` 跳过死人 | [systems/damage-death.md](systems/damage-death.md) §7、[journal/2026-11-12-16](journal/2026-11-12-16-sever-ragdoll.md) | `tests/v9s112-corpse-free.test.ts` |
| 尸体推不动 / 一撞就飞 / 刚死就被顶着滑 | `core/separation.ts` 的 `pushCorpse` | `pushScale`、`pushMax`（在迭代循环**外**）、`pushAfter` | [systems/damage-death.md](systems/damage-death.md) §7、[journal/2026-11-13-17](journal/2026-11-13-17-corpse-push-limp.md) | `tests/v9s113-corpse-push.test.ts` |
| 倒地像一块人形木板（膝不弯 / 手不甩 / 头不垂） / 卡肉时腿折进胸腔 | `presentation/limp-pose.ts`、`death-pose.ts` 的 `applyDeathPose` / `bonesReset` | `death.limp.scale`、`reset` 语义（`animDt > 0`） | [systems/damage-death.md](systems/damage-death.md) §10.1、[journal/2026-11-13-17](journal/2026-11-13-17-corpse-push-limp.md) | `tests/v9s113-limp-pose.test.ts`、`python3 tools/limp-shot.py`（`20/21`、`22/23` A/B） |
| **尸体陷进地板 / 头埋进土里 / 躺着却整体浮空** | `death-pose.ts` 的贴地段、`limp-pose.ts` 的 `headShift` | `death.fallDeg`（必须 90）、`death.pivotUp`（支点半厚）、`groundFix` / `headLift` | [systems/damage-death.md](systems/damage-death.md) §10.2、[journal/2026-11-13-18](journal/2026-11-13-18-dummy-look-corpse-ground.md) | `__harness.deathDebug(id).bodyMinY / bodyMinPart / headLift`、`python3 tools/death-pose-shot.py`（`02b-settled-wide`） |
| **站着不动的陪练头在自己转圈 / 手慢慢歪出去 / 重生后头是歪的** | `dummy-rig.ts` 体态块的 `headPivot.rotation.x`、手臂基准的 `rotation.set`、`limp-pose.ts` 的头位置基准 | `view.bodyTypes.*.voxel.style.posture.headLift`、`view.dummies.looks.pose`（头不在里面） | [systems/dummies-fighters.md](systems/dummies-fighters.md)「一批人怎么长得不一样」、[journal/2026-11-13-19](journal/2026-11-13-19-head-drift-stop.md) | `__harness.dummyNode(id,'headPivot')` 前后对比、`tests/v9s135-head-still.test.ts`（跑 240 帧比首末） |
| **蜘蛛还出现在主角可选里 / 想一次生成一批陪练 / 一批人长得一模一样** | `bodyTypes` 的 `playable`、`plot-spawn.ts` 的 `count`、`dummy-look.ts` | `view.bodyTypes.*.playable`、`testSpawns[].count / fighters`、`view.dummies.looks` | [systems/dummies-fighters.md](systems/dummies-fighters.md)「一批人怎么长得不一样」、[journal/2026-11-13-18](journal/2026-11-13-18-dummy-look-corpse-ground.md) | `tests/v9s116-dummy-look.test.ts`、`tests/v9s116-plot-batch.test.ts`、`__harness.dummyLook(id)` |
| `npm run smoke` 偶发「真机挥刀能打断」空刀（verify 里更容易挂） | `tools/smoke.py` 的挥刀摆位段、`destructible-layer.ts` 的 `tryBlade` | `timeScale`、重试距离档、`computeHits` 的 `prev` 两帧前提、diag `activeFrames / tipNull / presses / gate`；**段序改 3→1→2 后按一下是盾击（窄推），要卡 `recovery` 补按到第二段宽扫掠** | [journal/2026-11-12-14](journal/2026-11-12-14-smoke-break-sampling.md)、[journal/2026-11-13-04](journal/2026-11-13-04-shield-arc.md) §5 | `npm run smoke`「真机挥刀能打断」 |
| 跳起接上挑与跳跃脱节 / 俯冲落地时动作还没到位 / 俯冲砍不够猛 / 落地展开一闪就收 / **落地后双臂没展开** / 空中招的腿一直保持起跳姿势 / 击飞太远 / 两把刀交叉要压到对侧肩 | `core/links.ts` 的 `airDrop`、`core/pose-clip.ts` 的腿通道、`config/game.json` → `links.moves` / `view.animation.swing.clips` | `hover` / `impact` / `impactAt`、`hover = 0`（真停一拍，起手即冻结竖直速度）、`jumpSpeed / gravity`、`bladePitch` 实测夹紧、落地保持段（同姿势两关键帧）、`hipR/hipL/kneeR/kneeL` + `SwingPose.legs`（剪辑接管双腿，未声明则不接管 → 零漂移）、`knockback / liftHeight` 与打击感解耦、**展开只能靠 `armYaw` 反号外摆**（肩是 YXZ：roll 先转、yaw 最后摆，交叉 yaw 留着时 roll 加多大都是贴身） | [journal/2026-11-13-01](journal/2026-11-13-01-aerial-timing.md)、[journal/2026-11-14-05](journal/2026-11-14-05-dive-slam-hold.md)、[journal/2026-11-14-06](journal/2026-11-14-06-dive-tuck-legs.md)、[journal/2026-11-14-28](journal/2026-11-14-31-dive-arm-spread.md) | `tests/aerial-moves.test.ts`「节奏对齐 / 起手停一拍 / 最快下坠 ≤ −20 / 保持段姿势差 < 0.1 / 蓄势收腿 / 手到对侧肩 / `armDir()` 双臂世界指向」、`tests/pose-legs-channel.test.ts`、`python3 tools/aerial-shot.py` |
| **盾击撞完像「整个人被平移」/ 横拉机械、没重量感** | `core/combat.ts` 的 `shear` 段、`config/game.json` → `comboTimings[].shearArc`、`swing.clips['ss.shield-bash']` 的 0.64–0.80 帧 | `shearArc`（78°，0 = 退回纯横拉）、`shear`、`s0(3−2u)` 剖面、`bodyYaw` 单调拧深、`elbowR` | [systems/combat.md](systems/combat.md)「盾击的弧线撕拉」、[journal/2026-11-13-04](journal/2026-11-13-04-shield-arc.md) | `tests/v9s142-shield-arc.test.ts`（弦长 < 弧长、前后 1/3 方向夹角 ≥25°） |
| **盾击横拉改侧旋没生效 / 盾牌一直朝前（只有位置在横拉）/ 盾面朝向被动画层写死（举盾挡上、斜挡都写不出来）/ 攻击时盾面朝地、盾击没有冲击力 / 盾面还是平着推出去 / 盾在右手剑在左手 / 先左旋再往右前斜推、盾面该朝右前方** | `config/game.json` → `swing.clips['ss.shield-bash']`（**可见层**）与 `core.combat.weapons['sword-shield'].traits.shield`、`voxel-rig.ts` 的 `applyBladeTarget`（盾面四元数反解）、`presentation/shield-target.ts`（`solveShieldFwd`：基准前向按 follow 混手臂）、`pose-clip.ts` 的 `shieldSweep / shieldRoll / shieldFollow` | 撕拉段 `linear` 关键帧、`pelvisX` 单调不回弹、`bodyYaw` 同侧拧深、`shieldWorld().yawDeg / .up`（**不是** `.pos`）、`follow=0` 时基准恒为「躯干水平前方」（旧行为）、`follow=1` 跟持盾小臂（代码 `armR` = 角色右手）、v9s.176 起盾击顶出段三通道全 0（正对直推）、0.585 起写 `shieldSweep` 负值转右前方 + `shieldRoll` 正值让盾板侧倾，`shieldFollow` 全归零、不动手臂位移（避免斜推） | [systems/combat.md](systems/combat.md)「盾击的弧线撕拉」、[systems/hardcoded-weapon-logic.md](systems/hardcoded-weapon-logic.md)、[journal/2026-11-13-07](journal/2026-11-13-07-shield-face-sweep.md)、[journal/2026-11-14-29](journal/2026-11-14-32-shield-facing-unhardcode.md)、[journal/2026-11-14-38](journal/2026-11-14-38-shield-follow-hand.md)、[journal/2026-11-15-01](journal/2026-11-15-01-shield-turn-right.md) | `tests/v9s174-shield-bash-forward.test.ts`（12 例）、`tests/v9s176-shield-turn.test.ts`（15 例：先直推 / 右旋朝右前 / 盾板侧倾 / 盾心轨迹与全零对照逐点相同 / 方向与持握手不变量）、`tests/v9s169-shield-facing.test.ts`（13 例） |
| **想加一把武器 / 改某把武器的性格（击退档位、副手、刀光、步幅、握持）/ 不知道行为在哪写死** | `core/weapon-traits.ts`（`WeaponTraits` + `DEFAULT_WEAPON_TRAITS` + `traitsFor / traitsTable`）、`config/game.json` → `core.combat.weapons[].traits` | `archetype`（melee / ranged / channel）、`offHand`（mirror / none / grip）、`heavy`、`fixedHurt`、`finisherKnock`、`slamType`、`hitHeightBias`、`severReach`、`trailIntensity`、`gripMass`、`shield`、`blade` | [systems/hardcoded-weapon-logic.md](systems/hardcoded-weapon-logic.md)、[journal/2026-11-14-33](journal/2026-11-14-33-weapon-traits.md) | `tests/weapon-traits.test.ts`（缺省语义 / 数据驱动 / 非法值回落）、`tests/link-clip-coverage.test.ts`（kind 必须有剪辑） |
| **双刀只有空中招、地面窗口按攻击没反应 / 想加「翻滚后反打」这类情景技** | `core/links.ts` 的 `linksUpdate` 分派段、`config/game.json` → `links.movesBySource` / `moves[ds-*]` / `view.animation.swing.linkClips` | `movesBySource`（来源→武器→招式键，缺省精确回落 `moves[weapon]`）、`LinkMoveConfig.weapon`、`engage.ownGap`、`colorsByKind`、窗口期 `link-window` 预览 | [systems/combat.md](systems/combat.md)「双刀情景技」、[journal/2026-11-13-05](journal/2026-11-13-05-dual-context-skills.md) | `tests/v9s148-dual-context-skills.test.ts`（三情景各自触发 / 回落 A/B / 指示器按运行期键读范围） |
| 移动时重心没降下来 / 下沉只在冲刺时才生效 / 走路脚尖擦地（其实是 `ik.weight` 不到 1）/ 想调「沉多少、什么时候沉」 | `presentation/anim/pelvis-drop.ts`（形状与平滑）、`presentation/inertia.ts`（1.5 段取用）、`presentation/rig-ik.ts`（3.4 段可达下沉）、`config/view/ik.json` 的 `lean` | `moveCrouchWeight`、`smoothDrop`、`moveCrouch` / `moveCrouchDeadzone` / `moveCrouchRefSpeed`、`pelvisDropM`、`ikPelvisDrop` | [systems/pelvis-height.md](systems/pelvis-height.md) | `tests/anim-pelvis-drop.test.ts`、`tests/config-split.test.ts`（`ik.weight ≥ 0.999` 守卫）、`TRAVEL_STATS=1` / `TRAVEL_CROUCH_SWEEP=1 npx vitest run tests/voxel-rig-travel-trace.test.ts` |
| **倾斜时身体像「原地摇」/ 一倾斜脚就被拽、腿被拉直 / 骨盆没有往旋转中心移 / 左右晃上身乱倒、过弯又不整体倾 / 想调「倾多少、绕哪转、上身跟多少」** | `presentation/inertia.ts`（唯一算式，玩家 / 假人共用）、`rig/lower-stage.ts` 的 1.5 段（共线度在 1.2 段算）、`rig/overlay-stage.ts` 的 2.6 段、`config/view/ik.json` 的 `lean` | `solveInertiaPose`、`pelvisPivot`（0 = 髋 / 1 = 脚底，缺省走旧线性式）、`pelvisPivotRoll`（侧倾单独覆盖）、`pelvisTiltGain`、`sideCohesion`（`sideD`/`sideE` 低通分解）、`sideCohesionMax`（兑现上限）、`upperRoll`（骨盆 / 上身的分配结果） | [systems/inertia-lean.md](systems/inertia-lean.md)（三层 / 两轴 / 支点几何 / pivot 扫描表 / 共线分解） | `tests/inertia-pivot.test.ts`（7 例）、`tests/inertia-cohesion.test.ts`（9 例：守恒 / 两端 / 越界 / `gain>1` 不反折）、`tests/anim-side-cohesion.test.ts`（5 例：横移 k<0.15、过弯 k>0.6）、`TRAVEL_STATS=1 npx vitest run tests/voxel-rig-travel-trace.test.ts`（超伸与浮空帧） |
| **动画层 / 站姿 / 步态 / 落脚 IK / 停步收步问题总入口**（非接敌站姿、步幅打滑量测、急转脚滑、停步搓地、姿态是哪层改的、pose-buffer、BASE_POSE、动画层三处同步） | `presentation/` 下 `anim-layers.ts` / `anim-stages.ts` / `pose-buffer.ts` / `rig-base.ts` / `foot-plant.ts` / `gait.ts` / `gait-viz.ts` / `rig-ik.ts` | `animStages(true)` / `animStageReport()` / `soloAnimStage`、`createPoseBuffer` / `pose.wrap` / `commit`、`restPose.apply()`、`footStop` / `stopProgress`、`gaitVizDebug()`、`idleStance.relaxed` | [systems/anim-layers.md](systems/anim-layers.md) §4.5–4.10、[systems/foot-ik.md](systems/foot-ik.md)（落脚 IK 专项：相位 / 落点 / 收步 / 鞋口）、[systems/idle-stance.md](systems/idle-stance.md) §4.1、[systems/gait-viz.md](systems/gait-viz.md)、[journal/2026-11-13-22](journal/2026-11-13-22-single-wheel-foot-ik-anim-stages.md)、[journal/2026-11-13-24](journal/2026-11-13-24-stop-predict-pose-buffer.md)、[journal/2026-11-14-25](journal/2026-11-14-25-stop-squareup.md) | `v9s154-idle-stance-relaxed`、`v9s155-gait-viz / anim-stages / foot-plant`、`v9s156-anim-layer-sync / base-pose`、`v9s157-foot-plant`、`v9s158-stop-scuff`、`v9s161-stop-squareup`、`v9s162-stop-settle` |
| 站定两脚并拢、停下像把最后一步撤回去 / 想要斜跨站姿 | `presentation/gait.ts`、`voxel-rig.ts` 的 2.04 段 | `solveIdleStance`、`mixIdleStance`、`leadFootIsLeft`、`idleStanceTarget`、`idleSink/idleShift/idleHipYaw` | [systems/idle-stance.md](systems/idle-stance.md) | `tests/v9s55-idle-stance.test.ts`、`python3 tools/stance-shot.py` |
| 起手一帧抬手 / 收招停在半挥 / 打完回待机闪一下 | `voxel-rig.ts` 的 `posePhaseU`、`combatPoseW`、`applyBladeTarget` | `posePhaseU`、`combatPoseW`、`fadeTarget`、`poseW`、`bladePitch × w` | [systems/pose-entry.md](systems/pose-entry.md) | `tests/v9s55-pose-entry.test.ts`、`python3 tools/probe-entry.py` |
| 打中只有卡肉 / 没有血 / 想要飙血 | `presentation/blood-fx.ts`、`core/health.ts` 的 `pushHitMark` | `createBloodFx`、`HitMark`、`HIT_MARK_CAP`、`FX_ORDER.bloodDrop/Stain/Mist` | [systems/blood.md](systems/blood.md) | `tests/v9s56-damage-blood.test.ts`、`python3 tools/blood-shot.py` |
| 陪练打不死 / 打死了不消失 / 死了不刷新 | `core/health.ts`、`core/dummies.ts`、`death-pose.ts` 的 `applyDeathPose` | `damageDummy`、`killDummy`、`reviveDummy`、`updateHealth`、`REVIVE_GUARD` | [systems/damage-death.md](systems/damage-death.md) | `tests/v9s56-damage-blood.test.ts`、`__harness.deathDebug(id)` |
| 血总喷在胸口（打头打腿一个位置） / 能穿过尸体 / 陪练没血条 | `core/hits.ts` 的 `hitU`、`core/separation.ts` 的尸体分支、`presentation/healthbar-layer.ts` | `hits.hitHeight`、`dummies.corpse`、`BodySample`、`healthBarDebug` | [systems/damage-death.md](systems/damage-death.md) §6–8 | `tests/v9s57-death-polish.test.ts`、`python3 tools/death-polish-shot.py` |
| **脚掌穿小腿 / 鞋帮切进腿里 / 鞋跟从腿里穿出来** / 脚掌穿地 | `voxel-rig.ts` 的 `SHIN_GAP` / `fitLowerLeg`（小腿盒底端必须停在踝上 50mm）、`rig-ik.ts` 的 `groundY`、`sentinel-parts.ts` 的 `ankleY` | `SHIN_GAP`、`fitLowerLeg`、`groundY`、`cc` | [systems/posture.md](systems/posture.md)、[journal/2026-11-14-26](journal/2026-11-14-26-stop-settle.md) §五 | `tests/v9s65-rig-fix.test.ts`、`tests/v9s162-stop-settle.test.ts`（抬踝全程贴鞋口） |
| 想知道「这一帧角色该摆成什么样」有哪些通道 / 某个角度是相对谁的 / 什么单位 / **手的位置该相对谁写、换体型手伸到身体外面、肘该不该自己算屈伸角、个性 pose 为什么越写越丢、低趴角色为什么脚陷进地里、重心位移该写哪个量、髋高 0.62m 为什么不该出现在动画层 / 换体型后蹲伏变浅 / 为什么手臂交叉淡出不用 slerp / 腿部 IK 之后脚照旧跟着身体滑（IK 修正被语义槽盖掉）/ 转身那几帧脚位差几毫米（髋的膝偏转残值被清零）/ 脚为什么不能加位置通道（定地是世界约束不是姿态）/ 支撑相脚为什么还在滑 / **受击时上半身为什么要单开一个通道 / 上半身相对骨盆挪了几厘米该写哪个量 / 受击闪白为什么不该在层里直接写材质 / 材质 / 发光该由哪条通道驱动** | `presentation/anim/pose.ts`、`presentation/anim/torso.ts`、`presentation/rig/apply.ts`、`presentation/rig/pose-apply.ts` | `AnimPose`、`JOINT_IDS`、`J`、`joints[i].q` / `.p`（**一律归一化到骨长**：`hips` 相对站姿、`hand*` 相对肩、**`foot*` 永不在位置表**）、`PostureBase`（角色个性站姿 = base 的零点偏移）、`footModes`（`plant` / `swing` / `free`，**意图不是位置**）、`addJoint` / `setJoint` / `editJoint` / `jointEuler`（欧拉算术 + 缓存）、`torso`、`torsoShift`（**躯干相对骨盆的位移**，米 / 相对站姿，落 `upper.position` 的 x/z，**不写 y**）、`PoseShiftBone`、`fx`（**表现通道**：`flash` 0..1，落材质发光、**不落骨骼**，不吃 `weaponScale`）、`FX_CHANNELS`、`applyMaterialFx`（材质桥，唯一碰材质的函数）、`composeLayer`、`resetPose`；`PelvisAccum`、`applyPelvisOffset`、`flushPelvis`（差量落盘、**不缩放**）、`REF_LEG_LENGTH` + `rigScaleFor`；`TAKEN_JOINTS`（肩肘 / 手 / 头 / 骨盆旋转 / 髋膝）、`TAKEN_POS_JOINTS`（只 `head`）、`TAKEN_TURN`（`root` 的整圈角，**不进 `joints`**）、`pose.turn`、`applyPose`、`pullLegsFromBones`、`HIP_ORDER`（**ZYX**）（只落接管集合；`hips` 只落旋转）、`assertTakenBound`、`pullArmFromBones`、`handL`（腕角在语义槽里，`wrist` 骨骼不再被写） | [systems/anim-pose.md](systems/anim-pose.md)（§5.1 位置口径、§5.3 参考米 / 几何米、§5.4 手臂与欧拉混合、§5.5 手 / 腕、§5.6 头（朝向不按轴存 + 位置增量）、§5.7 骨盆（一格关节两套落盘））、[journal/2026-11-16-14](journal/2026-11-16-14-hips-incremental.md)、[journal/2026-11-16-15](journal/2026-11-16-15-rig-scale.md)、[journal/2026-11-16-16](journal/2026-11-16-16-arm-chain.md)、[journal/2026-11-16-17](journal/2026-11-16-17-hand-wrist.md)、[journal/2026-11-16-18](journal/2026-11-16-18-head-channel.md)、[journal/2026-11-16-20](journal/2026-11-16-20-hips-rotation.md)、[systems/legs-channel.md](systems/legs-channel.md)（**腿 4 格 + `root` 整圈角**：髋是 ZYX、膝偏转是 IK 残值）、[journal/2026-11-16-21](journal/2026-11-16-21-legs-root.md)、[systems/foot-mode.md](systems/foot-mode.md)（**脚的语义只能是意图**：世界落点缺哪四样、标签怎么判、三条债务）、[journal/2026-11-16-22](journal/2026-11-16-22-foot-mode.md)、[journal/2026-11-16-23](journal/2026-11-16-23-pose-frames.md)、[journal/2026-11-16-24](journal/2026-11-16-24-posture-base.md)、[systems/pose-frames.md](systems/pose-frames.md)（**参考系与分层**：位置为什么挂肢根 + 归一化、肘膝只给 swivel、个性 pose 插在 base） | `tests/anim-pose.test.ts`（含 `turn` 通道 4 例）、`tests/anim-torso-shift.test.ts`（`torsoShift`：复位 / 复制 / 层合成 / 距离 / 只写 x/z）、`tests/anim-fx-channel.test.ts`（`fx`：采样 / 校验 / 语义槽 / 层合成）、`tests/hurt-rig.test.ts` 的「材质桥」两例（受击亮、无受击归零、脉冲方向）、`tests/pelvis-accum-alias.test.ts`（**`acc.hips` 就是 `hips.p`**：blend 会按权重混它，所以写骨盆位移的段必须排在 `blendCombatPose` 之前）、`tests/anim-torso.test.ts`、`tests/pose-apply.test.ts`（欧拉算术逐位等价 + 只落接管集合）、`tests/legs-channel.test.ts`（髋序 ZYX + `setJoint` 源码守卫）、`tests/voxel-rig-foot-slip-trace.test.ts`（**第四条对拍**：标签说定地时脚动多少，无 golden）、`tests/foot-mode-ownership.test.ts`（写者唯一 / 求解层不读 / 不落盘）、`tests/base-pose-posture.test.ts`（个性站姿：逐位等价 / 只动声明通道 / 两张有效性清单 / 低趴实测）、`tests/rig-apply.test.ts`、`tests/rig-scale.test.ts`、`tests/pelvis-channel-ownership.test.ts`、`tests/arm-channel-ownership.test.ts`（源码白名单：不许直接读写 `arm*.root/joint.rotation`） |
| 腿根转了腰没转 / 链上偏航「先减后增」/ 想改腰段停在哪 / 脊柱只折在两级、每级折角太大；**这一帧躯干前倾 12° 是谁推的、哪一笔是腰折** | `config/game.json` → `view.animation.spine.chainBlend`、`presentation/anim/torso.ts`、`voxel-rig.ts` 3.0 段；`spine.segments`、`spine.pivots`、`presentation/spine-chain.ts` | `chestYaw`、`chainBlend`、`splitSpine`、`torsoYaw()`、`solveTorso`、`TorsoPose`、`addTorso` / `setTorso*`；`spineWeights`、`spineYawCurve`、`spineJoints`、`torsoTopY`；`spineDebug().intent`（结果）vs `.trace`（分账）、探针伪节点 `torso.rx/ry/rz` | [systems/pose-layers.md](systems/pose-layers.md) §2、[systems/torso-channel.md](systems/torso-channel.md) | `tests/v9s72-spine-chain.test.ts`、`tests/anim-torso.test.ts`、`tests/anim-torso-trace.test.ts`（`Σ trace == intent`）、`__harness.view.spineDebug()` |
| 上臂回正后手朝斜前方支棱 / 补偿随父节点偏航而歪；脚钉住了但脚掌在地面上慢慢转向 / 脚腕被掰 / IK 拧脚 | `presentation/rig-space.ts`、`presentation/rig-ik.ts` 的 `footRest`、`voxel-rig.ts` 3.1 段与 `ankleL/R` | `pitchInModelSpace`、`q_parentInModel⁻¹·R·q_parentInModel`；`lockModelRotation`、`IKLimb.ankle` | [systems/pose-layers.md](systems/pose-layers.md) §4–5 | `tests/v9s66-pose-space.test.ts` |
| 想给动作叠增量（攻击姿势 − 攻击基础姿势）/ 加 lean 层 | `presentation/rig-space.ts`、`voxel-rig.update()` 的 2.x→4 段 | `quatInModel`、`rotateInModelSpace`、`lockModelRotation` | [systems/pose-layers.md](systems/pose-layers.md) §6 | 设计稿（尚未实现增量层） |
| **想知道三条链（手 / 腿 / 躯干）的伸展余量、关节朝向分布、末端滚转被谁承担** / 要改手臂或腿的数据表达（方向 + reach + pole + endRot）/ 「`endRot` 和 `pole` 是不是抢同一个自由度」 | `presentation/pose-frames.ts`、`voxel-rig.ts` 的 `chainFramesDebug()` | `chainFrameOf`、`projectChain`、`ChainFrame`（`dir` / `reach` / `bend` / `poleAngle` / `twist` / `stretch`）；口径：`frame` 手 `chest` 腿 `pelvis` 躯干 `root`、`poleRef` 肘 `−Z` 膝 `+Z`、`span` 用 `abs(joint.position.y)` 不用 `segLen` | [systems/pose-frames.md](systems/pose-frames.md) §3.3–3.4（自由度守恒：4 DOF 里只有 1 个能转）、[journal/2026-11-22-02](journal/2026-11-22-02-chain-frames.md) | `tests/pose-frames.test.ts`（纯函数 8 例 + 只读守卫 + 区间守卫） |
| 想让角色整体驼背 / 屁股高头压低 / 加一个「体态」而不是做新动画 | `core/types.ts` 的 `CharacterPosture`、`voxel-rig.ts` 2.96 / 3.0 段、`dummy-rig.ts` | `style.posture`、`postureDebug()`、`POSTURE_MAX_TOTAL` | [systems/posture.md](systems/posture.md) | `tests/v9s64-posture-sentinel.test.ts`、`__harness.view.postureDebug()` |
| 想要一个机器人 / 单眼角色 / **非人造型（拿离谱比例压测骨架）** | `presentation/sentinel-parts.ts`、`presentation/frog-parts.ts`、`bodyTypes.sentinel` / `bodyTypes.frog` | `buildSentinelHead`、`buildFrogHead`、`buildFrogTorso`、`buildFrogHand`、`buildFrogFoot` | [systems/sentinel.md](systems/sentinel.md)、[systems/frog.md](systems/frog.md)、[journal/2026-11-16-21](journal/2026-11-16-21-frog-folk.md) | `?hero=sentinel` / `?hero=frog`、`tests/v9s64-posture-sentinel.test.ts`、`tests/v9s275-frog.test.ts`、`python3 tools/frog-shot.py` |
| 死亡姿势全都一样 / 想按最后一击断手断头 / 倒下像插值 | `core/health.ts` 的 `decideSever`、`sever-ragdoll.ts` 的 `applySever` / `applyDeathPose` | `decideSever`、`sever`、`settled`、`SEVER_NODE`、`death.physics` | [systems/damage-death.md](systems/damage-death.md) §9–10 | `tests/v9s60-sever.test.ts`、`python3 tools/sever-shot.py` |
| 仙人掌砍不到 / 一刀只断一棵 / 从可破坏物里穿过去 / 可破坏物被一个红方块包住 / 工位挤在圆心 / **砍下来的根再砍又掉叉 / 掉下来的叉变大 / 旗杆砍完还有一整根** | `presentation/destructible-layer.ts`、`core/destructibles.ts`、`three-scene.ts` 的白盒段 | `hitSegments`、`DEST_BOX_PREFIX`、`syncDestructibleBoxes`、`meleeGatePrev`、`cactusArmBoxes`、`clipArmBox`、`CACTUS_VIS_RATIO` | [systems/destructibles.md](systems/destructibles.md) §9–12 | `tests/v9s60-cactus-collide.test.ts`、`tests/destructibles.test.ts`、`npm run smoke`「真机挥刀能打断」 |
| **最近掉帧** / 想查是谁在吃帧 / 雪雾水的开销 | `presentation/three-scene.ts` 的 shadowMap 配置、`presentation/water-layer.ts` 的逐顶点循环、`core/beetles.ts` 的临存 | `shadowMap.type` / `autoUpdate`、`waveSample`、`dnArr` / `topArr`、`scratchHeads` | [systems/render-perf.md](systems/render-perf.md) | `gpuDebug().shadowType / shadowUpdates / frames`、CDP `Performance.getMetrics` |
| 微信里隔一段时间卡几秒 / 想知道移动端该降什么档 / `geometries` 只增不减 | `three-scene.ts` 的 `render` 质量档与 `webglcontextlost`、`app.ts` 的 `?diag=1`、`ground-ring.ts` 与 `skill-indicator.ts` 的原地重写 | `view.render`、`isMobileWebView`、`applyQuality`、`gpuDebug().lostCount / tier`、`geoAudit()` | [systems/webview-perf.md](systems/webview-perf.md)（§4.2 威胁环 / §4.3 技能指示器） | `<url>/?diag=1`、`__harness.gpuDebug()`、`__harness.geoAudit()` |
| **弓歪** / 蓄力时弓面朝天 / 跑动中箭朝上 / 换武器后弓挂着脏角度 | `core/types-view.ts` 的 `WeaponSocketRule`、`presentation/rig/weapon-socket.ts`、`voxel-rig.ts` 的 `6.6 socket`（帧尾）、`config.view.weaponMount.defaults.ranged.socket` | `torsoAimQuat`、`socketLocalQuat`、`lock-torso-pitch`、`socketDebug()`（`w` / `devDeg`）；**朝向不要用 `-(shR.x + elR.x)`**（YXZ 下 `shR.x` 不是俯仰，还漏躯干与腕） | [systems/weapon-socket.md](systems/weapon-socket.md)、[journal/2026-11-18-22](journal/2026-11-18-22-weapon-socket.md) | `tests/weapon-socket.test.ts`（纯解算 17 例）、`tests/bow-socket-live.test.ts`（真 rig 8 例）、`__harness.rig.socketDebug()` |
| 剑盾挥剑不舒展 / 扫角只有 130° / 剑扫到身后看不见 | `config.view.animation.swing` 的 `ss.*` 与 `weaponScale` | `armYaw` 换向、`elbow` 行程、`armRPitch`/`elbowR`（盾臂） | [systems/pose-entry.md](systems/pose-entry.md) §三 | `npm run clip:lab:check`、`python3 tools/swing-shot.py` |
| 截图放哪 / 能不能入库 | `shots/`（`.gitignore` 已挡） | — | [assets/conventions.md](assets/conventions.md) | `git status` 里不该出现 png |
| 刀光不出现 | `presentation/three-scene.ts` | `weapon-trail.ts`、`FX_ORDER.trail` | [systems/presentation-fx.md](systems/presentation-fx.md) | `__harness.fxDebug()` |
| 角色造型要加驼背 / 屈膝 / 发型 / 胡子 / 肩甲 | `core/types.ts` → `CharacterStyle`、`presentation/voxel-rig.ts`、`presentation/beard.ts` | `style.hunch`、`kneeSink`、`balding`、`beard`、`spaulder` | [systems/character-style.md](systems/character-style.md) | `tests/v9s52-elder-style.test.ts`、`tests/v9s53-elder-bulk.test.ts`、`python3 tools/elder-shot.py` |
| 胡子看不见了 | `presentation/voxel-rig.ts` 胡子挂点 z | 必须 `max(HS×0.5, 0.135)`（躯干半深 0.14） | 同上 §2 | 截图 `shots/elder/01-front.png` |
| 驼背体型头颈之间有缝 | `voxel-rig.ts` `hunch > 0` 的脖子块 | `headPivot` 下的 `0.46H` 方块 | 同上 §1 | `tests/v9s52-elder-style.test.ts`「盒子增量 10」 |
| 调试面板某项不知道去哪了 | `presentation/debug-panel.ts` | 7 个 `top()` 一级分类 | 本页 §3.4 | 截图 `shots/v9s38/07,08` |
| 攻击卡肉时机 / 卡肉太长 / 砍多个人动作被拉太长 / 派生招与法术卡肉不触发 / 攻击键不知道会出哪招 / 三处门控各说各话 / 两张动作表读法散落 / 按钮段号分母写死 | `core/hits.ts`、`core/combat.ts`、`core/action.ts`、`core/action-registry.ts`、`core/links.ts`、`core/skills/*`、`presentation/action-prompt.ts`、`presentation/button-status.ts` | `hitSweep`、`hitstop` 三段式、`hitstopAttackId`、`hitstopPeak`、`hitstopMax`、`beginAction`、`actionGate`、`deriveActionPrompt`、`#action-prompt`、`buildActionRegistry` / `currentAction` / `comboHurtType`（只读动作注册表 + 命中档位单一真相源，零 golden 漂移） | [systems/animation-notes-3.md](systems/animation-notes-3.md)、[journal/2026-11-13-23](journal/2026-11-13-23-hitstop-swing-gate.md)、[journal/2026-11-14-01](journal/2026-11-14-01-action-unify.md)、[journal/2026-11-14-02](journal/2026-11-14-02-action-registry.md) | `npm run sweep -- --check`、`npm run smoke`、`tests/hitstop-swing-gate.test.ts`、`tests/action-id-unify.test.ts`、`tests/action-gate.test.ts`、`tests/action-prompt.test.ts`、`tests/action-registry.test.ts`、`__harness.actionPrompt()`、`__harness.actionRegistry()` |
| 动作姿势不对 / 换段跳变 | `presentation/swing-pose.ts`、`config.view.animation.swing.clips` | `PoseClip`、`samplePoseClip`、`blendCombatPose` | [systems/animation.md](systems/animation.md) | `npm run clip:lab:check` |
| **九段挥击验收全红 / 只有一段 PASS / 仰角恒 −52°** | `tools/clip-lab/clip_lab.py` 的 `clipLab.preview` 探针、`app-harness.ts` 的 `cb.armed = true`（漏设就读成背上的收鞘盾）、`SEG_RULES` 阈值 | `readout_guard()` 收鞘态哨兵、`clip:lab:selftest` 静态契约、`pitchSpan` 区分横扫 / 竖劈 | [journal/2026-11-13-08](journal/2026-11-13-08-clip-lab-readout.md) | `npm run clip:lab:selftest`（22 例）、`npm run clip:lab:check`（9/9） |
| 走路时脚后跟随相位插进小腿 / 离地一帧跳回 | `presentation/voxel-rig.ts` 的 `2.82 heel-toe`、`gait.ts` 的 `HEEL_TOE` | `footTip` 锚点抬升、`pushPeakU`、`style.foot` | [systems/anim-layers.md](systems/anim-layers.md) §层表、[systems/character-style.md](systems/character-style.md) §4.1 | `?hero=stilt` + `python3 tools/shot.py --hero stilt --anchor node --node ballR` |
| 慢放时一顿一顿 | `presentation/yaw-smooth.ts`、`app-state.ts` 的插值档位 | `state.renderInterp`、`state.interpAlpha` | [systems/animation-notes-2.md](systems/animation-notes-2.md) | `__harness.interpDebug()` |
| 朝向发抖 / 转身反向转圈 | `core/orientation.ts`、`core/turn-in-place.ts` | `wrapAngle`、`turnInPlace` | [systems/movement-facing.md](systems/movement-facing.md) | `__harness.yawDebug()` |
| 手机摇杆方向乱跳 | `src/adapters/input.ts` | `screenX/Y` 坐标源、摇杆平移吸收 | [systems/input-controls.md](systems/input-controls.md) | `__harness.telemetry()` |
| 切走再切回窗口后角色自己走 / 攻击键按了没反应 | `src/adapters/input.ts` 的 `releaseAllInputs` | `keys.clear()`、`onKeyDown` 的 `keys.has(k)` 去重 | [systems/input-controls.md](systems/input-controls.md) §四条规则 | `tests/v9s75-input-blur.test.ts` |
| 某段代码第一眼看过去莫名其妙、像在给别的模块擦屁股 | 先查 [`systems/patch-audit.md`](systems/patch-audit.md) 的台账 | 台账里的行号会漂，用 `grep` 关键字 | [systems/patch-audit.md](systems/patch-audit.md) | — |
| 想加一层动画 / 关掉一层看效果，却要改五处并手抄补偿 | `presentation/anim/layers.ts`、`anim/locomotion.ts`（`locomotion` 族：换向符号 / 原地转身踏步 / 步态驱动装配）、`anim/locomotion-stop.ts`（同族第二片：停步收相 / 移动接管）、`anim/posture.ts`（`posture` 族两片：待机斜跨站姿 / 呼吸）、`anim/combat.ts`（`combat` 族：攻击分层权重 / 战斗姿态淡入淡出 / `writeChannelPose` 引导 / `writeChargePose` 弓蓄力 —— 第一个同时写姿态与道具的族函数）、`anim/pose-blender.ts`（**层权重混合**：在 `framePose` 上 slerp / lerp，骨骼快照那套会被 `applyPose` 的覆盖写冲掉 —— 权重会静默变二值）、`anim/swing-state.ts`（挥击跨帧状态：初始化与收招复位共用 `SWING_RESET`）、`rig/weapon-props.ts`（**动画层碰武器模型的唯一出口**：弓弦 / 箭 / 法球 / 副手内收四个语义写入器）、`pose-buffer.ts`、`voxel-rig.ts` 的 `[8.5/9]` 段 | `createLayerStack`、`setLayerWeight`、`blendFromSnapshot`、`composeLayer` | [decisions/ADR-013](decisions/ADR-013-anim-pose-and-layers.md) §4、[systems/anim-v2-migration.md](systems/anim-v2-migration.md)（分层与路线）、[systems/anim-v2-migration-steps.md](systems/anim-v2-migration-steps.md)（v0.9.323 起逐刀记录：切层 / 武器数据 / 道具句柄）、[systems/anim-layer-inventory.md](systems/anim-layer-inventory.md)（**15 层各自多重**：`npm run anim:audit` 生成；哪些该重搭、哪些别碰）、[systems/leg-reach-budget.md](systems/leg-reach-budget.md) | `tests/anim-layers.test.ts`、`tests/anim-layer-weight.test.ts`（声明表与执行顺序）、`tests/anim-pose-blender.test.ts`（权重端点 / 半额 / 位移与整圈角）、`tests/anim-layer-weight-live.test.ts`（**运行时**：0.5 与 1.0 的骨架必须不同）、`tests/anim-pose.test.ts`、`tests/anim-locomotion.test.ts`（换向符号去抖 / 平滑、原地踏步两端包络归零、驱动投影与攻击段装配）、`tests/anim-locomotion-stop.test.ts`（低速巡航不收相 / 重新加速交还 / 前脚锁定 / 接管权重按阶段封顶）、`tests/anim-posture.test.ts`（站姿权重按速度 / allowed 四条件 / 关层等价 / 呼吸幅度与相位）、`tests/anim-combat.test.ts`（权重端点精确归零 / 派生权重按定义 / 淡入时长跟 windup 走 / recovery 即开始淡出 / 关过渡当帧到位） |
| 线上页面周期性自动刷新 | 发布目录（`dist/`） | — | [systems/overview.md](systems/overview.md) | 发布后看 HTML 有无 `@vite/client` |
| 草压不开 / 刀割不到草 / 草挡住角色 | `core/grass.ts`、`presentation/grass-layer.ts` | `grassUpdate`、`grassCut`、`currentMeleeShape` | [systems/grass.md](systems/grass.md) | `tests/grass.test.ts`、`__harness.grassDebug()` |
| 草不随风摆 / 浪带不明显 / 摆得太乱 | `core.grass.wind`、`presentation/grass-layer.ts` | `windPhase`、`windSample`、`windAdvance`、`installGrassWind` | [systems/grass.md](systems/grass.md) §12 | 主场景「风：开」/ `G` 键 A/B、`__harness.windDebug()` |
| 草割断后「长回来」太突然 / 想缓慢长高 | `core/grass.ts`、`presentation/grass-layer.ts` | `grassGrowth`、`GRASS_GROWTH_STAGGER`、`sampleHeight` | [systems/grass-growth-pivot.md](systems/grass-growth-pivot.md) §1 | `tests/grass-growth-pivot.test.ts`、`__harness.grassDebug().sampleHeight` |
| 风把草每节 box 拉歪 / 想要一节一节弯且保持方块 | 同上 | `windPivotAngles`、`windPivotEffLength`、`windPivotRotate`、`<project_vertex>` | 同上 §2 | `tests/grass-growth-pivot.test.ts`、`__harness.grassDebug().wind.mode` |
| 多个 agent 同时开发 / 怎么合并提交 | `tools/gh-commit.mjs`、冲突分类 | `--apply`、ref SHA 乐观锁 | [systems/multi-agent-workflow.md](systems/multi-agent-workflow.md) | `node tools/gh-commit.mjs`（dry-run） |
| **发布 / 推送链路**：任务完成后怎么更新线上、贴链接、Pages 打不开；`git push` 无凭证怎么推功能分支 | `tools/ship.sh`、`tools/publish-preview.mjs`、`tools/push-branch.py`、GitHub MCP 网关 | `publish:preview`、`ship --pages`、`push_files` / `delete_file` + tree 一致校验 | [journal/2026-11-12-15](journal/2026-11-12-15-sandbox-publish.md) §1 | `npm run ship` 打印唯一外链（Pages 已搁置）；`tools/push-branch.py --dry` 看计划 |
| 想给主角换一副骨架 / 加多足角色 / 蜘蛛腿够不到 | `presentation/spider-rig.ts`、`view.bodyTypes[*].rig` | `createSpiderRig`、`solveLeg`、`CAP_HZ`、`strideUsed` | [systems/spider-locomotion.md](systems/spider-locomotion.md) §4 | `tests/v9s50-spider-rig.test.ts`、`__harness.spiderDebug()` |
| 蜘蛛走起来没重量感 / 身体太「飘」 | `presentation/spider-rig.ts` | `stepSpring`、`springs`、`inertia` | [systems/spider-locomotion.md](systems/spider-locomotion.md) §4.4 | `tests/v9s50-spider-rig.test.ts`「惯性」例 |
| 想快速试方盒子角色的造型 / 改一个盒子要 40 秒 | `tools/voxel-forge/` | `forge.html`、`shot.py`、`specs/*.json` | [systems/voxel-forge.md](systems/voxel-forge.md) §2 | `shot.py` 打印的 mesh / tris / size |
| 角色零件太多、draw call 偏高 | `presentation/spider-rig.ts` | `partMesh`、`mergeParts`、`BoxGeometry` 合并 | [systems/voxel-forge.md](systems/voxel-forge.md) §5 | `__harness.spiderDebug().meshes` |
| 蜘蛛走起来抽腿 / 冲刺时腿被拉直 / 原地转身腿拧成麻花 | `presentation/spider-rig.ts` | 步频封顶 + `slideStep`、`spinSpeed`、前伸量 `stride × duty` | 同上 §4.1~§4.3 | `__harness.spiderDebug().maxReach / clamped` |
| 想加装备 / 外观试衣间 / 角色动态站立 + 看向鼠标 + 拖动旋转 / 后续扩背包 | `presentation/wardrobe.ts`、`presentation/wardrobe-model.ts` | `resolveLook`、`dragYaw`、`idleSway`、`mergePalette`、`WARDROBE_SECTIONS` | [systems/wardrobe.md](systems/wardrobe.md) | `tests/wardrobe-model.test.ts`、`__harness.wardrobe() / wardrobeCtl`、`npm run smoke`「装备界面」7 项 |
| **加一个技能要改 TS / 技能指示器不出来 / 配了字段却完全没效果** | `core/skills/*`、`presentation/skill-indicator.ts`、`core/links.ts`、`core/action.ts` | `SkillConfig.indicator`（形状 / rangeKeys / active / intensity / color）、`move.startEvent`、`cfg.windows[source]`、`resolveWindowMoveKey`、`actionGate().owner` | [systems/hardcoded-weapon-logic.md](systems/hardcoded-weapon-logic.md) §A/§E、[systems/action-channels.md](systems/action-channels.md)、[journal/2026-11-15-05](journal/2026-11-15-05-skill-structure-cleanup.md) | `tests/v9s229-structure-cleanup.test.ts`（20 例，含 600 步等价性硬证明） |
| **冲刺 / 翻滚 / 击退能穿墙 / 高速位移穿薄墙 / 撞墙后速度暴涨** | `core/movement.ts` 的水平积分与子步、`core/dash.ts` 的冲量限幅、`core/collision.ts` 的 `resolveHorizontal` | `MAX_SUBSTEP`（0.2m，必须 < 最薄墙厚）、冲量上限 = `rollDistance / rollDuration`、「剩余距离 ÷ 剩余时间」在撞墙时的正反馈、终点推出 vs 扫掠 | [journal/2026-11-15-07](journal/2026-11-15-07-dash-wall-tunneling.md) | `tests/v9s230-dash-wall-collision.test.ts`（7 例，含场景最薄墙守卫） |
| **上台阶 / 走楼梯「角色陡然升高」/ 跳一格** | `core/movement.ts` 第 7 步自动爬台阶、`presentation/step-smooth.ts`、`presentation/three-scene.ts` 的渲染根节点 | `stepSmoothMs`（55ms）、`snapDist = stepHeight × 1.5`、`grounded` 才平滑、Core 位置权威 vs 渲染高度低通 | [systems/movement-facing.md](systems/movement-facing.md) §自动爬台阶、[journal/2026-11-15-09](journal/2026-11-15-09-step-smooth.md) | `tests/v9s233-step-smooth.test.ts`（15 例）；`tools/step-smooth-shot.py` 逐帧读数 |
| **画面发平 / 物体不贴地 / 想加实时 AO 或后处理 / AO 开了看不出效果 / AO 又黑又脏 / AO 开了掉帧 / 关 AO 要逐字节回到原画面** | `presentation/render-pipeline.ts`（GL 管线）、`presentation/ao-config.ts`（决策层）、`three-scene.ts` 主循环、`config/view/misc.json` → `view.render.ao` / `plotPalettes`、`config/plots-lab/zz-ao-lab.json`（白盒试验场） | `createAoPipeline`、`decideAo`、`normalizeAo`、`AO_FRAG` / `BLUR_FRAG` / `FINAL_FRAG`、`AO_TIERS` 自适应档位、`?aoView=diffuse` 同管线对照帧、`?aoLab=1` | [systems/render-pipeline.md](systems/render-pipeline.md)、[journal/2026-11-15-23](journal/2026-11-15-23-realtime-ao-pipeline.md)、[journal/2026-11-16-01](journal/2026-11-16-01-ao-whitebox-lab.md)、[journal/2026-11-16-02](journal/2026-11-16-02-ao-perf-budget.md) | `tests/v9s266-ao-decision.test.ts`（22 例）、`__harness.aoDebug()` / `setAo()` / `setAoParams()`、`?ao=0` 零差异路径 |
| **动作到点想触发音效 / 技能事件，又不想让动画认识逻辑**（剪辑里塞回调就耦合了） | `core/clip-marks.ts`（词汇表 / 摊平 / 扫掠门）、`voxel-rig.ts` 的 `solveSwingFor`（`combat` 轨迹）与 `applyLinkPose`（`link` 轨迹） | `PoseKey.marks`、`createMarkSweep`、`sweepMarks`、`validateClipMarks`、`MARK_NAME_RE`、`takeClipMarks()`、`clipMarkDebug()`；**投递进度必须与采姿态同一个 `u`**（`posePhaseU` ≠ `swingCurve`） | [systems/clip-marks.md](systems/clip-marks.md)（为什么不是回调 / 左开右闭 / 与 Core `notifies` 的分工） | `tests/clip-marks.test.ts`（20 例：词汇表 / 扫掠边界 / 订阅闸门）、`tests/clip-mark-live.test.ts`（真连击按时投递） |

## 3. 按模块查

### 3.1 Core（`src/core/`）

| 文件 | 职责 | 关键符号 |
|---|---|---|
| `world.ts` / `step.ts` | 组装 World、定步长驱动各模块、事件队列 | `createWorld`、`step`、`World.events` |
| `types.ts` | **所有类型与配置形状的唯一来源** | `DummyState`、`DummyMode`、`DummyFighterConfig`、`CombatState`、`FIGHTER_MODES` |
| `collision.ts` | 白盒碰撞、台阶、地形高度查询 | `resolveHorizontal`、`groundHeightAt` |
| `combat.ts` | 攻击状态机（windup/active/recovery）、连击、武器切换 | `combatUpdate`、`hitstop` |
| `hits.ts` | 命中结算总出口、击地、派生招扫掠、假人反打 | `applyHit`、`playerHits`、`playerGroundSlam`、`dummyHits` |
| `links.ts` | 派生招状态机、窗口 / 索敌 / 位移收敛、**按情景来源分派招式** | `linksUpdate`、`openLinkWindow`、`advanceLink`、`movesBySource` |
| `dummies.ts` | 假人 AI（含持械陪练）、挥砍三阶段 + 一轮连击、牵引 | `createDummies`、`desiredDirection`、`syncFighterCombat`、`comboTotalFor` |
| `separation.ts` | 角色间分离、挤人阻力 | `separationUpdate`、`crowdResistance` |
| `orientation.ts` / `gaze.ts` / `turn-in-place.ts` | 面朝向 / 两级注视 / 原地转身 | `orientationUpdate`、`gazeUpdate` |
| `abilities.ts` / `skills/*` / `arrows.ts` | 技能、投射物 | `abilitiesUpdate`、`channelVolley` |
| `notify.ts` / `pose-clip.ts` / `clip-marks.ts` | 关键帧事件扫描 / 语义关键帧采样 / **剪辑标记摊平与扫掠** | `notifyUpdate`、`samplePoseClip`、`collectMarks`、`createMarkSweep` |
| `grass.ts` | 体素草块：生成 / 压弯 / 恢复 / 割断 / **缓慢生长 / 枢轴风公式**（确定性、网格桶） | `createGrassState`、`grassUpdate`、`grassCut`、`grassReset`、`grassGrowth`、`windPivotAngles`、`windPivotEffLength`、`windPivotRotate` |
| `plot-assembly.ts` | **确定性地块拼合**：按 id 排序、整数格 first-fit、解算地板 / 工位 / 自带物件 | `assemblePlots`、`applyPlotAssembly`、`DEFAULT_PLOT_LAYOUT` |
| `plot-spawn.ts` | 地块测试按钮就地生成 / 清除假人陪练（运行时调试，不进 `step`） | `spawnPlotTestUnits`、`clearPlotTestUnits`、`plotTestUnitCount` |
| `hits.ts` 的刀风导出 | 本帧命中形状（草块等周边系统复用，不改 `playerHits`） | `currentMeleeShape`、`inMeleeShape`、`inSlamShape` |

### 3.2 表现层（`src/presentation/`）

| 文件 | 职责 | 关键符号 |
|---|---|---|
| `three-scene.ts` | **唯一场景组装点**：装配 + 每帧渲染（白盒 / 角色 / 环 / 刀光 / 箭）；假人生命周期 / 视觉工厂已抽 `dummy-rig-lifecycle.ts` / `dummy-slot-factory.ts` | `createSceneView`、`groundFxY`、`fxDebug` |
| `dummy-slot-factory.ts` | 假人槽视觉工厂（骨架 + 环 + 光晕 + 预警弧），三个 `makeDummy*` 逐字搬出 | `createDummySlot` |
| `scene-burst-fx.ts` | 一次性贴地光环：冲刺尘环 / 派生招 / 击地冲击的池化与触发 | `createBurstFx`、`slamDebug` |
| `fx-layer.ts` | **特效层级唯一来源** | `FX_ORDER`、`setFxOrder` |
| `voxel-rig.ts` | 人形主角骨架装配 + 逐帧姿态解算（含**姿态进出场**：`posePhaseU` 定采样点、`combatPoseW` 定交叉淡出） | `createVoxelRig`、`rig.update`、`posePhaseU`、`combatPoseW`、`bladeWorld` |
| `pose-buffer.ts` | **姿态缓冲**：五个核心节点包成 Proxy，层写 buffer、帧内一次 `commit()`；旋转内部存四元数、`rotation` 是兼容视图（带欧拉缓存） | `createPoseBuffer`、`pose.wrap / commit / syncFromReal`、`poseOf` |
| `health.ts` | **生命值 / 死亡 / 重生**（Core）：扣血、判死、复活保护、命中记录环形 | `damageDummy`、`killDummy`、`reviveDummy`、`updateHealth`、`pushHitMark` |
| `blood-fx.ts` | 命中飙血三层：血珠（InstancedMesh）/ 血雾 / 地面血迹 | `createBloodFx`、`spawnBurst`、`spawnStain`、`BodySample` |
| `healthbar-layer.ts` | 陪练头顶血条（DOM 覆盖层，只画有血量的单位） | `createHealthBarLayer`、`healthBarDebug` |
| `gait.ts` | **程序化步态解算（纯函数）**：相位推进 / 反向前后融合 / 停步惯性 / 转身闸门 / **待机斜跨站姿** | `solveGait`、`slewDirSign`、`solveStopInertia`、`solveIdleStance`、`leadFootIsLeft` |
| `spider-rig.ts` | **8 腿主角骨架**：两节身体 + 三角步态 + 每腿两骨闭式解（按 `bodyTypes.rig` 切换） | `createSpiderRig`、`solveLeg`、`debug()`、`legs()` |
| `beard.ts` / `voxel-rig.ts` 的 `style` 段 | **造型特征**：驼背 / 屈膝 / 地中海（一盒穿三面）/ 长白胡子（三节 × 前后左右两通道）/ 肩甲 / 呼吸 | `CharacterStyle`、`solveBeard`、`beardAvoidAt`、`createBeardState` |
| `rig-parts.ts` | 体素零件几何（剑 / 大剑 / 盾 / 杖 / 弓 / 箭），无状态 | `makeSword`、`makeBow`、`makeArrow` |
| `fighter-rig.ts` / `dummy-rig.ts` | 陪练适配（复用 `voxel-rig`）/ 普通假人轻量骨架 | `createFighterRig`、`createDummyRig` |
| `debug-panel.ts` | lil-gui 调试面板（7 个一级分类） | `createDebugPanel`、`DebugActions` |
| `weapon-trail.ts` / `ground-ring.ts` | 刀光 ribbon / 脚下环与进度弧 | `pulse()`、`groundRingRadius` |
| `lab-scene.ts` / `lab-stations.ts` / `lab-panel.ts` | 测试工位（来自拼合结果）+ 地块测试按钮 / 清除测试单位 | `stationAt`、`warpTo`、`spawnAt`、`clearSpawned` |
| `yaw-smooth.ts` / `swing-pose.ts` | 渲染根节点 yaw 低通 / 挥击姿态数据 | `smoothYaw`、`solveSwingPose`、`segmentClip`（段 → 剪辑的唯一定位） |
| `grass-layer.ts` | 草块 InstancedMesh + 脏标记局部上传 + 碎片对象池 + **缓慢生长连续插值** + **枢轴顶点风场**（替换 `<project_vertex>`） | `createGrassLayer`、`installGrassWind`、`grassDebug` |
| `balloon-physics.ts` / `balloon-layer.ts` | 氢气球：浮力 + 线性阻力 + 不可伸长绳约束的质点 / 风场耦合 / 弹簧-阻尼姿态 / **方盒子河豚 + 方盒绳 + 落地状态机** | `stepBalloon`、`balloonWindVelocity`、`balloonStringPoints`、`balloonTiltTarget`、`balloonDebug` |

### 3.3 其余

| 路径 | 说明 |
|---|---|
| `config/game.json` | **生成物**：由 `npm run config:build` 从分片重建，手改会被 `config:check` 拦下。真源是 `config/core/*.json` · `config/view/*.json` · `config/scene.json`（一武器 / 一剪辑一片，加条目 = 新建文件） |
| `config/plots/*.json` | 一地块一文件（不写世界坐标；`span` 声明占几格，自带地形 / 摆设 / 假人 / 草块） |
| `src/app.ts` | 装配顺序：建世界 → 建视图 → 建面板 → 起循环；表现层状态收 `app-state.ts`（`AppViewState`），验收探针在 `app-harness.ts`、面板 / 工位在 `app-panels.ts`（后三者都是「加 X 改 X」，不碰本文件） |
| `src/app-harness.ts` | `window.__harness`：所有 `*Debug()` 验收接口 + 调试开关（新增探针只改这里） |
| `src/app-panels.ts` | `createPanels(deps)`：调试面板 / 测试工位 / 情景工位操作条的构造与 providers（新增面板 / 工位只改这里） |
| `tests/` | vitest；`tests/helpers.ts` 的 `FIXTURE_CORE_PATCH` 是**冻结夹具**，另用同一套拼合器注入线上配置 |
| `tools/smoke.py` | 线上自检（项数见 [FACTS](state/FACTS.md)）；`tools/death-pose-shot.py` 死亡姿态 8 张 + 10 人外观清单；`tools/stand-shot.py` 站立与重生；`tools/clip-lab/` 动作验证台；`tools/sweep_sample.py` 扫掠采样；`tools/sever-shot.py` 断肢 / 倒地验收截图（7 张，走 `__harness.hitTest`）；`tools/limp-shot.py` 倒地松垮 A/B；`tools/sever-kick-shot.py` 抛起 / 踢开读数 |
| `tools/publish-preview.mjs` | **每次任务完成的发布闸门**：build → 发布 `dist/` → 校验资源 → 打印公网链接 |

### 3.4 调试面板分组

一级 7 类，找控件先按「你要调的是什么」定位：

| 一级 | 子分组 |
|---|---|
| 模拟 / 显示 | 模块开关 |
| 移动 / 输入 | 基础移动参数、摇杆 / 输入、冲刺 / 闪避、角色间分离 / 挤压阻力 |
| 动作 / 步态 | 程序化步态、停步 / 收相 / 惯性、足部 IK、惯性倾斜 / 盆骨、朝向 / 接敌注视 / 原地转身 |
| 战斗 / 命中 | 连击 / 武器时序、卡肉节奏、命中 / 受击 / 击退、受击分层、派生招、目标辅助 |
| 表现 / 特效 | 挥击幅度 / 刀光、夸张化 / 四肢伸缩、武器握持 / 腕部 |
| 假人 / 混战 | 普通假人 AI、**持械陪练（剑盾 / 双刀 / 大剑）+ 一轮连击** |
| 相机 | 基础、智能构图、缩放 |

## 4. 命令地图

| 命令 | 干什么 | 什么时候跑 |
|---|---|---|
| `npm run build` | `tsc --noEmit` + vite 打包到 `dist/` | 每次改完 |
| `npm test` | vitest 全量（规模见 [FACTS](state/FACTS.md)） | 提交前 |
| `npm run test:affected` | 只跑 import 闭包受影响的用例 | 改单个模块时 |
| `python3 tools/shot.py ...` | 测试截图机位（跟随角色 / 骨骼 / 世界点，任意角度 + fov） | 要拍验收图、写文档配图、确认几何关系时 |
| `npm run verify:portable` | Core 可移植性（不许 import three / DOM） | 动 `src/core/` 后 |
| `npm run smoke` | 起 `dist/`，跑画面层 + 契约自检（项数见 [FACTS](state/FACTS.md)） | 发布前 |
| `npm run verify` | build → test → portable → docs → smoke 全链 | **发布前必跑** |
| `npm run publish:preview` | 发沙箱外链（**对外唯一通道**）+ 校验 + **打印链接** | **每次任务完成必跑**，把链接贴进回复 |
| `npm run ship --pages` / `python3 tools/check-online.py --wait 180` | 托管 Pages 发布 / 核验线上产物就是本地 `dist/`（JS 名 / 大小 / 徽标版本） | Pages 已搁置；默认发布由发布器自校验 |
| `npm run docs:check` | README 行数 / INDEX 链接 / 单文件 300 行（state 与 journal 除外） | 改文档后 |
| `npm run config:build` / `config:check` | 分片 → `config/game.json`；校验生成物与分片一致（`check` 已挂进 `verify` 与 CI） | 改完 `config/**` 后 |
| `node tools/gh-commit.mjs`（`--list` 只列不联网） | REST 提交网关（**默认 dry-run**，`--apply` 才写远端，需自备 token） | 网络受限兜底 / 用户批准后 |
| `python3.11 tools/push-branch.py` | **协同推送**：走 GitHub MCP 网关推同名功能分支、不动 main（`--dry` 看计划） | **用户通知 push 后**；推完 fetch + diff + reset 对齐 |
| `npm run clip:lab:selftest` / `clip:lab:check` | 纯逻辑自检（哨兵 / 门禁 / 持械契约，`check` 的前置）/ 九段挥击剪辑真机回归 | 改 `clip_lab.py` 或动画数据后 |
| `?plots=full` 打开预览页 | 装配归档地块、还原 13 块完整场景（功能回归 / smoke 用此模式） | 验陪练 / 鱼人 / 破坏物时 |
| `npm run sweep -- --check` | 扫掠角曲线与真实 `bladeWorld()` 的偏差 | 动挥击数据 / 卡肉后 |

`__harness` 上的验收接口：

```
fxDebug()     特效层级读数（boxOpaque / boxCount / orders）
slamDebug()   击地尘环（spawns / live[].opacity / scale）
swingDebug()  挥击姿态（段号 / 方向 / 躯干三轴）
gaitDebug()   步态（speed / chestYaw / stopStep / stopDip）
interpDebug() 渲染插值（alpha / applied）
yawDebug()    朝向平滑（target / shown）
telemetry()   最近 20 秒输入 / 位移 / 事件诊断
grassDebug()  草块渲染读数（instances / draw calls / dirty / bent / cut / debris / growing / avgGrowth / sampleHeight / wind.mode=pivot）
plotDebug()   动态地块拼合（地块数 / placement / slot / 拼合中心 / 落点 / diagnostics /
              dummies / rendered / testUnits）；rendered 应 == world.dummies.length
spawnAt(id)   在指定地块就地生成测试单位（先传送到拼合落点），返回数量
clearSpawned() 清除全部测试单位，返回数量
```

## 5. 检索技巧

1. **先 grep 配置名 / 类型名，不要 grep 中文**。`config/game.json` 的键名与代码字段一一对应（`groundSlam` / `hitSweep`）；想知道状态有哪些字段，搜 `export type DummyState` 比读实现快十倍。
3. **看不见的东西先查 `renderOrder` 与 `transparent`**，再查坐标 / 尺寸 ——「没画出来」和「画在别的东西底下」在屏幕上是一回事；贴地特效用 `groundFxY()`，别写死 `y = 0.03`。**改 Core 默认值一定打破旧用例**（冻结夹具是故意的）：真要改契约，在用例内显式写回旧值 + 注释「本用例守的是旧契约」。**发布只看 `dist/`** —— build 后 `dist/index.html` 里不该出现 `@vite/client`。

## 6. 文档清单

| 路径 | 一句话 |
|---|---|
| [`systems/overview.md`](systems/overview.md) | 分层、目录职责、`step()` 顺序 |
| [`systems/core-contract.md`](systems/core-contract.md) | 跨语言重写的逐项对照表 |
| [`systems/combat.md`](systems/combat.md) | 武器、连击、命中、受击、击退 |
| [`systems/action-channels.md`](systems/action-channels.md) | 攻击三通道：为什么普通攻击 / 情景技能 / 法术是三条并行状态机，代价与判定标准 |
| [`systems/animation.md`](systems/animation.md) / [`clip-marks.md`](systems/clip-marks.md) | 连击骨架锚点 / 平衡 / 节奏 / 加动作清单（规范）；**动作到点触发音效或事件**：标记词汇表 / 扫掠门 |
| [`systems/anim-layers.md`](systems/anim-layers.md) | 动画层注册表：谁允许写哪根骨头、越权 / 双覆盖怎么查 |
| [`systems/idle-stance.md`](systems/idle-stance.md) | 待机斜跨站姿：前脚锁定、三条「不写」、参数与门控 |
| [`systems/gait-viz.md`](systems/gait-viz.md) | 步态可视化：逻辑朝向 / hip 补偿 / 步态轮（纯滚不滑的半径怎么来） |
| [`systems/pose-entry.md`](systems/pose-entry.md) | 动作进出场：起手接待机、收招交还待机、剑身通道也要淡 |
| [`systems/damage-death.md`](systems/damage-death.md) | 伤害 / 血量 / 死亡 / 重生：三个旋钮、七处跳过、倒→沉→升、**断肢规则表 / 倒杆物理** |
| [`systems/sever-ragdoll.md`](systems/sever-ragdoll.md) | 断肢画法：按段隐藏蒙皮 / 按姿态烘几何 / 两粒子 ragdoll / 抛起与踢开 / 开销 |
| [`systems/blood.md`](systems/blood.md) | 命中飙血：三层、为什么不用事件队列、调参经验 |
| [`systems/animation-notes-1/2/3/4.md`](systems/animation-notes-1.md) | 按版本追加的动画落地细节（补充，非规范） |
| [`systems/movement-facing.md`](systems/movement-facing.md) | 移动 / 朝向四角 / 分离 / 边界 |
| [`systems/camera-targeting.md`](systems/camera-targeting.md) | 智能相机、软锁定、两级注视 |
| [`systems/presentation-fx.md`](systems/presentation-fx.md) | 特效层级与贴地高度 |
| [`systems/dummies-fighters.md`](systems/dummies-fighters.md) | 9 个假人 / 持械陪练机制 |
| [`systems/beetle-swarm.md`](systems/beetle-swarm.md) | 虫群：群聚 / 追人 / 贴脸围咬 / 一刀砍死的数量与性能取舍 |
| [`systems/input-controls.md`](systems/input-controls.md) | 摇杆、按钮、手势、按键表 |
| [`systems/verification.md`](systems/verification.md) | 自动 / 量化 / 移植验收 |
| [`systems/known-limits.md`](systems/known-limits.md) | 已知限制（现状，不是待办） |
| [`systems/grass.md`](systems/grass.md) / [`grass-growth-pivot`](systems/grass-growth-pivot.md) | 体素草块：压开 / 割断 / 实例化渲染 / 风吹麦浪 / 性能；生长与枢轴顶点动画（实现正本） |
| [`systems/destructibles.md`](systems/destructibles.md) | 可破坏物件：按命中位置斜切、切口朝攻击方向、上半截刚体翻倒、**仙人掌分段 / 碰撞盒 / 多判定轴 / 侧臂几何单一真源（实现正本）** |
| [`systems/posture.md`](systems/posture.md) | 基础体态层：插入点、九个旋钮、三条硬边界（抬胯 / 屈膝 / 前倾预算）、补偿的坐标系 |
| [`systems/pose-layers.md`](systems/pose-layers.md) | 姿态分层：骨架里胸/腰/胯是谁、偏航沿链单调、段数与锥形分配、楔形缺口与补块、局部 vs 模型空间、脚锁、additive 目标形态（含行业出处）；**总角从骨骼里拿出来之后**见 [`systems/torso-channel.md`](systems/torso-channel.md)（`TorsoPose` 容器 + `solveTorso`、攻击层三端混合为何绕不过交叉淡出、意图 vs 落地对账、`torso` 为什么是探针里的伪节点、账本 `Σtrace==intent`） |
| [`systems/sentinel.md`](systems/sentinel.md) | 哨兵机：大块抓型 + 小块点缀、单眼为什么是一条灯带、两处弯路 |
| [`systems/webview-perf.md`](systems/webview-perf.md) | 移动端「隔一段时间卡几秒」：桌面排除法、上下文丢失、质量档与自动降档、`?diag=1` 读数 |
| [`systems/render-perf.md`](systems/render-perf.md) | **帧预算账本**：怎么量（CDP 指标 / 为什么单次 A/B 不可信）、阴影三件套（PCF / 1024 / 隔帧）、水面静态表 + 解析导数 + 钳制早退、甲虫临存复用、`gpuDebug().shadowUpdates/frames` 读数、没做的项与理由 |
| [`systems/test-scene-policy.md`](systems/test-scene-policy.md) | 单一主测试场景 + 三条规则（规则正本） |
| [`systems/plot-assembly.md`](systems/plot-assembly.md) | 地块拼合：整数格底板 / 自带物件 / 工位传送 / 测试按钮（实现正本）；**地块自己声明地面与洞**见 [`systems/plot-ground.md`](systems/plot-ground.md)；水坑工位（局部坐标 Group + 同色池体 + **12×12 块错落体素砖 + 缝底暗板 + 贴砖格线** + 按水深浓淡（alpha 0.16→0.94）+ **真挖 0.42 m 的洞 + 水位沉到地面下 + 压顶条石/岸线泡沫 + 踩水涟漪 + 96 段独立环带**）见 [`systems/water.md`](systems/water.md) |
| [`systems/plot-ground.md`](systems/plot-ground.md) | **工位自有地面**：`PlotDef.ground.holes` 声明 → `subtractRects` 按 z 切带拆成 4 块 → `buildBoxes` 出地面 + 洞底；坑壁加厚 / **洞深必须 < stepHeight** / 地面网格按洞裁剪；`ground.test.ts` + `plot-ground.test.ts` |
| [`systems/water-ripple.md`](systems/water-ripple.md) | 踩水涟漪：波前高斯包络 × 余弦、按走过距离落源、`cap·tanh` 软上限；**环带层为什么必须独立于水面网格**（采样定理 + 加密代价基准表）、96 段环带、断续 / 逐点采水面高度 / 最小半径、参数表 |
| [`systems/volumetric-fog.md`](systems/volumetric-fog.md) | 体积浓雾：box raymarch + 低分辨率深度 + scissor、角色空腔与身后尾迹、跟草地风漂（25×25 m，默认关） |；**[雪地](systems/snow.md)**（`snow-field.ts` / `snow-layer.ts` / `snow-fall.ts` / `snow-caps.ts`）：可写高度场 + 基准厚度场（踩坑 / 前向雪垄 / 空地斑块[真透无遮挡] / 风积雪[含障碍脚下可踩雪坡环] / 持续积雪 / 世界空间飘雪与共用风场 / 顶面雪帽[第五轮并入同一张场、能踩真脚印]），R8×2 限流上传（默认关，`?snow=1`） |
| [`systems/voxel-forge.md`](systems/voxel-forge.md) | 造型工坊：JSON spec → 3D 预览 → 导出 TS 片段（只在本地用，不进 dist） |
| [`systems/multi-agent-workflow.md`](systems/multi-agent-workflow.md) | 多 agent 分支、版本号分配、契约先行、冲突分类、合并闸门、**无人值守执行层 §11 / 防卡死红线** |
| [`systems/command-guardrails.md`](systems/command-guardrails.md) | 命令防卡死红线（正本）：六条红线、`safe-run.sh` / `poll-run.sh`、STUCK 兜底（agent 执行层强制） |
| [`systems/gitee-migration.md`](systems/gitee-migration.md) | 迁 Gitee：远端 / MR / Pages 三处切换、一次性前置、令牌、旧 GitHub 通道退役 |
| [`checklists/manual-acceptance.md`](checklists/manual-acceptance.md) | 108 步手动验收 |
| [`state/CURRENT.md`](state/CURRENT.md)（生成物）/ [`NEXT.md`](state/NEXT.md) / [`ARCHIVE.md`](state/ARCHIVE.md) | 最近几刀（`state:gen` 从 journal 重建，勿手改）；「下一步 / 结论」手写在 NEXT 并嵌入；ARCHIVE 是迁移前手写堆积的冻结档案 |
| [`state/FACTS.md`](state/FACTS.md) | **事实真值唯一来源**（用例数 / smoke 项 / 文档份数 / Core 文件数，脚本生成，勿手改） |
| [`state/TASK-TRACKER.md`](state/TASK-TRACKER.md) | 本地任务拆解 / 进度 / 中断位置与原因 / 断点续跑 SOP（本地台账，与远端发布解耦） |
| [`state/GITEE-SETUP.md`](state/GITEE-SETUP.md) | Gitee 版上手说明：拿令牌 → 拉仓库 → 开工 / 收尾 / 发布 → 排错 |
| [`state/MERGE_QUEUE.md`](state/MERGE_QUEUE.md) / [`state/MERGE-HOTSPOTS.md`](state/MERGE-HOTSPOTS.md) | 合并闸门失败队列（agent-sync 自动维护，空表即无待办） / 历史合并撞车热点与优化优先级（数据驱动，含复现命令） |
| [`risk-review.md`](risk-review.md) | **当前**活跃风险 + 处置优先级 |
| [`risk-history.md`](risk-history.md) | 已关闭风险的归档（按版本） |
| [`assets/conventions.md`](assets/conventions.md) | 路径与命名规范 |
| [`decisions/ADR-001`](decisions/ADR-001-docs-layout.md) | 文档分层：README 只当地图 |
| [`decisions/ADR-002`](decisions/ADR-002-core-boundary.md) | Core 与表现层单向依赖 |
| [`decisions/ADR-003`](decisions/ADR-003-fx-order.md) | 特效层级用单调编号，不关深度测试 |
| [`decisions/ADR-004`](decisions/ADR-004-sparring-dummies.md) | 陪练 = 带武器的假人 |
| [`decisions/ADR-005`](decisions/ADR-005-ground-height.md) | 贴地高度查询放 Core |
| [`decisions/ADR-006`](decisions/ADR-006-fixed-step-events.md) | 固定步长 + 显式事件队列 |
| [`decisions/ADR-007`](decisions/ADR-007-knockback-default.md) | 默认配置反映真实手感 |
| [`decisions/ADR-008`](decisions/ADR-008-grass.md) | 草块状态在 Core、几何在表现层、判定复用 hits |
| [`decisions/ADR-009`](decisions/ADR-009-plot-slabs.md) | 测试场地块化：模数 5m + 整数跨格拼底板（已实现，v9s.49） |
| [`decisions/ADR-010`](decisions/ADR-010-spider-locomotion.md) | 蜘蛛：复用的是解算器不是动画，不引入 FullBodyIK（已实施，v9s.51 造型/步幅/惯性定型） |
| [`decisions/ADR-011`](decisions/ADR-011-volumetric-fog.md) | 局部体积浓雾：box raymarch 为主方案，froxel 留 WebGPU（已实施：**多雾体**三团 + 尾迹 + 局地风 + 步数预算 + 视野收束 + 超椭圆轮廓 + 半分辨率合成 + **高斯尾边缘**） |

| [`decisions/ADR-012`](decisions/ADR-012-anim-layer-split.md) | **角色逻辑 / 动画逻辑 / 骨架驱动 三层分离**：层间只传抽象姿态（头胸肩肘手胯膝脚挂点），动画层不碰骨骼、驱动层不懂状态、IK 合成一个求解器（**阶段 0 已实施**：`AnimGlobals` + `layers` 声明表 + `driver` 唯一出口；阶段 1–4 待做） |
| [`decisions/ADR-013`](decisions/ADR-013-anim-pose-and-layers.md) | **姿态表示与层执行模型 v2**：语义姿态（17 关节 · 四元数）+ 统一混合公式（`t` 在 blend / additive 之间连续）+ 层权重（关闭 = 降到 0，不需要补偿）+ 次级动画归驱动层；`PoseClip` 是参数层、`AnimPose` 是姿态层。落地见 [`systems/anim-v2-migration.md`](systems/anim-v2-migration.md) |
| [`decisions/ADR-014`](decisions/ADR-014-snow-trample.md) | 雪地：可写高度场 + 顶点位移 / 片元法线分层，不引入贴图雪与粒子（已实施：**压坑 + 前向雪垄 + 椭圆鞋印 + 体积阈值上传**；v2 加基准厚度场实现空地 / 风堆 / 积雪；v3 飘雪改世界锚定 + 顶面雪帽；v4 空地真 discard 无遮挡 + 障碍脚下可踩雪坡环；v5 顶面雪并入同一张高度场、能踩真脚印） |
| [`decisions/ADR-015`](decisions/ADR-015-lower-owner-observe-only.md) | **下盘所有权只观测、不驱动**：影子的唯一论据（「时间出口卡 1.33s」）是采样器错误造成的，修正后 0.033s、本轮重测 **0ms** —— 时间出口与几何出口等价。分歧 87/195 帧里 80 帧是「现状的 `stopT` 没有出口」，接管要先造一个新出口，影响 IK 权重 / 站姿淡入 / 转身残值三处 |
| [`journal/`](journal/) | 按日期的迭代记录（232 份 · 两分支合并后，2026-11-05 起；`2026-11-15-05-fog-soft-tail-baize` 是雾的高斯尾（软边没有终点）；`2026-11-15-04-fog-edge-wind-perf-baize` 是雾的直边 / 风 / 半分辨率；`2026-11-15-03-fog-multi-baize` 是多雾体 + 视野 + 预算；`2026-11-10-11-rig-fix` 是 v9s.65 七条造型修正、`-10-posture-sentinel` 是 v9s.64 体态层；`-00` 是功能总表，`-02` 是 v9s.41 换腿、`-06` 是 v9s.45 慢放、`-08-plot-slabs` 是 v9s.49 底板、`2026-11-10-02` 是 v9s.55 站姿与进出场、`-03` 是 v9s.56 飙血与死亡重生、`2026-11-12-01/-03` 是两处几何泄漏、`-04` 换向转身冻结、`-05` 攻击起手位移阶跃、`-06` 大剑待机双手握柄、`-07` 大剑移动姿态、`-08` 非接敌收纳、`-09` 拔刀手去抓、`-10` 骨架与合批、`-11` 骨长改 control/deform 分工、`-12` 骨架收尾四件事、`-13` 挂载摆动与盾牌格挡、`-14` smoke 空刀的两帧前提、`-15` 发布改走沙箱外链、`-16` 断肢在合批后失效与两粒子 ragdoll、`-17` 尸体可推开与倒地松垮、`2026-11-13-01` 空中招式节奏对齐、`2026-11-13-02` 剑盾盾面朝向与盾击先拉后顶、`-03` 盾击横向撕拉与剪辑时间轴锚点、`-04` 撕拉改弧线与段序 3→1→2；带 `<主题>` 后缀的按内容命名） |
