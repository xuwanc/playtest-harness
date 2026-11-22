/**
 * 主角骨架的**逐帧流水线**与对外契约。
 *
 * ## 它负责什么
 * 一帧内：读 Core 状态 → 步态 → 攻击混合 → 受击分层 → 落脚 IK → 平衡配重 → 写回骨骼。
 * `update()` 只剩 20 行编排：造本帧只读输入 → 按声明表跑层 → 驱动层落盘 + 次级动画。
 * 真正的每一层是 [8/9] 里的一个 `stepXxx` 函数，声明在 [8.5/9] 的表里。
 *
 * ## 三层（ADR-013）
 *   角色逻辑层 Core      零依赖、固定步长、不碰 DOM
 *   动画逻辑层 [8/9]     读状态 → 写姿态（过渡期仍直接写骨骼）；**不认识次级骨骼**
 *   骨架驱动层 [8.5/9]   落盘 + 次级动画（胡子这类「被主姿态驱动的附属链」）
 *
 * 层没有开关，只有权重：`rig.setLayerWeight(id, 0)` 等于「这一层不存在」，下层结果原样通过 ——
 * 不需要任何「关掉时的补偿」。
 *
 * ## 为什么还剩三千八百行
 *
 * 这里已经**没有「没搬走的旧流水线」**了：下盘 / 上盘 / 战斗三团都在 `rig/*-stage.ts`，
 * 骨架装配、武器模型、刀身拖影各有模块。剩下的是四块结构上压不下去的东西（行数为约数）：
 *
 * | 段 | 行 | 内容 | 为什么留在这里 |
 * | --- | --- | --- | --- |
 * | `[3/9]` | ≈440 | 姿态缓冲 / 探针 / 基准姿态 | 每层每帧都读写，出闭包要穿三十个句柄 |
 * | `[5/9]` | ≈510 | 收纳运行时（sway / applySheath） | 逐帧改骨架节点，与实例绑定 |
 * | `[6/9]` | ≈1160 | 各层 state 的**实例** | 一行一个 `createXxxState(...)` + 配置解构，线性堆积 |
 * | `[9/9]` | ≈560 | 对外 API：`update` + 四十来个调试读数 | 一个读数一个字段，没有可合并的结构 |
 *
 * `[6/9]` 是最大的一块，也最容易被误读：它**不是**「一百多个裸 `let`」——
 * 闭包级 `let` 现在只剩 5 个，其余全收进了各层 state 工厂。对象化的代价是把声明
 * 摊成构造参数表，换来的是「谁写、谁读、何时归零」写进了类型而不是注释。
 *
 * v0.9.341 起 `3.0 spine` 剩下的六件事（脊柱定稿 / 握持 / 足 IK 准备 / 手地 /
 * 头水平 / 挂点 + 帧尾）也搬去 `rig/spine-stage.ts`。共享可写量先收进
 * `rig/spine-state.ts` 的 `SpineState` —— `2.x` 写、`3.x` 定稿、帧尾读数读，
 * 三个角色都不是这一层的私产。
 *
 * v0.9.340 起足 IK 流水线（`4.00 ~ 4.06`，十段）搬去 `rig/foot-stage.ts`：
 * 脚位缓冲与二十来个诊断读数收进 `FootStageState`，其余状态机（`footPlant` /
 * `turnFeet` / `contactS` / `lowerOwnerS`）作为 deps 传引用 —— 它们同时被调试读数
 * 与 `test` 直接构造，所有权不在这一层。
 *
 * v0.9.342 起 `2.0 combat` 整团（攻击姿态本体 + 段间过渡 / 写骨骼 / 弓的两条剪辑）
 * 搬去 `rig/combat-stage.ts`。它与 `3.0 spine` 的切法不同：那六个函数能拆开搬，
 * 这一团拆不开 —— `applyCombatPose` 只是分派，观感参数全在三个下游里，只搬壳等于没搬。
 * 私有状态进 `CombatStageState`；`swingS` / `handS` 借用，因为肩 / 腕 / 副手 IK 都在写。
 *
 * 所以拆分的原则是**按「有没有状态」切**，不是按行数切：
 *   无状态 → 搬出去（骨架装配、武器模型、刀身拖影、契约类型）
 *   有状态 → 留在同一闭包里，但每层一个函数（[8/9]），签名写明它的入参与产出
 *
 * ## 结构地图（grep `[n/9]` 跳到该段；锚点不用行号，代码漂移也不会失效）
 *   [1/9] 契约与工具      re-export / clamp / 常量（契约实体在 voxel-rig-types.ts）
 *   [2/9] 骨架装配        → voxel-rig-skeleton.ts（纯构造）
 *   [3/9] 姿态缓冲与探针  pose buffer / basePose / restPose / probe / stages / mark
 *   [4/9] 落脚 IK 锚点    → rig/foot-stage.ts（十段流水线，v0.9.340 搬出）
 *   [5/9] 武器与收纳      → voxel-rig-weapons.ts（模型）+ 本地运行时（sway / applySheath）
 *   [6/9] 逐帧状态        跨帧 `let`：谁写、谁读、何时归零
 *   [7/9] 刀身拖影        → voxel-rig-smear.ts
 *   [8/9] 帧流水线        三层已搬出 → rig/lower-stage.ts / rig/spine-stage.ts / rig/combat-stage.ts
 *   [8.5/9] 三层接缝      层声明表（base + 十四层，order 0~1000）/ 驱动层 / 次级解算器
 *   [9/9] 对外 API        update / 30+ 调试读数 / 层权重 / dispose
 *
 * ## 往里加东西前先问三句
 *   「这是数学还是编排」—— 数学进 gait.ts / program-anim.ts / rig-ik.ts，别在这里长分支；
 *   「有没有跨帧状态」—— 没有就搬出去，有就进 [6/9] 并在注释里写清生命周期；
 *   「插在流水线哪一步」—— 新阶段写成 `stepXxx` 放进 [8/9]，不要往 update 里加代码。
 *
 * ## 已抽出的模块
 *   voxel-rig-types.ts     契约类型：VoxelRig / Limb / Leg / WeaponParts / BladeGeom
 *   voxel-rig-skeleton.ts  骨架装配（层级 / 尺寸派生 / 造型特征）
 *   voxel-rig-weapons.ts   武器模型 / 合批 / 刃标记 / 收纳锚
 *   voxel-rig-smear.ts     刀身拖影（顶点形变）
 *   anim/pose.ts           语义姿态 + 混合/叠加数学（ADR-013 §3–4）
 *   anim/layers.ts         层执行模型：顺序 / 权重 / 合成
 *   rig/combat-stage.ts    `2.0 combat`：攻击姿态本体 + 剪辑回放（v0.9.342 搬出）
 *   rig/combat-state.ts    那一层的跨帧状态 + `HandState`（腕 / 副握点）
 *   rig/orders.ts          肩 / 髋的欧拉序（两处共用，避免「同一件事两个来源」）
 *   rig/foot-stage.ts      足 IK 流水线 4.00~4.06（v0.9.340 搬出，状态在 `FootStageState`）
 *   rig/spine-stage.ts     `3.0 spine` 六件事 + 帧尾（v0.9.341 搬出）
 *   rig/spine-state.ts     那一层与 `2.x` 共享的可写量（`SpineState`）
 *   rig/lower-stage.ts     `1.0 lower`：下盘 + 帧首输入（v0.9.339 搬出，工厂 + 显式 deps）
 *   rig/lower-motion.ts    那一层的 15 个跨帧状态（对象化之后才过得了文件边界）
 *   rig/driver.ts          驱动层：落盘 + 次级挂载
 *   rig/secondary*.ts      次级解算器（胡子）
 *   rig-parts.ts           武器 / 身体零件的几何构建（无状态）
 *   gait.ts / program-anim.ts / hurt-pose / balance / inertia / rig-ik   各层解算器
 */
import * as THREE from 'three';
import {
  clipHasBladeChannels, clipHasChannel, createMarkSweep, samplePoseClip, wrapAngle,
} from '../core';
import type { ClipMark } from '../core';
import { DEFAULT_WEAPON_TRAITS, type WeaponTraits } from '../core/weapon-traits';
import { solveShieldFwd } from './shield-target';
import type {
  CharacterState, ColorConfig, CombatState, GaitViewConfig, HurtState, HurtViewConfig,
  IKViewConfig, LeanViewConfig, LinkState, LinkViewConfig, OrientationViewConfig,
  BalanceViewConfig,
  PoseClip,
  ProgramAnimViewConfig, StanceViewConfig, SwingPoseViewConfig,
  TurnInPlaceState,
  SheathSwayConfig,
  VoxelConfig, WeaponId,
  WeaponMountConfig,
  WeaponWristViewConfig,
} from '../core';
import { chestYawFromHip, idleStanceConfig } from './gait';
import { breathScale, createPostureState } from './anim/posture';
import { createCombatLayerState, stepCombatFade } from './anim/combat';
import { createStopSettleState } from './anim/locomotion-stop';
import type { MoveTakeoverInput, StopSettleInput } from './anim/locomotion-stop';
import { createStartWindowState } from './anim/locomotion-start';
import { landingImpactScale, pulseValue } from './program-anim';
import type { GaitDriveState } from './program-anim';
import { emptyHurtPose, solveHurtPose } from './hurt-pose';
import { counterRateFor, feedForwardLateral, solveBalance } from './balance';
import type { BalancePoint } from './balance';
import type { HurtPose } from './hurt-pose';
import { createTurnFeetState } from './turn-feet';
import { mergeBodySkin } from './skin-merge';
import { group } from './rig-parts';
import type { VoxelRig, Limb, BladeGeom, FiredMark } from './voxel-rig-types';
export type { VoxelRig, BladeGeom, FiredMark } from './voxel-rig-types';
import type { IKDiagnostics } from './rig-ik';
import { pitchInModelSpace, quatInModel } from './rig-space';
import { projectChain, CHAIN_UP } from './pose-frames';
import { AnimProbe } from './anim-probe';
import type { ProbeNodeSpec } from './anim-probe';
import { ANIM_LAYERS } from './anim-layers';
import {
  createLayerStack, type AnimGlobals, type LayerKind, type LayerStage,
} from './anim/layers';
import { createPoseBlender } from './anim/pose-blender';
import { createFrameBoard, type FrameBoard } from './anim/frame-board';
import { writeClipArms } from './anim/clip-arms';
import { createMountLookup } from './rig/weapon-mount';
import { resetWeaponProps, type WeaponProps } from './rig/weapon-props';
import { createSwingState } from './anim/swing-state';
import type { WeaponViewEntry } from '../core';
import { addTorso } from './anim/torso';
import { createGaitAssembleState } from './anim/locomotion';
import { createContactState } from './contact';
import type { ContactConfig } from './contact';
import type { GaitAssembleInput } from './anim/locomotion';
import { createRigDriver } from './rig/driver';
import { ARM_PRIO, armTargetOf, solveArmTargets } from './arm-grip';
import type { ArmTarget, ArmTargetSpec } from './arm-grip';
import { handCorners, localBoxOf, lowestCornerY, solveHandFloor } from './rig/hand-floor';
import { createFootPlant } from './foot-plant';
import { createFootStage } from './rig/foot-stage';
import {
  createPose, resetPose, J, addJoint, setJoint, editJoint, jointEuler, invalidateEuler,
} from './anim/pose';
import {
  applyPose, assertTakenBound, type PoseBones, type PosePosBase, type PoseShiftBone,
} from './rig/pose-apply';
import { createPoseBuffer, poseOf } from './pose-buffer';
import { MAX_SPINE_SEGMENTS, solveTorso } from './spine-chain';
import { buildSkeleton } from './voxel-rig-skeleton';
import { buildWeaponRig } from './voxel-rig-weapons';
import { createBladeSmear } from './voxel-rig-smear';
import { createSecondaryRack } from './rig/secondary';
import {
  applyHurtPelvis, createPelvisAccum, flushPelvis, resetPelvisAccum, rigScaleFor,
} from './rig/apply';
import { createSinkLedger } from './rig/sink-ledger';
import { createLowerOwnerState, observedLowerOwner } from './rig/lower-owner';
import { createLowerClock, createLowerMotion } from './rig/lower-motion';
import { createOverlayState, createOverlayStage } from './rig/overlay-stage';
import type { BalanceState } from './rig/overlay-stage';
import { createLowerStage } from './rig/lower-stage';
import { createSpineState } from './rig/spine-state';
import { createSpineStage } from './rig/spine-stage';
import { createCombatStage } from './rig/combat-stage';
import { createCombatStageState, createHandState } from './rig/combat-state';
import { HIP_ORDER, SHOULDER_ORDER } from './rig/orders';
import { createMaterialBridge } from './rig/material-fx';
import type { HandState } from './rig/combat-state';
import { createBeardSolver } from './rig/secondary-beard';
import { createStageRecorder } from './anim-stages';
import { createBasePose, type PostureBase } from './rig-base';
import type { StretchConfig, StretchPose } from './limb-stretch';

import type { SwingArm, SwingPose } from './swing-pose';
import { createBeardState } from './beard';
import type { BeardState } from './beard';


function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** v9s.94：0..1 的 smoothstep（两端斜率为 0，接权重时不会「啪」地起停） */
function smooth01(v: number): number {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
}

const EPS = 1e-6;

// ==========================================================================
// [1/9] 契约与工具 —— 类型实体在 voxel-rig-types.ts，这里只 re-export + 小工具
//        本段只剩 clamp / smooth01 / EPS
// ==========================================================================


/**
 * 3 头身体素角色，纯层级方块（无蒙皮、无骨骼动画资源）。
 * 总高 = 3 × headSize = legLength + bodyHeight + headSize，与 Core 的 characterHeight 对齐。
 * 关节：hip → knee（膝）、shoulder → elbow（肘）；武器挂在 hand 下的 weaponMount 上。
 *
 * 朝向三段分离（程序动画）：
 *   root.rotation.y = bodyYaw      （由 three-scene 设置，身体平滑朝向）
 *   pelvis.position  = 髋部高度 + 重心 / 后坐 / 下沉 / 步态起伏（上下半身共享）
 *   lower.rotation.y = motion.hipYaw      （下盘绕髋连续带转，可侧移 / 后退）
 *   upper            = 绕腰倾斜 / 侧倾 / 扭转 + 攻击旋身
 *   headPivot        = spineS.headYaw - bodyYaw - 旋身  （头先于身体转向目标）
 */
export function createVoxelRig(
  v: VoxelConfig,
  colors: ColorConfig,
  moveSpeed: number,
  ori: OrientationViewConfig,
  gaitCfg: GaitViewConfig,
  mountCfg: WeaponMountConfig,
  leanCfg: LeanViewConfig,
  hurtCfg: HurtViewConfig,
  animCfg: ProgramAnimViewConfig,
  /** v8g：足部 IK 配置。省略时默认关闭（旧 FK 姿态，供单测 A/B 对照），
   *  线上由 three-scene 传入 view.ik 开启。 */
  ikCfg?: IKViewConfig,
  /**
   * v9a：派生招举盾前撞姿态参数。
   *
   * v0.9.346：**骨架构造函数已不消费它**——派生招的粒子 / 光环（`chargeColor` /
   * `ringRadius` / `fxDuration`）由 `scene-burst-fx` 直接读 `view.links`，从不经过骨架。
   * 参数保留只为不动 15 个位置参数（131 处调用点全是位置实参，删中间一个会整体错位）。
   * 新增调用点不要传。
   */
  linkCfg?: LinkViewConfig,
  /** v9s.24：腕部滞后。省略时整层关闭 = 与 v9s.23 逐帧一致（单测 / A/B 用）。 */
  wristCfg?: WeaponWristViewConfig,
  /** v9s.33：动态平衡量化 / 自动配重。省略 = 关闭，读数恒为空（单测 A/B 用）。 */
  balanceCfg?: BalanceViewConfig,
  /**
   * v9s.170 · 武器档案（`core.combat.weapons[id].traits` 派生）。
   *
   * 表现层此前按 `weapon === 'greatsword' / 'bow'` 分支决定步幅、沉肩、握持质量、
   * 副手接管、蓄力姿态。现在统一读这张表：**加武器不改 TS**。
   * 省略时全部回落 `DEFAULT_WEAPON_TRAITS`（近战 / 有刃 / 无盾 / 不镜像副手），
   * 线上由 `three-scene` 传真实表；单测要测某把武器的性格时显式传。
   */
  weaponTraits?: Record<string, WeaponTraits>,
  /**
   * v0.9.286 · 角色个性站姿（覆盖 `BASE_POSE` 的零点）。
   *
   * 省略 = 标准人，且**逐位等价**（加法对 `+0` 恒等），所以老调用方不受影响。
   * 只对下游用 `+=` 写的通道有效；`upper.*` / `chest.*` 被 `3.0 split` 每帧重摊
   * （`derive`），写了也会被抹掉 —— 躯干个性要走 `TorsoPose` 的基准，不是这张表。
   * 详见 `rig-base.ts` 的 `PostureBase` 与 [`pose-frames.md`](../../docs/systems/pose-frames.md) §4。
   */
  postureBase?: PostureBase,
  /**
   * v0.9.326 · 视图侧的**每把武器**数据（`view.weapons[id]`，来自 `config/view/weapons/`）。
   *
   * 与 `core.combat.weapons[id]` 的分工：那边是判定 / 手感，Core 读；这边是外观 / 装配，
   * 只有表现层读。目前只承载挂点覆盖（`mount`），但目录已经按「一把武器一片」建好，
   * 以后加刀光 / 腕参数不用再动签名。
   *
   * 省略 = 全部走语义基准 —— 五把现有武器都不需要写覆盖，所以单测不传也等价。
   */
  weaponView?: Record<string, WeaponViewEntry | undefined>,
): VoxelRig {
  const ikConfig: IKViewConfig = ikCfg ?? {
    enabled: false, weight: 0, attackScale: 1, maxCorrectionDeg: 70,
  };
  const wristView: WeaponWristViewConfig = wristCfg ?? {
    enabled: false, lag: 0.022, maxAngle: 0.62, rate: 26,
    twistLag: 0.018, maxTwist: 0.45, runDrag: 0,
  };
  // v9s.22：老调用方（单测里手工构造的 config）可能没有 stretch 段，缺省为关闭，
  // 保证「不传 = 旧姿态逐字节一致」。
  const stretchCfg: StretchConfig = animCfg.stretch ?? {
    enabled: false, swingArm: 1, chargeArm: 1, runLeg: 1, torsoGain: 0,
    impactSquash: 0, impactDecay: 12, volumeExp: 0.5, smoothing: 26,
  };
  // v9s.23：老调用方（单测里手工构造的 config）没有 swing 段时整层关闭，
  // 精确回到 v9s.22 的「手臂在动、身体不动」姿态，便于 A/B 对照。
  const swingCfg: SwingPoseViewConfig = animCfg.swing ?? {
    enabled: false, bodyScale: 1, shoulderLift: 0.045, shoulderPush: 0.035,
    shoulderIn: 0.03, segBlend: 0.1,
    weaponScale: { greatsword: 1, 'sword-shield': 0.62, 'dual-swords': 0.55 },
  };
  // ==========================================================================
  // [2/9] 骨架装配 —— 已抽到 voxel-rig-skeleton.ts（纯构造，无逐帧状态）
  //       改造型 / 加零件 / 调层级去那个文件；这里只创建姿态缓冲 + 解构节点表。
  // ==========================================================================

  /**
   * v9s.159 · 姿态缓冲。`pelvis / lower / upper / chest / headPivot` 的
   * `position / rotation / quaternion` 写进这里，帧内一次 `pose.commit()` 落到真实节点。
   *
   * 为什么这五个：它们是「层直接写」的全部落点（`update()` 里的 `+=` 几乎都打在
   * 这五个节点上）。旋转内部存四元数，`rotation.x/y/z` 是兼容视图（读时用缓存、
   * 写时重组），所以 20 多层一行不改。读世界矩阵之前要 commit —— 见模块注释。
   */
  const pose = createPoseBuffer();
  const sk = buildSkeleton({ v, colors, animCfg, ori, pose });
  const {
    root, pelvis, lower, upper, chest, headPivot, headPivotBaseY,
    legR, legL, armR, armL,
    torso, backMount, hipMountR, hipMountL,
    HS, legLen, armLen, hunch, kneeSink,
    style, posture, sentinel, frog, breathOn, posturePitch, postureWaist, POSTURE_MAX_TOTAL,
    spineCfg, spineOn, spineSegs, spineJoints,
    spineMesh, spineShare, spineCumul,
    beardPivots, hasBeard, fitLowerLeg,
  } = sk;

  // ---- 逐帧状态（骨架构造期决定初值，之后由 update 推进）----
  /** 胡子物理状态：构造期按造型决定是否存在，之后由 update 每帧推进。 */
  let beardState: BeardState | null = hasBeard ? createBeardState() : null;
  // v0.9.341：`postureAppliedPitch/Waist` 随 `3.0 spine` 搬进 `rig/spine-state.ts`。
  /**
   * 脊柱链反解的逐帧中间量：`solveTorso` 先算到它上面，再由包装 `.set()` 到关节。
   * 预分配 —— 热路径每帧调用，每次 `new` 都是 GC 压力。
   * 长度按最大段数分配，实际只用前 `spineSegs` 项。
   */
  const spineAngleBuf = new Float64Array(MAX_SPINE_SEGMENTS * 3);

  // ---- v9s.73 姿态增量层：攻击层接管哪些节点的旋转 ----
  // 顺序固定（快照按索引对应），腿不在内 —— 腿由步态 / 跨步 / IK 独占。
  // `root` 也不在内：它带「整圈旋转」语义（spinYaw ≡ 2π），必须走最短弧而不是 slerp，
  // 单独处理（见 blendCombatPose）。
  // 只含躯干：手臂 / 肘仍走逐轴欧拉混合。
  //
  // 为什么不是所有节点（v9s.73 第一版试过）：`armL.root.rotation.order` 是 YXZ，
  // 抬臂到 −1.9 rad（−109°）时四元数→欧拉有两个等价解，Three 会挑到
  // `(x=−1.24, y=2.86, z=−3.01)` 那一支 —— 朝向一样，但下游全都按「rotation.x 是抬臂角」
  // 在读（剑身仰角反解、肩部 IK、举顶内收），一翻转就全错（实测剑身仰角 89° → 78°）。
  // 躯干没有这个问题：俯仰 / 偏航都在 ±1 rad 内，且体态是「个性」最该保留的地方。
  // ==========================================================================
  // [3/9] 姿态缓冲与探针 —— 写进缓冲、帧内一次 commit；探针 / 逐层快照 / 基准姿态
  // ==========================================================================

  /**
   * 攻击剪辑的**零点**：剪辑作者写关键帧时站的「持械站姿」（`buildAttackReference` 每帧重建）。
   *
   * 三端里另外两端（`base` / 当前值）已经在 `anim/pose-blender.ts` 的
   * `CombatBlendBase` 与 `framePose.torso` 里，这一端是场景知识（要读 `stance`
   * 配置与 `torsoPose.base`），v0.9.342 起随 `2.0 combat` 搬进
   * `rig/combat-state.ts` 的 `CombatStageState.refTorso`。
   */

  /**
   * 本帧的**语义姿态**（`AnimPose`）—— 动画层与驱动层之间唯一的过境格式。
   *
   * 目前只有 `torso` 这一格接通：各层把「躯干该弯多少」写进 `framePose.torso`，
   * `splitSpine()` 读它摊到骨骼。其余 15 个关节槽仍是 identity，它们不是「随手留的空」，
   * 而是 `applyPose` 接管四肢那一步的填空位 —— 不填就是恒等旋转（**不是随机值**），
   * 由 `resetPose` 在帧首保证。
   *
   * `torsoPose` 只是短名：39 处写入点写 `framePose.torso` 会让每行都长一截，
   * 读起来像在强调「这是某对象的一个字段」，而这里的重点恰恰是「躯干角」。
   */
  /**
   * 躯干**零点**：角色的个性体态（`CharacterPosture.pitch / waist`）搬到这里以后，
   * 它不再是一层「叠在动态层之上的增量」，而是**坐标系的原点**：
   *
   *  - `1.0 reset` 把 `torso.x` 复位到这个值（不是 0）；
   *  - 走路 / 挥砍 / 受击都写「相对它」的增量，因此个性在任何动作下都还在；
   *  - 攻击层的 `q = base ⊗ delta`（`blendCombatPose`）天然把它保留在下面 —— 这是
   *    它以前做不到的：那时 2.96 才把个性加起来，攻击期还得乘 `keep` 压掉一半。
   *
   * 构造期**夹一次**而不是每帧悄悄削：`POSTURE_MAX_TOTAL` 是「再深就啃地」的设计上限，
   * 越界时告警（内容问题该在配置时暴露，而不是让运行时把作者写的角度改小）。
   */
  const torsoBasePitch = Math.min(posturePitch, POSTURE_MAX_TOTAL);
  const torsoBaseWaist = postureWaist;
  if (posture && posturePitch + postureWaist > POSTURE_MAX_TOTAL + 1e-9) {
    const deg = (v: number): string => (v * 180 / Math.PI).toFixed(1);
    console.warn(
      `[posture] 个性体态 ${deg(posturePitch)}°+${deg(postureWaist)}° 超过预算 `
      + `${deg(POSTURE_MAX_TOTAL)}°，俯仰夹到 ${deg(torsoBasePitch)}°：再深头会啃地`
      + '（`CharacterPosture.maxTotal` 可放宽，但要先看 `postureDebug().headLowY`）。',
    );
  }
  const framePose = createPose({ x: torsoBasePitch, waist: torsoBaseWaist });
  const torsoPose = framePose.torso;
  /**
   * `3.0 spine` 那一层的共享可写状态（v0.9.341）。
   *
   * 为什么现在就要对象化：这一组量被 `2.x` 七层写、`3.x` 定稿、帧尾读数读 ——
   * 裸 `let` 过不了文件边界，而「谁最后写」在裸 `let` 里只靠语句顺序表达。
   */
  const spineS = createSpineState();
  /**
   * 手臂语义槽的短名（`J.shoulderR` 每次写会多一截）。
   *
   * `shR` / `elR` 是**语义**（肩 / 肘相对父关节的朝向），不是骨骼 —— 骨骼只在
   * `applyPose()` 里被写一次。命名刻意不复用 `armR.root`：两者在搬迁期同时存在，
   * 长得像就会有人把语义值读成骨骼当前值。
   */
  const shR = framePose.joints[J.shoulderR];
  const elR = framePose.joints[J.elbowR];
  const shL = framePose.joints[J.shoulderL];
  const elL = framePose.joints[J.elbowL];
  /**
   * 左手（腕）语义槽。v0.9.280 接通。
   *
   * 在此之前，手的朝向挂在骨骼的另一根节点上：骨架是 `hand → wrist`，`applyWrist`
   * 写的是 `wrist`，而 `hand` 恒为 identity。现在腕角写进 `handL.q`，`wrist` 留 identity。
   * 两根节点位置重合（`wrist.position` 是 0），所以 `hand·wrist` 的乘积**原样平移了一格**：
   * 挂点 / 武器的世界变换逐位不变，只有手掌网格开始跟着腕角走（之前它不跟，是旧账）。
   *
   * 右手不进表：`handR` 目前**没有任何写入点**（腕角只给持械的左手），
   * 接进来就是「每帧恒等」—— 一张会自己撒谎的表。等右手腕 / 手掌 IK 落地再进。
   */
  const hL = framePose.joints[J.handL];
  /**
   * 头的语义槽（旋转 + 位置）。
   *
   * 位置是**增量**：零 = 站姿（枢轴在 `headPivotBaseY`），前探 / 缩脖写正负米数，
   * 基准由驱动层加（`posePosBase`）。与 `hips.p` 同一条口径。
   *
   * **旋转不按轴存**（2026-11-16 用户定：「舍弃掉头部的 yaw / pitch 旋转轴分离」）。
   * 关节里只有一个「看向哪」的四元数；视线 yaw 与俯仰 pitch 是**来源**，
   * 在本帧内各自累加，最后由 `putHead()` 一次构造出朝向。理由：
   *  - 分轴存要把「哪一轴先写」写进约定（`YXZ` 的 x 与 y 并不独立），
   *    谁在某段里插一笔就成了另一个姿态，而且只在两轴同时大时才看得出来；
   *  - 头在这场戏里只有一件事：朝一个方向。方向是语义，轴是实现细节；
   *  - 老代码已经踩过「把头当成可加的标量」，分轴存储等于把那个误读留住。
   *
   * 数值上与旧写法逐位相同（旧版就是 `rotation.y = …` 然后 `rotation.x = …`，同一顺序），
   * 变的是模型：这两个数是来源，不是关节状态。
   */
  const hd = framePose.joints[J.head];
  const hp = hd.p;
  // v0.9.341：头的两个来源（`headYaw` / `headPitch`）搬进 `rig/spine-state.ts`。
  const _headLook = new THREE.Euler(0, 0, 0, 'YXZ');
  /**
   * 把「看的方向」写进关节：`YXZ` 的 `(pitch, yaw, 0)` = 先摆头、再俯仰，
   * 与骨架 `headPivot.rotation.order` 同一顺序。每次改完来源都要调它 ——
   * `q` 才是权威，来源只是还没合成的草稿。
   */
  const putHead = (): void => {
    hd.q.setFromEuler(_headLook.set(spineS.headPitch, spineS.headYaw, 0, 'YXZ'));
    // `q` 被直接改写 → 欧拉缓存必须标脏，否则下一次有人 `jointEuler(hd)` 会拿到草稿。
    invalidateEuler(hd);
  };
  /**
   * v0.9.309 · 头的**世界朝向**落盘（roll 归零）。
   *
   * `putHead()` 写的是「相对父链的 YXZ」，本身没有 roll。但父链是前弯了 52° 的躯干：
   * 头相对它转 24° 时，`Ry(35°+24°) · Rx(52°) · Ry(-24°)` 这类复合必然把头的「右」
   * 轴从水平面里拽出来 —— 实测弓背体型转身时头歪 14~45°，随朝向变，正是用户报的
   * 「转身时头带 roll」。
   *
   * 人的头是**由前庭稳住**的：身体怎么弯怎么转，头都保持水平。所以这里不做「少歪一点」，
   * 而是先按原来源合成世界朝姿，把 roll 分量直接清零，再反解回局部 —— 头看向哪
   * （世界 yaw / pitch）不变，歪没有了。受击甩头写的是 pitch / yaw，不受影响。
   *
   * 必须排在 `splitSpine()` 之后：它读的是各段**本帧最终**的角。
   */
  const _hq = new THREE.Quaternion();
  const _hq2 = new THREE.Quaternion();
  const _hq3 = new THREE.Quaternion();
  const _he = new THREE.Euler(0, 0, 0, 'YXZ');
  /**
   * 复制一个节点的本帧旋转到 `_he`。
   *
   * **不能用 `q.setFromEuler(node.rotation)`** —— 姿态通道的 `rotation` 是代理，
   * 只有 `x / y / z / order` 访问器，而 THREE 的 `setFromEuler` 读的是 `_x / _y / _z`，
   * 拿到 `undefined` 就静默产出 NaN 四元数（头会直接贴回父链朝向，正是本次踩的坑）。
   */
  const _eulerOf = (o: { rotation: { x: number; y: number; z: number; order: THREE.EulerOrder } }): THREE.Euler =>
    _he.set(o.rotation.x, o.rotation.y, o.rotation.z, o.rotation.order);
  /**
   * 头的世界朝向落盘（roll 归零），可选把**世界偏航**钉到 `targetYaw`。
   *
   * v0.9.365 · 两处修正：
   *
   * ① 父链**不含 `lower`**。头挂在 `headPivot ← chest ← spine1 ← upper ← pelvis`，
   *    下盘是 `pelvis` 的另一个子节点。旧版把 `lower` 乘进来，roll 归零的解算基准
   *    跟着下盘偏了（斜向 29°、纯侧移 50°），清 roll 时把 yaw 一起带歪
   *    —— 这正是「腰转了、头补过头」的另一半来源。
   *
   * ② 加了 `targetYaw`（相对 root 的目标偏航）。roll 归零本身会改 yaw：父链有
   *    侧倾 / 俯仰时，`Ry(y)Rx(p)Rz(0)` 的分解不保 yaw。清完 roll 再按目标补一次差、
   *    重解一遍，头才真的朝 `c.headYaw`。不传就是旧行为（只清 roll）。
   */
  const putHeadLevel = (targetYaw?: number, targetRoll?: number): void => {
    // 父链 = 骨盆 + 脊柱各段（本帧已落盘的分量）
    _hq.setFromEuler(_eulerOf(pelvis));
    for (let i = 0; i < spineJoints.length; i++) {
      _hq2.setFromEuler(_eulerOf(spineJoints[i]));
      _hq.multiply(_hq2);
    }
    /** 按当前 `headPitch/headYaw` 合成世界旋转，写入 `_he`（YXZ：z 是 roll） */
    const compose = (): void => {
      _hq2.setFromEuler(_he.set(spineS.headPitch, spineS.headYaw, 0, 'YXZ'));
      _hq3.copy(_hq).multiply(_hq2);
      _he.setFromQuaternion(_hq3, 'YXZ');
    };
    compose();
    if (targetYaw !== undefined && Number.isFinite(targetYaw)) {
      const d = Math.atan2(Math.sin(targetYaw - _he.y), Math.cos(targetYaw - _he.y));
      if (Math.abs(d) > 1e-5) {
        spineS.headYaw += d;
        compose();
      }
    }
    // 世界 YXZ 分解里 z 就是 roll。缺省清零 = 「头不歪」（v0.9.309 的弓背转身修复，
    // yaw / pitch 原样保留）；传 `targetRoll` 时改成「跟到那个角度看」——
    // v0.9.382 用它让头随身体侧倾跟一部分（全锁水平会读作「探肩偷听」）。
    // v0.9.382 · 缺省值从「死锁水平」改成「跟身体侧倾的一部分」。
    //
    // 全锁水平在静态站姿下没问题，但过弯时躯干已经倒了 10°、腿也斜了，头还端得笔直
    // —— 用户 2026-11-20 报的「像在探肩偷听」。跟随目标只取**本帧给到骨盆 + 上身的
    // 侧倾**（`frame.inertia` + 步态 `pelvisRoll`），不含弓背 / 俯仰复合出来的 roll，
    // 所以 v0.9.309 修的「弓背转身头歪 14~45°」仍然被清掉（那时 body ≈ 0）。
    let rollTarget = targetRoll;
    if (rollTarget === undefined) {
      // 只取**主动侧倾**三个来源（惯性给骨盆的 + 给上身的 + 体态随速度的侧向那一笔），
      // 不含 `gait.pelvisRoll`：站姿的步态侧倾常年 3~4°（`hipLean × cos p`），带上它会让
      // 「站着不动转身」也歪 2~3° —— `tests/head-roll-level` 守的那条线立刻破。
      const inf = frame.inertia;
      const body = (inf ? inf.pelvisRoll + inf.upperRoll : 0)
        + (Number.isFinite(spineS.postureAppliedSide) ? spineS.postureAppliedSide : 0);
      const follow = Math.max(0, Math.min(1, leanCfg.headRollFollow ?? 0));
      rollTarget = Number.isFinite(body) ? body * follow : 0;
    }
    _he.z = Number.isFinite(rollTarget) ? rollTarget : 0;
    _hq3.setFromEuler(_he);
    _hq2.copy(_hq).invert().multiply(_hq3);
    hd.q.copy(_hq2);
    invalidateEuler(hd);
  };
  // 肩 / 髋的欧拉序定义在 `rig/orders.ts`（v0.9.342 起 `combat-stage` 也要用，
  // 两份就是「同一件事的两个来源」）。取值理由见那里的注释。
  /**
   * 骨盆位移的**语义**通道 + 驱动层的下盘补偿累加器（`rig/apply.ts`）。
   *
   * `hipsP` 就是 `AnimPose.joints[J.hips].p`，同一个对象：口径是「相对站姿的增量」
   * （零 = 站姿），不是绝对位置。所有写骨盆的层写它，**不再写 `pelvis.position`**；
   * 骨骼在 `flushPelvis()`（IK 之前）一次性落地。
   *
   * 为什么不是「每段直接写骨骼」：那样每段都得自己补 `(1 − ikW)`、自己判 IK 开没开，
   * 而基准（髋高 = 腿长）会散在十几个写点里各算一遍 —— `apply.ts` 的文件头有完整账。
   */
  const hipsJ = framePose.joints[J.hips];
  const hipsP = hipsJ.p;
  const pelvisAccum = createPelvisAccum(hipsP);
  /**
   * 骨盆垂直下沉的账本（v0.9.299，**只记账不合并**）。
   *
   * 落地 / 站姿 / 停步 / 体态四个来源各写各的 `hips.y`，谁也不知道别人写了多少。
   * 现在量级差得远（0.13 vs 0.012）所以没炸，但那是巧合 —— 落地后 0.34s 内
   * `idleW` 已能升到 0.91。先记账，等分布说话再定合并规则。见 `rig/sink-ledger.ts`。
   */
  const sinkL = createSinkLedger();
  /**
   * 骨盆的**旋转**语义槽（v0.9.283）。
   *
   * 以前骨盆只搬了位置（增量），旋转仍是 4 处 `pelvis.rotation.*` 直写：
   * 步态侧倾、惯性前后倾 + 侧倾、挥击跨步侧倾。搬过来之后骨盆这一格在 `AnimPose`
   * 里是完整的 —— 位置是增量、旋转是朝向，与其它关节同一套读写。
   *
   * **位置不走这里**：骨盆位置由 `PelvisAccum` → `flushPelvis` 拥有（一帧三次、
   * 差量、按 IK 开关分给 lower），`TAKEN_POS_JOINTS` 里刻意没有 `hips`。
   * 所以 `poseBones.hips` 只吃旋转，`pelvis.position` 仍由 flush 落。
   *
   * 读欧拉直接 `jointEuler(hipsJ, 'XYZ')`。v0.9.331 之前这里还有一层 `hipsRot()`，
   * 唯一调用方是 `blendCombatPose` —— 它搬进 `anim/pose-blender.ts` 之后就没有读者了。
   */
  /**
   * 腿的语义槽（v0.9.284）—— 6 格里先搬的 4 格。
   *
   * `foot*` 刻意没进来：脚不是「一个旋转」。踝是 `ankle.rotation` + `ankle.position.y`
   * （heel-toe 抬踝），前掌是 `ball.rotation.x`，一个 `foot` 关节对不上两个骨骼节点；
   * 而且 `foot.p` 的口径是 **IK 目标点**，要先过 solver 才能落盘（不是基准 + 增量）。
   * 这两件事没定之前把 `foot` 写进表，等于让表撒谎。
   *
   * **髋的欧拉序是 `ZYX`**（`voxel-rig-skeleton.ts` 的 `makeLeg`）：两骨 IK 要求
   * 「先侧摆再俯仰」（R = Rz·Rx）。用默认 `XYZ` 写 `(pitch, 0, roll)` 在 roll ≠ 0 时
   * 是**另一个朝向** —— 步态侧摆只有 0.1 rad 量级，肉眼几乎看不出，但脚位会偏几毫米，
   * 对拍会红；红的时候最难想到的恰好是「欧拉序」。膝只吃 x，默认 `XYZ` 与骨骼一致。
   * 欧拉序本身在 `rig/orders.ts`（`HIP_ORDER`）。
   */
  const hipRj = framePose.joints[J.hipR];
  const hipLj = framePose.joints[J.hipL];
  const kneeRj = framePose.joints[J.kneeR];
  const kneeLj = framePose.joints[J.kneeL];
  /**
   * `hipResidualY` —— 髋的 `rotation.y`（膝偏转）是**跨帧残值**，覆盖写时刻意不碰它。
   *
   * 髋的 y 只有一个写者：`rig-ik.ts` 的 `limb.root.rotation.y = kneeYaw`（站桩转身时
   * 让膝朝脚掌转过去的那一半）。基础姿态 / 剪辑接管都只写 x 与 z —— 旧版就是这样：
   * 骨骼上的 `rotation.y` 在 IK 不接管时由 IK 自己清零，接管时由它写。
   *
   * 搬迁时若用 `setJoint(…, 0, …)` 一并把 y 写 0，行为会变 —— 而且只在转身帧变：
   * `captureIKBase` 与本帧 IK 取锚点读的是「本帧最终 FK 角」，y 被清零就等于
   * 「上一帧的膝偏转不算数」。实测转身对拍第 86 帧世界变换就变（`v0.9.284` 首版）。
   *
   * 所以这里**保留残值语义**，把「IK 基准不该读上帧骨骼」当成一条独立的建模债
   * （正确的做法是 IK 基准显式拿 `kneeYaw`，而不是信任上一帧自己写回去的值）。
   * 搬一格就顺手改行为，对拍就再也分不清「搬错了」和「改对了」。
   *
   * 实现：`resetPose` 会把语义槽清成 0，所以帧首要 `putHipResidualY()` 把上一帧 IK
   * 写下的 y 还回去；IK 之后 `pullLegsFromBones()` 再把它记下来（`hipYPrev`）。
   */
  const hipYPrev = [0, 0];
  const putHipResidualY = (): void => {
    editJoint(hipRj, HIP_ORDER, (e) => { e.y = hipYPrev[0]; });
    editJoint(hipLj, HIP_ORDER, (e) => { e.y = hipYPrev[1]; });
  };
  /**
   * 位移的跨体型系数（`rig/apply.ts` 的 `REF_LEG_LENGTH`）。
   *
   * 累加器存「参考体型的米」，骨骼落「本副骨架的米」。标准体型（腿长 0.4）恒为 1，
   * 所以线上手感与单测逐位不变；瘦高 1.7 / 幻影老头 1.85 / 哨兵 1.55 ——
   * 以前这三副骨架的蹲伏、步幅、受击后坐全都按 0.4 的量在做，等于「越高的角色蹲得越浅」。
   *
   * 构造期算一次，不每帧除：`legLen` 在这副 rig 的整个生命周期里不变。
   */
  const pelvisScale = rigScaleFor(legLen);

  // ---- v9s.74 通道探针：谁写了哪根骨头的哪个量 ----
  // 默认关闭（`view.animation.probe.enabled`）。关闭时 `mark` 是一个空函数，
  // 每层边界只多一次函数调用 —— 不做判空分支，调用点才干净。
  //
  // 只监控「会被多层叠加」的通道：躯干 / 骨盆 / 下盘 / 踝。手臂按设计就是覆盖语义
  // （v9s.73：YXZ 翻支不能走四元数增量），多层写它是约定，不是 bug。
  //
  // **`torso` 不在骨骼里**（`anim/torso.ts` 的 `TorsoPose`），但它需要被同一套机制监控：
  // 躯干搬进容器之后，探针原先只看骨骼，于是「谁写了躯干」整体失效 ——
  // 层表里 `2.96 posture` 只能写成 `writes: {}`（表上说这一层什么都没写，实际它写了前倾）。
  // `TorsoPose` 的 `.x/.y/.z` 与 `rotation` 结构同形，所以不需要适配层，直接传进去。
  // `position` 那三个分量永远不被读（`props` 只声明 rx/ry/rz），给一个共享的全零对象即可。
  const TORSO_PROBE_NODE = {
    position: { x: 0, y: 0, z: 0 },
    rotation: torsoPose,
  };
  /**
   * 骨盆 / 下盘的探针节点也是**语义视图**，不是骨骼。
   *
   * 位置通道改成「先记累加器、IK 前统一落盘」之后，骨骼在层边界上是**不动**的 ——
   * 拿骨骼当探针，每一层看起来都「什么都没写」，全部差异挤到 `flushPelvis` 那一段，
   * 于是归属信息整体失效（第一次跑就报成 `4.01 turn feet` 越权写 `pelvis.px`）。
   * 位置取累加器；旋转**也**改成语义槽（v0.9.283）—— 骨盆旋转搬进 `AnimPose` 之后，
   * 骨骼要到 `commitPose()` 才动，拿骨骼当探针会让「哪一层歪了骨盆」整片失效
   * （与位置搬累加器时同一条教训）。
   *
   * 通道名不变（`pelvis.rx` / `pelvis.rz`）：层表描述的是**语义归属**，
   * 不管值存在骨骼上还是语义槽里。
   */
  const PELVIS_PROBE_NODE = {
    position: hipsP,
    rotation: {
      get x() { return jointEuler(framePose.joints[J.hips], 'XYZ').x; },
      get y() { return jointEuler(framePose.joints[J.hips], 'XYZ').y; },
      get z() { return jointEuler(framePose.joints[J.hips], 'XYZ').z; },
    },
  };
  const LOWER_PROBE_NODE = { position: pelvisAccum.lower, rotation: lower.rotation };
  const probeNodes: ProbeNodeSpec[] = [
    { id: 'torso', node: TORSO_PROBE_NODE, props: ['rx', 'ry', 'rz'], semantic: true },
    { id: 'root', node: root, props: ['ry'] },
    {
      id: 'pelvis', node: PELVIS_PROBE_NODE, semantic: true, stageNode: pelvis,
    },
    {
      id: 'lower', node: LOWER_PROBE_NODE, semantic: true, stageNode: lower,
    },
    { id: 'upper', node: upper },
    { id: 'chest', node: chest, props: ['rx', 'ry', 'rz'] },
    { id: 'ankleR', node: legR.ankle, props: ['rx', 'ry', 'rz'] },
    { id: 'ankleL', node: legL.ankle, props: ['rx', 'ry', 'rz'] },
    // v9s.76：前掌关节只有 `2.82 heel-toe` 一层写，单独监控就能立刻发现
    // 「别人也来拧脚掌」（比如将来的落地缓冲想压脚）。
    { id: 'ballR', node: legR.ball, props: ['rx'] },
    { id: 'ballL', node: legL.ball, props: ['rx'] },
  ];
  const probe = animCfg.probe?.enabled ? new AnimProbe(probeNodes) : null;
  // 探针打开时顺手打开躯干账本：两者要一起看才有用 ——
  // 探针回答「哪一层写了躯干」，账本回答「这一层里站姿几度、惯性几度」。
  // 只开一个的话，前者只能说「2.96 posture 改了 0.21 rad」，后者只能给一个没归属的清单。
  if (probe) torsoPose.trace = true;
  /**
   * v9s.155 · 逐层快照（`anim-stages.ts`）。默认关闭；开启后每层边界抓一份关节姿态，
   * 可以回答「哪一层把这根骨头改了多少」，`solo` 还能只跑到某一层（后面的层不执行）。
   * 这是调试设施，不进 Core / 快照，关闭时只多一次函数调用。
   */
  const stages = createStageRecorder(
    // 语义容器（`semantic`）要**排掉**：逐层快照存的是「position + quaternion」的
    // 关节姿态（还支持 `restore` 写回骨骼），而容器不是关节 —— 硬塞进去，`packInto` 读
    // `quaternion` 会当场崩，就算补一个假四元数也会让 `solo` / `restore` 语义变脏
    // （「把躯干恢复到第 5 层」该恢复什么？它摊到好几段骨头上）。
    // 容器的逐层增量另有一条路：探针的 Matrix（谁写了 `torso.*` / `pelvis.*`）+
    // `spineDebug().trace`（这一层贡献了几度）。
    probeNodes.filter((n) => !n.semantic || n.stageNode)
      .map((n) => ({
        id: n.id,
        node: (n.stageNode ?? n.node) as unknown as THREE.Object3D,
      })),
  );
  /**
   * 真实节点（绕过缓冲）。
   *
   * `applyFootIK` 内部会 `updateWorldMatrix` 再读腿的世界位置 —— 它必须读到
   * **刚写进去的**骨盆 / 下盘，所以传真实节点，调用前后各同步一次。
   */
  const pelvisReal = poseOf(pelvis)!.real as THREE.Group;
  const lowerReal = poseOf(lower)!.real as THREE.Group;
  /**
   * 骨盆位移的落盘通道（`rig/apply.ts`）。构造一次、逐帧复用 ——
   * 每帧 5 次调用，热路径里不许再 new 一个字面量。
   * 写的是**代理**（走姿态缓冲），不是 `*Real`：`*Real` 只给需要读世界矩阵的 IK 用。
   */
  const pelvisOffsetNodes = { pelvis, lower };
  /**
   * 语义关节 → 骨骼（`rig/pose-apply.ts`）。**这张表就是搬迁进度**：
   * 表里有名字，`applyPose()` 每帧都会把它落到骨骼上。
   *
   * 写的是代理（走姿态缓冲），与 `pelvisOffsetNodes` 同一个道理：语义值最终要
   * 经由一次 `commit()` 落地，期间 4.x 的 IK 才能读到真实矩阵。
   */
  const poseBones: PoseBones = {
    shoulderR: armR.root, elbowR: armR.joint,
    shoulderL: armL.root, elbowL: armL.joint,
    /**
     * 语义「手」落到 `hand` 节点，不是它下面那根 `wrist`。
     *
     * 两者位置重合（`wrist.position` 恒为 0），所以谁吃这个旋转，**挂点 / 武器的
     * 世界变换都一样**；差别只有「手掌网格跟不跟」。落到 `hand` 才是对的：
     * 手掌长在手上，腕角转了手掌不转，握把与掌心之间会开一道缝。
     * `wrist` 从此不再被写（构造期就是 identity）。
     */
    handL: armL.hand,
    /**
     * 语义「头」落到脖子枢轴。它是**唯一同时有旋转与位置**的关节：
     * 旋转是注视 / 驼背反抬 / 受击甩头，位置是前探（`headReach`）与缩脖（`neckDrop`）。
     */
    head: headPivot,
    /**
     * 语义「骨盆」只落**旋转**（位置归 `flushPelvis`）。
     *
     * 这是唯一一格「一个关节、两套落盘机制」的情况 —— 位置要差量累加（累加器天生是
     * 多来源之和），旋转是覆盖值（每帧重建的姿态）。硬塞进同一张表会让两条路
     * 每帧互相擦一次，见 `TAKEN_POS_JOINTS` 的注释。
     */
    hips: pelvis,
    /**
     * 语义「髋 / 膝」落到 `legX.root` / `legX.joint`。
     *
     * 髋的旋转序是 `ZYX`（见 `HIP_ORDER` 的注释），语义槽里的四元数由写点按同一
     * order 合成，落盘只是 `copy` —— 顺序不会在落盘这一步被重新解释。
     *
     * 落脚 IK 会在这一格之后**再写一次骨骼**（物理修正），随后 `pullLegsFromBones()`
     * 把结果回写进语义槽，等价于手臂的 `pullArmFromBones`。
     */
    hipR: legR.root, kneeR: legR.joint,
    hipL: legL.root, kneeL: legL.joint,
    /**
     * 语义「根」走**标量整圈角**通道（`TAKEN_TURN`），不是四元数关节。
     * 落盘同样每帧一次，但读的是 `framePose.turn`：`root` 只有「整体转了多少」这一个
     * 自由度，`joints[J.root]` 永远是 identity（见 `AnimPose.turn`）。
     */
    root,
  };
  /**
   * 位置通道的基准（站姿值）。`head.p` 零 = 站姿，所以基准必须在这里量一次：
   * 枢轴高度 = `min(headPivotHeight, bodyH) - torsoTopY`，那是骨架比例，动画层不该知道
   * —— 与 `hips.p` 同一个理由（见 `anim/pose.ts` 的 `JointPose.p`）。
   */
  const posePosBase: PosePosBase = {
    head: new THREE.Vector3(0, headPivotBaseY, 0),
  };
  /**
   * 躯干位移的落盘对象（`anim/pose.ts` 的 `AnimPose.torsoShift` → `upper.position.x/z`）。
   *
   * 只有位置、没有旋转：`upper` 的旋转是驱动层算的（脊柱拆分），
   * 这两条通道在同一个节点上但归不同的人，见 `PoseShiftBone` 的注释。
   */
  const poseShiftBone: PoseShiftBone = { position: upper.position };
  // 接管集合漏一根的表现是「语义写了、画面不动」，比报错难查 —— 建 rig 时就抛。
  assertTakenBound(poseBones, posePosBase);
  /**
   * 提交姿态：**先把接管的语义关节落到骨骼，再 `commit()`**。
   *
   * 为什么不是「3.x 末尾专门落一次」：一帧里有十几个读手臂的层
   * （`3.55 blade` 要用手臂角算刀身朝向、`3.4 wrist` 要读摆臂角速度、
   * 握持 IK 要读肩的世界位置）。落盘点放晚了，它们读到的是帧初姿态 ——
   * 实测 `mountL` 的刀身姿态差 0.09（约 10°），骨架树第 0 帧就红。
   *
   * 每次 commit 都落一次是可以的：`applyPose` 是覆盖写（幂等），
   * 4 个四元数 copy 在 20 几次 commit 里也只是几百纳秒。
   */
  const commitPose = (): void => {
    applyPose(framePose, poseBones, posePosBase, poseShiftBone);
    pose.commit();
  };
  /**
   * v9s.156 · 每帧基准姿态（唯一真相在 `rig-base.ts` 的 `BASE_POSE`）。
   * 逐帧只剩一轮赋值，节点缺失在构造期就抛 —— 不允许「静默漏一个通道」。
   */
  // `postureBase` 参数优先，其次是配置里的 `style.postureBase`（角色自带的零点覆盖）。
  // 两条来源合并成一张表：参数级用于单测 / 程序构造，配置级用于内容作者。
  const restPose = createBasePose({
    root, pelvis, lower, upper, chest, ankleR: legR.ankle, ankleL: legL.ankle,
  }, { ...(style?.postureBase ?? {}), ...(postureBase ?? {}) });
  /** `mark` 命中 solo 时用它中断本帧 —— 用异常而不是在每个调用点写 `if (...) return;` */
  const SOLO_STOP = { solo: true } as const;
  const mark = (id: string): void => {
    // v9s.159：层写的是姿态缓冲，而探针 / 逐层快照读的是真实节点。
    // 提交一次再打点，快照 / 越权检查看到的才是这一层结束时的姿态。
    commitPose();
    probe?.mark(id);
    if (stages.mark(id)) throw SOLO_STOP;
  };

  // [4/9] 落脚 IK 的世界锚点 —— 纯表现层状态，不进 Core / 快照
  //       与 gait.ts 的分工：那边算「腿该摆成什么角」，这里记「脚钉在世界哪个点」。
  // ==========================================================================

  // ---- v9s.155 · 落脚 IK 的世界锚点（纯表现，不进 Core / 快照）----
  // v9s.157：状态机整体搬进 `foot-plant.ts`（纯函数、无 THREE、可单测）。
  // v0.9.340：脚位缓冲与那二十来个诊断读数随流水线一起搬进 `rig/foot-stage.ts`
  //   （`footStage.state`）。这里只留「被 debug 读数直接引用的两个状态机」。
  const footPlant = createFootPlant();
  // v9s.167 · 站桩转身倒脚步（`turn-feet.ts`）。状态机同样在模块里。
  const turnFeet = createTurnFeetState();

  // 手的地面约束（`rig/hand-floor.ts`）：手的「最低点」只能在世界空间里量，
  // 而且必须在挂武器**之前**量 —— `mountL` 下面挂着整个武器池（几把 1m 的剑
  // 同时以可见性关闭的方式挂在手上），量进去的「最低点」是剑尖，不是手。
  // 这里先把 `hand` 局部包围盒的 8 个角存下来，每帧乘一次 `hand.matrixWorld`。
  const handLowCorners: [THREE.Vector3[], THREE.Vector3[]] = [
    handCorners(localBoxOf(armR.hand), []),
    handCorners(localBoxOf(armL.hand), []),
  ];

  // 握持挂点：给武器一个基础姿态，让它从前臂「斜向前伸出」而不是贴着手臂竖直朝上
  const mountL = group();
  const mountR = group();
  mountL.name = 'mountL';
  mountR.name = 'mountR';
  // v9s.86：挂点欧拉序改 YXZ，给「绕竖直轴的水平偏转」腾一条通道（大剑端在身侧要用）。
  // yaw = 0 时 Ry(0)·Rx(p)·Rz(r) 与旧 XYZ 的 Rx(p)·Rz(r) 逐帧等价，旧数据零影响。
  mountL.rotation.order = 'YXZ';
  mountR.rotation.order = 'YXZ';
  // v9s.29：刃面滚转节点（夹在挂点与武器之间，绕刀身长轴）。
  // 放在挂点**下面**是关键：挂点只负责俯仰 / 外撇，滚转不参与刀尖指向，
  // 于是「刃口朝哪」和「刀尖指哪」彻底解耦，数据可以分别调。
  const gripL = group();
  const gripR = group();
  gripL.name = 'gripL';
  gripR.name = 'gripR';
  armL.wrist.add(mountL);
  armR.wrist.add(mountR);
  mountL.add(gripL);
  mountR.add(gripR);

  // ==========================================================================
  // [5/9] 武器与收纳（运行时）—— 模型 / 合批 / 收纳锚在 voxel-rig-weapons.ts
  //       这里只剩「什么时候换手、收在哪」：sway / applySheath / weaponS。
  // ==========================================================================

  const wm = buildWeaponRig({
    colors, animCfg, gripL, gripR, backMount, hipMountR, hipMountL,
  });
  const {
    parts, staffModel, bowModel, arrowModel, smearSkin,
    smearAttr, smearBase, smearColorAttr, smearColorBase, smearWeights,
    sheathAnchors, partBaseL, partBaseR,
  } = wm;
  const sheathCfg = animCfg.sheathe;

  /**
   * 武器道具句柄（`rig/weapon-props.ts`）。
   *
   * 这是动画层碰武器**模型**的唯一出口：弓弦、箭、法球、副手内收。以前这四处是散落在
   * `applyCombatPose` / `applyChannelPose`（已删）/ `setWeapon` 里的直接赋值，谁都能写、
   * 谁都不知道别人写过 —— 于是每一处都要自己「先归位再覆盖」，漏一处就是残留。
   *
   * 现在：动画算式只认「往句柄写一个数」，模型树的位置只在这个对象里出现一次。
   */
  const weaponProps: WeaponProps = {
    setDrawString(z) { bowModel.drawString.position.z = z; },
    setArrow(z) { arrowModel.position.z = z; },
    setOrbScale(s) { staffModel.orb.scale.setScalar(s); },
    setOffHandInset(x) { mountL.position.x = x; },
  };

  /**
   * v9s.137 · 收纳 / 握持状态组。
   *
   * 这几个量描述的是**同一次「把武器从手上挂到背上」的连续过程**，早先散成几个互不
   * 相干的 `let`，读代码时看不出它们是一回事。收进一个对象后，加一个中间态（比如
   * 「手已经松开、武器还没落位」）只是加一个字段，不用在 5000 行里另找一个空位。
   *
   * 字段名保持原样（不加组前缀）：工程里大量注释、smoke 验收和调试面板都按
   * `sheathW` / `sheathApplied` 这些名字搜，改名会把这些线索一起打断。
   */
  type SheathState = {
    /** v9s.93：收纳权重（0 = 完全在手上，1 = 完全挂上） */
    sheathW: number;
    /**
     * v9s.94：抓握权重（0 = 手臂全 FK，1 = 手被 IK 钉在武器握点上）。
     *
     * 它和 `sheathW` 是一对：`sheathW` 说「武器挂在哪儿」，这里说「手有没有在抓」。
     * 两者不共用一个量，是因为中间有一段真实存在的状态 —— 武器还挂在背上、
     * 手已经摸到它了（也是收刀最后那几帧：武器已经落位、手还按着）。
     */
    sheathGrabW: number;
    /** v9s.94：上一帧武器握点是否有效（由 `applySheath` 按 anchors 有无写入） */
    sheathGripValidL: boolean;
    sheathGripValidR: boolean;
    /** v9s.93：上一帧是否处于「已改写武器局部变换」的状态（用于 w 归零时只恢复一次） */
    sheathApplied: boolean;
  };

  const sheathS: SheathState = {
    sheathW: 0, sheathGrabW: 0,
    sheathGripValidL: false, sheathGripValidR: false,
    sheathApplied: false,
  };

  /** v9s.94：上一帧武器握点的世界坐标（`applySheath` 写）。手就是往这儿伸 */
  const sheathGripWorldL = new THREE.Vector3();
  const sheathGripWorldR = new THREE.Vector3();
  const _sheathM = new THREE.Matrix4();
  const _sheathLocal = new THREE.Matrix4();
  const _sheathStartM = new THREE.Matrix4();
  const _sheathBaseM = new THREE.Matrix4();
  const _sheathP = new THREE.Vector3();
  const _sheathQ = new THREE.Quaternion();
  const _sheathS = new THREE.Vector3();
  const _sheathP0 = new THREE.Vector3();
  const _sheathQ0 = new THREE.Quaternion();
  const _sheathS0 = new THREE.Vector3();
  const _sheathOut = new THREE.Vector3();
  const _rootQ = new THREE.Quaternion();
  const _sheathOne = new THREE.Vector3(1, 1, 1);
  /** v9s.94：抓握目标的世界矩阵 —— 「握住它时手该在哪」 */
  const _grabM = new THREE.Matrix4();
  const _grabBaseInv = new THREE.Matrix4();

  /**
   * v9s.106 · 挂载摆动的状态（每个锚点一份）。
   *
   * 放在 `Map<锚点对象, 状态>` 而不是按 `id + side` 拼字符串：这是每帧跑两次的热路径，
   * 键用对象引用就不产生任何字符串分配，锚点被销毁时状态也跟着走。
   */
  type SwayState = {
    init: boolean;
    /** 上一帧锚点世界位置 */
    px: number; py: number; pz: number;
    /** 上一帧速度（世界） */
    vx: number; vy: number; vz: number;
    /** 低通后的加速度（锚点局部 x / z） */
    ax: number; az: number;
    /** 绕锚点局部 X 的俯仰（rad）与绕 Z 的侧摆 */
    pitch: number; pitchV: number;
    roll: number; rollV: number;
  };
  const swayStates = new Map<THREE.Object3D, SwayState>();
  const _swayA = new THREE.Vector3();
  const _swayQ = new THREE.Quaternion();
  const _swayE = new THREE.Euler();
  /**
   * 最近一帧的摆动角（deg）与生效权重，只给 `sheathDebug().sway` 读。
   *
   * v0.9.341：三个裸 `let` 收成一个对象 —— 写点分在收纳层（`applySheath`）与
   * `3.0 spine` 的帧尾，搬文件之后两边都要能改它。
   */
  const swayDbg = { pitch: 0, roll: 0, w: 0 };

  /**
   * v9s.106 · 一步弹簧：锚点世界加速度 → 局部摆角。
   *
   * 为什么用加速度而不是速度：匀速行走时武器本来就该垂下，越走越飘是错的；
   * 真正会甩起来的是起步、刹停、上下起伏（bob）与转身。二阶差分的低频漂移由
   * 低通 + 弹簧回中消掉，`weight` 在站定时为 0，于是「w = 1 精确等于锚点」
   * 这条不变式（v9s.93 验收在用）在静止时逐帧成立。
   */
  function swayStep(
    st: SwayState, anchor: THREE.Object3D, p: THREE.Vector3,
    dt: number, cfg: SheathSwayConfig, outQ: THREE.Quaternion,
  ): void {
    if (!st.init) {
      // 首帧只记录位置：0 → p 的跳变如果参与差分，会灌进一个几百 m/s² 的假冲量
      st.init = true;
      st.px = p.x; st.py = p.y; st.pz = p.z;
      return;
    }
    const h = Math.max(1e-4, dt);
    const vx = (p.x - st.px) / h;
    const vy = (p.y - st.py) / h;
    const vz = (p.z - st.pz) / h;
    st.px = p.x; st.py = p.y; st.pz = p.z;
    // 二阶差分在低帧率下会被位置噪声放大成几百 m/s²（10fps 实测），先限幅：
    // 真人跑步的躯干加速度也就 15 m/s² 量级，超出的一律当噪声。
    const ACC_CAP = 25;
    const ax = clamp((vx - st.vx) / h, -ACC_CAP, ACC_CAP);
    const ay = clamp((vy - st.vy) / h, -ACC_CAP, ACC_CAP);
    const az = clamp((vz - st.vz) / h, -ACC_CAP, ACC_CAP);
    st.vx = vx; st.vy = vy; st.vz = vz;

    // 权重不用玩家速度，用**锚点自己的世界速度**：
    //  1) 锚点是武器真正挂着的那个点，它怎么动武器就该怎么甩（含躯干 bob / 骨盆摆 / 转身）；
    //  2) 站定呼吸时锚点速度只有几 mm/s，用死区压成 0，于是「静止时武器 = 锚点」不变式还在。
    const anchorSpeed = Math.hypot(vx, vy, vz);
    const ref = Math.max(0.1, cfg.speedRef ?? 2.0);
    const sp = clamp((anchorSpeed - 0.05) / ref, 0, 1);
    // 开方而不是 smoothstep：smoothstep 在低速段几乎为 0，走路（相对 ref 只有 1 倍多）
    // 会变成「只有 bob 尖峰那几帧才动」；开方把低速段抬起来，摆角才是持续的。
    const weight = sheathS.sheathW * Math.sqrt(sp);

    // 世界 → 锚点局部：这样「前后 / 左右」跟着身体转向走，转身不会误判成前后加速
    anchor.getWorldQuaternion(_swayQ).invert();
    _swayA.set(ax, ay, az).applyQuaternion(_swayQ);
    // 低通 10/s（≈1.6Hz 截止）：步态 bob / sway 是 2Hz，全放进来会让武器跟着抖；
    // 滤一道之后剩下的才是「整条腿迈出去」那种低频起伏。
    const lp = clamp(h * 10, 0, 1);
    st.ax += (_swayA.x - st.ax) * lp;
    st.az += (_swayA.z - st.az) * lp;

    const RAD = Math.PI / 180;
    const maxRad = Math.max(0, cfg.maxDeg ?? 6) * RAD;
    const gain = cfg.gain ?? 0.02;
    // 符号：往前走时武器往后甩（锚点局部 +Z 是身前，加速度朝前 → 俯仰取负）
    const tp = clamp(-st.az * gain, -maxRad, maxRad);
    const tr = clamp(st.ax * gain, -maxRad, maxRad);

    // 半隐式积分 + 隐式阻尼：任意 dt 都稳定（掉帧到 20fps 不会炸成抖动）
    const w0 = 2 * Math.PI * Math.max(0.1, cfg.hz ?? 1.7);
    const k = w0 * w0;
    const c = 2 * clamp(cfg.damp ?? 0.32, 0.05, 2) * w0;
    const n = Math.min(8, Math.max(1, Math.ceil(h / 0.008)));
    const s = h / n;
    for (let i = 0; i < n; i++) {
      st.pitchV = (st.pitchV + (tp - st.pitch) * k * s) / (1 + c * s);
      st.pitch += st.pitchV * s;
      st.rollV = (st.rollV + (tr - st.roll) * k * s) / (1 + c * s);
      st.roll += st.rollV * s;
    }
    const hardCap = maxRad * 1.5;
    st.pitch = clamp(st.pitch, -hardCap, hardCap);
    st.roll = clamp(st.roll, -hardCap, hardCap);

    if (weight <= 1e-4) {
      swayDbg.pitch = 0; swayDbg.roll = 0; swayDbg.w = 0;
      return;
    }
    swayDbg.pitch = st.pitch * weight / RAD;
    swayDbg.roll = st.roll * weight / RAD;
    swayDbg.w = weight;
    _swayE.set(st.pitch * weight, 0, st.roll * weight, 'YXZ');
    outQ.multiply(_swayQ.setFromEuler(_swayE));
  }

  /**
   * 把一侧武器在「持握基准」与「收纳锚点」之间插值。
   *
   * 三个不显然的点：
   *  1. **在世界空间插值，不对手部局部空间插值**。武器挂在 grip（手）下，
   *     而取出的同一时刻手臂正从「自然下垂」抬到「持械姿态」—— 手自己就在大范围移动。
   *     在局部空间插值等于「先扣掉手的位移再插」，画面上武器会先被手拖着走一段再飞出去。
   *  2. **路径要绕开身体**。起终点直接连线会从背后穿过躯干和头（实测正脸前横着一把剑）。
   *     这里在世界空间给一个「向持剑侧外扩 + 略向上」的包络 `sin(π·e)`：中段鼓出去，
   *     两端稳稳落在起终点上，读起来就是「从背后抽出、绕到身前」。
   *  3. `e` 走 smoothstep：线性插值是匀速平移 + 匀速自转，像机械臂搬运。
   */
  function sheathSide(
    obj: THREE.Object3D,
    base: { p: THREE.Vector3; q: THREE.Quaternion },
    anchor: THREE.Object3D | undefined,
    w: number,
    outward: number,
    gripWorld: THREE.Vector3 | null,
    swayCfg: SheathSwayConfig | undefined,
    dt: number,
  ): void {
    if (!anchor) {
      // 没有锚点的部件（例：大剑左手那个「下段握块」、弓箭的箭）收纳时直接藏起来
      obj.visible = w < 0.5;
      obj.position.copy(base.p);
      obj.quaternion.copy(base.q);
      return;
    }
    obj.visible = true;
    const grip = obj.parent;
    if (!grip) return;
    // v9s.93：两端各缓一下。线性插值下武器是「匀速平移 + 匀速自转」，像机械臂搬运；
    // 但**不能**在这里做「前 30% 不动」的延迟 —— `w` 是「挂上程度」，w=1 必须精确
    // 等于挂在锚点上，任何单调映射都做不到「取出晚出发、收回早落位」这种非对称节奏。
    // v9s.94：这个不对称最后是在**调用方**做的（`transitW` 把末尾一段压成平台），
    // 权重本身仍保持线性语义 —— 曲线管手感，权重管位置，两件事不混在一个函数里。
    const e = w * w * (3 - 2 * w);
    anchor.updateWorldMatrix(true, false);
    grip.updateWorldMatrix(true, false);

    // 起点（世界）= grip 世界 × 持握基准局部
    _sheathBaseM.compose(base.p, base.q, _sheathOne);
    _sheathStartM.multiplyMatrices(grip.matrixWorld, _sheathBaseM);
    _sheathStartM.decompose(_sheathP0, _sheathQ0, _sheathS0);
    // 终点（世界）= 锚点世界
    _sheathM.copy(anchor.matrixWorld);
    _sheathM.decompose(_sheathP, _sheathQ, _sheathS);

    // v9s.106：挂载摆动。在**锚点世界姿态**上右乘一个局部小旋转 —— 绕的是锚点自己的
    // 前后 / 左右轴，所以身体转身时摆动方向跟着转，不会变成「绕世界 Z 轴晃」。
    if (swayCfg && swayCfg.enabled !== false) {
      let st = swayStates.get(anchor);
      if (!st) {
        st = {
          init: false, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, ax: 0, az: 0,
          pitch: 0, pitchV: 0, roll: 0, rollV: 0,
        };
        swayStates.set(anchor, st);
      }
      swayStep(st, anchor, _sheathP, dt, swayCfg, _sheathQ);
    }

    _sheathP0.lerp(_sheathP, e);
    if (Math.abs(outward) > 1e-4) {
      // 外扩方向：角色局部 ±X（持械侧）→ 世界；再掺一点向上，绕开肩 / 头。
      // 符号必须按左右手分：右手的剑向 +X 甩，左手的盾若也向 +X 甩，
      // 路径会横穿整个胸口糊在脸前（实测），盾必须走自己那一侧。
      _sheathOut.set(Math.sign(outward) || 1, 0.45, 0.1).normalize();
      root.getWorldQuaternion(_rootQ);
      _sheathOut.applyQuaternion(_rootQ)
        .multiplyScalar(Math.sin(Math.PI * e) * Math.abs(outward));
      _sheathP0.add(_sheathOut);
    }
    _sheathQ0.slerp(_sheathQ, e);

    // 世界 → grip 局部，写回武器节点
    _sheathLocal.compose(_sheathP0, _sheathQ0, _sheathOne);
    _sheathStartM.copy(grip.matrixWorld).invert();
    _sheathLocal.premultiply(_sheathStartM);
    _sheathLocal.decompose(_sheathP, _sheathQ, _sheathS);
    obj.position.copy(_sheathP);
    obj.quaternion.copy(_sheathQ);
    // v9s.94：把「手该伸到哪儿」留给抓握 IK。
    // **不是武器原点** —— 握在手里时武器原点离手 0.168m（持握基准 base），
    // 目标是原点的话，抓握会把手送到剑格上，剑反而在手里偏出去一截。
    // 反解：handWorld = weaponWorld × base⁻¹（base 是「武器相对手」的变换）。
    if (gripWorld) {
      _grabM.compose(_sheathP0, _sheathQ0, _sheathOne);
      _grabBaseInv.compose(base.p, base.q, _sheathOne).invert();
      _grabM.multiply(_grabBaseInv);
      _grabM.decompose(_sheathP, _sheathQ, _sheathS);
      gripWorld.copy(_sheathP);
    }
  }

  /**
   * v9s.94：把 `w` 重映射成「武器真正在路上的进度」。
   *
   * 取出要读成「手先去抓、再拔出来」：`w ≥ 1-grabFrac` 这段武器**钉在锚点上不动**，
   * 手在这段时间伸到背后（这段时间由 `grabWeight` 负责）；之后才沿外扩弧线离位。
   * 收回反向同理 —— 武器先落到锚点，手再松开。
   *
   * 单调递增，所以 `w = 1` 仍然精确等于「挂在锚点上」（这条不变式不能破：
   * 收纳态的验收就是用 `w = 1` 去比锚点世界坐标）。
   */
  function transitW(w: number): number {
    const g = clamp(sheathCfg?.grabFrac ?? 0, 0, 0.9);
    if (g <= 1e-4) return w;
    return clamp(w / (1 - g), 0, 1);
  }

  /**
   * v9s.94：抓握 IK 权重。三段时间轴（对称，不区分取出 / 收回）：
   *  - `w` 从 1 落到 `1-grabFrac`：手伸向武器（权重 0 → 1），武器还挂着；
   *  - 中段：权重满，手跟着武器走（拔出来 / 送回去）；
   *  - `w` 落到 0.12 以下：手已经和武器重合，权重淡出交回 FK（不会跳）。
   */
  function grabWeight(w: number): number {
    if (!sheathCfg?.enabled || sheathCfg.grabIK === false) return 0;
    const g = clamp(sheathCfg.grabFrac ?? 0, 0, 0.9);
    if (g <= 1e-4) return 0;
    const wIn = 1 - g;
    // 伸手必须**整段落在挂稳段里**（w 从 1 落到 wIn 的这 0.14s）：
    // 早先按 [wIn, wIn+0.2] 铺权重，前两帧权重还是 0、武器已经开始走，
    // 手就变成在后面追 —— 实测抓握中段手离握点 0.37m（等于没抓住）。
    const reaching = 1 - smooth01((w - wIn) / Math.max(1e-4, 1 - wIn));
    const holding = smooth01(w / 0.12);
    return clamp(reaching * holding, 0, 1);
  }

  /** 每帧按 `sheathW` 摆放当前武器；w = 0 时精确回到持握基准（与旧版逐帧一致） */
  function applySheath(w: number, dt: number): void {
    if (!weaponS.currentWeapon) return;
    const id = weaponS.currentWeapon;
    const anchors = sheathAnchors[id];
    const out = Math.max(0, sheathCfg?.outward ?? 0.3);
    const tw = transitW(w);
    const sway = sheathCfg?.sway;
    sheathSide(parts[id].right, partBaseL[id]!, anchors?.right, tw, out, sheathGripWorldL, sway, dt);
    sheathSide(parts[id].left, partBaseR[id]!, anchors?.left, tw, -out, sheathGripWorldR, sway, dt);
    sheathS.sheathGripValidL = !!anchors?.right;
    sheathS.sheathGripValidR = !!anchors?.left;
  }

  /**
   * v9s.137 · 武器 / 持械站姿状态组。
   *
   * 「当前拿什么武器」和「持械待机姿态解到哪一步」是同一件事的两面：换武器必然
   * 触发姿态淡入，姿态权重又反过来决定手臂解算。早先这九个量平铺在一起、靠相邻
   * 的注释暗示关系；收成对象后，新增一种武器姿态（如双持的不同基准）只需扩这个类型。
   */
  type WeaponState = {
    currentWeapon: WeaponId | null;
    /** v9s.32：持械待机姿态。换武器时从 0 淡入，避免手臂瞬间跳到新基准；其余时间恒为 1 */
    stanceWeapon: WeaponId | null;
    stanceWeight: number;
    /**
     * v9s.93：**实际生效**的持械姿态权重 = `stanceWeight × 接敌权重`。
     *
     * 拆成两个量是因为它们语义不同：`stanceWeight` 是「换武器后的 0.22s 淡入」，
     * 接敌权重是「武器在不在手上」。所有写 stance 通道的地方都必须用这一个值，
     * 否则收刀之后手臂还端着剑架（这正是本轮之前「待机其实是战斗待机」的根源）。
     */
    stanceEffW: number;
    stancePitch: number;
    stancePitchOff: number;
    /** v9s.86：待机剑身水平偏转（rad，+ = 刀尖转向角色右侧），按持械姿态权重淡入 */
    stanceYaw: number;
    stanceCfgNow: StanceViewConfig | null;
    /**
     * v9s.89：本帧的臂长归一系数（1 = 不缩放）。副手握点也要跟着收 ——
     * 主手收近身体后，柄随之靠近中线，固定握点会让副手跨不过去（实测哨兵 grip 0.99 → 0.66）。
     */
    stanceReachK: number;
  };

  const weaponS: WeaponState = {
    currentWeapon: null,
    stanceWeapon: null,
    stanceWeight: 1,
    stanceEffW: 1,
    stancePitch: 0,
    stancePitchOff: 0,
    stanceYaw: 0,
    stanceCfgNow: null,
    stanceReachK: 1,
  };
  /**
   * v9s.89：待机 → 移动变体的混合结果。复用同一个对象原地写，
   * 避免每帧给 `stanceCfgNow` 新建一份（该文件对每帧分配敏感）。
   */
  const stanceMix: StanceViewConfig = {};
  const stanceMixArmL: NonNullable<StanceViewConfig['armL']> = {};
  const stanceMixArmR: NonNullable<StanceViewConfig['armR']> = {};

  // 移动惯性倾斜 / 下盘偏航：纯表现层本地状态，不进入 Core / 快照。
  // v9s.93：惯性是**世界空间**的物理滞后 —— 加速度矢量先在世界空间做指数平滑，
  //   再逐帧投影到当前身体前向（启动前倾 / 刹车后仰）。低通与随时间旋转的投影
  //   不可交换：LPF[a(t)·f(t)] ≠ LPF[a(t)]·f(t)（只有 f 恒定时才相等）。旧顺序
  //   把「边加速边转向 / 原地转身」的坐标系旋转本身滤成一次虚假加减速，转身时
  //   前倾拖着 ~200ms 尾巴。侧倾（turnRate × speed）是标量语义、不涉及投影，照旧。
  //
  // 这些量随 `1.0 lower` 一起搬进 `rig/lower-motion.ts`（v0.9.339）：
  // 写的人只有一个（下盘那几段），读的人在上层。散 `let` 过不了文件边界，
  // 收成对象之后「这一层的状态有哪些」变成可执行的定义。
  const motion = createLowerMotion();
  const clock = createLowerClock();
  // v0.9.340：上一帧身体位置与 `lastSpNow` 随足 IK 流水线搬进 `rig/foot-stage.ts`。
  /**
   * v9s.93：首帧把 prevV/prevYaw 初始化为**当前**值，而不是拿 0 去差分。
   * rig 接入一个已有速度的 world（回放 / 测试 / 切场景）时，(v−0)/dt 会算出
   * 一个几百 m/s² 的假脉冲并被 clamp 到 60，靠旧的标量平滑才勉强压住。世界空间
   * 矢量 LPF 之后这级缓冲没了，假脉冲会直接灌进倾角 —— 必须从这里根治。
   */
  /** v9s.93：世界空间平滑加速度矢量（惯性本体，与 bodyYaw 完全解耦） */
  /** 大剑移动拖地：剑尖贴近地面的额外俯角，平滑趋近目标（纯表现，不进 Core） */

  /**
   * v9s.89：待机 → 移动两套姿态按平滑速度比插值，并把主手角度按臂长归一化。
   *
   * 只写与待机不同的字段（`move`），缺省沿用待机值 —— 这样给某个武器加移动变体
   * 只需在配置里写差异项。臂长归一是另一件事：同一组肩角下，手长的角色（老人
   * `armLength` 0.68 vs 默认 0.42）会把手伸到 0.58m 外，端剑像「递出去」。
   * 乘 `armReachRef / armLength` 把角度收回来，各体型的「手到躯干」距离才一致。
   */
  const mixStance = (base: StanceViewConfig | null, moveK: number): StanceViewConfig | null => {
    if (!base) return null;
    const mv = base.move;
    // 臂长归一：只收不放（ratio ≤ 1），默认体型保持 1.0 逐帧不变。
    // 指数 1.6 是实测标定 —— 肩角固定时手到躯干的水平位移 ∝ sin(θ)·臂长，
    // 线性缩放只能收回一半；老人 0.68（ratio 0.617）线性时仍 0.497m，取 1.3 次方落到 0.45 附近。
    const ratio = base.armReachRef
      ? Math.min(1, base.armReachRef / Math.max(armLen, 1e-4))
      : 1;
    const reachK = clamp(Math.pow(ratio, 1.3), 0.4, 1);
    weaponS.stanceReachK = reachK;
    if (!mv && reachK === 1) return base;
    const lerp = (a: number, b: number) => a + (b - a) * moveK;
    stanceMix.blend = base.blend;
    stanceMix.armSwing = lerp(base.armSwing ?? 1, mv?.armSwing ?? base.armSwing ?? 1);
    const ar = base.armL;
    const mr = mv?.armL;
    stanceMixArmL.pitch = lerp(ar?.pitch ?? 0, mr?.pitch ?? ar?.pitch ?? 0) * reachK;
    stanceMixArmL.roll = lerp(ar?.roll ?? 0, mr?.roll ?? ar?.roll ?? 0);
    stanceMixArmL.yaw = lerp(ar?.yaw ?? 0, mr?.yaw ?? ar?.yaw ?? 0);
    stanceMixArmL.elbow = lerp(ar?.elbow ?? 0, mr?.elbow ?? ar?.elbow ?? 0) * reachK;
    stanceMix.armL = stanceMixArmL;
    const al = base.armR;
    const ml = mv?.armR;
    stanceMixArmR.pitch = lerp(al?.pitch ?? 0, ml?.pitch ?? al?.pitch ?? 0);
    stanceMixArmR.roll = lerp(al?.roll ?? 0, ml?.roll ?? al?.roll ?? 0);
    stanceMixArmR.yaw = lerp(al?.yaw ?? 0, ml?.yaw ?? al?.yaw ?? 0);
    stanceMixArmR.elbow = lerp(al?.elbow ?? 0, ml?.elbow ?? al?.elbow ?? 0);
    stanceMix.armR = stanceMixArmR;
    stanceMix.torsoYaw = lerp(base.torsoYaw ?? 0, mv?.torsoYaw ?? base.torsoYaw ?? 0);
    stanceMix.torsoPitch = lerp(base.torsoPitch ?? 0, mv?.torsoPitch ?? base.torsoPitch ?? 0);
    stanceMix.torsoRoll = lerp(base.torsoRoll ?? 0, mv?.torsoRoll ?? base.torsoRoll ?? 0);
    stanceMix.bladePitchDeg = lerp(
      base.bladePitchDeg ?? 0, mv?.bladePitchDeg ?? base.bladePitchDeg ?? 0,
    );
    stanceMix.bladePitchOffDeg = base.bladePitchOffDeg;
    stanceMix.bladeYawDeg = lerp(base.bladeYawDeg ?? 0, mv?.bladeYawDeg ?? base.bladeYawDeg ?? 0);
    return stanceMix;
  };
  /** v8f：本帧分层受击姿态（诊断读数，不进 Core / 快照） */
  let lastHurtPose: HurtPose = emptyHurtPose();
  /**
   * v9s.x：骨盆下沉的跨帧状态（每副骨架一份）。
   *
   * 需求出现 / 消失都要走时间常数 —— 无状态版每帧直接算到位，跨阈值那一帧骨盆瞬移
   * 24mm，读作「身体被砸了一下」。上升快、回正慢，见 `rig-ik.ts` 的两条速率常量。
   */
  const pelvisDropState = { v: 0 };
  /**
   * 接触状态机（第一版：**影子观测**）。相位由「脚相对髋的几何」反解，不与 Core 的
   * 相位抢控制权 —— 两者并排进 `gaitDebug()`，先量差多少再决定怎么接管。
   */
  const contactS = createContactState();
  const contactCfg: ContactConfig = {
    reach: 0.15, liftM: 0.02, swapBack: -0.9, minStanceSec: 0.06,
  };
  /**
   * 下盘所有权状态机（v0.9.299，**影子观测**）。
   *
   * 四态互斥（`stand` / `start` / `move` / `stop`）+ 外层守卫 `air`。`land` 不在里面：
   * 它是 additive 借用（加在已有角度上），和 `posture.sink` 争的是下沉预算，不是所有权。
   *
   * 与 `contactS` 的分工：那个管**单只脚**的支撑 / 摆动，这个管**整体**归谁驱动。
   * 两者都只观测 —— 先让「谁拥有下盘」有个名字，再谈接管求解。见 `rig/lower-owner.ts`。
   */
  const lowerOwnerS = createLowerOwnerState();
  /**
   * v0.9.379 · 步态相位**归 `1.0 lower` 层推进**（`rig/lower-stage.ts` 的 `gaitPhaseS`）。
   * 这里只保留 Core 同名量的读数，给 `phaseDebug()` 做对拍；不再自己推一份。
   */
  let lastCorePhase = 0;
  // v0.9.340：落脚 / 转身的二十来个诊断读数随流水线搬进 `rig/foot-stage.ts`（`state`）。
  /** v8g：移动下沉量的平滑状态（纯表现，帧率无关）→ `motion.crouchSmooth` */
  /**
   * v9s.93：体态随速度的**世界空间**平滑速度矢量（惯性本体，与 bodyYaw 完全解耦）。
   * 低通作用在矢量上，投影每帧即时发生；转身不再被滤成一次虚假的减速反向。
   * 与 `motion.crouchSmooth` 同速率但输入不截断。朝向恒定时与旧的标量平滑逐帧等价。
   */
  // v0.9.341：速度体态的三个量（`postureVX/VZ`、`lastSpeedPosture`）搬进 `rig/spine-state.ts`。
  /**
   * 下盘（骨盆）朝移动方向的连续偏航（v8b）：由身体局部侧向速度驱动、指数平滑。
   * 刻意不用 wrapAngle(moveYaw - bodyYaw) —— 那个角度差在 ±π 处会从 +π 翻到 -π，
   * 引导飞弹（身体朝瞄准、移动方向任意）时就会造成下盘「跨朝向跳变」。
   *
   * `motion.hipYaw` / `lastGaitYaw` / `lastHipYawTarget` / `spinBlend` 四个量
   * 一并搬进 `rig/lower-motion.ts`；这里只留 `prevCoreTime`（它属于帧时钟，
   * 由 `makeGlobals` 写、转身闸门读）。
   */
  /** v9s.45：上一帧的 Core 时间，用来把身体角速度换算到**游戏时间**。
   *  慢放 0.25× 时用渲染帧 dt 算，角速度只有常速的 1/4，闸门会半开（抖动根因）。 */
  let prevCoreTime = -1;

  // ==========================================================================
  // [6/9] 逐帧状态 —— 各层 state 的**实例**（`createXxxState()` 的返回值）
  //       状态结构随层搬进了 `rig/*.ts` / `anim/*.ts`，这里只放实例。新增状态照旧
  //       放本段，并在声明处写清「谁写、谁读、何时归零」。本段已无裸的跨帧 `let`
  //       （v0.9.3xx 把 `lastStretch` / `impactPulse` 收进 `OverlayState` 之后）。
  // ==========================================================================

  // ---- v9n 停步收相状态（纯表现层，不进 Core / 快照）----
  /**
   * 2026-11-15 随 `locomotion` 族搬进 `anim/locomotion-stop.ts`：结构、工厂、
   * 那段门控逻辑全在那边，这里只留一个实例（`stepStopYawDigest`、惯性层、
   * 调试读数都还要读写它）。
   */
  const stopS = createStopSettleState();
  /**
   * v0.9.301 · 起步窗口（静止 → 有速度的前 0.5s）。
   *
   * 这一段存在的理由只有一条读数：起步 40 帧里 `plantReach` 冲到 2.30 腿长 ——
   * 锚点还站在起跑点，身体已经冲出去 0.9m，IK 却仍按 1.0 权重宣称钉住。
   * 窗口里把 IK 权重从 0 升到 1（FK 自洽：加速段支撑脚后移与身体前进同源于
   * 同一个速度），窗口结束时已满权重，交还没有台阶。状态逻辑在
   * `anim/locomotion-start.ts`，这里只留实例与结果。
   */
  const startS = createStartWindowState();
  /** 每帧输入：预分配一份逐帧写字段，热路径不 new */
  const stopSettleIn: StopSettleInput = {
    dt: 0, attacking: false, speed: 0, knockActive: false,
    realDrive: { speed: 0, phase: 0, localForward: 0, localRight: 0, stride: 0 },
    drive: { speed: 0, phase: 0, localForward: 0, localRight: 0, stride: 0 },
    cfg: gaitCfg, moveSpeed, legLength: v.legLength,
    gaitPhase: 0, stride: 0, velX: 0, velZ: 0, grounded: true,
    corePhase: 0, coreStanding: false,
    dirF: 1, dirR: 1,
  };
  /** 移动接管的每帧输入（同上，预分配） */
  const takeoverIn: MoveTakeoverInput = {
    dt: 0, phase: 'idle', inStop: false, realSpeed: 0,
    realDrive: { speed: 0, phase: 0, localForward: 0, localRight: 0, stride: 0 },
    cfg: animCfg.attack.moveTakeover, gaitCfg, moveSpeed, legLength: v.legLength,
    grounded: true, dirF: 1, dirR: 1,
    gaitPose: {
      legR: { pitchX: 0, rollZ: 0, kneeX: 0 },
      legL: { pitchX: 0, rollZ: 0, kneeX: 0 },
      pelvisX: 0, pelvisY: 0, pelvisRoll: 0, sideLean: 0,
      armR: 0, armL: 0, strafe: 0, backward: 0,
    },
  };
  // v0.9.341：`chestYaw` 搬进 `rig/spine-state.ts`。

  // ---- v9p：停步惯性 / 攻击相位基准（全部纯表现，不进 Core / 快照）----
  /**
   * v9s.41 / v9s.142 · 攻击跨步的记账（步序、起点相位、段间步幅过渡）。
   * 2026-11-15 随 `locomotion` 族搬进 `anim/locomotion.ts` —— 状态跟着逻辑走，
   * 这里只留一个引用（外部还要读 `attackStepIndex`：跨步姿态与验收读数）。
   */
  const gaitAsmS = createGaitAssembleState();
  /** 每帧装配输入：预分配一份逐帧写字段，热路径不 new */
  const gaitAsmInput: GaitAssembleInput = {
    realDrive: { speed: 0, phase: 0, localForward: 0, localRight: 0, stride: 0 },
    attacking: false, attackId: -1, attackProgress: 0, attackBlend: 0, attackLunge: 0,
    prevStride: 0, strideCfg: animCfg.stride, dtw: 0,
  };
  // v0.9.342：跨步位移（`stepZ/stepX/stepDip`）随 `2.0 combat` 搬进 `CombatStageState`。

  /** v9s.54：胡子驱动用的上一帧读数（仅带胡子造型时有意义）。
   * 存的是**角色局部**的前 / 右速度分量和朝向角 —— 世界速度投影到局部，
   * 转身时纵向分量不会因为「人转了个方向」凭空产生一次假加速。
   */


  // ---- v9s.55 · 待机斜跨站姿（纯表现层状态，不进 Core / 快照）----
  /** 斜跨参数（配置缺省 = null，整层关闭，几何逐字节回到旧待机） */
  const idleCfg = idleStanceConfig(gaitCfg);
  /** 权重 / 计时 / 下沉 / 侧移 / 胯偏航收在 `posture` 族里（`anim/posture.ts`） */
  const postureS = createPostureState();

  // ---- v9s.22 squash & stretch 状态（纯表现，不进 Core / 快照）----
  /**
   * v0.9.345：两个跨帧量收进 `OverlayState`（`rig/overlay-stage.ts`）。
   *
   * 它们每帧**整体赋值**（`ov.stretch = smoothStretch(...)`），裸 `let` 过不了文件边界 ——
   * deps 捕获的是引用，赋新对象之后外部读到的还是上一帧那份。这是 `startWin` 踩过的坑，
   * 所以先把它们对象化，再让 `2.9` 搬走。诊断读数与 `getStretch` 都改读这个对象。
   */
  const overlayS = createOverlayState();
  /**
   * v9s.137 · 手部 / 腕部状态组（v0.9.342 起定义在 `rig/combat-state.ts`）。
   *
   * 腕部滞后、副手握点、上一帧手臂角度是同一条链上的一串量：解算顺序是
   * 「副握点 → 腕部滞后 → 肩/肘」，任一环的缓存值都要留给下一帧。
   */
  const handS: HandState = createHandState();

  // 挥击跨帧状态：初始化与收招复位共用一张表（`anim/swing-state.ts`）。
  const swingS = createSwingState();
  /**
   * v0.9.333 · 剪辑标记的**两条扫掠轨迹**（机制见 `core/clip-marks.ts`）。
   *
   * 为什么是两条而不是一条：战斗层与派生招的进度口径不同（`posePhaseU(combat)` 对
   * `link.progress`），共用一个游标会互相 reset。两条各自独立，跨过的标记投进同一条队列。
   *
   * 队列**只装名字**：动画层不知道谁会消费，消费者也不知道标记写在第几帧。
   * 现在还没有认领方（音效 / 技能事件都还没接），所以由 `takeClipMarks()` 取走；
   * 没人取时按上限丢弃并计数 —— 「忘了接」要能看出来，而不是无声堆积。
   */
  const markSweeps = { combat: createMarkSweep(), link: createMarkSweep() };
  const markQueue: FiredMark[] = [];
  let markOverflow = 0;
  const MARK_QUEUE_MAX = 64;

  function enqueueMarks(track: FiredMark['track'], list: readonly ClipMark[]): void {
    for (const m of list) {
      if (markQueue.length >= MARK_QUEUE_MAX) {
        markOverflow += 1;
        continue;
      }
      markQueue.push({ track, t: m.t, name: m.name, value: m.value });
    }
  }

  /**
   * v9s.137 · 派生招（link）剪辑状态组。
   *
   * 派生招不进 `combat.phase`（`combatPoseW` 恒为 0），所以它需要自己的一套权重与
   * 调试读数，否则剪辑里写的剑身角度会被待机仰角顶掉。这组量与 `SwingState` 分开：
   * 它们是**两条并行的姿态来源**，合并会掩盖「同一帧两个来源取 max」这个关键语义。
   */
  type LinkClipState = {
    /**
     * v9s.129 · 派生招剪辑的剑身权重 0..1（0 = 无派生招姿态）。
     *
     * 剑身仰角反解（`applyBladeTarget`）只认 `combatPoseW`，于是剪辑里写的 bladePitch
     * 会被待机仰角顶掉 —— 手臂在挥、剑却钉在固定角度，读起来没张力。这里给派生招
     * 一条独立权重，反解时取两者最大值。
     */
    linkBladeW: number;
    /** v9s.129：本帧实际采样的派生招剪辑（调试 / 验收用，实例内、不被同屏 NPC 覆盖） */
    linkDbgKind: string;
    linkDbgT: number;
    linkDbgW: number;
    linkDbgBladePitch: number | null;
    /** v9s.129：剑身反解调试读数 */
    bladeDbg: { wBlend: number; e: number; chain: number; mountX: number };
    /** v9s.131：副手（盾）反解读数 —— mountX 是挂点角，chain 是手臂链俯仰 */
    offBladeDbg: { mountX: number; chain: number; wBlend: number };
  };

  const linkS: LinkClipState = {
    linkBladeW: 0,
    linkDbgKind: '',
    linkDbgT: 0,
    linkDbgW: 0,
    linkDbgBladePitch: null,
    bladeDbg: { wBlend: 0, e: 0, chain: 0, mountX: 0 },
    offBladeDbg: { mountX: 0, chain: 0, wBlend: 0 },
  };
  /** v9s.170：按武器 id 读档案；表里没有的武器 = 缺省性格（近战 / 有刃 / 无盾）。 */
  const traitsOfWeapon = (w: string | null | undefined): WeaponTraits =>
    (w && weaponTraits?.[w]) || DEFAULT_WEAPON_TRAITS;
  /** 哪些武器走「平板盾」反解 —— 由档案的 `shield` 声明，不认武器 id。 */
  const shieldWeaponSet = new Set<string>(
    Object.keys(weaponTraits ?? {}).filter((w) => weaponTraits![w].shield),
  );
  /**
   * 有刃的武器。表缺省 = 不限制（与旧版「只排除 staff / bow」等价）；
   * 给了表就严格按 `blade` 判定。
   */
  const bladeWeaponSet = weaponTraits
    ? new Set<string>(Object.keys(weaponTraits).filter((w) => weaponTraits[w].blade))
    : null;
  /**
   * v0.9.325 · 挂点档案查表器。
   *
   * 以前这里是五个函数、四份 `if (w === 'greatsword')` 副本，还靠注释互相提醒
   * 「与 applyMountPose 的 rp 保持一致」。现在一张表，由语义（traits）推出，
   * 见 `rig/weapon-mount.ts`。加武器不改这里。
   */
  const mountProfile = createMountLookup(mountCfg, traitsOfWeapon, weaponView);
  /** v9s.131：盾面反解用的临时量（每帧复用，不分配） */
  const _sqFollow = new THREE.Quaternion();
  const _sqTarget = new THREE.Quaternion();
  const _sqWrist = new THREE.Quaternion();
  const _sqUpper = new THREE.Quaternion();
  const _sqTilt = new THREE.Quaternion();
  /** v9s.150：盾面侧旋（绕世界 Y）的临时四元数 */
  const _sqSweep = new THREE.Quaternion();
  /** v9s.169：盾面「跟随小臂」与「绕法线滚转」的临时量 */
  const _svArm = new THREE.Vector3();
  const _svZ = new THREE.Vector3(0, 0, 1);
  const _sqRoll = new THREE.Quaternion();
  const _svFwd = new THREE.Vector3();
  const _svUp = new THREE.Vector3(0, 1, 0);
  const _svSide = new THREE.Vector3();
  /**
   * v0.9.394：腕部第 3 轴的临时量。
   *
   * `_svLocalY` 是 `hand` 的**局部** +Y（骨长轴的负向）—— 复用它转手就是旋前 / 旋后。
   * 不复用 `_svUp`：那个代表「世界 Y」，语义不同，有人改它会串到盾面的侧旋上。
   */
  const _svLocalY = new THREE.Vector3(0, 1, 0);
  const _sqSpin = new THREE.Quaternion();
  /**
   * v0.9.395：grip 层「安装 × 动画」分层的临时量。
   *
   * `_svX` 是 grip 的局部 +X（刀身厚度方向）—— `bladeTilt` 绕它转 = 刀尖前后压。
   * `_svLocalY` / `_svZ` 分别对应 `bladeTwist`（绕长轴）与 `bladeYaw`（外撇）。
   * 三个轴与 euler 的 `rotation.set(x, y, z)`（order XYZ）一一对应，所以
   * `q_anim` 在 tilt = 0 时与旧 euler 逐位相同。
   */
  const _svX = new THREE.Vector3(1, 0, 0);
  const _qGripAnim = new THREE.Quaternion();
  const _qGripInstall = new THREE.Quaternion();
  /**
   * v0.9.395：`bladeTilt` 的**调试偏置**（rad，恒 0 = 逐帧不变）。
   *
   * 与 `handS.wristSpin` 同一个用途：通道已开、剪辑还没写，实机要拨一个角度才能
   * 判断「武器与手掌的俯仰差」是不是想要的东西。不做成剪辑通道的默认值，
   * 是因为它不该进数据 —— 它只是验收用的旋钮。
   */
  const gripDbg = { tilt: 0 };
  const _smBasis = new THREE.Matrix4();
  const _seTmp = new THREE.Euler();
  /**
   * v0.9.397：主手挂点「链俯仰」的两种口径（诊断 + 开关）。
   *
   * 旧口径是**欧拉分量和**（`躯干 total.x` + 肩 x + 肘 x），新口径是**腕的世界俯仰**
   * （`wrist.matrixWorld` 的 YXZ 分解 x）。两者只在「全部是纯俯仰」时相等；一旦躯干
   * 或手臂带扭转，前一段的 yaw 会把后一段的俯仰轴转走，分量和就不再是几何角。
   *
   * `mode` 缺省仍是 `'euler'`。**`'quad'` 试过，被否决**（v0.9.398）：用 YXZ 分解
   * 取腕的世界俯仰，在「举顶」这种腕 yaw 很大的姿态下会选到另一支 —— 大剑段 3
   * 起手实测 `chainNew = −24.2°`，而正确补偿量是 `−156.4°`，剑身从 87.2° 掉到 −44.4°
   * （剑尖从头顶 1.89m 掉到 0.43m）。换成 swing-twist 绕 X 分解同样不稳定（跳 15°→178°）。
   * 结论：`chain` 是**欧拉体系的产物**，腕的姿态里 yaw 占主导时不存在等价的标量。
   */
  const bladeSolveDbg = {
    mode: 'euler' as 'euler' | 'quad',
    e: 0, chainOld: 0, chainNew: 0,
    /** 本帧实际剑身世界仰角（`readBlade` 量出来的，非意图值） */
    actual: 0,
  };
  const _seWrist = new THREE.Euler();
  // v0.9.341：`6.6` 挂点约束的临时量随该段搬进 `rig/spine-stage.ts`。
  /** 挂点约束的逐帧读数（`socketDebug` 暴露；解算为零时也保留上一帧的值） */
  const socketS = { rule: 'free' as string, w: 0, devDeg: 0, target: false };
  // 本帧整体转体（rootYaw + spinYaw）已并入 `swingS.lastRootTurn`。

  // ---- v8c 程序动画分层状态（全部纯表现，不进入 Core / 快照）----
  const combatS = createCombatLayerState();

  /**
   * 质心平衡：**一帧延迟**的重心反馈回路。
   *
   * 本帧末尾量出质心偏向哪边（`lastBalance`），下一帧把骨盆往回收一点（`balanceShift`）。
   * `balanceBodyX/Z` 是上一帧的躯干位置，用来差分出水平速度 —— 同一个回路里的几个缓存，
   * 放在一起才不会出现「清了其中两个、忘了第三个」这类改一半的 bug。
   */
  const balanceS: BalanceState = {
    lastBalance: null, balanceShift: 0, lastLatDeficit: 0,
    balanceBodyX: NaN, balanceBodyZ: NaN,
  };

  const driveS: GaitDriveState = {
    lastDrive: { speed: 0, phase: 0, localForward: 0, localRight: 0 },
    dirDriveF: 1, dirDriveR: 1,
    dirSignF: 1, dirSignR: 1, signHoldF: 0, signHoldR: 0,
    lastLegs: { lp: 0, lr: 0, rp: 0, rr: 0 },
  };

  /**
   * 帧时钟在 `rig/lower-motion.ts` 的 `LowerClock` 里（`localTime` = 不传 coreTime 时
   * 单测用的累加器，`lastNow` = 本帧 Core 时间，诊断 `remaining` 用）。
   */

  /**
   * 跳跃 / 落地蓄力缓冲的**事件检测**（v9s.142：从 `update()` 整段搬出，验证拆函数范式）。
   *
   * 只检测 grounded 边沿、只写 `pulseS`，不改任何 Core 状态 —— 所以可以放心按「输入
   * （c.grounded / c.velocity.y）+ 时钟（now）→ 脉冲状态」来读。落地那一帧 Core 已经把
   * velocity.y 置 0，冲击强度必须取上一帧记下的 `pulseS.prevVy`。
   *
   * @param now 游戏时间（Core 的 world.time；单测没传 coreTime 时是本地累加值）
   * @returns 本帧脉冲强度 0..1（0 = 无缓冲），供姿态层叠加
   */
  function stepLandPulse(c: CharacterState, now: number): number {
    const landCfg = animCfg.landing;
    // ---- v8c 跳跃 / 落地蓄力缓冲：只检测 grounded 边沿，不改任何 Core 状态 ----
    if (!landCfg.enabled) {
      pulseS.pulseKind = 'none';
      pulseS.pulseStrength = 0;
    } else if (pulseS.prevGrounded && !c.grounded) {
      // 起跳瞬间的预备下蹲（「蓄力」），强度可热调到 0 只保留落地缓冲
      pulseS.pulseKind = 'jump';
      pulseS.pulseStart = now;
      pulseS.pulseDuration = landCfg.anticipationDuration;
      pulseS.pulseStrength = Math.max(0, landCfg.jumpAnticipation);
      pulseS.pulseCompress = 0.32;
    } else if (!pulseS.prevGrounded && c.grounded) {
      pulseS.pulseKind = 'land';
      pulseS.pulseStart = now;
      pulseS.pulseDuration = landCfg.duration;
      pulseS.pulseStrength = landingImpactScale(pulseS.prevVy, landCfg);
      pulseS.pulseCompress = landCfg.compressRatio;
      pulseS.lastImpactVy = pulseS.prevVy;
    }
    // 复位会把 world.time 归零：时间倒退时作废当前脉冲，避免负进度
    if (now < pulseS.pulseStart) {
      pulseS.pulseKind = 'none';
      pulseS.pulseStrength = 0;
    }
    pulseS.prevGrounded = c.grounded;
    pulseS.prevVy = c.velocity.y;
    return pulseValue(
      now, pulseS.pulseStart, pulseS.pulseDuration, pulseS.pulseStrength, pulseS.pulseCompress,
    );
  }

  /**
   * 落地 / 起跳的压缩脉冲：一次脉冲的**时间窗 + 形状**。
   *
   * 这几个量必须同时写（起点、时长、强度、压缩比、类型），少写一个就会出现「脉冲在跑
   * 但强度还是上一跳的」这类跨事件串味 —— 它们描述的是同一次事件，收进对象后
   * `pulseS.pulseKind` 就能断言这一组是完整的。
   */
  type PulseState = {
    pulseKind: 'none' | 'land' | 'jump';
    /** 脉冲起点（Core 时间，秒） */
    pulseStart: number;
    pulseDuration: number;
    pulseStrength: number;
    /** 压缩比（0..1，越大蹲得越深） */
    pulseCompress: number;
    /** 触发落地时读到的落地前垂直速度（m/s，负 = 下落；诊断用） */
    lastImpactVy: number;
    /**
     * 上一帧的 grounded / velocity.y —— 边沿检测的唯一依据。
     * 落地那一帧 Core 已经把 velocity.y 置 0，冲击强度只能取上一帧记下的值，
     * 所以这两个量是脉冲的**输入**，跟着脉冲状态一起放（不再散在 update 里当裸 let）。
     */
    prevGrounded: boolean;
    prevVy: number;
  };

  const pulseS: PulseState = {
    pulseKind: 'none', pulseStart: 0, pulseDuration: 0,
    pulseStrength: 0, pulseCompress: 0.3, lastImpactVy: 0,
    prevGrounded: true, prevVy: 0,
  };

  /**
   * 按武器设置握持挂点的 pitch（剑从 +Y 转向 +Z 前方）+ 双手内收。
   *
   * v9s.30：**不在挂点上写 yaw**。欧拉 XYZ 序下 rz 先把长轴从 Y 轴偏出去，
   * 仰角变成 `asin(cos(z)·cos(θ))` —— 上限只有 90° − z，大剑举顶要 92.8° 时
   * 永远差一截（实测 78°）。外张改由 grip 的外撇角承担（那是刀身自己的坐标系，
   * 只把刀尖推向体侧，不参与仰角），于是 `mount.rotation.x` 单轴即可覆盖全程。
   *
   * v0.9.325：五个数全部来自 `mountProfile(w)`（`rig/weapon-mount.ts`）。
   * 这里原本是五个 `if (w === 'xxx')` 分支 + 一条 `w === 'greatsword'` 的三元。
   */
  function applyMountPose(w: WeaponId): void {
    const d = Math.PI / 180;
    const p = mountProfile(w);
    mountL.rotation.set(p.mainPitchDeg * d, 0, 0);
    mountR.rotation.set(p.offPitchDeg * d, 0, 0);
    // v9s.22：双手武器把武器本体往身体中线挪一点。
    // 方块人肩距 0.6、单臂只有 0.42，武器挂在体外侧时副手永远够不到；
    // 内收之后副手 IK 才可能真正握到柄上（而不是停在臂展处指着刀柄）。
    weaponProps.setOffHandInset(-p.insetX);
  }

  function setWeapon(w: WeaponId): void {
    if (w === weaponS.currentWeapon) return;
    weaponS.currentWeapon = w;
    for (const id of Object.keys(parts) as WeaponId[]) {
      parts[id].right.visible = id === w;
      parts[id].left.visible = id === w;
    }
    applyMountPose(w);
    // 换武器时复位所有一次性道具姿态（弓弦 / 箭 / 法球）
    resetWeaponProps(weaponProps);
    /**
     * v0.9.335：把**所有**武器模型的挂点姿态复位到持握基准。
     *
     * 挂点约束（`6.6 socket`）只对当前武器解算，换走之后那把武器的局部四元数会留着
     * 上一帧的解 —— 它不可见，但逐帧对拍会把它算进骨架树，于是「已经换走」的帧整段
     * 变红，看起来像姿态漂了。复位比「靠下一次 applySheath(0) 顺手写回」可靠：
     * 收纳关闭时那条路径根本不会跑。
     */
    for (const id of Object.keys(parts) as WeaponId[]) {
      parts[id].right.quaternion.copy(partBaseL[id]!.q);
      parts[id].left.quaternion.copy(partBaseR[id]!.q);
    }
    // 躯干偏航的复位由每帧 `1.0 reset`（`rig-base.ts` 的 `upper.ry`）负责，
    // 这里原本还有一句 `upper.rotation.y = 0` —— 它只会影响骨骼、随即被复位覆盖，
    // 却是「谁在写 upper」清单上的第 N 条。删掉，躯干从此只有一个写入点。
  }
  setWeapon('sword-shield');

  /**
   * v9s.95：身体合批 —— 40 多个方块各自一个 drawcall（实测主角 54 个 / 全场景 107 个），
   * 这里把它们烘成一个 SkinnedMesh：每个原 Mesh 当作一根骨，顶点全权重绑自己。
   * 动画层不用改（写的还是那些节点的 position / scale），形状也不变 ——
   * 只是「一个 box 一次画」变成「一具身体一次画」。
   *
   * 武器**不合并**：它要在左右手之间换挂点、按收纳权重单独显隐，
   * 合进去就只能靠权重 0 隐藏，改动面反而更大。每把武器只有 5~7 个零件，
   * 而且同时只显示一把。
   */
  // v9s.112：断肢分段。节点名与 dummy-rig 一致（upper / headPivot / shoulderR,R / hipR,R），
  // 断肢时按段清零蒙皮权重 + 按当前姿态烘静态几何。
  const SEG_NAMES = ['upper', 'headPivot', 'shoulderR', 'shoulderL', 'hipR', 'hipL'];
  const segmentOf = (m: THREE.Mesh): string[] => {
    const out: string[] = [];
    for (let o: THREE.Object3D | null = m; o; o = o.parent) {
      if (o !== m && SEG_NAMES.includes(o.name)) out.unshift(o.name);
      if (o === root) break;
    }
    return out;
  };
  const bodySkin = animCfg.skinMerge === false
    ? null
    : mergeBodySkin(
      root,
      [gripL, gripR],
      new THREE.MeshLambertMaterial({ vertexColors: true }),
      // 挂 pelvis 而不是 root：保持「root 只有一个子节点（骨盆）」这条层级契约
      pelvis,
      4,
      'bodySkin',
      segmentOf,
    );

  // 受击闪色：一次性收集全部 Lambert 材质引用，避免每帧遍历场景图
  const flashMats: THREE.MeshLambertMaterial[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshLambertMaterial) {
      flashMats.push(obj.material);
    }
  });
  const hurtColor = new THREE.Color(hurtCfg.flashColor);
  /**
   * v0.9.343 · 材质桥（`rig/material-fx.ts`）：动画层**唯一**被允许碰材质的地方。
   *
   * 主角只有「受击闪」一路（`tint` 恒 0），假人多了「点我切模式」的专属色余辉。
   * 两副骨架共用同一座桥 —— 差别只在构造时交进来的配色与每帧两路权重。
   */
  const materialFx = createMaterialBridge(flashMats, {
    hurt: hurtColor,
    tint: new THREE.Color(0, 0, 0),
  });

  /**
   * v8f 分层受击：把 solveHurtPose 解出的「一层一个量」写到对应骨骼节点。
   *
   *  - 上半身（upper）：绕腰倾斜 / 侧倾 / 肩部扭转 + 相对骨盆朝受击方向偏移 → 幅度最大
   *  - 骨盆（pelvis）：屁股向后（局部 -Z）+ 整体下沉 + 沿受击方向的小幅重心偏离
   *  - 下盘（lower）：相对骨盆反向补偿，让脚大体留原地；两腿屈膝 + 髋前倾吸收冲击
   *  - 手臂：打腹收拢护住 / 打肩被甩开
   *
   * 「整体重心偏离幅度小于身体反应」由 pose.comShift << pose.upperShift 保证，
   * 两者都随受击力度线性增长。进度全部由 Core 的 hurt.timer / duration 派生，
   * 无本地时间累积，暂停 / 时间缩放下也与逻辑同步。
   */
  function applyHurt(h: HurtState, bodyYaw: number): void {
    const pose = solveHurtPose(h, bodyYaw, hurtCfg);
    lastHurtPose = pose;

    // 上半身：绕腰倾斜（骨架重构后天然绕腰，不再绕脚底掀翻整个人）
    addTorso(torsoPose, pose.upperPitch, pose.upperYaw, pose.upperRoll, 'hurt');
    // v8g：旧版 shift=0.26/0.34 在 knock（大剑重击）时把整个上半身平移约 0.28m，
    // 躯干下沿直接离开骨盆 —— 用户反馈「大剑重击时身体会离开腿」。
    // 诊断量 pose.upperShift 保持原值（比例语义不变），只在写节点时缩放 + 单轴限幅，
    // 让身体反应仍以「绕腰倾斜」为主、位移为辅，躯干始终连在骨盆上。
    const s = clamp(Number.isFinite(hurtCfg.upperShiftScale) ? hurtCfg.upperShiftScale : 1, 0, 1);
    const m = Number.isFinite(hurtCfg.maxUpperShift)
      ? Math.max(0, hurtCfg.maxUpperShift) : Number.POSITIVE_INFINITY;
    // v0.9.336：写**语义槽**（`framePose.torsoShift`），不再直接加在 `upper.position` 上。
    // 直写节点的三处代价：层权重管不到（快照混合只覆盖骨骼的四元数 / 位置，而这笔
    // 写在层内的节点上、下一次 applyPose 也不还原它）、`AnimPose` 的快照里看不见它、
    // 换体型时也没人给它乘系数。落盘统一在 `applyPose()`（`rig/pose-apply.ts`）。
    framePose.torsoShift.x += clamp(pose.upperShiftX * s, -m, m);
    framePose.torsoShift.z += clamp(pose.upperShiftZ * s, -m, m);

    // v0.9.337：闪白改成写**表现通道**（`fx.flash`），不再在这里碰材质。
    // 旧写法 `for (const m of flashMats) m.emissive.copy(...)` 是「动画层直接设置材质」，
    // 它绕开层权重 / 快照 / 跨骨架缩放，也把一件和骨架无关的事焊进了人类体素 rig。
    // 取 `max` 而不是 `+=`：强度是「最强的那一个来源」，不是可叠加的量。
    framePose.fx.flash = Math.max(framePose.fx.flash, pose.flash);

    // 骨盆：整体重心小幅偏离 + 屁股向后 + 下沉（上下半身由层级自动联动）
    // 写语义通道（`hipsP`），不写骨骼 —— 落盘统一在 `flushPelvis()`。
    // `* pelvisScale`：这三笔是 `hurt.*` 的配置米（`comShift` / `drop` 都按标准体型调的），
    // 换体型要等比（`rig/apply.ts` 文件头「口径的第二层」）。
    // 重心偏移 / 后坐 / 下沉 + 下盘反向补偿 + 侧移踉跄：**一整段**在两套骨架间共用
    // （假人 `dummy-rig` 调的是同一个函数），见 `rig/apply.ts` 的 `applyHurtPelvis`。
    applyHurtPelvis(
      pelvisAccum, hipsP, pose,
      motion.hipYaw + postureS.hipYaw, hurtCfg.lowerScale, pelvisScale,
    );

    // 腿屈膝 + 髋前倾吸收冲击；legacy 时这些量恒 0
    addJoint(kneeRj, pose.knee, 0, 0);
    addJoint(kneeLj, pose.knee, 0, 0);
    addJoint(hipRj, -pose.hip, 0, 0, HIP_ORDER);
    addJoint(hipLj, -pose.hip, 0, 0, HIP_ORDER);
    // 手臂左右不对称：命中侧多甩开、对侧收拢护住（base + 半幅 asym）
    editJoint(shR, SHOULDER_ORDER, (e) => { e.x += pose.arm + pose.armAsym * 0.5; });
    editJoint(shL, SHOULDER_ORDER, (e) => { e.x += pose.arm * 0.8 - pose.armAsym * 0.5; });
  }

  /**
   * v0.9.337 · **材质桥**：动画层唯一被允许「碰材质」的地方。
   *
   * 分工：
   *
   * ```
   * 层 / 剪辑（数据）   写 pose.fx.flash（0..1）
   * 本函数（落盘）      emissive = hurtColor × flash
   * ```
   *
   * 为什么值得单开一个函数而不是留一行在 `applyHurt` 里：留在层里就等于
   * 「受击层知道有 `MeshLambertMaterial` 这回事」。换骨架（四足 / 蜘蛛）、换渲染器
   * （PBR / toon），要改的是**这一座桥**，不是受击层。而且「写材质」与「算姿态」
   * 在职责上是两件事：前者是表现，后者是动作。
   *
   * 每帧无条件写：不受击时 `flash = 0`，等价于把上一帧的发光抹掉 —— 这正是旧行为
   * （`applyHurt` 每帧都跑、`solveHurtPose` 在无受击时返回 `flash: 0`）。
   */
  function applyMaterialFx(): void {
    materialFx.apply({ tint: 0, hurt: framePose.fx.flash });
  }

  /**
   * 挥击曲线：蓄势(-1) → 挥出(+1) → 收势(0)。
   *
   * v9s.23：断点从 0.3 / 0.62 提前到 0.22 / 0.50，让「挥出」对齐 Core 的 active 段。
   * 旧断点下 active 结束时（大剑 progress ≈ 0.49）swing 才走到 0.16 —— 判定已经结算、
   * 剑还在半路，真正挥到位发生在 recovery（既无位移也无判定），读起来就是「挥了个寂寞」。
   * 现在 active 末 swing ≈ 0.9，命中那一帧手臂、躯干、刀光基本同时到位。
   */
  /**
   * v9s.22：把 squash & stretch 姿态写进骨骼。
   *
   * v9s.95 起**只写缩放，不写任何 position**：
   * 骨长由 `boneU/boneL`（手臂 / 腿）与 `torsoBone[i]`（躯干）的 `scale.y` 表达，
   * 子关节挂在骨节点下面，会自动被带到 `-segLen × s` 的位置 —— 构造时的 position
   * 是常量，动画层永不改写。这样「骨长变化」在整条链上天然自洽，武器挂点跟着手走。
   *
   * 横向 `girth` 仍然写在 mesh 上（不挂骨节点）：挂骨会沿链累乘，下段变成 girth²。
   * 于是 mesh 的 `scale.y` 恒为 1 —— 长度全交给父级骨。
   */
  /**
   * v9s.76：两只脚（含鞋）的世界最低点 y。
   *
   * 折角改的是几何，「脚尖有没有插进地里」只能这样量 —— 截图里黑靴子叠在暗背景上，
   * 1cm 的穿插肉眼分不出。只在调试读数里调用（手感面板 / 验收脚本），不进热路径。
   */
  function footMinY(): { footMinYR: number; footMinYL: number } {
    const box = new THREE.Box3();
    const min = (o: THREE.Object3D): number => {
      box.setFromObject(o);
      return Number.isFinite(box.min.y) ? box.min.y : 0;
    };
    commitPose();   // 调试读数可能在帧中途调，先落到真实节点再量包围盒
    root.updateWorldMatrix(true, true);
    return { footMinYR: min(legR.ankle), footMinYL: min(legL.ankle) };
  }

  /**
   * v9s.101：掌心在手骨轴上的偏移（米，正 = 朝肘）。
   *
   * 抓握 IK 的输入是「武器握点」，输出是 `hand` 节点原点 —— 这两点不重合：
   * 方块人的掌块中心在 `hand` 上方 4.5cm，哨兵夹钳的虎口在下方 5.6cm。
   * 不补这一项，手就是「握在武器旁边」：默认体型掌心压着柄身、指根悬空；
   * 哨兵则相反，夹钳整个探到柄的另一侧。
   */
  const palmOff = ((): number => {
    const v = style?.handGripOffset;
    if (Number.isFinite(v)) return Number(v);
    if (sentinel) return -0.056;
    // v9s.275：蛙人掌块薄（0.055 高）、指根在掌前方 —— 掌心比人手更贴 hand 原点
    if (frog) return 0.030;
    return 0.045;
  })();

  // v9s.157：`withPalm` / 目标换算 / 解算都搬进 `arm-grip.ts` ——
  // 它们原来在副握与抓握两处各抄一份，v9s.94 / .95 / .101 三次 bug 都出在这段样板里。
  /** 探针复用的目标对象（握点滑动一帧要探十几次，别再分配） */
  const _gripProbe: ArmTarget = { t: { x: 0, y: 0, z: 0 }, dist: 0, aim: 0 };
  const _probeWorld = new THREE.Vector3();

  /**
   * v9s.22：副手握持 —— 左臂两骨 IK 到武器柄上的副握点。
   *
   * 旧版大剑的「双手持握」只是给左臂写死两个角度（`rotation.x = both + 0.06`、
   * `rotation.z = 0.38`），左手和剑柄之间没有任何几何关系，所以永远握不住：
   * 实测左肩到柄上副握点 0.7 m，而单臂只有 0.42 m —— 差了一倍还多。
   *
   * 现在反过来解：先取柄上副握点的**世界坐标**，转进上半身局部空间，
   * 再用两骨 IK 反解左肩 / 左肘角度。够不到时按 `twoHandMaxStretch` 把骨长
   * 按需拉长（体积守恒收细），而不是硬钳制 —— 手会真的贴在柄上。
   *
   * `root` 需要先刷新世界矩阵（调用方负责），否则读到的是上一帧的柄位置。
   */
  /**
   * IK 之后把骨骼结果**收回语义槽**。
   *
   * 4.x 的手臂 IK（副握 / 抓握）在骨骼上做物理修正 —— 与 `rig-ik.ts` 改骨盆同构。
   * 区别在于骨盆没有语义槽参与后续写入，而手臂每帧都会被 `applyPose()` 覆盖：
   * 不回写的话，下一次 `commitPose()`（`mark` 每层都调一次）就把 IK 结果抹掉，
   * 表现是「副手明明算过却握不到柄上」（实测距离 0.49 vs 阈 0.32）。
   *
   * 回写只搬四元数、不搬欧拉：语义槽的欧拉缓存标脏后按需分解，
   * 免得 IK 写进去的是 `rotation.x` 而语义缓存还是旧值。
   */
  function pullArmFromBones(limb: Limb): void {
    const sh = limb === armR ? shR : shL;
    const el = limb === armR ? elR : elL;
    sh.q.copy(limb.root.quaternion);
    sh.eulerValid = false;
    el.q.copy(limb.joint.quaternion);
    el.eulerValid = false;
  }

  /**
   * 落脚 IK 之后把髋 / 膝收回语义槽 —— 与 `pullArmFromBones` 同一个道理。
   *
   * `rig-ik.ts` 在骨骼上写 `hip.rotation.x/y/z` 与 `knee.rotation.x`（两骨解算的
   * 物理修正，含膝偏转 `kneeYaw`）。腿接了语义通道之后，下一次 `commitPose()` 会用
   * 语义槽的值把它们盖回去 —— 表现是「落脚 IK 明明算了，脚照旧跟着身体滑」。
   *
   * 只搬四元数、不搬欧拉：语义槽的欧拉缓存标脏后按需分解。髋是 `ZYX`，
   * 这正是「缓存必须跟着 order 重算」的那一格 —— 搬欧拉就等于把 order 丢了。
   */
  function pullLegsFromBones(): void {
    hipRj.q.copy(legR.root.quaternion); hipRj.eulerValid = false;
    kneeRj.q.copy(legR.joint.quaternion); kneeRj.eulerValid = false;
    hipLj.q.copy(legL.root.quaternion); hipLj.eulerValid = false;
    kneeLj.q.copy(legL.joint.quaternion); kneeLj.eulerValid = false;
    // 记下膝偏转，供下一帧帧首还原（见 `hipResidualY`）。
    hipYPrev[0] = legR.root.rotation.y;
    hipYPrev[1] = legL.root.rotation.y;
  }

  /** 一侧手臂的语义俯仰链（肩 + 肘）。剑身仰角反解用它，不读骨骼分解值。 */
  function armPitchOf(limb: Limb): number {
    return jointEuler(limb === armR ? shR : shL, SHOULDER_ORDER).x
      + jointEuler(limb === armR ? elR : elL, 'XYZ').x;
  }

  /**
   * 「现在没在握柄」—— 握持读数归零。两个入口共用：权重本身太小（调用方判定），
   * 以及被更高优先级的抓握整条让位（表内判定，见 `ArmTargetSpec.replacesLower`）。
   */
  function clearGrip(): void {
    if (handS.lastGrip.active) handS.lastGrip = { ...handS.lastGrip, active: false, grip: 0 };
  }

  /**
   * 副手持柄：**算出请求，不自己解**（v0.9.349 起）。
   *
   * 以前这个函数直接调 `solveArmReach`，顺序就是「谁是调用行」。现在它只回一条
   * `ArmTargetSpec`，由 `3.x` 段末尾把两套（握持 / 抓握）合成一张表按 `priority` 解 ——
   * 目标怎么来（握点滑动、虚握权重）留在这里，那是语义；几何与顺序不在这里。
   */
  function secondaryGripSpec(weight: number, dt: number, gripY: number): ArmTargetSpec | null {
    // v9s.86：权重归零时**整层不动**。旧版只在 gripPhase 为真时才调用，所以没暴露；
    // 现在待机也要调，而走路 / 收招时权重会落到 0 —— 若继续往下走，`stretch` 那几行
    // 会无条件写骨长与 scale，等于把「松手」变成「手臂被拉长又缩回」。
    if (weight <= 1e-3) {
      clearGrip();
      return null;
    }
    const maxStretch = Math.max(1, mountCfg.twoHandMaxStretch ?? 1.25);
    const maxReach = armLen * maxStretch * 0.99;
    // v0.9.349：这里原本有三行「按世界位置反算肩点」(`shoulderLocal`)，算完从未被读过 ——
    // v9s.157 把目标换算整体搬进 `armTargetOf`（那边自己做 clav 空间减法）之后它就死了。

    /**
     * 「握点滑动」：副握点在柄上是可滑动的。
     *
     * 举剑过顶（windup）时主手离身体很远，固定副握点会超出副手臂展 ——
     * 手就悬在空气里。这里沿柄轴把目标按 0.45 的比例一步步向主手收，
     * 收到可达为止：左手虽然握得偏上，但**始终在柄上**。
     * 这是「双手够不到」和「拉面条」之间的折中，也是真实动画里常用的做法。
     */
    /**
     * 取柄上 gy 处的点，换算成「相对左肩」的向量与距离（局部空间）。
     *
     * v9s.28：shoulder 改成 YXZ 后，`armR.root.rotation.y` 是**最后**应用的水平摆，
     * 而 solveTwoBoneIK 只解 pitch / roll、并假设方位角从「正前方」起算。目标向量
     * 必须先绕 Y 逆旋转 −yaw 转到「未摆臂」的坐标系里，解出的角度再经 yaw 转回去，
     * 手才真的落在柄上。yaw = 0 时逆旋转是恒等变换，旧数据零影响。
     */
    // 读**语义值**：手臂已接语义通道，骨骼上的 `rotation.y` 是四元数分解出来的
    // （多解：YXZ 在 y≈0 时 x/z 有两组等价分量）。yaw 用错会让 IK 的目标点
    // 少转一个角度，手就落在柄外 —— 实测掌心偏移用例直接红。
    const yawComp = jointEuler(shR, SHOULDER_ORDER).y;
    const probeAt = (gy: number): ArmTarget =>
      armTargetOf(armR, mountL.localToWorld(_probeWorld.set(0, gy, 0)), palmOff, yawComp, _gripProbe);

    // 1) 求「需要滑到哪」：从默认副握点沿柄往主手方向滑，直到可达。
    //    v9s.24：每步乘 0.78（旧版 0.45）—— 旧版一次就跳掉 55% 的柄长，握点会在两帧
    //    之间从刀镡直接跳到柄尾，肉眼可见「左手瞬移」。
    let gy = gripY;
    let probe = probeAt(gy);
    if (!Number.isFinite(probe.dist) || probe.dist <= EPS) return null;
    for (let k = 0; k < 18 && probe.aim > maxReach; k++) {
      gy *= 0.78;
      probe = probeAt(gy);
      if (!Number.isFinite(probe.dist) || probe.dist <= EPS) return null;
    }

    // 2) 握点是实体：沿柄滑动有惯性，不能一帧从柄尾瞬移到护手。
    //    平滑之后若仍明显够不到（说明目标本身在移动，追不上），直接跟到位 ——
    //    否则手会永远悬在半路，那比瞬移更难看。
    if (!Number.isFinite(handS.gripSlide)) handS.gripSlide = gy;
    const slideRate = Math.max(0, mountCfg.twoHandSlideRate ?? 9);
    handS.gripSlide += (gy - handS.gripSlide) * (1 - Math.exp(-slideRate * dt));
    // 不做「追不上就直接跳到位」的兜底：平滑值滞后于目标时，手确实会短暂够不到，
    // 但那正是「虚握」—— solveTwoBoneIK 会把手臂解成伸直指向柄，手停在臂展末端。
    // 兜底反而会在手臂到达最高点的那一帧把握点从柄中段瞬移到柄顶，比虚握难看得多。
    const resolved = probeAt(handS.gripSlide);
    const dist = resolved.dist;
    // v9s.101：虚握判定按「握点到肩」算（`dist`），拉伸按「掌心到握点」算（`aim`，在解算里）——
    // 掌心偏移是手掌自己的长度，不该算进「够不够得到」。
    const reach = dist / Math.max(EPS, armLen);
    /**
     * v9s.24：握持权重随臂展比衰减 —— 「够不到就虚握」。
     *
     * 旧版要么把胳膊拉到 maxStretch 倍（细面条），要么手悬在空中（没握住），二选一。
     * 真实动作里副手在过顶那一瞬本来就松，只是手还搭在柄附近。这里用臂展比做
     * 一段平滑过渡：1.0 倍以内握死，到 maxStretch 时松到 twoHandMinGrip。
     * 松手不改变 IK 目标点，只是降低「把手臂拽过去」的权重 —— 于是手停在
     * 手臂自然姿态指向柄的位置，读起来是「虚握」，而不是「脱手」。
     */
    const gripStart = Math.max(1, mountCfg.twoHandGripStart ?? 1.02);
    const gripEnd = Math.max(gripStart + 1e-3, maxStretch);
    const minGrip = clamp(mountCfg.twoHandMinGrip ?? 1, 0, 1);
    const soft = clamp((reach - gripStart) / (gripEnd - gripStart), 0, 1);
    const gripW = 1 - soft * soft * (3 - 2 * soft) * (1 - minGrip);
    // v9s.157：解算（四元数 / 肘留弯 / 骨长拉伸）与抓握 IK 共用 `arm-grip.ts`。
    // v0.9.349：解算本身挪到表里（`solveArmTargets`），这里只交目标与权重。
    return {
      limb: armR,
      priority: ARM_PRIO.grip,
      weight: weight * gripW,
      target: resolved,
      armLen,
      maxStretch,
      alwaysStretch: true,
      yaw: yawComp,
      after: () => {
        pullArmFromBones(armR);
        handS.lastGrip = {
          active: true, dist, gy: handS.gripSlide,
          pitch: jointEuler(shR, SHOULDER_ORDER).x,
          // 肘只有 x 一个自由度，从四元数反算（`rotation.x` 是分解值，且这里是 IK 之后的读数，
          // 语义槽还没跟上 IK 的修正）。纯 X 旋转下 `2·atan2(qx, qw)` 与 `rotation.x` 相等。
          joint: 2 * Math.atan2(armR.joint.quaternion.x, armR.joint.quaternion.w),
          grip: gripW,
        };
      },
      // 抓握满权重时整条让位：手已经从柄上滑到武器上，读数不该还写着「握着」。
      onYield: clearGrip,
    };
  }

  /**
   * 抓握复用的目标对象 —— **一帧两侧手各一个**。
   *
   * v0.9.349：以前是一个 `_grabTarget` 两侧共用。那时解算是「算完立刻解」，
   * 复用安全；现在目标先算、表里后解，共用一个对象会让右手把左手的目标覆盖掉。
   */
  const _grabTargetL: ArmTarget = { t: { x: 0, y: 0, z: 0 }, dist: 0, aim: 0 };
  const _grabTargetR: ArmTarget = { t: { x: 0, y: 0, z: 0 }, dist: 0, aim: 0 };

  /**
   * v9s.94：拔刀 / 收刀时「手去抓」—— 目标是一侧手臂去够武器的当前握点。
   *
   * 和 `secondaryGripSpec` 的差别只有三点，其余（目标换算 / yaw 逆旋转 / 骨长拉伸 /
   * 权重混合）走的是同一套 —— v9s.157 起那份共用实现就在 `arm-grip.ts`，
   * 不再两处各抄一遍：
   *  1. 目标不是「柄上的副握点」，而是**武器原点**（= 手握的位置），左右手通用；
   *  2. 没有握点滑动：抓握只有「够到 / 没够到」，滑到柄中段反而像在摸；
   *  3. 目标是世界坐标随武器一起走（`applySheath` 每帧写），所以中段是「手带着武器」，
   *     不是「武器追着手」—— 后者读起来像被磁铁吸过去。
   *
   * v0.9.349：与副握一样，只算目标、不解算。优先级高于握持，所以表里后解 ——
   * 后解就是覆盖，这正是「抓刀时左手从握柄滑到武器上」的机制。
   *
   * v0.9.351：`replacesLower` 把「抓握占多少、握持退多少」交给表 —— 这里只说
   * 「我是替代性的」。以前是调用方算 `1 − grabW` 再乘进握持权重，于是握持那一段
   * 必须知道抓握的存在与它当前的权重。
   */
  function drawGrabSpec(limb: Limb, targetWorld: THREE.Vector3, weight: number): ArmTargetSpec | null {
    if (weight <= 1e-3) return null;
    const maxStretch = Math.max(1, sheathCfg?.grabMaxStretch ?? 1.18);
    limb.clav.updateWorldMatrix(true, false);
    // 与 `secondaryGripSpec` 同一个理由：读语义 yaw，不读分解值。
    const yaw = jointEuler(limb === armR ? shR : shL, SHOULDER_ORDER).y;
    const aimed = armTargetOf(limb, targetWorld, palmOff, yaw, limb === armR ? _grabTargetR : _grabTargetL);
    // v9s.157：目标换算走 clav 空间（与副握同一处实现，见 `arm-grip.ts`）。
    // 旧版这里换到 chest 空间做减法，等于无视锁骨自己的抬升 / 前送 —— 副手那边
    // 已经因此偏了 4.8cm 并被修掉，抓握是同一个坐标系的同一个错。
    return {
      limb,
      priority: ARM_PRIO.grab,
      weight,
      replacesLower: true,
      target: aimed,
      armLen,
      maxStretch,
      alwaysStretch: false,
      yaw,
      after: () => pullArmFromBones(limb),
    };
  }

  /**
   * v9s.24 · 腕部滞后：把「武器相对手」的自由度解出来，写进 `handL` 语义槽
   * （v0.9.280 之前写的是 `wrist` 骨骼节点，见下）。这一层是「武器像焊在手上」的
   * 直接解药 —— 之前武器只有 mountPitch 一个角度、且是整段线性插值，
   * 手臂怎么动剑就怎么动，没有惯性可言。
   *
   * 为什么现在走语义槽：腕角是**手臂链的末端自由度**，与肩 / 肘同一类东西
   * （「手摆到哪」），不是「武器挂点偏移」。挂在 `wrist` 骨骼上时，任何要读
   * 「手朝哪」的下游（将来的手掌 IK、武器槽位、probe）都得知道骨骼里多一层，
   * 而语义层看不见它。并进 `handL.q` 之后，整条手臂在 `AnimPose` 里是自洽的。
   *
   * 两个输入都来自本帧已经写好的姿态，只做差分，不引入新的时间源：
   *  - 手臂俯仰角速度 → 绕 X 的滞后（挥出时剑落后，收势时甩回来）
   *  - 躯干扭转角速度 → 绕 Z 的横向甩动（腰胯带剑时剑尖「跟不上」的那一下）
   *
   * 符号说明：手臂 rotation.x 增大 = 向下 / 向前挥，此时剑受惯性留在后面，
   * 所以腕角取**负**。躯干向右拧（upper.rotation.y 增大）时剑甩向左侧，取正。
   *
   * `speedRatio` 由调用方给（`frame.lower.speedRatio`，`1.3 hip-yaw` 段算的
   * `speed / moveSpeed`）。v0.9.348 之前它存在 `handS.wristSpeedRatio` 里、由
   * `1.0 lower` 顺手写进去 —— 那是下盘层在写手部状态（`patch-audit` C1）。
   * 现在两个层都只说自己的数，跨层的那个值跟着 `FrameBoard` 走。
   */
  function applyWrist(dt: number, seg: number, speedRatio: number): void {
    /**
     * 落「本帧的腕角」到语义槽。四处调用点共用：分支里不写这一笔，`handL` 会在
     * 帧首复位后停在 identity —— 表现是「换段那一帧手腕突然回正、下一帧又甩回去」。
     *
     * 用 `setJoint`（欧拉覆盖，XYZ）而不是四元数相乘：旧写法是
     * `wrist.rotation.set(pitch, 0, twist)`，默认 order 就是 XYZ，
     * 这一行与它逐位等价 —— 搬迁不许顺手换算法。
     *
     * v0.9.394：`spin`（绕前臂长轴 = 局部 Y）补上第 3 轴。它恒为 0 时这行仍与
     * 旧版逐位相同 —— 本版只开通道，不给它写驱动，所以 golden 一帧不动。
     *
     * `spin` 用**右乘** `Ry`（绕自身局部轴）而不是塞进欧拉 y 分量：XYZ 序的 y 在
     * `pitch` / `twist` 非零时绕的是「父空间 Y 经 Rx 之后」的轴，实测长轴会被带走
     * 0.7°（复合姿态下更多）。右乘 identity 在 `spin = 0` 时是严格恒等。
     */
    const putWrist = (pitch: number, spin: number, twist: number): void => {
      setJoint(hL, pitch, 0, twist);
      if (spin !== 0) {
        hL.q.multiply(_sqSpin.setFromAxisAngle(_svLocalY, spin));
        // q 被直接改写 → 欧拉缓存必须标脏，否则下次 `jointEuler(hL)` 读到的是旧值
        invalidateEuler(hL);
      }
    };
    if (!wristView.enabled) {
      handS.wristPitch = 0;
      handS.wristSpin = 0;
      handS.wristTwist = 0;
      putWrist(0, 0, 0);
      handS.prevArmPitch = jointEuler(shL, SHOULDER_ORDER).x;
      handS.prevTorsoYaw = torsoYaw();
      return;
    }
    // 语义值：与 `applyWrist` 的用途一致（量「本帧姿态摆到哪」，不是量骨骼缓存）
    const pitch = jointEuler(shL, SHOULDER_ORDER).x;
    const yaw = torsoYaw();
    /**
     * 换段那一帧必须重新对齐基准：`attackProgress` 从 1 跳回 0，手臂角度是**瞬变**的，
     * 拿它差分会得到几十 rad/s 的假角速度，腕部会「啪」地甩一下（实测单帧 10°）。
     * 那不是挥击，是换姿势 —— 直接丢掉这一帧的差分，腕角保持不变。
     */
    if (seg !== handS.prevSeg) {
      handS.prevSeg = seg;
      handS.prevArmPitch = pitch;
      handS.prevTorsoYaw = yaw;
      putWrist(handS.wristPitch, handS.wristSpin, handS.wristTwist);
      return;
    }
    // 首帧 / 暂停（dt=0）只做基准对齐：没有时间差就没有角速度，
    // 强行除会得到 Infinity 并把手腕拧成 NaN。
    if (!Number.isFinite(handS.prevArmPitch) || dt <= 1e-5) {
      handS.prevArmPitch = pitch;
      handS.prevTorsoYaw = yaw;
      putWrist(handS.wristPitch, handS.wristSpin, handS.wristTwist);
      return;
    }
    const pitchVel = (pitch - handS.prevArmPitch) / dt;
    const yawVel = wrapAngle(yaw - handS.prevTorsoYaw) / dt;
    handS.prevArmPitch = pitch;
    handS.prevTorsoYaw = yaw;

    const limA = Math.max(0, wristView.maxAngle);
    const limT = Math.max(0, wristView.maxTwist);
    /**
     * 权重随攻击混合系数缩放 —— 这是物理上正确的，不是偷懒。
     *
     * 人拿着重物走路时手腕是**主动锁定**的（握力 + 前臂肌群），几乎不甩；
     * 只有快速挥击、且手臂在主动发力时才会有明显的「剑落后于手」。
     * 不缩放的话，走路摆臂 6.9 rad/s 会解出 15° 的滞后，读起来像「手腕脱臼」。
     *
     * 留 0.15 的底：跑步时剑仍有一点跟随感，不至于完全刚性地钉在手上。
     */
    const gate = 0.15 + 0.85 * clamp(combatS.attackBlend, 0, 1);
    // v9s.24：跑动拖拽不参与 gate —— 它专治「非攻击时剑焊死」：拿重物跑，剑会自然落后。
    const spd = clamp(speedRatio, 0, 1.4);
    const dragRun = -spd * Math.max(0, wristView.runDrag);
    const wantPitch = clamp(-pitchVel * wristView.lag * gate + dragRun, -limA, limA);
    const wantTwist = clamp(yawVel * wristView.twistLag * gate, -limT, limT);
    const k = 1 - Math.exp(-Math.max(0, wristView.rate) * dt);
    handS.wristPitch += (wantPitch - handS.wristPitch) * k;
    handS.wristTwist += (wantTwist - handS.wristTwist) * k;
    putWrist(handS.wristPitch, handS.wristSpin, handS.wristTwist);
  }

  /**
   * 主手 / 副手挂点俯仰（剑身反解的基准），与 `applyMountPose` **同一个来源**。
   *
   * v0.9.325：这两个函数以前是 `applyMountPose` 的复制品，靠注释保证一致 ——
   * 而实测已经不一致（弓的主手挂点 0°、这里返回 6°）。现在都读 `mountProfile`，
   * 不一致就没法发生了。
   */
  function mountBasePitch(w: WeaponId): number {
    return mountProfile(w).mainPitchDeg * (Math.PI / 180);
  }

  function mountOffBasePitch(w: WeaponId): number {
    return mountProfile(w).offPitchDeg * (Math.PI / 180);
  }

  /**
   * v9s.29 · 握刀外撇角（rad，+ = 刀尖偏向角色右侧）。
   *
   * 「刀和小臂完全平行」是纯几何：刀身俯仰被反解到世界水平，而挥击时手臂也几乎水平，
   * 两者共线 → 读起来像手臂加长了一截。真实握刀手腕会外撇 10~20°，刀与小臂成夹角，
   * 既更像「握着」也更容易读出刀身朝向。这里给一个**常量外撇**（各武器可调），
   * 与数据里的 `bladeYaw`（随动作变化的部分）相加。
   */
  function mountCant(w: WeaponId): number {
    return mountProfile(w).cantDeg * (Math.PI / 180);
  }

  /**
   * v9s.25 · 剑身仰角 → 挂点角。
   *
   * 这是「剑尖朝上」这个 bug 的正解：作者在数据里写的是**世界仰角**（0 = 水平），
   * 而骨架看到的是「挂点相对前臂转了多少」。两者差着整条手臂链的俯仰：
   *
   * ```text
   * 仰角 = π/2 − (躯干 + 肩 + 肘 + 腕 + 挂点)
   * ⇒ 挂点 = π/2 − 仰角 − (躯干 + 肩 + 肘 + 腕)
   * ```
   *
   * 旧的 58° 常量只在「手臂自然下垂」时读起来正常；手臂抬到 −80° 时，
   * 剑身只剩 12° 的倾斜，实际几乎竖直 —— 前两段横扫看起来像举着剑站着。
   *
   * 必须放在腕部之后：腕部的滞后角也在这条链上，早一步算会把滞后吃掉一半。
   * 躯干俯仰用 2.1 记下的快照（姿态层刚写完、惯性 / 受击还没叠），
   * 这样受击后仰、跑动前倾仍然会让剑自然跟着身体走。
   */
  function applyBladeTarget(combat: CombatState, torsoPitch: number, dt: number): void {
    const w = combat.weapon;
    if (bladeWeaponSet && !bladeWeaponSet.has(w)) {   // v9s.169：由配置声明有没有刃
      tipLagS.valid = false;
      smear.reset();
      return;
    }
    const leadR = swingS.swingLead === 'R';
    const arm = leadR ? armL : armR;
    const mount = leadR ? mountL : mountR;
    const offArm = leadR ? armR : armL;
    const offMount = leadR ? mountR : mountL;
    // 默认外张（右手 −、左手 +）。v0.9.325：从挂点档案读，不再认武器 id。
    const yawDeg = mountProfile(w).yawDeg;
    const dDeg = Math.PI / 180;
    const baseYawL = -yawDeg * dDeg;
    const baseYawR = yawDeg * dDeg;

    // 外张角度的上限：XYZ 序下 rz 先把长轴从 Y 轴偏出去，仰角变成
    // `asin(cos(z)·cos(θ))` —— 上限只有 90° − |z|。大剑举顶要 92.8°，带 16° 外张
    // 就永远差一截（实测 78°）。这里按当前仰角**收缩**外张：横扫（e≈0）时用满，
    // 越接近竖直收得越小，举顶时正好归零，于是单轴俯仰就能覆盖全程。
    // 收缩只影响「刀尖偏体侧多少」，不影响挥击平面，横扫段逐帧不变。
    const zClamp = (zBase: number, e: number): number => {
      const cap = Math.max(0, Math.PI / 2 - Math.abs(e));
      return Math.sign(zBase) * Math.min(Math.abs(zBase), cap);
    };

    // ---- v9s.55：剑身三通道也要跟着 combatPoseW 淡 ----
    // 手臂 / 躯干 / 骨盆由 blendCombatPose 按权重混合，剑身这几条却是直接写绝对值：
    // 收招时权重已经掉到 0.05，剑还停在剪辑末帧的仰角上，等 w 归零那一帧一步跳回
    // 待机基准 —— 实测剑盾单帧剑身跳 62°、整体带转 20°。这是「结束 Pose 接不上待机」
    // 的最后一处，也是唯一不在姿态交叉淡出覆盖范围内的一处。
    // v9s.129：派生招剪辑也写 `swingBladePitch*`，但它不走 combatPoseW
    //（派生招保持 combat.phase = idle）。取两者最大值，保证「手臂在挥、剑也跟着走」。
    const wBlend = clamp(Math.max(combatS.combatPoseW, linkS.linkBladeW), 0, 1);

    // ---- 主手 ----
    // v9s.32：非攻击帧叠加该武器的持械仰角（例如大剑待机时剑尖压得更低），
    // 攻击帧仍以挥击剪辑的 bladePitch 为准，偏移自然让位。
    const baseE = mountBasePitch(w) + weaponS.stancePitch             // v9s.89：拖地角已删（恒 0），见 patch-audit C5

    const e = swingS.swingBladePitch === null
      ? baseE
      : baseE + (swingS.swingBladePitch - baseE) * wBlend;
    // 刻意**不**把腕角算进补偿链：腕滞后是「剑比手慢半拍」的那一层，
    // 抵消掉它就等于把 v9s24 的白做了（实测剑尖相对手只差 1cm）。这里只抵消
    // 躯干 + 肩 + 肘，让剑停在目标仰角附近，再叠加腕部的甩动。
    // 读**语义**：骨骼的 `rotation.x` 是从四元数分解出来的（YXZ 多解），
    // 在「举顶 + 外张」这种复合姿态下会给出另一组等价欧拉 → 补偿链少算 12°（实测）。
    //
    // v0.9.397：两种口径并存（`bladeSolveDbg.mode`），先量后切。
    //  - `euler`：躯干 total.x + 肩 x + 肘 x —— **分量和**，只在纯俯仰时是几何角；
    //  - `quad` ：腕的**世界俯仰**（`wrist.matrixWorld` 的 YXZ 分解 x）—— 几何角，
    //             不依赖躯干怎么表达，链条中间夹多少扭转都闭合。
    // 后者正是「躯干不必换参数化，只要下游别消费它的欧拉分量」的落点。
    const chainOld = torsoPitch + armPitchOf(arm);
    arm.wrist.updateWorldMatrix(true, false);
    _sqWrist.setFromRotationMatrix(arm.wrist.matrixWorld);
    const chainNew = _seWrist.setFromQuaternion(_sqWrist, 'YXZ').x;
    const chain = bladeSolveDbg.mode === 'quad' ? chainNew : chainOld;
    bladeSolveDbg.e = e;
    bladeSolveDbg.chainOld = chainOld;
    bladeSolveDbg.chainNew = chainNew;
    // v9s.86：待机剑身水平偏转（绕竖直轴）。挥击剪辑没有这一档，攻击期间按
    // `combatPoseW` 线性让位回 0 —— 与仰角 `stancePitch` 被 `swingBladePitch` 顶掉同理。
    const sway = weaponS.stanceYaw * (1 - wBlend);
    mount.rotation.set(Math.PI / 2 - e - chain, sway, zClamp(leadR ? baseYawL : baseYawR, e));
    linkS.bladeDbg = { wBlend, e, chain, mountX: mount.rotation.x };

    // ---- 副手（v9s.26）----
    // 每帧都写：镜头没给 bladePitchOff 时写回默认挂点，收招后不会残留上一击的翻腕。
    // 反解基准按武器几何区分：剑是「长轴 +Y」→ 基准 π/2（0 = 剑水平）；
    // 盾是「法线 +Z」的平板 → 基准 = 默认挂点角（0 = 盾面正对前方），
    // 于是盾猛顶时数据只要写 0，盾面就始终保持朝前，不管左臂前顶到哪个角度。
    const eoRaw = swingS.swingBladePitchOff;
    /** v9s.169：副手是不是平板盾 —— 由配置的 `shieldWeapons` 声明，不再写死武器 id。 */
    const isShield = shieldWeaponSet.has(w);
    const eoBase = mountOffBasePitch(w) + (isShield ? 0 : weaponS.stancePitchOff);
    const eo = eoRaw === null ? null : eoBase + (eoRaw - eoBase) * wBlend;
    const offChain = torsoPitch + armPitchOf(offArm);
    if (isShield) {
      // v9s.131：盾面反解改成**目标姿态**，而不是单轴减法。
      //
      // 旧版把 `shieldPitchDeg`（挂点默认角 70°，本意是「跟着小臂时的相对角」）
      // 当成了「盾面世界角」的基准，于是总俯仰恒等于 70°：攻击时左臂前伸，
      // 盾面实测仰角 −68°（几乎朝地）、yaw 还随手臂外展漂 10~46°，
      // 读起来像拿盾面拍地，而不是盾面朝敌。
      //
      // 现在的目标：法线 = 躯干水平前方、盾板上轴 = 世界上，再按数据叠一点俯仰。
      // 与「跟小臂」的旧姿态按 `wBlend` 做四元数插值 —— w=0 时逐字节等于旧行为。
      const outBase = mountOffBasePitch(w);
      // v9s.169：两个新自由度（缺省 0 → 目标姿态与 v9s.131 完全一致）
      const follow = clamp(swingS.swingShieldFollow * wBlend, 0, 1);
      const needsSolve = eoRaw !== null || follow > 0.001;
      if (!needsSolve || wBlend <= 0.001) {
        offMount.rotation.x = outBase;   // 端点 A：没有数据接管 → 跟着小臂
      } else {
        _sqFollow.setFromEuler(_seTmp.set(outBase, 0, 0));   // 端点 A：跟着小臂
        // 端点 B：盾面朝目标方向。wrist 挂在 upper 之下，取世界四元数前先沿父链
        // 更新一次 —— 祖先姿态本帧刚写完，不会读到上一帧。
        offArm.wrist.updateWorldMatrix(true, false);
        _sqWrist.setFromRotationMatrix(offArm.wrist.matrixWorld);
        _sqUpper.setFromRotationMatrix(upper.matrixWorld);
        _svFwd.set(0, 0, 1).applyQuaternion(_sqUpper);
        // v9s.169：基准前向按 follow 混到「持盾小臂指向」（wrist 局部 −Y → 世界）。
        // 命名对齐见 shield-target.ts：这里的 armR / offArm 是局部 −X 一侧，
        // 角色面朝 +Z 时它是**角色右手（持盾手）**，不是解剖学左手。
        // 解算走纯函数 `solveShieldFwd`（follow=0 时就是「躯干前向压平」的旧行为），
        // 退化时先退回旧行为，再不行就放弃反解 —— 绝不把 NaN 写进挂点。
        if (follow > 0.001) _svArm.set(0, -1, 0).applyQuaternion(_sqWrist).normalize();
        const fwd = solveShieldFwd(_svFwd, follow > 0.001 ? _svArm : null, follow)
          ?? solveShieldFwd(_svFwd, null, 0);
        if (!fwd) {
          offMount.rotation.x = outBase;   // 躯干完全俯平 / 倒立：退回旧行为，不硬算
        } else {
          _svFwd.set(fwd.x, fwd.y, fwd.z);
          _svSide.copy(_svUp).cross(_svFwd).normalize();   // 右手系 x = y × z
          _smBasis.makeBasis(_svSide, _svUp, _svFwd);
          _sqTarget.setFromRotationMatrix(_smBasis);
          // v9s.150：盾面水平侧旋 —— 反解把盾面默认锁在「躯干前方」，
          // 剪辑里的 armYaw / armRYaw / bodyYaw 全被抵消，只靠盾心位移走弧的话
          // 玩家看到的是「朝前不变的平板在横移」。给目标姿态单独叠一个绕世界 Y
          // 的偏航，盾面才会跟着转（默认 0 = 旧行为）。
          //
          // v9s.176 符号与语义（别再照旧注释写数据，方向反过三轮）：
          // 绕世界 **+Y 正转**把 +Z（前方）推向 **+X**；角色面朝 +Z 时 +X 是
          // 角色**左**手侧（持剑手），−X 是角色**右**手侧（持盾手）。所以
          //   shieldSweep **正 → yaw 正 → 左前方**（用户叫它「先左旋」）
          //   shieldSweep **负 → yaw 负 → 右前方**（用户要的「右臂右旋」）
          // 代码里直接把通道当角度用（无负号），上面的语义是实测结论：
          // −0.8→yaw −49°、+0.8→yaw +42°（follow 归零的真 rig 读数）。
          // 旧注释写过「+ = 转向角色右侧」，是反的 —— 照它写数据必然得到镜像，
          // v9s.150 的「撕拉」和 v9s.175 的「先左旋」都栽在这里。
          // 用户锚点：旧版 +40° 被叫「先左旋」、−14° 被叫「往右前」，与上面一致。
          const shieldSweep = swingS.swingShieldSweep * wBlend;
          if (shieldSweep !== 0) {
            _sqSweep.setFromAxisAngle(_svUp, shieldSweep);
            _sqTarget.premultiply(_sqSweep);
          }
          if (eoRaw !== null && eoRaw !== 0) {
            // 数据里的 bladePitchOff：正 = 盾面上仰（0 = 正对前方）
            _sqTilt.setFromAxisAngle(_svSide, -eoRaw);
            _sqTarget.premultiply(_sqTilt);
          }
          // v9s.169：盾板滚转 —— 绕自身法线（局部 +Z）。盾板上轴此前被钉死成
          // 「世界上」，所以永远竖直；这条通道让盾能侧倾挡斜上劈、或下压拍地。
          const shieldRoll = swingS.swingShieldRoll * wBlend;
          if (shieldRoll !== 0) {
            _sqRoll.setFromAxisAngle(_svZ, shieldRoll);
            _sqTarget.multiply(_sqRoll);
          }
          _sqWrist.invert();
          _sqTarget.premultiply(_sqWrist);              // 世界 → 挂点局部
          offMount.quaternion.slerpQuaternions(_sqFollow, _sqTarget, wBlend);
        }
      }
    } else {
      offMount.rotation.set(
        Math.PI / 2 - (eo ?? 0) - offChain, 0,
        zClamp(leadR ? baseYawR : baseYawL, eo ?? 0),
      );
    }
    linkS.offBladeDbg = { mountX: offMount.rotation.x, chain: offChain, wBlend };

    // ---- v9s.29：刃身外撇 + 刃面滚转 ----
    // 两个量都写在 grip（挂点的子节点 = 刀身自己的坐标系）上，而不是挂点：
    //   grip.z = 外撇：刀尖在「手的前方平面」里向体侧张开 → 与小臂形成夹角；
    //   grip.y = 滚转：绕刀身长轴把刃口转到挥击方向。
    // 挂点的 Y 轴是**小臂方向**（手臂前平举时它不朝上），在挂点上写 yaw 会变成
    // 绕小臂转，刀尖在锥面上打转（实测让横扫段仰角多塌 4°）；放在 grip 上才是
    // 「相对手的固定夹角」，不随手臂姿态漂移。
    const cant = mountCant(w);
    // 基准是 0（待机不撇不滚），所以按权重直接缩放即可；w=1 时与旧值完全相同。
    const yawMain = (swingS.swingBladeYaw ?? 0) * wBlend;
    const yawOff = (swingS.swingBladeYawOff ?? 0) * wBlend;
    const twMain = (swingS.swingBladeTwist ?? 0) * wBlend;
    const twOff = (swingS.swingBladeTwistOff ?? 0) * wBlend;
    // 调试偏置只叠主手：副手（尤其盾）不该被这个旋钮带偏，要调副手写 `bladeTiltOff`
    const tiltMain = (swingS.swingBladeTilt ?? 0) * wBlend + gripDbg.tilt;
    const tiltOff = (swingS.swingBladeTiltOff ?? 0) * wBlend;

    /**
     * v0.9.395：grip 层拆成「安装 × 动画」。
     *
     * ```text
     * q_grip = q_anim(每帧：相对手掌的三轴偏转) · q_install(每武器：刀身相对手掌的固定角)
     * q_install = Rz(±cant)                     ← weapons.json 配一次
     * q_anim    = Rx(tilt)·Ry(twist)·Rz(yaw)    ← 剪辑逐帧写
     * ```
     *
     * 旧写法把两者塞进同一组欧拉 —— `Rz(±cant + yaw)`：安装角与动画角在同一个加法里，
     * 改 `cantDeg` 会连带动 `bladeTwist` 的作用面（两者不是一个量，不该相加）。
     *
     * 动画放**外层**（左乘）= 绕手掌轴，就是作者要的「相对手掌旋转」。`tilt = 0` 时
     * `Ry(tw)·Rz(yaw)·Rz(±cant)` 与旧式 `Ry(tw)·Rz(±cant + yaw)` 逐位相同（Rz 同轴可加），
     * 所以两套逐帧 golden 一帧不变 —— 这一版只立结构、开第 3 轴，不改观感。
     */
    const putGrip = (
      g: THREE.Object3D, tilt: number, tw: number, yaw: number, sign: number,
    ): void => {
      _qGripAnim.setFromAxisAngle(_svX, tilt);
      _qGripAnim.multiply(_sqSpin.setFromAxisAngle(_svLocalY, tw));
      _qGripAnim.multiply(_sqSpin.setFromAxisAngle(_svZ, yaw));
      _qGripInstall.setFromAxisAngle(_svZ, sign * cant);
      // copy 而不是 `rotation.set`：末端滞后（v9s.171）会在 quaternion 上留下 x 分量，
      // copy 是整体覆盖，与旧版「x 显式写 0」等价，滞后不会逐帧累积。
      g.quaternion.copy(_qGripAnim).multiply(_qGripInstall);
    };
    // 符号：grip 的 +Z 旋转把刀尖推向 −X（角色左侧），所以右手（+X 侧）外撇取负，
    // 左手取正。写反的话两把刀会向中线内收，双持反而更「合」。
    if (leadR) {
      putGrip(gripL, tiltMain, twMain, yawMain, -1);
      putGrip(gripR, tiltOff, twOff, yawOff, +1);
    } else {
      putGrip(gripR, tiltMain, twMain, yawMain, +1);
      putGrip(gripL, tiltOff, twOff, yawOff, -1);
    }

    // v9s.171：末端点滞后 —— 必须在 grip 的绝对姿态写完之后，读的才是本帧的剑轴
    applyTipLag(w, leadR ? 'right' : 'left', leadR ? gripL : gripR, leadR ? mountL : mountR, dt);
    // v9s.218：背风面抹开（逐顶点形变）。与 tipLag 各管一件事，实验链接里只开这一个。
    smear.apply(w, dt);
  }

  /**
   * v9s.171 · 武器**末端点滞后**的状态与临时量。
   *
   * `point` 存的是「末端点在世界上**上一刻**的位置」（一阶低通的结果），不是角度、
   * 也不是角速度积分 —— 存世界点而不是方向，是想让**平移**也参与滞后：角色跑动时
   * 手整体前移、剑尖晚到，剑身自然向后倾一点；存方向的话匀速跑动会被完全吃掉。
   *
   * 因为存的是位置而不是增量，暂停 / 换武器 / 传送都不会累积出偏移，最多一帧复位。
   */
  const tipLagS = {
    point: new THREE.Vector3(),
    valid: false,
    deg: 0,
    weapon: '' as string,
  };
  const _tlTip = new THREE.Vector3();
  const _tlGrip = new THREE.Vector3();
  const _tlDst = new THREE.Vector3();
  const _tlCur = new THREE.Vector3();
  const _tlAxis = new THREE.Vector3();
  const _tlQ = new THREE.Quaternion();
  const _tlQP = new THREE.Quaternion();
  const _tlQTmp = new THREE.Quaternion();

  /**
   * v9s.171 · 末端点滞后：末端世界点做一阶低通，再把武器**绕握点**转到
   * 「握点 → 延迟末端点」的方向。
   *
   * 为什么绕**握点**而不是剑根或剑心：握点是手的位置，绕它旋转手不动 —— 剑不会脱手，
   * 而离握点越远的点位移越大，于是「末端滞后、根部不动」正是要的形态。
   *
   * 为什么用世界坐标而不是局部角度：滞后要「随运动方向」。世界坐标里既有挥击的转动
   * （末端点绕握点甩出去），也有跑动 / 转身的平移（手整体前移），两者都该让末端晚到；
   * 只看局部旋转角会漏掉平移，只看方向会漏掉匀速跑动。
   *
   * 每帧只改 grip 的 quaternion（在挂点空间左乘）。下一帧 `applyBladeTarget` 会
   * 用 `rotation.set(0, y, z)` 写回绝对值，滞后不会逐帧累积。
   */
  function applyTipLag(
    w: WeaponId, side: 'right' | 'left',
    grip: THREE.Object3D, mount: THREE.Object3D, dt: number,
  ): void {
    const cfg = mountCfg.tipLag;
    const maxRad = ((cfg?.maxDeg ?? 0) * Math.PI) / 180;
    // v0.9.326：「这把武器有没有末端滞后」读它自己的视图片，不再读全局名单。
    const on = weaponView?.[w]?.tipLag === true;
    const part = parts[w][side];
    // 换武器那一帧方向会突变：直接复位，免得第一帧顶着最大滞后角甩一下
    if (tipLagS.weapon !== w) {
      tipLagS.weapon = w;
      tipLagS.valid = false;
    }
    // 收纳中（sheathW > 0）武器被摆到背上，此时再绕握点倒会与收纳轨迹打架
    const off = !cfg || maxRad <= 1e-4 || !on
      || (sheathCfg?.enabled === true && sheathS.sheathW > 1e-3);
    const tipNode = off ? null : part.getObjectByName('bladeTip');
    if (off || !tipNode) {
      tipLagS.valid = false;
      tipLagS.deg = 0;
      return;
    }
    // 本帧刚写完挂点 / 握把姿态，世界矩阵还是上一帧的 —— 上行更新一次（含 bladeTip）
    tipNode.updateWorldMatrix(true, false);
    _tlTip.setFromMatrixPosition(tipNode.matrixWorld);
    _tlGrip.setFromMatrixPosition(grip.matrixWorld);
    _tlCur.subVectors(_tlTip, _tlGrip);
    if (_tlCur.lengthSq() < 1e-8) return;
    _tlCur.normalize();

    if (!tipLagS.valid) {
      // 首帧 / 复位后：末端点直接对齐，不产生滞后跳变
      tipLagS.point.copy(_tlTip);
      tipLagS.valid = true;
      tipLagS.deg = 0;
      return;
    }
    const tau = Math.max(1e-3, cfg.tau ?? 0.05);
    // dt = 0（暂停 / 命中定格）时 k = 0：保持当前滞后，不推进也不复位
    const k = dt > 1e-5 ? 1 - Math.exp(-dt / tau) : 0;
    tipLagS.point.lerp(_tlTip, k);

    _tlDst.subVectors(tipLagS.point, _tlGrip);
    if (_tlDst.lengthSq() < 1e-8) return;
    _tlDst.normalize();
    let ang = _tlCur.angleTo(_tlDst);
    if (ang > maxRad) {
      // 夹到上限：从当前剑轴出发，按「上限 / 实际角」的比例走到滞后方向
      _tlQTmp.setFromUnitVectors(_tlCur, _tlDst);
      _tlQ.identity().slerp(_tlQTmp, ang > 1e-6 ? maxRad / ang : 0);
      _tlDst.copy(_tlCur).applyQuaternion(_tlQ).normalize();
      ang = maxRad;
    }
    tipLagS.deg = (ang * 180) / Math.PI;
    if (ang < 1e-5) return;
    // 旋转轴 = 当前剑轴 × 滞后方向（世界），转到挂点空间再左乘到 grip 上
    _tlAxis.crossVectors(_tlCur, _tlDst);
    if (_tlAxis.lengthSq() < 1e-10) return;
    _tlAxis.normalize();
    mount.getWorldQuaternion(_tlQP).invert();
    _tlAxis.applyQuaternion(_tlQP);
    _tlQ.setFromAxisAngle(_tlAxis, ang);
    grip.quaternion.premultiply(_tlQ);
  }

  // ==========================================================================
  // [7/9] 刀身拖影 —— 已抽到 voxel-rig-smear.ts（逐顶点形变，状态自持）
  // ==========================================================================

  const smear = createBladeSmear({
    mountCfg, parts, weaponView,
    skin: smearSkin,
    attr: smearAttr,
    base: smearBase,
    colorAttr: smearColorAttr,
    colorBase: smearColorBase,
    weights: smearWeights,
    sheathW: () => (sheathCfg?.enabled === true ? sheathS.sheathW : 0),
  });

  /**
   * v9s.23：肩部运动 —— 「肩膀在动」的来源。
   *
   * 旧版 shoulder.position 是常量，手臂抬到头顶时肩点仍钉在躯干侧面上沿，
   * 读起来像「胳膊装在支架上」。真实人体抬手时肩胛会耸起、前送，挥击时
   * 同侧肩还会跟着躯干拧出去。
   *
   * v9s.95：这一层**从位移改成了旋转 + 缩放**，改由锁骨承担：
   *   - 耸起 → `clavicle.rotation.z`（绕胸骨端转，肩点抬 `L·sinθ`）
   *   - 前送 → `clavicle.rotation.y`
   *   - 内收 → 锁骨**变短**（v9s.101 起写 `shoulder.position.x`，不再写 `clav.scale.x`）
   * 原来那套 `shoulder.position.set(baseX, baseY + lift, push)` 是动画位移：
   * 位置不再是常量，任何「按构造位置反解」的逻辑（IK 的肩点、挂点对齐）都得跟着改，
   * 而且位移量不参与旋转，肩点走的是直线而不是弧 —— 抬 4cm 时不明显，放大就穿帮。
   *
   * 位移量到角度的换算用 `asin(d / L)`（L = 锁骨长度），所以**手感量级不变**：
   * `shoulderLift` 仍是「肩点抬多少米」，只是实现换成了转骨头。
   */
  /**
   * v9s.33 / v9s.72 · 把「躯干总角」沿脊柱链拆到 N 个关节。
   *
   * 所有姿态层（步态、攻击、受击、惯性、持械偏移、朝向补偿）都只写 `upper`，
   * 这里在**最后一刻**按权重拆开：世界朝向不变（绕同一竖直轴的旋转可加），
   * 但弯折被摊成一条曲线。因此不需要改任何一条动画数据 —— 这正是
   * 「现有动画数据能适配有腰胸颈骨骼的模型」的原因：数据描述的是总角，不是某根骨。
   *
   * 段数从 2 提到 3 之后，每级折角只有总角的 1/3：接头掀开的楔形缝 ≈ sin(折角) × 深度/2，
   * 直接小一半以上。这是比「加补块盖住」更根本的一层（补块只是让缝看不见，
   * 锥形分配是让缝根本不成立）。
   *
   * 颈段只吃俯仰：头相对躯干反向转 `neck × 总俯仰`，身体压下去时视线仍然平。
   * 扭转留给 gaze（spineS.headYaw），两套来源不打架。
   */
  /**
   * 本帧躯干总角（`anim/torso.ts`）。
   *
   * 从这一版起，**动画层不再把 `upper` 当累加器**：所有「躯干该弯多少」写进这里，
   * `splitSpine()` 读它一次算出每段。`upper` 退回纯骨骼身份 —— 它只是第 0 段。
   *
   * 这不是洁癖：`upper` 双重身份时，「split 之后写 upper」既可能是泄漏（误当总角）
   * 也可能是设计（腰段额外折角），两者长得一样，守卫只能靠手工改期望值放行。
   */
  // v0.9.341：`intendedTorso` / `spineLeak` 搬进 `rig/spine-state.ts`（帧尾守卫要用）。
  /** v9s.34：前馈后的侧向偏移（与纯反馈的差值就是前馈贡献） */
  let lastLateralFf = 0;

  /**
   * 躯干总角 → 每段骨骼（**全骨架唯一的躯干写入点**）。
   *
   * 旧版拆成两个函数（`splitSpine` 摊俯仰侧倾 + 摊一次偏航，`distributeYaw` 再把偏航
   * 重摊一遍），中间夹着若干「split 之后往 `upper` 补一笔」的代码。三件事都是把
   * 「总角」这个值分给几段，分开写只会制造**中间态**：某一刻骨骼上的和既不是总角、
   * 也不是最终分账，任何在这个窗口里读总角的代码都会拿到错的值。
   *
   * 现在一次算完（`solveTorso`），窗口不存在：
   *  - `total.x` / `total.z` 按 `share` 摊（腰 0.58 / 胸 0.42）；
   *  - `waist` 只加第 0 段 —— 「总角之外腰再塌一点」本来就不该让胸跟着走；
   *  - `total.y` 走锚在髋上的累计曲线（v9s.70 的教训在 `spine-chain.ts` 里）。
   *
   * 不分段时 `upper` 就是整根躯干，直接落地（此时 `share = [1]`，`solveTorso`
   * 退化成恒等映射，走同一条路径可以少一个「两种模式」的分叉）。
   */
  function splitSpine(): void {
    solveTorso(torsoPose, torsoPose.waist, lower.rotation.y, spineShare, spineCumul, spineAngleBuf);
    for (let i = 0; i < spineSegs; i++) {
      spineJoints[i].rotation.set(
        spineAngleBuf[i * 3], spineAngleBuf[i * 3 + 1], spineAngleBuf[i * 3 + 2],
      );
    }
    // 颈段只吃俯仰：头相对躯干反向转，身体压下去时视线仍然平（扭转留给 gaze）
    const neck = clamp(spineCfg?.neck ?? 0, 0, 1);
    // 颈段只吃俯仰：身体压下去时头相对躯干反向抬，视线仍然平（扭转留给 gaze）。
    // 写的是**来源**（`headPitch`），不是关节的另一根轴 —— 朝向由 `putHead()` 合成。
    if (neck > 0) { spineS.headPitch -= torsoPose.x * neck; putHead(); }
    // 帧尾守卫的期望值：**各段之和**（总角 + 腰额外折）。
    // 旧版这里只记总角，waist 那一笔靠事后 `intendedTorso.x += waist` 补 ——
    // 等于把尺子改短来让守卫闭嘴。现在摊分器知道 waist，期望值一次说对。
    spineS.intendedTorso = { x: torsoPose.x + torsoPose.waist, y: torsoPose.y, z: torsoPose.z };
  }

  /**
   * v9s.34：本帧躯干「总」角（整条链之和）。
   *
   * **所有需要总角的代码都必须走这里，不要直接读 `upper.rotation`** ——
   * `splitSpine()` 之后 `upper` 只是腰段（其余分给了 `spine1…` / `chest`），
   * 直接读会静默偏小且不报错（v9s.33 实际踩了 5 处）。
   */
  function torsoTotal(): { yaw: number; pitch: number; lean: number } {
    let yaw = upper.rotation.y;
    let pitch = upper.rotation.x;
    let lean = upper.rotation.z;
    if (spineOn) {
      for (let i = 1; i < spineSegs; i++) {
        yaw += spineJoints[i].rotation.y;
        pitch += spineJoints[i].rotation.x;
        lean += spineJoints[i].rotation.z;
      }
    }
    return { yaw, pitch, lean };
  }

  /** 本帧躯干「总」偏航：脊柱拆分后 upper 只剩腰段，读总角必须把胸段加回来。 */
  function torsoYaw(): number {
    return torsoTotal().yaw;
  }

  /**
   * v0.9.311：躯干实际继承到肩的**模型空间俯仰**（rad）。
   *
   * `torsoTotal().pitch` 是各节 `rotation.x` 的算术和 —— 每节各自做一次 YXZ，
   * 躯干扭转时这个和并不等于末端的世界俯仰（偏航把俯仰轴转向侧向）。
   * 手臂要「抵消掉自己继承到的那一份」，所以要的是整条链分解出来的实际角度。
   *
   * `quatInModel` 只乘四元数、不读世界矩阵，因此可以在 `splitSpine()` 刚写完
   * 关节、矩阵还没刷新的时刻调用（3.1 就是那一刻）。
   */
  function torsoPitchInModel(): number {
    const q = quatInModel(chest, root);
    return _torsoEuler.setFromQuaternion(q, 'YXZ').x;
  }
  const _torsoEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  /**
   * v9s.33 · 平衡读数 + 自动配重（每帧末尾，所有姿态层与 IK 都写完之后）。
   *
   * 质点模型（质量按体素比例分配，总量不需要归一化）：
   *   头 0.08 / 胸 0.24 / 腹 0.14 / 骨盆 0.12 / 每臂 0.05 / 每腿 0.15 / 武器 0.04~0.09
   *
   * 支撑面取「着地脚」的脚掌包围盒并集；双脚离地时标记 grounded=false，
   * 分数不参与验收（空中没有支撑面，谈平衡没有意义）。
   *
   * 自动修正只处理**侧向**：把骨盆带着上半身往质心偏的方向挪回几毫米。
   * 前后方向不修正 —— 那要靠跨步（Core 的 lunge / 步态），挪胯拉不回来。
   */
  function updateBalance(c: CharacterState, dt: number): void {
    if (!balanceCfg?.enabled) {
      balanceS.lastBalance = null;
      balanceS.balanceShift = 0;
      return;
    }
    root.updateWorldMatrix(true, true);
    const tmp = new THREE.Vector3();
    const points: BalancePoint[] = [];
    const add = (obj: THREE.Object3D, mass: number, dy = 0): void => {
      obj.getWorldPosition(tmp);
      points.push({ x: tmp.x, y: tmp.y + dy, z: tmp.z, mass });
    };
    const H = v.headSize;
    add(headPivot, 0.08, H / 2);
    // v9s.72：躯干质量按段均摊（总量仍是 0.14 + 0.24 = 0.38）——
    // 否则分段数一变，质心就跟着跳，平衡读数会莫名其妙地动。
    if (spineOn) {
      const per = 0.38 / spineMesh.length;
      for (let i = 0; i < spineMesh.length; i++) add(spineMesh[i], per);
    } else {
      add(torso, 0.14);
      add(chest, 0.24);
    }
    add(pelvis, 0.12);
    add(armR.hand, 0.05);
    add(armL.hand, 0.05);
    add(legR.joint, 0.15);
    add(legL.joint, 0.15);
    const blade = weaponS.currentWeapon ? readBlade(parts[weaponS.currentWeapon].right) : null;
    if (blade) {
      points.push({
        x: (blade.base.x + blade.tip.x) / 2,
        y: (blade.base.y + blade.tip.y) / 2,
        z: (blade.base.z + blade.tip.z) / 2,
        mass: traitsOfWeapon(weaponS.currentWeapon).gripMass,
      });
    }

    // 支撑面：只算着地脚；脚掌按当前体型尺寸扩展
    const footHalfX = Math.max(0.05, (v.limbThickness * 1.15) / 2 + 0.015);
    const footHalfZ = Math.max(0.06, (v.limbThickness * 1.7) / 2 + 0.02);
    let minX = Infinity; let maxX = -Infinity;
    let minZ = Infinity; let maxZ = -Infinity;
    let groundedFeet = 0;
    for (const leg of [legR, legL]) {
      leg.tip.getWorldPosition(tmp);
      // 支撑面始终取**双脚**（含抬起的脚的地面投影）：
      // 走路本来就是单脚支撑 + 另一只脚马上落地，若只算着地脚，支撑框会在一帧内
      // 从两脚宽缩成一只脚，余量读数在 -1 和 +1 之间乱跳，配重会跟着抽。
      // 平衡关心的是「质心会不会掉出两脚之间」，这正是人走路时的约束。
      if (tmp.y <= 0.13) groundedFeet += 1;
      minX = Math.min(minX, tmp.x - footHalfX);
      maxX = Math.max(maxX, tmp.x + footHalfX);
      minZ = Math.min(minZ, tmp.z - footHalfZ);
      maxZ = Math.max(maxZ, tmp.z + footHalfZ);
    }
    if (!Number.isFinite(minX) || groundedFeet === 0) {
      minX = maxX = minZ = maxZ = 0; // 双脚离地：退化支撑面 → grounded=false
    }

    // 用位置差分取实际速度（含 lunge / 击退 / 闪现），velocity 不含 impulse
    let vx = 0; let vz = 0;
    if (Number.isFinite(balanceS.balanceBodyX) && dt > 1e-5) {
      vx = clamp((c.position.x - balanceS.balanceBodyX) / dt, -20, 20);
      vz = clamp((c.position.z - balanceS.balanceBodyZ) / dt, -20, 20);
    }
    balanceS.balanceBodyX = c.position.x;
    balanceS.balanceBodyZ = c.position.z;

    const res = solveBalance(points, { minX, maxX, minZ, maxZ }, vx, vz, balanceCfg);
    balanceS.lastBalance = res;

    // ---- 自动配重（只处理侧向）----
    if (!balanceCfg.autoCounter) { balanceS.balanceShift = 0; return; }
    const rightX = Math.cos(c.bodyYaw);
    const rightZ = -Math.sin(c.bodyYaw);
    const dx = res.xcomX - res.centerX;
    const dz = res.xcomZ - res.centerZ;
    const lateral = dx * rightX + dz * rightZ;       // + = 质心偏向身体右侧
    // v9s.34：闭环有相位滞后（读脚位 → 挪骨盆 → 下帧脚位再变），
    // 用侧向速度前馈把「lead 秒后的偏移」提前算进来；lead = 0 精确回到纯反馈。
    const latSpeed = vx * rightX + vz * rightZ;
    // 双脚离地时支撑面退化（xcom / center 都是 0），此时的外推没有意义，直接归零
    const lateralFf = res.grounded
      ? feedForwardLateral(lateral, latSpeed, balanceCfg.predLead ?? 0)
      : 0;
    lastLateralFf = lateralFf;
    // 从 45% 半宽就开始轻微配重（不是等到真的踩到边缘才动）：
    // 手臂能贡献的质心位移只有几毫米，早一点、小一点，才不会在边缘突然一抽。
    const latDeficit = Math.abs(lateralFf) - 0.45 * res.halfX;
    balanceS.lastLatDeficit = latDeficit;
    let target = 0;
    if (latDeficit > 0.002 && res.grounded) {
      // 上半身约占体重 60%，平移骨盆 x 米 ≈ 质心移动 0.6x 米；
      // 再乘 0.7 留一点余量，避免「修正过头」反向震荡。
      const gain = 0.7 / 0.6;
      target = -Math.sign(lateralFf) * Math.min(Math.max(0.005, balanceCfg.maxShift ?? 0.045), (latDeficit + 0.002) * gain);
    }
    // 负载加权：偏得越多越急，避免「慢慢挪」追不上快速横移
    const load = Math.abs(lateralFf) / Math.max(1e-4, res.halfX);
    const rate = Math.max(0.1, counterRateFor(balanceCfg.counterRate, load, balanceCfg.counterBoost ?? 0));
    balanceS.balanceShift += (target - balanceS.balanceShift) * (1 - Math.exp(-rate * dt));
  }

  /**
   * v9a：派生招姿态（纯表现）。派生招刻意不进 combat.phase（保持 idle，
   * 才能与引导 / 普通连击正交），所以 applyCombatPose 会直接 return，这里单独叠加。
   *
   * v0.9.332：**全量走数据驱动剪辑**。`view.animation.swing.linkClips` 给出
   * `link.kind → 剪辑 id` 的映射，剪辑与普通连击共用 `pose-clip` 的语义通道格式
   * （躯干拧转 / 骨盆 / 双臂 / 剑身世界仰角 / 刃面滚转）。于是「专门做一个招式动作」
   * = 在 `view.animation.swing.clips` 里写一条关键帧 + 加一行映射，不用改 TS。
   *
   * 这里原本最后还有一条「举盾前撞」的通用程序化兜底（`leanDeg` / `shieldPitchDeg` /
   * `pelvisReach` 三个配置项算出 4 个角度），盾冲与接敌冲锋都落在它上面。它已经烘焙成
   * `ss.shield-charge` / `ds.engage-charge` 两条剪辑：那条曲线的三个拐点（t=0 / 0.3 / 0.7）
   * 正好是分段线性，四帧剪辑**逐位**复现，所以删兜底这件事在画面上是零漂移的。
   *
   * 于是 `2.06 link` 的输入只剩「剪辑 + progress」，姿态的全部作者权都在数据里 ——
   * 想调盾冲前倾多少度，改 JSON，不改代码，也不用再问「这个角度是谁写的」。
   */
  function applyLinkPose(link: LinkState | undefined, combat: CombatState): void {
    if (!link || link.phase === 'idle') {
      // 派生招结束 / 被打断：清游标。下一次进场（哪怕是同一条剪辑）从 0 重扫，
      // 否则「同一招连着放两次」第二次一条标记都收不到。
      markSweeps.link.poll(null, 0);
      return;
    }
    const clipId = swingCfg.linkClips?.[link.kind];
    const clip = clipId ? swingCfg.clips?.[clipId] : null;
    // 没配剪辑 = 不接管（交还基础姿态）。**不**回退到手写角度：那等于同一套动作留两份
    // 实现，数据改了兜底不跟。覆盖由 `tests/link-clip-coverage.test.ts` 锁死。
    if (!clip || clip.keys.length === 0) {
      markSweeps.link.poll(null, 0);
      return;
    }
    const t = clamp(link.progress, 0, 1);
    applyLinkClipPose(clip, combat, t);
    // v0.9.333 · 派生招的进度就是 `link.progress`（windup+active+recovery 已归一化，
    // 单调），与剪辑时间轴 1:1，所以标记位置可以直接按它扫。
    enqueueMarks('link', markSweeps.link.poll(clip, t));
  }

  /**
   * v9s.129 · 把一条 **derived-move 剪辑**按 `link.progress` 采样并写进骨架。
   *
   * 与 `solveSwingPose` 的区别：
   *  - 时间轴直接用 `link.progress`（已是 windup+active+recovery 归一化），不做段间混合
   *    —— 派生招是单段一次性动作，没有「下一段」要过渡；
   *  - 幅度仍乘 `weaponScale × bodyScale`，与普通连击共用同一套全局手感旋钮；
   *  - 写入 `swingBladePitch*` 后把 `linkBladeW` 置 1，让 `applyBladeTarget` 用剪辑的
   *    世界仰角反解挂点（否则剑身会被待机仰角顶住，手臂挥了剑不跟）。
   */
  function applyLinkClipPose(clip: PoseClip, combat: CombatState, t: number): void {
    const sample = samplePoseClip(clip, clamp(t, 0, 1));
    const wScale = clamp(swingCfg.weaponScale?.[combat.weapon] ?? 1, 0, 2);
    const bodyScale = Number.isFinite(swingCfg.bodyScale) ? Math.max(0, swingCfg.bodyScale) : 1;
    const body = wScale * bodyScale;
    const lead: 'R' | 'L' = (clip.lead ?? 'R') === 'L' ? 'L' : 'R';
    const mkArm = (p: number, y: number, r: number, e: number): SwingArm => ({
      pitch: p * wScale, yaw: y * wScale, roll: r * wScale, elbow: e * wScale,
    });
    // 副手通道：数据没写就不接管（大剑的左臂交给握持 IK；双刀两把都要挥则必须写全）
    const hasOff = clipHasChannel(clip, 'armRPitch') || clipHasChannel(clip, 'armRYaw')
      || clipHasChannel(clip, 'armRRoll') || clipHasChannel(clip, 'elbowR');
    const mainArm = mkArm(sample.armPitch, sample.armYaw, sample.armRoll, sample.elbow);
    const offArm = hasOff
      ? mkArm(sample.armRPitch, sample.armRYaw, sample.armRRoll, sample.elbowR)
      : null;
    const dual = traitsOfWeapon(combat.weapon).offHand === 'mirror';
    const pose: SwingPose = {
      yaw: sample.bodyYaw * body,
      rootYaw: sample.rootYaw * body,
      spinYaw: 0,
      pitch: sample.bodyPitch * body,
      roll: sample.bodyRoll * body,
      pelvisZ: sample.pelvisZ * body,
      pelvisX: sample.pelvisX * body,
      armL: lead === 'R' ? mainArm : offArm,
      armR: lead === 'R' ? offArm : mainArm,
      // v9s.166：预览同样吃腿通道，否则试拍的姿势与真机不一致
      legs: clipHasChannel(clip, 'hipR') || clipHasChannel(clip, 'hipL')
        || clipHasChannel(clip, 'kneeR') || clipHasChannel(clip, 'kneeL')
        ? {
          hipR: sample.hipR, hipL: sample.hipL,
          kneeR: sample.kneeR, kneeL: sample.kneeL,
        }
        : null,
      bladePitch: sample.bladePitch,
      bladePitchOff: clipHasChannel(clip, 'bladePitchOff') ? sample.bladePitchOff : null,
      bladeTwist: sample.bladeTwist,
      bladeTwistOff: clipHasChannel(clip, 'bladeTwistOff')
        ? sample.bladeTwistOff
        : (dual ? sample.bladeTwist : 0),
      bladeTilt: sample.bladeTilt,
      bladeTiltOff: clipHasChannel(clip, 'bladeTiltOff')
        ? sample.bladeTiltOff
        : (dual ? sample.bladeTilt : 0),
      bladeYaw: sample.bladeYaw,
      bladeYawOff: clipHasChannel(clip, 'bladeYawOff') ? sample.bladeYawOff : -sample.bladeYaw,
      shieldSweep: sample.shieldSweep,
      shieldRoll: sample.shieldRoll,
      shieldFollow: clamp(sample.shieldFollow, 0, 1),
      lead,
      kind: clip.kind ?? 'link',
      strike: t,
      blend: null,
    };
    // 派生招的整体转体按满权重写（combatPoseW 恒为 0，不能拿它缩放）
    combatStage.writeSwingPose(pose, 1);
    // v0.9.332：**剪辑没写剑身就不接管剑身**。
    //
    // 以前这里是恒 `1`。于是「没配 bladePitch 的剪辑」（盾冲 / 接敌冲锋）会把
    // `swingBladePitch` 写成 0，再拿这个 0 去参与反解 —— 剑瞬间被掰到水平，
    // 而 `bladePitchOff` 也变成非 null，剑盾的盾面还会从「跟着小臂」切到
    // 「目标姿态反解」。两条都是「数据没表态，代码替它表态」。
    //
    // 现在按通道是否真的出现过决定：写过 = 接管，没写 = 留给待机 / 站姿。
    linkS.linkBladeW = clipHasBladeChannels(clip) ? 1 : 0;
    linkS.linkDbgKind = clip.kind ?? '';
    linkS.linkDbgT = t;
    linkS.linkDbgW = 1;
    linkS.linkDbgBladePitch = swingS.swingBladePitch;
  }

  /**
   * v9s.29：读一条刃身的世界几何（刃根 / 刃尖 / 宽面法线）。
   *
   * 法线取武器节点的世界矩阵第一列（局部 X）——模型约定「薄在 X、宽在 Z」，
   * 所以局部 X 就是宽面法线。刃面滚转（`bladeTwist`）转的正是这条法线，
   * 于是「刃口是否迎着挥击方向」可以直接量化，不用靠肉眼猜。
   */
  function readBlade(g: THREE.Object3D | undefined): BladeGeom | null {
    if (!g) return null;
    const b = g.getObjectByName('bladeBase');
    const t = g.getObjectByName('bladeTip');
    if (!b || !t) return null;
    g.updateWorldMatrix(true, false);
    const bp = b.getWorldPosition(new THREE.Vector3());
    const tp = t.getWorldPosition(new THREE.Vector3());
    const ax = new THREE.Vector3().setFromMatrixColumn(g.matrixWorld, 0).normalize();
    return {
      base: { x: bp.x, y: bp.y, z: bp.z },
      tip: { x: tp.x, y: tp.y, z: tp.z },
      normal: { x: ax.x, y: ax.y, z: ax.z },
    };
  }

  // 构造期对 `pelvis.position.y = legLength` 这类写入还在缓冲里，先落一次 ——
  // 首帧渲染之前就可能有人读 `group` 的世界矩阵。
  commitPose();

  // ==========================================================================
  // [8/9] 帧流水线 —— 这一段只剩四个层函数（`1.1 stance` / `2.05 channel` /
  //       `2.06 link` / `2.5 hurt`）与帧首复位。其余全部出闭包：
  //         1.0 lower  → rig/lower-stage.ts      2.0 combat → rig/combat-stage.ts
  //         2.6~2.9    → rig/overlay-stage.ts    3.0 spine  → rig/spine-stage.ts
  //       层之间**靠帧板（`FrameBoard`）交接**，不靠返回值链 —— 所以任何一层都能
  //       单独关权重，而不用改邻居的签名。声明在 [8.5/9] 的表里，`order` 即执行顺序。
  // ==========================================================================

  /**
   * 帧内黑板（v0.9.323）。原先是这里的 `interface PoseFrame` + 一个局部 `const frame`，
   * 只在 `runLegacyStack` 的作用域里活着 —— 段一拆成层就拿不到。
   *
   * 现在提到闭包级、每帧复用（零分配）：`runLower` 帧首赋值输入，`1.x` 层写产出，
   * `2.x` / `3.x` 只读。字段归属见 `anim/frame-board.ts`。
   *
   * 里面分两类，别混：**只读输入**（本帧算出来、若干层都要用，如 `frameDt` 与钳过的
   * `dt` —— 前者暂停时为 0、腕部要冻住，后者下限 1/240、所有平滑用它）与
   * **层间产出**（`drive` / `plantPhase` / `stopChest` …）。跨帧的量不进来：
   * 它们在各自 state 对象里，免得一个值有两个入口。
   */
  const frame: FrameBoard = createFrameBoard();

  /**
   * `1.0 lower` 这一层（v0.9.339 搬到 `rig/lower-stage.ts`）。
   *
   * 这里只做**装配**：把骨骼槽、每帧状态、构造期配置交给工厂，拿回 `runLower`。
   * 依赖清单就是 `LowerStageDeps` 的字段 —— 想在这一层里加一个依赖，得先改那个类型，
   * 抄漏一个编译不过。这正是搬出组合根想要的约束（以前它们是 500 行的隐式闭包）。
   */
  const lowerStage = createLowerStage({
    bones: {
      hipRj, hipLj, kneeRj, kneeLj, shR, shL, elR, elL, hipsJ, hipsP,
      hipOrder: HIP_ORDER, shoulderOrder: SHOULDER_ORDER,
    },
    pelvis: { acc: pelvisAccum, nodes: pelvisOffsetNodes, realPelvis: pelvisReal, realLower: lowerReal },
    cfg: {
      animCfg, gaitCfg, leanCfg, ikConfig, ori, sheathCfg, moveSpeed, pelvisScale, kneeSink,
      legLength: v.legLength, idleCfg, posture,
    },
    st: {
      motion, weaponS, combatS, driveS, stopS, postureS, sinkL,
      gaitAsmS, gaitAsmInput, stopSettleIn, takeoverIn, startS, sheathS, clock,
    },
    frame, framePose,
    mark, landPulse: stepLandPulse, mixStance,
  });
  const runLower = lowerStage.runLower;

  /**
   * 足 IK 流水线（`4.00 ~ 4.06`）—— v0.9.340 搬去 `rig/foot-stage.ts`。
   *
   * deps 的五组就是这一层的依赖清单：骨骼 / 骨盆 / 状态机 / 配置 / io。
   * `getStretch` 是 getter 而非快照 —— `2.9 stretch` 每帧整体重算 `lastStretch`，
   * 传对象会永远读到搬出那一刻的那一份。
   *
   * `callFrameTail` 把 5~6.5 段（平衡 / 呼吸 / 脊柱守卫 / 武器收纳）绕回组合根：
   * 那四件事横跨脊柱与武器，等 `3.0 spine` 自己搬走时再归位。
   */
  const footStage = createFootStage({
    bones: { root, legR, legL, pelvisReal, lowerReal, legLength: v.legLength },
    pelvis: { acc: pelvisAccum, nodes: pelvisOffsetNodes },
    states: {
      footPlant, turnFeet, pelvisDropState, contactS, contactCfg,
      lowerOwnerS, driveS, stopS, combatS, motion,
    },
    cfg: { gaitCfg, moveSpeed, kneeSink, posture },
    io: {
      commitPose, flushPelvis, mark, pullLegsFromBones, fitLowerLeg,
      pose, getStretch: () => overlayS.stretch,
      // `spineStage` 在下面几行才创建 —— 箭头体内引用，调用时已初始化。
      callFrameTail: (f) => spineStage.runFrameTail(f),
    },
  });

  /**
   * `3.0 spine`（`3.x` + 帧尾 `5~6.5` + `6.6` 挂点）—— v0.9.341 也搬出去了。
   *
   * 与 `footStage` 的区别：它的 dpes 里有**一批共享可写状态**（`spineS`）与
   * 一堆工具函数。前者是「2.x 写、3.x 定稿」的中场，后者是三十来个只读入口 ——
   * 传引用即可，逻辑一行没动。
   */
  const spineStage = createSpineStage({
    bones: { root, lower, upper, chest, torso, armL, armR, hp, handLowCorners },
    pelvis: { acc: pelvisAccum, nodes: pelvisOffsetNodes },
    frame,
    pose: { framePose, torsoPose, restPose },
    states: {
      spineS, motion, combatS, weaponS, sheathS, socketS, postureS, swayDbg,
      sheathGripWorldL, sheathGripWorldR,
      getHurtPose: () => lastHurtPose,
      getStretch: () => overlayS.stretch,
    },
    cfg: {
      gaitCfg, ikConfig, leanCfg, mountCfg, sheathCfg, moveSpeed, pelvisScale,
      armLen, legLen, torsoBasePitch, torsoBaseWaist, postureMaxTotal: POSTURE_MAX_TOTAL,
      hunch, posture, breathOn, spineOn, parts,
    },
    tools: {
      addTorso, chestYawFromHip, splitSpine, torsoTotal, torsoPitchInModel, pitchInModelSpace,
      pullArmFromBones, putHead, putHeadLevel,
      applyWrist, applyBladeTarget, secondaryGripSpec, drawGrabSpec, applySheath,
      grabWeight, traitsOfWeapon, mountProfile,
      armTargetOf, solveArmTargets, solveHandFloor, lowestCornerY, updateBalance, breathScale,
      commitPose, flushPelvis, mark,
    },
    footStage,
  });
  const runSpine = spineStage.runSpine;

  /**
   * `2.0 combat`（v0.9.342 搬到 `rig/combat-stage.ts`）。
   *
   * 这一团是「攻击姿态本体 + 它的三个下游」（段间过渡 / 写骨骼 / 弓的两条剪辑），
   * 观感参数全在它们里面 —— 只能整团搬，不能只搬入口壳。
   *
   * 私有状态走 `CombatStageState`（跨步位移 / 基准快照 / 弓过渡）；`swingS` 与
   * `handS` 借用引用，因为 `2.85 shoulder`、腕部、副手 IK 都在写它们。
   */
  const combatStageS = createCombatStageState();
  const combatStage = createCombatStage({
    bones: { shL, shR, elL, elR, hipRj, hipLj, kneeRj, kneeLj },
    pelvis: { acc: pelvisAccum },
    pose: { framePose, torsoPose },
    state: combatStageS,
    shared: { swingS, combatS, weaponS, gaitAsmS, handS, weaponProps },
    cfg: { animCfg, swingCfg, pelvisScale, traitsOfWeapon, mountProfile },
    io: { enqueueMarks, sweepCombat: markSweeps.combat, mark },
  });

  /**
   * `2.6 / 2.7 / 2.8 / 2.82 / 2.88`（v0.9.344 搬到 `rig/overlay-stage.ts`）。
   *
   * 这五层是 v0.9.323 从 `stepUpperOverlays` 拆出来的，拆的依据是「能单独关权重」，
   * 不是分文件 —— 所以搬的时候照族搬。它们是「不需要骨架几何装配的纯姿态叠加」：
   * 只写关节旋转与骨盆累加器，没有任何自持状态。
   *
   * `2.85 shoulder` / `2.9 stretch` **不在这里**：它们各自要动骨架几何
   * （锁骨 `position.x`、四肢骨长与 mesh 缩放），是另一层次的事。
   */
  const overlayStage = createOverlayStage({
    bones: { hipR: hipRj, hipL: hipLj, kneeR: kneeRj, kneeL: kneeLj, shoulderR: shR, shoulderL: shL, hips: hipsJ, legs: { R: legR, L: legL } },
    pose: { torso: torsoPose },
    pelvis: { acc: pelvisAccum, scale: pelvisScale },
    cfg: { anim: animCfg, balance: balanceCfg, stretch: stretchCfg, swing: swingCfg },
    st: { motion, combatS, gaitAsmS, balanceS, sink: sinkL, swingS, overlay: overlayS },
    tools: {
      applyStretch: sk.applyStretch,
      applyShoulder: sk.applyShoulder,
      traitsOfWeapon,
      swingCurve: combatStage.swingCurve,
    },
    mark,
  });

  /**
   * `1.1` · 持械站姿（躯干朝向偏移 + 侧倾）+ 战斗姿态权重推进。
   *
   * v0.9.324：从 `stepUpperOverlays` 拆成独立层。编号 1.1 却排在 1.2~1.7 之后执行 ——
   * 这是历史编号（它原本是「上半身叠加」的第一段），顺序以 `layers` 的 `order` 为准。
   */
  function stepStanceLayer(f: FrameBoard): void {
    const { combat, dt } = f;
    // 2) 战斗姿态覆盖（只在攻击 / 蓄力 / 停顿期间生效）
    //    v9s.29：进出战斗各有一段交叉淡入淡出 —— 先记下「不打这一击时的待机姿态」，
    //    写完战斗姿态后按权重混合，待机 ↔ 起手 / 收招不再单帧换姿势。
    // v0.9.325：远程武器的「蓄力」也算战斗激活。原来的写法是 `weapon === 'bow'`，
    // 与 2.2 段已经在用的 `archetype === 'ranged'` 是同一件事的两种写法 —— 保留 id
    // 的那两处只说明它们漏改了。现在统一读档案，加第二把弓不用再找一遍。
    const combatActive = combat.phase !== 'idle'
      || (combat.charging && traitsOfWeapon(combat.weapon).archetype === 'ranged');
    // v9s.55：战斗姿态进出改成「跟阶段等长」的交叉淡入淡出（`combat` 族，见 `anim/combat.ts`）。
    stepCombatFade(combatS, combat, combatActive, swingCfg, dt);
    // v9s.32 / v9s.73：躯干朝向的持械偏移。
    //
    // v9s.73 起**不再随攻击权重让位**：它是「基础姿势」的一部分，攻击层只是往
    // 上面叠增量（`delta = 攻击 ⊗ 站姿⁻¹`）。让位的话基准就落不到 base 里，
    // w=1 时会少掉整个站姿扭转（剑盾 0.12 rad ≈ 7°）。
    if (weaponS.stanceCfgNow) {
      addTorso(torsoPose,
        (weaponS.stanceCfgNow.torsoPitch ?? 0) * weaponS.stanceEffW,
        (weaponS.stanceCfgNow.torsoYaw ?? 0) * weaponS.stanceEffW,
        0, 'stance');
      // v9s.86：侧倾（大剑端在身侧时重心压向持剑侧）。只歪上半身 ——
      // 骨盆与下盘仍归步态 / 斜跨站姿，走路时不会连裙摆一起歪。
      //
      // **必须随攻击权重让位**：剑身仰角是靠 `chain = torsoPitch + 臂链` 反解的，
      // 补偿链里没有「绕前后轴的侧倾」。留着侧倾去举顶，17° 的歪会让剑的世界仰角
      // 从 92.8° 掉到 71°（实测，v9s30 直接红）。所以侧倾只在非攻击帧存在。
      addTorso(torsoPose, 0, 0,
        (weaponS.stanceCfgNow.torsoRoll ?? 0) * weaponS.stanceEffW
        * (1 - clamp(combatS.combatPoseW, 0, 1)), 'stance');
    }
    mark('1.1 stance');
  }

  /**
   * `2.05` · 法杖引导姿态：不进近战状态机，在基础步态之上单独叠加（v7c #12）。
   *
   * 算式已经搬进 `anim/combat.ts` 的 `writeChannelPose` —— 它只写 `AnimPose`
   * （四个关节 + 躯干偏航），**没有任何骨骼句柄**，是第一个真正出闭包的「写关节」层。
   * 留在这里的只有法球的脉动缩放（模型资产，不是姿态）。
   */
  function stepChannelLayer(f: FrameBoard): void {
    const { c, channeling } = f;
    // 不引导时也要 `mark()`：诊断表的「层顺序」是**无条件**的，早退会少一层
    // （v9s.156 正是靠这条发现 `3.1 armDrop` 等四层没有 mark 的）。
    if (channeling) {
      // v0.9.337：引导姿态搬进剪辑（`staff.channel`）。原来这里是 `writeChannelPose`
      // 的五个魔数，现在是一条单帧剪辑 + 同一条采样路径 —— 换握法 / 加起手过渡
      // 都只改 JSON，不用碰这段代码，也不用再为「法杖要不要吃 weaponScale」吵一次。
      //
      // 法球脉动仍留在这里：它不是姿态也不是材质，而是按 `gaitPhase` 连续变化的
      // 道具形变（`WeaponProps` 句柄，与刀光 / 弓弦同一类）。
      const clip = swingCfg.channelClip ? swingCfg.clips?.[swingCfg.channelClip] : undefined;
      if (clip) {
        writeClipArms(framePose, samplePoseClip(clip, 0), clip, {
          mainSide: 'R', amplitude: 1,
        });
      }
      weaponProps.setOrbScale(1.25 + 0.12 * Math.sin(c.gaitPhase * 2));
    }
    mark('2.05 channel');
  }

  /**
   * `2.06` · 派生招姿态（举盾前撞等）：与 `combat.phase` 正交，按 `link.progress` 独立驱动。
   *
   * 末尾顺手取 `torsoPitchForBlade` —— 原注释要求它「在姿态层刚写完、惯性 / 受击还没叠」
   * 时取，所以取的位置必须紧跟这一层；放在这里而不是另开一层，是因为中间没有别的写者。
   */
  function stepLinkLayer(f: FrameBoard): void {
    const { combat, link } = f;
    // 2.06) v9a 派生招姿态（举盾前撞）：与 combat.phase 正交，按 link.progress 独立驱动
    applyLinkPose(link, combat);
    // 2.1) v9s.89：移动不再拖地。
    //      拖地是 v7b「单手拎剑」的配套动作：剑身额外俯放最多 66°、剑尖贴地。
    //      本轮移动改成双手端着走之后，这一压会把剑从「竖在身侧」横成「横在脸前」
    //      （实测 walk 帧：刃从右肩横过胸口，遮掉半张脸），两者语义冲突。
    //      要恢复单手拖地，在 `baseE` 上按速度加回一个俯放角即可（`patch-audit` C5）。
    // 记下「姿态层刚写完、惯性 / 受击还没叠」的躯干俯仰：
    // 剑身仰角要抵消的是它，而不是把后续的受击后仰也一起抵消掉。
    f.torsoPitchForBlade = torsoPose.x;
    mark('2.06 link');
  }

  /**
   * **已删除** · `2.2 bow` 弓 / 箭「向前 90°」补偿（v0.9.335）。
   *
   * 旧实现是两行 `rotation.x = -(jointEuler(shR).x + jointEuler(elR).x)`，
   * 读语义值绕开「骨骼还没落盘」。它现在由 `6.6 socket`（帧尾的挂点约束）接管：
   * 同样的意图，但不再猜补偿量，而是反解「手的世界朝向 → 躯干目标朝向」。
   *
   * 为什么整层删掉而不是原地改写：那一层 `stage: 'driver'` 却借前一层边界存在，
   * 自身 `mark` 为 0 —— 它对 `setLayerWeight` 完全无效，本来就不是这张表里的层。
   * 朝向约束属于「挂点姿态」，和 `3.55 blade` 是一件事的两面，不该占一个层槽。
   */

  /**
   * `2.5` · 受击分层覆盖（v8f，`reaction` 族）。
   *
   * `combatSpin` 在写受击**之前**取：头部补偿只抵消「主动旋身」，
   * 受击带来的肩部扭转应让头跟着一起偏，不该被 headPivot 反向抵消。
   */
  function stepHurtLayer(f: FrameBoard): void {
    const { hurt, c } = f;
    // 2.5) 受击分层覆盖（v8f）。先记下攻击旋身角：头部补偿只抵消「主动旋身」，
    //      受击带来的肩部扭转应让头跟着一起偏，不该被 headPivot 反向抵消。
    f.combatSpin = torsoPose.y;
    applyHurt(hurt, c.bodyYaw);
    mark('2.5 hurt');
  }
  // ==========================================================================
  // [8.5/9] 三层接缝 —— 层声明表 / 骨架驱动唯一出口 / 次级动画（ADR-012 阶段 0 → ADR-013 阶段 1）
  //         层：`base`（复位，override，order 0）+ 十四层（order 100~1000）：
  //             `1.0 lower` → `1.1 stance` → `2.0 combat` → `2.05 channel` → `2.06 link`
  //             → `2.5 hurt` → `2.6~2.9` 六层增量 → `3.0 spine`（落盘 + IK + 挂点）。
  //         驱动层：主姿态落盘 → 次级（胡子）读世界矩阵 → 再落一次，对外只一次调用。
  //         验收标准仍是**行为零漂移**（422 帧骨架树 + 212 帧胡子角度逐位一致）。
  // ==========================================================================

  /** 本帧共享的只读输入：`update()` 的入参 + 三个时间步长。 */
  function makeGlobals(
    c: CharacterState, combat: CombatState, hurt: HurtState, frameDt: number,
    channeling: boolean, coreTime: number | undefined,
    link: LinkState | undefined, turn: TurnInPlaceState | undefined,
    poseOnly = false,
  ): AnimGlobals {
    // v9s.45：**游戏时间**步长。慢放 / 暂停 / 单步都走 Core 的 world.time，
    // 与 frameDt 的关系是 gameDt = frameDt × timeScale（常速下两者逐位相同）。
    // 只有转身闸门需要它：判定「身体在不在自己转」必须与时间缩放无关，
    // 否则 0.25× 慢放会把角速度除以 4，闸门半开 → 下盘在转身中途被放行。
    const gameDt = coreTime === undefined || prevCoreTime < 0
      ? frameDt
      : clamp(coreTime - prevCoreTime, 0, 0.1);
    if (coreTime !== undefined) prevCoreTime = coreTime;
    // dt 的钳位本来在 `stepInertiaLean` 里 —— 那个函数搬空之后只剩这一行，
    // 于是整个删掉，钳位提到「造本帧输入」这一步。谁需要谁重算一遍，
    // 迟早有一处少写下限，慢帧时行为就不一样了。
    // 世界速度 / 朝向在这里算**一次**：动画层要投影到局部，驱动层的次级解算
    // 也要同一份。以前三处各拿 `c.velocity` 再转一遍，其中一处忘了回绕 yaw。
    return {
      c, combat, hurt, frameDt,
      dt: Math.max(1 / 240, Math.min(frameDt, 0.1)),
      gameDt, coreTime, channeling, link, turn, poseOnly,
      worldVel: { x: c.velocity?.x ?? 0, z: c.velocity?.z ?? 0 },
      bodyYaw: c.bodyYaw ?? 0,
    };
  }

  /**
   * 基础层（`base`）—— 全栈唯一的起点：把骨架摆回静止形态。
   *
   * 它从过渡层里**拆出来**，不是为了好看：在此之前「整栈权重」没有意义
   * （权重 0 会停在上次的结果上）。拆出来之后把过渡层全部设 0 就等于「只剩站姿」，
   * 这才是 ADR-013 §4.3 说的「关闭 = 权重降 0」。
   *
   * 它是 `override`：无视下层直接落值 —— 每帧都必须从同一个起点开始，
   * 否则 `+=` 的层会逐帧累积（`rig-base.ts` 记了四次历史 bug）。
   */
  function runBase(): void {
    // v9s.156：每帧复位改成**查表**（`rig-base.ts` 的 `BASE_POSE`）。
    // 以前这里是十几行手写赋值，清单与 `anim-layers` 的 `1.0 reset` 声明、
    // 文档里的矩阵表各有一份，漏一处就是「逐帧累积」—— 四次历史 bug 都是这个形状。
    // 现在基准只有一张表，`1.0 reset` 的声明由它生成，漏通道会红测试。
    // 骨盆高度 = 腿长（不是 0）：脚底贴地靠它。
    restPose.apply(legLen);
    // 躯干总角（容器）是纯数值、不在关节上，`BASE_POSE` 管不到它，单独复位。
    // 漏这一句的后果与 `rig-base.ts` 里那四次事故同形：逐帧累加，越站越歪。
    // 整份姿态复位：躯干归零，15 个关节槽回恒等。
    // 不逐格手写 —— 将来接上四肢时，漏复位一格就是「越站越歪」那类事故的重播。
    resetPose(framePose);
    // 头朝向的两个来源不在关节里（关节只有合成结果），`resetPose` 清不到它们。
    spineS.headYaw = 0;
    spineS.headPitch = 0;
    // 髋的膝偏转 y 是 IK 的**跨帧残值**（见 `hipResidualY`）：`resetPose` 把它清零之后
    // 要还回上一帧 IK 写下的值，否则本帧 IK 取锚点用的是 0 —— 转身帧差 1e-3 rad 并逐帧放大。
    putHipResidualY();
    // 位置通道的策略累加器（下盘补偿）与落盘游标 —— 与 `hipsP` 分开清：
    // `hipsP` 归 `resetPose`，这里只管驱动层自己那份。
    resetPelvisAccum(pelvisAccum);
    sinkL.reset();
    // 下面两个不在关节上，是纯状态量，仍在这里清。
    swingS.lastRootTurn = 0;
    // v9s.129：派生招剪辑权重每帧复位，只有 applyLinkPose 会置 1
    linkS.linkBladeW = 0;
    linkS.linkDbgKind = '';
    // v9s.74：归零也算一层 —— 它与所有 override 层天然同通道，但语义不同，
    // 不参与冲突判定（`ChannelKind` 里的 `reset`）。
    mark('1.0 reset');
  }



  /**
   * 动画层声明表 —— **唯一执行顺序来源**。
   *
   * 阶段 0 只有一项（旧的一整段），阶段 1 起会长成十几项：每项一个文件、一个职责。
   * `needs` 以前不存在 ——「受击必须写在攻击之后」这种约束只活在调用语句的先后里。
   */
  /**
   * v0.9.370 · 调试：只留「朝向 / 倾斜」。
   *
   * 打开后步态驱动清零、动作层权重 0，骨架只剩：跨步站姿 + 下盘偏航（含底盘落后）+
   * 胸随下盘 + 头朝 Core 的 `headYaw` + lean（速度 / 加速度对骨盆的影响）。
   * 用途是肉眼确认这**几个量本身**连续、无跳帧 —— 平时它们被摆臂、挥砍、收步盖住。
   */
  let poseOnly = false;
  /** 进开关前各层权重（关掉时按原值恢复，见 `setPoseOnly`） */
  const poseOnlyPrev = new Map<string, number>();
  /** 打开「只有朝向」时要静音的动作层（`2.6 lean` / `1.1 stance` / `3.0 spine` 保留） */
  const POSE_ONLY_MUTED = [
    '2.0 combat', '2.05 channel', '2.06 link', '2.5 hurt',
    '2.7 land', '2.8 step', '2.82 heel-toe', '2.85 shoulder', '2.88 balance', '2.9 stretch',
  ] as const;

  const layers = createLayerStack([
    { id: 'base', order: 0, needs: [], mode: 'override', stage: 'driver', apply: runBase },
    // 1.x ~ 2.5：下盘 / 步态 / 停步 / 站姿 / 战斗姿态 / 引导 / 派生招 / 受击。
    { id: '1.0 lower', order: 100, needs: ['base'], mode: 'additive', stage: 'anim', kind: 'locomotion', apply: runLower },
    // 1.1 ~ 2.5：从 `stepUpperOverlays` 里拆出来的六层。**顺序即原语句顺序**，
    // 现在由 `order` 保证。层 id 前缀是原本的段号（`1.1` 排在 `1.7` 之后执行是历史编号）。
    { id: '1.1 stance', order: 110, needs: ['1.0 lower'], mode: 'additive', stage: 'anim', kind: 'locomotion', apply: () => stepStanceLayer(frame) },
    { id: '2.0 combat', order: 120, needs: ['1.1 stance'], mode: 'additive', stage: 'anim', kind: 'action', apply: () => combatStage.stepCombatLayer(frame) },
    { id: '2.05 channel', order: 130, needs: ['2.0 combat'], mode: 'additive', stage: 'anim', kind: 'action', apply: () => stepChannelLayer(frame) },
    { id: '2.06 link', order: 140, needs: ['2.05 channel'], mode: 'additive', stage: 'anim', kind: 'action', apply: () => stepLinkLayer(frame) },
    // v0.9.335：`2.2 bow` 已撤销 —— 弓的朝向由 `6.6 socket` 的挂点约束接管，
    // 那一层本来就没有自己的边界（`mark` 为 0），`setLayerWeight` 对它无效。
    { id: '2.5 hurt', order: 160, needs: ['2.06 link'], mode: 'additive', stage: 'anim', kind: 'overlay', apply: () => stepHurtLayer(frame) },
    // 2.6 ~ 2.9：v0.9.323 拆出来的增量层。每层可单独关权重做 A/B：
    // `setLayerWeight('2.7 land', 0)` 就是「关掉落地缓冲」。
    { id: '2.6 lean', order: 200, needs: ['2.5 hurt'], mode: 'additive', stage: 'anim', kind: 'overlay', apply: () => overlayStage.stepLean(frame) },
    { id: '2.7 land', order: 210, needs: ['2.6 lean'], mode: 'additive', stage: 'anim', kind: 'overlay', apply: () => overlayStage.stepLand(frame) },
    { id: '2.8 step', order: 220, needs: ['2.7 land'], mode: 'additive', stage: 'anim', kind: 'action', apply: () => overlayStage.stepStride(frame) },
    { id: '2.82 heel-toe', order: 230, needs: ['2.8 step'], mode: 'additive', stage: 'driver', apply: () => overlayStage.stepHeelToe(frame) },
    { id: '2.85 shoulder', order: 240, needs: ['2.82 heel-toe'], mode: 'additive', stage: 'driver', apply: () => overlayStage.stepShoulder(frame) },
    { id: '2.88 balance', order: 250, needs: ['2.85 shoulder'], mode: 'additive', stage: 'driver', apply: () => overlayStage.stepBalance(frame) },
    { id: '2.9 stretch', order: 260, needs: ['2.88 balance'], mode: 'additive', stage: 'driver', apply: () => overlayStage.stepStretch(frame) },
    // 3.x：脊柱 / 握持 / 足 IK / 手的地面约束 —— 在 `2.x` 全部叠完之后。
    { id: '3.0 spine', order: 1000, needs: ['2.9 stretch'], mode: 'additive', stage: 'driver', apply: runSpine },
  // 混合发生在**语义姿态**上，不是骨骼上（见 `anim/pose-blender.ts` 文件头：
  // 骨骼方案会被 `mark → commitPose → applyPose` 的覆盖写冲掉，权重静默变二值）。
  // `commitPose` 作刷新回调 —— 混合发生在 `mark` 之后，这一帧不会再有自然提交。
  ], createPoseBlender(framePose, commitPose));

  /**
   * 次级动画（ADR-013 §5）：主姿态落盘之后跑，读世界矩阵。
   *
   * 现在只有胡子。它原来在过渡层（`1.0 lower` 的前身）的 5.5) 段里 —— 动画层为了算一根
   * 附属骨骼，先 `pose.commit()` 再 `worldToLocal()`，已经在依赖「骨骼长什么样」。
   * 搬到驱动层之后这个依赖是正向的：主姿态先落地，次级再读。
   */
  const secondary = createSecondaryRack(
    beardState && beardPivots.length === 3
      ? [createBeardSolver({
        pivots: beardPivots, head: headPivot, hands: [armR.hand, armL.hand], state: beardState,
      })]
      : [],
  );

  /** 骨架驱动层：主姿态落盘 + 次级动画；阶段 2 起它接管脊柱分账 / 手臂链 / IK。 */
  const driver = createRigDriver(pose, secondary);

  // [9/9] 对外 API —— update（帧流水线入口）+ 调试读数 + dispose
  //       读数只读闭包状态、不改它；新增读数加在这里，别插进 update 中间。
  // ==========================================================================

  return {
    group: root,
    skin: bodySkin,
    setLayerWeight(id: string, w: number): void {
      layers.setWeight(id, w);
    },
    layerWeights(): Record<string, number> {
      const out: Record<string, number> = {};
      for (const id of layers.ids) out[id] = layers.weight(id);
      return out;
    },
    /**
     * v0.9.332 · 层分类读数：`{ id: { stage, kind } }`。
     *
     * 只读元数据，不参与执行。给验证 / 文档 / 调试面板用 —— 有了它，
     * 「给驱动层拖权重」这件事就能在 UI 上被拦住（驱动层没有 0..1 的语义）。
     */
    layerStages(): Record<string, { stage: LayerStage; kind?: LayerKind }> {
      const out: Record<string, { stage: LayerStage; kind?: LayerKind }> = {};
      for (const id of layers.ids) out[id] = { stage: layers.stages[id], kind: layers.kinds[id] };
      return out;
    },
    /**
     * v0.9.335 · 挂点约束读数。
     *
     * `rule` 是当前武器解析出来的规则（`free` / `lock-torso-pitch`），`w` 是
     * 本帧有没有真的接管（收纳中 / 躯干退化时为 0），`devDeg` 是解完之后世界朝向
     * 与目标的夹角 —— 理论恒 0，验收就是看它。
     */
    socketDebug(): { rule: string; w: number; devDeg: number; target: boolean } {
      return { rule: socketS.rule, w: socketS.w, devDeg: socketS.devDeg, target: socketS.target };
    },
    takeClipMarks(): FiredMark[] {
      if (markQueue.length === 0) return [];
      // 换一个数组而不是原地 `splice` 后交出引用：消费方可以留着慢慢处理
      const out = markQueue.slice();
      markQueue.length = 0;
      return out;
    },
    clipMarkDebug() {
      return {
        combat: markSweeps.combat.debug(),
        link: markSweeps.link.debug(),
        overflow: markOverflow,
      };
    },
    update(
      c: CharacterState, combat: CombatState, hurt: HurtState, frameDt: number,
      channeling = false, coreTime?: number, link?: LinkState,
      turn?: TurnInPlaceState,
    ): void {
      // 影子相位推进：只读位置差与步幅，不参与本帧任何姿态（见 `gaitPhaseShadowS`）。
      // 放在 `makeGlobals` 之前，与层顺序无关；0 步帧 `frameDt=0`、位移也为 0，相位不动。
      lastCorePhase = c.gaitPhase;
      // 本帧只读输入只造一次（纯函数，不抛），驱动层也要用它跑次级
      const g = makeGlobals(c, combat, hurt, frameDt, channeling, coreTime, link, turn, poseOnly);
      // v9s.155：整帧包一层 try —— 只在 `solo` 命中时才会抛 `SOLO_STOP`（跳过后面的层）。
      // 正常路径没有异常，try 块本身零成本。
      try {
        // 帧开始的两件事，它们不改姿态，所以不是层：
        // 「这一帧按哪把武器算」与「探针从哪一帧开始记」。
        setWeapon(combat.weapon);
        probe?.beginFrame();
        // 按声明表跑层（ADR-013 §4）：base → 十四层（order 100~1000）。
        layers.run(g);
        // v9s.74：帧尾审计（探针关闭时 `probe` 为 null，这一步不存在）。
        probe?.endFrame(ANIM_LAYERS);
      } catch (e) {
        // 只吞自己的信号；真异常继续抛，不能让调试设施掩盖 bug
        if (e !== SOLO_STOP) throw e;
      }
      // 落盘 + 次级：主姿态 → 世界矩阵 → 胡子 → 再落一次。对外只此一次调用。
      driver.commit(g);
      // v0.9.337：材质桥。排在骨骼落盘之后 —— 它是纯表现，不参与任何姿态计算；
      // 放在这里也保证「这一帧的 fx.flash 一定是终值」（受击层早就写完了）。
      applyMaterialFx();
    },
    /**
     * v0.9.370 · 调试开关：只留朝向 / 倾斜，屏蔽所有动作剪辑与步态摆腿。
     *
     * 权重用 0.12s 过渡，切的时候不会硬跳一下 —— 但**切换本身不是被检查的对象**，
     * 静置观察才是。关掉时恢复到**进开关前**的权重而不是一律 1：这个开关要能和
     * 「单层 A/B」叠着用，否则一进一出把别人的 0 悄悄拨成 1，归因就错了。
     */
    setPoseOnly(on: boolean): void {
      if (poseOnly === on) return;
      poseOnly = on;
      for (const id of POSE_ONLY_MUTED) {
        if (on) {
          poseOnlyPrev.set(id, layers.weight(id));
          layers.fadeTo(id, 0, 0.12);
        } else {
          layers.fadeTo(id, poseOnlyPrev.get(id) ?? 1, 0.18);
        }
      }
      if (!on) poseOnlyPrev.clear();
    },
    poseOnlyEnabled(): boolean {
      return poseOnly;
    },
    lean(): {
      forward: number; side: number; worldAx: number; worldAz: number;
      cohesion: number; upperRoll: number;
    } {
      return {
        forward: motion.leanForward, side: motion.leanSide,
        worldAx: motion.smoothAx, worldAz: motion.smoothAz,
        // v0.9.381 · 侧倾共线度（0 = 腰上折 / 1 = 一根杆）。调 `sideCohesionSmoothing` 时看它。
        cohesion: motion.sideCohesion,
        // 分配结果（相对于骨盆的上身残差）。恒等式：`pelvisRoll + upperRoll = leanSide` ——
        // `tests/anim-side-cohesion` 用它守「总倾角守恒」，比读骨骼角度精确（后者还含步态侧倾）。
        upperRoll: frame.inertia ? frame.inertia.upperRoll : 0,

      };
    },
    landing(): {
      pulse: number; remaining: number; kind: 'none' | 'land' | 'jump'; impactVy: number;
    } {
      const pulse = pulseValue(clock.lastNow, pulseS.pulseStart, pulseS.pulseDuration, pulseS.pulseStrength, pulseS.pulseCompress);
      const remaining = pulseS.pulseDuration > 0
        ? Math.max(0, pulseS.pulseDuration - Math.max(0, clock.lastNow - pulseS.pulseStart))
        : 0;
      return {
        pulse,
        remaining,
        kind: pulse > 0 ? pulseS.pulseKind : 'none',
        impactVy: pulseS.lastImpactVy,
      };
    },
    hurt(): HurtPose {
      return lastHurtPose;
    },
    ik(): IKDiagnostics {
      return footStage.state.lastIK;
    },
    stretch(): StretchPose & { impact: number } {
      return { ...overlayS.stretch, impact: overlayS.impactPulse };
    },
    gripDebug() {
      return { ...handS.lastGrip };
    },
    /**
     * v0.9.394：手动给腕部一个旋前角（绕**前臂长轴**，正 = 右手旋内）。
     *
     * 只给调试 / 测试用 —— 正常流程里 `wristSpin` 恒 0（通道已开、驱动未接）。
     * 用途是实机上拨一个角度，直接看「手掌转了，武器跟不跟」——
     * 这是判断 `endTwist` 能否取代 `bladeTwist` 所需的那个观感对照。
     */
    setWristSpin(rad: number) {
      handS.wristSpin = Number.isFinite(rad) ? rad : 0;
    },
    setGripTilt(rad: number) {
      gripDbg.tilt = Number.isFinite(rad) ? rad : 0;
    },
    weaponDebug() {
      // v9s.171：tipLagDeg = 本帧末端滞后角（度），验收「挥起来剑尖是否真的慢半拍」
      // v9s.218：smearLen = 本帧刀身背风面最大拉伸量（m），验收「漫画速度拖影是否抹开」
      return {
        wristPitch: handS.wristPitch, wristTwist: handS.wristTwist,
        tipLagDeg: tipLagS.deg, smearLen: smear.len(),
      };
    },
    /**
     * v0.9.394：腕第 3 轴（绕前臂长轴）的当前值。
     *
     * 单独一支而不是塞进 `weaponDebug`：那一支是**行为读数**（逐帧对拍用），
     * 多一个字段就会让 golden 的 hash 变，而这一轴目前恒 0、跟姿态无关。
     */
    wristSpinDebug() {
      return handS.wristSpin;
    },
    /**
     * v0.9.397：主手挂点「链俯仰」的口径对照（诊断，不进 golden）。
     *
     * `e` 是剪辑要的仰角，`chainOld` / `chainNew` 是两种口径的补偿量，
     * `actual` 是从 `readBlade` 现量的剑身世界仰角。**误差 = actual − e**：
     * 这一支存在的唯一目的就是看切换 `mode` 前后这个误差怎么变。
     */
    bladeSolveDebug() {
      const cw = weaponS.currentWeapon;
      const blade = cw ? readBlade(parts[cw].right) : null;
      if (blade) {
        const dx = blade.tip.x - blade.base.x;
        const dy = blade.tip.y - blade.base.y;
        const dz = blade.tip.z - blade.base.z;
        bladeSolveDbg.actual = Math.atan2(dy, Math.hypot(dx, dz));
      }
      return { ...bladeSolveDbg };
    },
    /** v0.9.397：切换链俯仰口径（量完再定默认值，见 `bladeSolveDbg`）。 */
    setBladeSolveMode(m: 'euler' | 'quad') {
      bladeSolveDbg.mode = m === 'quad' ? 'quad' : 'euler';
    },
    setClipT(t: number | null) {
      swingS.clipLabT = t === null || !Number.isFinite(t) ? null : Math.max(0, Math.min(1, t));
    },
    /**
     * v9s.93：收纳状态诊断。
     *
     * 返回 `w`（0 在手 / 1 挂上）与武器原点在角色局部坐标里的实际位置 ——
     * 「配置写了但看起来没动」时先看这两项：`w` 不动 = 接敌判定没变；
     * `w` 变了而 local 仍停在手边 = 插值写错了父链。
     */
    sheathDebug() {
      const id = weaponS.currentWeapon;
      const local = { x: 0, y: 0, z: 0 };
      let gap = 0;
      if (id) {
        const p = new THREE.Vector3();
        parts[id].right.getWorldPosition(p);
        // v9s.94：手到握点的世界距离。抓握 IK 生效时应该贴着 0；
        // 报 0 之外的值 = 够不到（臂展夹住）或 IK 根本没跑。
        const handP = armL.hand.getWorldPosition(new THREE.Vector3());
        gap = handP.distanceTo(p);
        root.worldToLocal(p);
        local.x = p.x;
        local.y = p.y;
        local.z = p.z;
      }
      return {
        enabled: !!sheathCfg?.enabled,
        w: sheathS.sheathW,
        // v9s.94：任一侧有锚点即算「可收纳」—— 弓只给左手挂了点（右手是箭），
        // 旧版只看 right，弓会报 false，排查时容易误判成「没接上」。
        hasAnchor: !!(id && (sheathAnchors[id]?.right || sheathAnchors[id]?.left)),
        grab: sheathS.sheathGrabW,
        gap,
        sway: { pitch: swayDbg.pitch, roll: swayDbg.roll, w: swayDbg.w },
        local,
      };
    },
    stanceDebug() {
      const offL = weaponS.stanceCfgNow?.armL;
      const offR = weaponS.stanceCfgNow?.armR;
      // v9s.93：报**实际生效**的权重（含接敌系数）—— 武器收在背上时 stance 贡献为 0，
      // 读数若还报 1，外部用例就会以为姿态生效了。
      const k = weaponS.stanceEffW;
      return {
        weapon: (weaponS.currentWeapon ?? 'sword-shield') as WeaponId,
        weight: k,
        armR: {
          pitch: (offR?.pitch ?? 0) * k,
          yaw: (offR?.yaw ?? 0) * k,
          roll: (offR?.roll ?? 0) * k,
          elbow: (offR?.elbow ?? 0) * k,
        },
        armL: {
          pitch: (offL?.pitch ?? 0) * k,
          yaw: (offL?.yaw ?? 0) * k,
          roll: (offL?.roll ?? 0) * k,
          elbow: (offL?.elbow ?? 0) * k,
        },
        torsoYaw: (weaponS.stanceCfgNow?.torsoYaw ?? 0) * k,
        torsoPitch: (weaponS.stanceCfgNow?.torsoPitch ?? 0) * k,
        bladePitchDeg: (weaponS.stancePitch * 180) / Math.PI,
        bladePitchOffDeg: (weaponS.stancePitchOff * 180) / Math.PI,
        armSwing: weaponS.stanceCfgNow?.armSwing ?? 1,
      };
    },
    /**
     * 手的地面约束读数（`rig/hand-floor.ts`）。
     *
     * `lift*` 是「为了不穿地，手被抬了多少米」，`lowest*` 是修正前的最低点。
     * 蛙人待机 / 下劈时这几个数非零是**设计内**的，标准体型应当恒为 0 ——
     * 那条「标准体型一次都不触发」由 `tests/hand-floor.test.ts` 钉住。
     */
    handFloorDebug() { return { ...spineStage.state.handFloorDbg }; },
    swingDebug() {
      const p = swingS.swingPose;
      return {
        seg: swingS.swingSeg,
        kind: p?.kind ?? 'right-left',
        lead: p?.lead ?? 'R',
        yaw: p?.yaw ?? 0,
        rootYaw: p?.rootYaw ?? 0,
        spinYaw: p?.spinYaw ?? 0,
        rootTurn: swingS.lastRootTurn,
        pitch: p?.pitch ?? 0,
        roll: p?.roll ?? 0,
        strike: p?.strike ?? 0,
        poseW: combatS.combatPoseW,
        bladeTwist: p?.bladeTwist ?? 0,
        bladeTwistOff: p?.bladeTwistOff ?? 0,
        bladeYaw: p?.bladeYaw ?? 0,
        bladeYawOff: p?.bladeYawOff ?? 0,
        shoulderR: { x: swingS.lastShoulder.lx, y: swingS.lastShoulder.ly, z: swingS.lastShoulder.lz },
        shoulderL: { x: swingS.lastShoulder.rx, y: swingS.lastShoulder.ry, z: swingS.lastShoulder.rz },
        linkKind: linkS.linkDbgKind,
        linkT: linkS.linkDbgT,
        linkW: linkS.linkDbgW,
        linkBladePitch: linkS.linkDbgBladePitch,
        blade: linkS.bladeDbg,
      };
    },
    idleStance(): { weight: number; frontLeft: boolean; sink: number; shift: number } {
      return {
        weight: postureS.idleW, frontLeft: !postureS.leadRight,
        sink: postureS.sink, shift: postureS.shift,
      };
    },
    attackBlend(): number {
      return combatS.attackBlend;
    },
    attackWeights(): {
      gaitScale: number; attackLegWeight: number; driveSpeed: number; stridePhase: number;
      /** v9s.41：本段跨步的起始相位 / 单调步序（验收「连段换腿」用） */
      strideBase: number; stepIndex: number;
    } {
      return {
        gaitScale: combatS.lastGaitScale,
        attackLegWeight: combatS.attackLegWeight,
        driveSpeed: driveS.lastDrive.speed,
        stridePhase: driveS.lastDrive.phase,
        strideBase: gaitAsmS.attackPhaseBase,
        stepIndex: gaitAsmS.attackStepIndex,
      };
    },
    hipYaw(): number {
      return motion.hipYaw;
    },
    torsoTotal() {
      return torsoTotal();
    },
    speedPostureDebug() {
      return { ...spineS.lastSpeedPosture };
    },
    postureDebug() {
      if (!posture) return null;
      root.updateWorldMatrix(true, true);
      const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
      const hip = new THREE.Vector3();
      const head = new THREE.Vector3();
      const fl = new THREE.Vector3();
      const fr = new THREE.Vector3();
      const dl = new THREE.Vector3();
      const dr = new THREE.Vector3();
      pelvis.getWorldPosition(hip).applyMatrix4(inv);
      headPivot.getWorldPosition(head).applyMatrix4(inv);
      head.y += HS / 2;   // 枢轴在颈根，加半个头才是「头的中心」
      legR.tip.getWorldPosition(fl).applyMatrix4(inv);
      legL.tip.getWorldPosition(fr).applyMatrix4(inv);
      dl.copy(fl).sub(hip);
      dr.copy(fr).sub(hip);
      // 头部子树的最低点：判断「前倾到头什么时候啃地」只看这一个数。
      // 不能量全骨架 —— 剑 / 盾在待机时就垂到地面以下 15cm，混进来判据立刻失效。
      let headLowY = Number.POSITIVE_INFINITY;
      const box = new THREE.Box3();
      headPivot.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        box.copy(o.geometry.boundingBox!).applyMatrix4(o.matrixWorld).applyMatrix4(inv);
        if (box.min.y < headLowY) headLowY = box.min.y;
      });
      return {
        enabled: true,
        // 报**实际生效**的体态角（零点 + 本层增量），不是「本层加了什么」：
        // 换个性之后再问「这个角色现在前倾多少」答案应该只有一个。
        pitch: torsoBasePitch + spineS.postureAppliedPitch,
        waist: spineS.postureAppliedWaist,
        hipY: hip.y,
        headY: head.y,
        headZ: head.z,
        /**
         * v9s.70：头的**世界俯仰角**（度，正 = 脸朝上）。判断「抬头够不够」只看这一个数 ——
         * `headLift` 是比例，看不出最终脸朝哪；0.98 时这里恰好 0°（脸水平）。
         */
        headPitchDeg: (() => {
          const q = new THREE.Quaternion();
          const rq = new THREE.Quaternion();
          headPivot.getWorldQuaternion(q);
          root.getWorldQuaternion(rq).invert();
          const f = new THREE.Vector3(0, 0, 1).applyQuaternion(q).applyQuaternion(rq);
          return (Math.asin(clamp(f.y, -1, 1)) * 180) / Math.PI;
        })(),
        footY: Math.min(fl.y, fr.y),
        // 两骨 IK 的可达上限 = legLength：>1 即脚被拉离地面
        reachR: dl.length() / Math.max(1e-6, legLen),
        reachL: dr.length() / Math.max(1e-6, legLen),
        headLowY,
      };
    },
    spineDebug() {
      if (!spineOn) return null;
      const t = torsoTotal();
      let midYaw = 0;
      for (let i = 1; i < spineSegs - 1; i++) midYaw += spineJoints[i].rotation.y;
      return {
        enabled: true,
        segments: spineSegs,
        waistYaw: upper.rotation.y,
        /** v9s.72：中间各级之和（2 段时恒为 0，3 段时就是 `spine1`） */
        midYaw,
        chestYaw: chest.rotation.y,
        totalYaw: t.yaw,
        totalPitch: t.pitch,
        totalLean: t.lean,
        // 直接读**来源标量**：关节里只有朝向，俯仰不是它的一个「分量」。
        // 读分解值（`headPivot.rotation.x`）会在 |yaw| 大时选到另一支，且随合成顺序漂。
        neckPitch: spineS.headPitch,
        /** v9s.34：帧尾一致性残差（应恒为 0；非 0 = 有人在 split 之后把 upper 当总角写） */
        leak: spineS.spineLeak,
        /**
         * 动画层的**意图**（容器里的总角），与上面三个 `total*`（各段之和的落地值）对账。
         *
         * 两者恒等是设计约束：不等就说明有一段没落地（或被别的代码改过）。
         * 以前没有这一项，只能靠 `leak` 一个标量说「有地方不对」，看不出是谁。
         */
        intent: {
          x: torsoPose.x, y: torsoPose.y, z: torsoPose.z, waist: torsoPose.waist,
        },
        /**
         * 来源账本：本帧每一笔躯干写入的贡献（`addTorso` / `setTorsoYaw` / `setTorsoWaist`）。
         *
         * 只有 `torsoPose.trace` 打开时才有内容（探针打开会顺带打开它）。
         * 未打开时返回**空数组而非 null**：面板要能区分「没人写」和「账本没开」，否则
         * 一条空的来源列表会被读成「这一帧躯干没动」。
         *
         * 它与 `intent` 的关系：`intent` 是**结果**（总角多少），`trace` 是**分账**
         * （谁贡献了几度）。两者对不上（`Σby.x ≠ intent.x`）说明有写入点绕过了
         * `addTorso` —— 那正是 `patch-audit` 第 6 问「说值还是补值」的自动化版本。
         */
        trace: torsoPose.trace ? torsoPose.by.map((e) => ({ ...e })) : [],
      };
    },
    balanceDebug() {
      return balanceS.lastBalance
        ? { ...balanceS.lastBalance, shift: balanceS.balanceShift, latDeficit: balanceS.lastLatDeficit, lateralFf: lastLateralFf }
        : null;
    },
    /**
     * v0.9.305 · 逐脚落脚点快照（索引 0 = 右、1 = 左）。
     *
     * 故意**不塞进 `gaitDebug()`**：那个对象是逐帧对拍的读数哈希，加字段会让
     * 两个 safety net 的 golden 全部重录 —— 而这次加的是纯诊断，行为一位没动。
     */
    footDebug() {
      return footStage.state.lastFootDbg;
    },
    /**
     * v0.9.393 · 三条链的统一投影（诊断，不进 golden）。
     *
     * 见 `pose-frames.ts` 模块注释。这里只负责「挑对节点」：
     *
     * | 链 | frame | root | joint | end |
     * |---|---|---|---|---|
     * | 手 | `chest` | `shoulder` | `elbow` | `hand` |
     * | 腿 | `pelvis` | `hip` | `knee` | `ankle` |
     * | 躯干 | `root`（模型空间） | `pelvis` | 脊柱中段 | `chest` |
     *
     * 手臂用 `chest` 而不是 `clavicle`：作者写「手伸到胸前 30cm」时，那个「胸前」
     * 是胸口空间，不是锁骨空间。锁骨自己的耸肩 / 前送算进 `dir` 的变化里。
     *
     * 腿用 `pelvis` 而不是 `lower`：`lower` 只承担下盘偏航，用它会把这个偏航从
     * `dir` 里减掉，而「脚相对胯的方向」本来就该含下盘朝向。
     *
     * 躯干用模型空间：胸口相对骨盆的朝向，与身体朝向无关。
     *
     * 骨长取 `segLen × boneU/boneL.scale.y` —— 拉伸（`applyStretchPose`）会改骨长，
     * 用构造值当分母会让 `reach` 在拉伸段系统性偏移。
     */
    chainFramesDebug() {
      commitPose();
      root.updateWorldMatrix(true, true);
      /**
       * `lenU/lenL` 取**关节的构造 `position.y`**，不用 `limb.segLen`。
       *
       * v0.9.393 实测：标准体型 `armLength = 0.42` → `segLen = 0.21`，但实际
       * `elbow.position.y = hand.position.y = −0.1726`（两段共 0.3452）。两者差 21.7%，
       * 用 `segLen` 当分母会让 `reach` 系统性偏高同倍数（探针第一版手臂 reach p95
       * 1.362，其中 1.217 倍是这条误差，真实拉伸只有 1.16 —— 正好等于 `swingArm`）。
       * `position.y` 是构造值、逐帧不改（骨长只走 `scale.y`，见 `Limb.boneU`），所以可靠。
       */
      const chainOf = (
        limb: Limb, frame: 'chest' | 'pelvis', end: THREE.Object3D, frameNode: THREE.Object3D,
        poleRef: THREE.Vector3,
      ) => projectChain({
        frame, frameNode, root: limb.root, joint: limb.joint, end,
        lenU: Math.abs(limb.joint.position.y),
        lenL: Math.abs(end.position.y),
        stretchU: limb.boneU.scale.y, stretchL: limb.boneL.scale.y,
        poleRef,
      });
      /**
       * `poleAngle` 的 0 度基准按链分开给 —— 这是**解剖事实**，不是配置口味：
       *
       * - **肘凸向后**（前臂向前折）→ `poleRef = −Z`（角色身后）；
       * - **膝凸向前**（小腿向后折）→ `poleRef = +Z`（角色身前）。
       *
       * 用同一个基准的话，腿的 `poleAngle` 会恒在 ±180° 附近跳变，读数毫无信息量
       * （v0.9.393 探针第一版就是这样：腿 p50 −174°、p95 179.9°）。
       * 这也又一次说明「三条链的同一个数字不可直接互比」——`poleAngle` 连零点是各算各的。
       */
      const POLE_REF_ELBOW = new THREE.Vector3(0, 0, -1);
      const POLE_REF_KNEE = new THREE.Vector3(0, 0, 1);
      /**
       * 脊柱的**真实弧长**：各段 `position` 的模长之和。
       *
       * 不能用 `|position.y|` —— 那只在「每段都竖直」时成立。`pelvisBack` /
       * `torsoShift` 会给段加横向偏移，此时 `|y|` 之和小于实际弧长，而 `reach = dist / span`
       * 会被算大（v0.9.396 之前的躯干 reach 一度读到 1.083，比「伸直」还大）。
       */
      const torsoSpan = Math.max(
        0.05,
        spineJoints.reduce((s, j) => s + j.position.length(), 0) || 0.05,
      );
      const torsoJoint = spineJoints[Math.max(0, Math.floor((spineJoints.length - 1) / 2))];
      return {
        armR: chainOf(armR, 'chest', armR.hand, chest, POLE_REF_ELBOW),
        armL: chainOf(armL, 'chest', armL.hand, chest, POLE_REF_ELBOW),
        legR: chainOf(legR, 'pelvis', legR.ankle, pelvis, POLE_REF_KNEE),
        legL: chainOf(legL, 'pelvis', legL.ankle, pelvis, POLE_REF_KNEE),
        torso: projectChain({
          frame: 'model', frameNode: root, root: pelvis, joint: torsoJoint, end: chest,
          lenU: torsoSpan / 2, lenL: torsoSpan / 2, boneAxis: CHAIN_UP,
          segments: spineJoints.length,
        }),
      };
    },
    /**
     * v0.9.388 · 「脚目标这一帧动了多少」+ 本帧的接管形态（诊断，不进 golden）。
     *
     * 与 `footDebug()` 分开而不是塞进去：那一份是逐脚快照、被几个测试整对象断言，
     * 加字段等于改契约。这里要回答的是另一个问题 —— **A3 的判定准不准**：
     * `turn && delta≈0`（降了权、脚其实没挪）与 `stopping && delta 大`（满权、
     * 目标却在跑）都是误判，量出来才知道该不该把三变体换成按 delta 判。
     */
    footTargetDebug() {
      const s = footStage.state;
      return {
        delta: [s.ikTargetDelta[0], s.ikTargetDelta[1]],
        footX: [s.footAfterIk[0].x, s.footAfterIk[1].x],
        footZ: [s.footAfterIk[0].z, s.footAfterIk[1].z],
        fresh: s.footAfterIkFresh,
        owner: s.lastFootOwner,
        turn: s.lastTfActive,
        stopping: s.lastPlantStopping,
        weight: s.lastPlantW,
        weights: [s.lastPlantWR, s.lastPlantWL],
      };
    },
    /**
     * v0.9.374 · 「脚离地多少」这条链上的四个数，一次量全（诊断用，不进 golden）。
     *
     * `footMinY` 只回答「脚底离地多少」，回答不了「是谁抬的」。这条链是：
     *   基准 FK 脚位（踝） → 地板兜底把锚点顶到 `groundY` → 落脚点水平改写
     *   → 可达性收缩 → 两骨解算 → 真实踝位 → 脚底 = 踝 − 鞋厚
     * 逐段各取一个数，浮空就能落到具体某一段上，不用再逐个假设去 A/B。
     *
     * `tipY` 是踝（`leg.tip`）的世界 y；`anchorY` 是 IK 的目标 y（`footDebug()` 里）；
     * `hipY` 是髋关节世界 y。`groundY` 由调用方（平地 0）决定，这里不猜。
     */
    legHeightDebug() {
      commitPose();
      root.updateWorldMatrix(true, true);
      const tipR = legR.tip.getWorldPosition(new THREE.Vector3());
      const tipL = legL.tip.getWorldPosition(new THREE.Vector3());
      const hipR = legR.root.getWorldPosition(new THREE.Vector3());
      const hipL = legL.root.getWorldPosition(new THREE.Vector3());
      const fm = footMinY();
      const d = footStage.state.lastFootDbg;
      return {
        tipYR: tipR.y, tipYL: tipL.y,
        hipYR: hipR.y, hipYL: hipL.y,
        footMinYR: fm.footMinYR, footMinYL: fm.footMinYL,
        anchorYR: d[0].anchorY, anchorYL: d[1].anchorY,
        /**
         * IK 的**输入**与**输出**脚位（踝世界 y）。两个数一起看才知道是谁抬的：
         * `fkY` 是基准变换下的 FK 脚位（喂给解算器的目标高度），`ikY` 是解算之后
         * 落到骨骼上的真实高度。两者不同 → 解算没送到；`fkY` 本身就高 → 腿角 / 骨盆
         * 的问题，跟 IK 无关。
         */
        fkYR: footStage.state.footFk[0].y, fkYL: footStage.state.footFk[1].y,
        ikYR: footStage.state.footAfterIk[0].y, ikYL: footStage.state.footAfterIk[1].y,
        // 收步抬脚：`settleU` 是进度，`targetY` 是加在 FK 脚高上的偏移（正 = 抬）
        settleUR: d[0].settleU, settleUL: d[1].settleU,
        targetYR: d[0].targetY, targetYL: d[1].targetY,
        // 真实链长（不是构造常量）：上段骨节点 position.y 就是本帧的段长
        legLen: -legR.joint.position.y * 2,
      };
    },
    /**
     * v0.9.379 · 影子相位的诊断出口。
     *
     * 故意**不并进 `gaitDebug()`**：那个对象是逐帧对拍的读数哈希，加一个字段会让
     * 四份 golden 全部重录，而这一路现在还不参与任何姿态。
     *
     * 读法：`devFrames` / `devMax` 是「影子与 Core 不同」的累计。稳态段（直走 / 后退 /
     * 侧移 / 攻击）应当恒 0；起步 0.12s 与停步重置会有偏差，那正是接管时要一起搬的两条。
     */
    phaseDebug() {
      return { ...lowerStage.phaseDebug(), core: lastCorePhase };
    },
    gaitDebug() {
      return {
        stopT: stopS.stopT, hipYaw: motion.hipYaw, chestYaw: spineS.chestYaw,
        chassisOff: motion.chassisOff, chassisHeld: motion.chassisHeld,
        speed: stopS.prevSpeed,   // update 末尾已刷新为本帧速度，供线上验收低速巡航
        gaitSpeed: stopS.lastGaitSpeed,
        stopStep: stopS.lastStopStep, stopShift: stopS.lastStopShift, stopDip: stopS.lastStopDip,
        /** v9s：停步偏差淡出系数（1=未消化，0=已归零）/ 原地转身踏步脉冲 */
        stopYawFade: stopS.lastStopYawFade, turnStep: motion.lastTurnStep,
        /** v9s.33：腿部被真实步态接管的比例（0 = 攻击姿态，1 = 完全真实步态） */
        legTakeover: combatS.legTakeoverSm,
        legRPitch: driveS.lastLegs.lp, legRRoll: driveS.lastLegs.lr,
        legLPitch: driveS.lastLegs.rp, legLRoll: driveS.lastLegs.rr,
        phase: driveS.lastDrive.phase,
        dirF: driveS.dirDriveF, dirR: driveS.dirDriveR,
        hipYawTarget: motion.lastHipYawTarget, spin: motion.spinBlend,
        /** v9s.55：待机斜跨站姿（权重 / 前脚是否左 / 下沉 / 重心侧移） */
        idleW: postureS.idleW, idleFrontLeft: !postureS.leadRight,
        idleSink: postureS.sink, idleShift: postureS.shift, idleHipYaw: postureS.hipYaw,
        ballR: legR.ball.rotation.x, ballL: legL.ball.rotation.x,
        /** v9s.155：落脚 IK 本帧把锚点水平挪了多远（m，0 = 没接管） */
        footPlant: footStage.state.lastPlantActive,
        footOwner: footStage.state.lastFootOwner,
        footContested: footStage.state.lastFootContested,
        /**
         * 定地意图（语义层，`FootMode`）。与下面的 `footPlant` / `turnFeet` 并排看：
         * 「动画层说该定地」与「IK 真的在钉」是两件事，差在哪就是欠的账。
         */
        footModes: [framePose.footModes[0], framePose.footModes[1]],
        footStop: footStage.state.lastPlantStopping,
        footPlantW: footStage.state.lastPlantW,
        plantWR: footStage.state.lastPlantWR, plantWL: footStage.state.lastPlantWL,
        footSlip: footStage.state.lastPlantSlip, footSlipMax: footStage.state.lastPlantSlipMax,
        spNow: footStage.state.lastSpNow,
        footPlantShift: footStage.state.lastIK.swingDeg,
        /** v9s.155：IK 层读数（接管期间的残差 / 目标被夹取的腿数） */
        ikActive: footStage.state.lastIK.active, ikWeight: footStage.state.lastIK.weight,
        ikClamped: footStage.state.lastIK.clamped, ikErr: footStage.state.lastIK.maxError,
        /** v9s.x：锚点被可达性收缩拉回多少（m）—— 有腿够不着落点时就读它 */
        ikOverReach: footStage.state.lastIK.overReach,
        /** v9s.x：骨盆为「脚够不着」让出的高度（m），0 = 没让（`pelvisDropM` 关或够得着） */
        ikPelvisDrop: footStage.state.lastIK.pelvisDrop,
        /** A8：本帧的下沉额度（m）—— 0 表示姿态层已沉满，不是「IK 没跑」 */
        ikDropBudget: footStage.state.lastIK.pelvisDropBudget,
        /** v9s.x：上一帧落脚目标的世界水平坐标 [x, z] —— 与 `footSlip` 一起看「目标瞬变」 */
        footTargetR: footStage.state.lastPlantTarget[0],
        footTargetL: footStage.state.lastPlantTarget[1],
        /** v0.9.297：锚点离髋多远（腿长倍数）。> 1 就是「钉不住还在声明钉住」。 */
        plantReachR: footStage.state.lastPlantReach[0],
        plantReachL: footStage.state.lastPlantReach[1],
        /** v0.9.302：这只脚这一帧在「起步跨步」里（停稳后重新起步时的主动迈步） */
        footStepOutR: footStage.state.lastPlantStepOut[0],
        footStepOutL: footStage.state.lastPlantStepOut[1],
        /** v0.9.303：这一步的相位（rad）与步幅（m，一个完整周期 = 两步的距离） */
        plantPhase: footStage.state.lastPlantPhase,
        plantStride: footStage.state.lastPlantStride,
        /** 接触状态机（影子观测）：几何反解的相位 vs `phase`（Core 按里程推的） */
        contactPhase: contactS.phase,
        contactStance: contactS.stance,
        contactOff: contactS.stanceOff,
        contactSteps: contactS.steps,
        contactReach: contactS.reach,
        contactFwdM: contactS.fwdM,
        contactRaw: contactS.raw,
        /**
         * v0.9.299：下盘所有权（影子）。
         *
         * `lowerOwner` 是状态机算的；`lowerObserved` 是从现有权重反推的「此刻实际谁在管」。
         * 两者分歧的帧数才是有用的数 —— `start` 反推不出来（现状没这个态），所以它在
         * `start` 期间的「分歧」是预期的，不是 bug。`lowerRejected` 恒 0 才是对的
         * （它数的是非法边 / 防抖拦截）。
         */
        lowerOwner: lowerOwnerS.owner,
        /**
         * v0.9.301 · 起步窗口：`inStart` = 静止 → 有速度的前 0.5s；
         * `startGain` = 这一帧给 IK 的权重增益（0 表示完全不开 IK，1 表示正常）。
         * 与 `ikWeight` 并排看：两者差的就是这个窗口压掉的那部分。
         */
        inStart: motion.startWin.inStart,
        startGain: motion.startWin.gain,
        lowerObserved: observedLowerOwner(
          { grounded: stopSettleIn.grounded, speed: stopS.prevSpeed, moveSpeed },
          stopS.stopT, postureS.idleW,
        ),
        lowerTransitions: lowerOwnerS.transitions,
        lowerRejected: lowerOwnerS.rejected,
        /** 本次停步「时间出口已到、脚还没站住」的时长（s）—— 几何出口比时间出口晚多少 */
        lowerStuckSec: lowerOwnerS.lastStuckSec,
        /**
         * v0.9.299：骨盆下沉账本（只记账不合并）。`sinkSum` 是四源之和，`sinkPeak` 是
         * 最大单源；两者差得多就说明有重叠帧。判据还没定，先看分布。
         */
        sinkSum: sinkL.sumM(),
        sinkPeak: sinkL.peakM(),
        sinkPeakSrc: sinkL.peakSrc(),
        sinkSources: sinkL.count(),
        sinkOverlap: sinkL.overlapping(),
        sinkOf: { ...sinkL.amounts() },
        turnFeet: !!footStage.state.lastTurnFeet,
        turnFeetErr: footStage.state.lastTurnFeet
          ? [footStage.state.lastTurnFeet.err[0] * 180 / Math.PI, footStage.state.lastTurnFeet.err[1] * 180 / Math.PI]
          : [0, 0],
        turnFeetSwing: footStage.state.lastTurnFeet?.swing ?? -1,
        turnFeetStep: footStage.state.lastTurnFeet?.stepped ?? 0,
        turnFeetClamped: footStage.state.lastTurnFeet?.clamped ?? 0,
        turnFeetDeferred: turnFeet.deferred,
        turnFeetShift: footStage.state.lastTurnFeet?.shift ?? 0,
        turnFeetSink: footStage.state.lastTurnFeet?.sink ?? 0,
        turnFeetKnee: [footStage.state.lastKneeYaw[0] * 180 / Math.PI, footStage.state.lastKneeYaw[1] * 180 / Math.PI],
        ...footMinY(),
      };
    },
    setAnimStages: (v: boolean) => { stages.setEnabled(v); },
    animStageReport: () => stages.report(),
    animStagePoseAt: (id: string) => stages.poseAt(id),
    soloAnimStage: (id: string | null) => { stages.solo(id); },
    restoreAnimStage: (id: string) => {
      // 快照记的节点是姿态缓冲的句柄（`probeNodes` 拿到的就是代理），
      // 所以 restore 写进的是缓冲 —— 立刻提交一次，外面读真实节点才看得见。
      const ok = stages.restore(id);
      if (ok) commitPose();
      return ok;
    },
    gaitYaw(): number {
      return motion.lastGaitYaw;
    },
    arrowDirection(): { x: number; y: number; z: number } {
      arrowModel.updateWorldMatrix(true, false);
      const e = arrowModel.matrixWorld.elements;
      // 第 3 列 = 变换后的局部 +Z；归一化去掉上游缩放影响
      const x = e[8];
      const y = e[9];
      const z = e[10];
      const len = Math.hypot(x, y, z) || 1;
      return { x: x / len, y: y / len, z: z / len };
    },
    weaponBlade() {
      if (!weaponS.currentWeapon) return null;
      return readBlade(parts[weaponS.currentWeapon].right);
    },
    bladesWorld() {
      if (!weaponS.currentWeapon) return { right: null, left: null };
      return {
        right: readBlade(parts[weaponS.currentWeapon].right),
        left: readBlade(parts[weaponS.currentWeapon].left),
      };
    },
    shieldWorld() {
      const cw = weaponS.currentWeapon;
      if (!cw || !shieldWeaponSet.has(cw)) return null;   // v9s.169：由配置声明，不写死武器 id
      const g = parts[cw].left;
      if (!g || !g.visible) return null;
      g.updateWorldMatrix(true, false);
      const p = new THREE.Vector3().setFromMatrixPosition(g.matrixWorld);
      // 盾板在模型局部是 XY 平面 + 法线沿 +Z（见 rig-parts.makeShield），
      // 所以把局部 +Z 转到世界就是「盾面正对的方向」。
      const n = new THREE.Vector3(0, 0, 1).transformDirection(g.matrixWorld).normalize();
      const u = new THREE.Vector3(0, 1, 0).transformDirection(g.matrixWorld).normalize();
      // v9s.170：矩阵没算好（NaN / 零缩放）时明确返回 null，不把脏数据当读数。
      // 旧版会把 NaN 一路传给验收脚本，读出来像「盾面朝向 0°」，比报错更难查
      // （clipLab.preview 在无头 harness 下就踩过这个）。
      const fin = (v: THREE.Vector3): boolean =>
        Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
      if (!fin(p) || !fin(n) || !fin(u)) return null;
      // yaw 减角色朝向 → 0 表示盾面正对角色前方；正 = 偏向角色右侧。
      const yawAbs = Math.atan2(n.x, n.z);
      const rel = yawAbs - swingS.lastRootTurn;
      const yawRel = Math.atan2(Math.sin(rel), Math.cos(rel));
      return {
        pos: { x: p.x, y: p.y, z: p.z },
        normal: { x: n.x, y: n.y, z: n.z },
        // v9s.169：盾板上轴（局部 +Y → 世界）。此前盾板被钉成「上轴 = 世界上」，
        // 有了 shieldRoll 之后要能读出它到底歪没歪。
        up: { x: u.x, y: u.y, z: u.z },
        pitchDeg: (Math.asin(clamp(n.y, -1, 1)) * 180) / Math.PI,
        yawDeg: (yawRel * 180) / Math.PI,
        mountX: (linkS.offBladeDbg.mountX * 180) / Math.PI,
        chain: (linkS.offBladeDbg.chain * 180) / Math.PI,
        wBlend: linkS.offBladeDbg.wBlend,
        // v9s.169：本帧生效的两个盾面自由度（0 = 旧行为），验收 / 调试直接读
        follow: swingS.swingShieldFollow,
        roll: swingS.swingShieldRoll,
      };
    },
    animProbe() {
      return probe ? probe.report() : null;
    },
    dispose(): void {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          const m = obj.material;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m.dispose();
        }
      });
    },
  };
}
