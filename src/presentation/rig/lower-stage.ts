/**
 * `1.0 lower` 这一层（v0.9.339 从 `voxel-rig.ts` 的 [8/9] 段搬出）。
 *
 * ## 它是什么
 *
 * 帧流水线的**下盘 + 帧首输入**：从「这一帧持什么武器、按没按攻击、往哪走」
 * 一路算到「骨盆该沉多少、脚该被 IK 钉在哪」。上半身（`1.1` 起）由后面的层接着叠。
 *
 * ## 为什么是工厂，不是一组纯函数
 *
 * 这一层要**写骨骼**（`editJoint` / `setJoint` / `addJoint` / `hipsP`），而骨骼槽是
 * 每个 `createVoxelRig()` 实例各一份。纯函数拿不到它们，静态函数也拿不到。
 * 所以这里是一个工厂：构造期把「这块骨骼 + 每帧状态 + 配置」交进来，
 * 返回 `runLower` 一个闭包。
 *
 * ## deps 的字段就是这一层的依赖清单
 *
 * 以前这些量是 `voxel-rig.ts` 里 500 行的隐式闭包，谁都能读。搬出来之后
 * **长什么样全写在这个类型里**：加一个依赖就要动 `LowerStageDeps`，
 * 抄漏一个就编译不过 —— 这正是把段落搬出组合根想要的约束。
 *
 * 分为四组：
 *
 * | 组 | 内容 | 生命周期 |
 * | --- | --- | --- |
 * | `bones` | 10 个关节槽 + 两次 Euler 分解顺序 | 随骨架，构造期固定 |
 * | `pelvis` | 骨盆累加器 / 真实节点 / 落盘函数 | 同上（累加器每帧 `reset`） |
 * | `cfg` | 动画 / 步态 / 惯性 / IK / 朝向配置 + 体型量 | 随 `createVoxelRig()` 参数，构造期固定 |
 * | `st` | 每帧状态对象（步态、停步、惯性、持械站姿…） | 跨帧，**引用**传递 |
 *
 * ## 一条必须记住的顺序
 *
 * `applyPelvisOffset` 写的是 `pelvisAccum.hips`，而它**就是** `hipsP`（同一对象）。
 * `blendCombatPose` 会按权重混这个对象 —— 所以任何写骨盆位移的段都必须排在
 * `2.0 combat` 的 blend 之前。本层整段都在 `2.0` 之前，天然满足；改动时别把
 * `stepLowerOffsets` 挪到后面去。
 *
 * ## 本层 13 段，按**调用顺序**排（不是定义顺序）
 *
 * 全局段号 1–17 跨三个文件：本文件 1–12，`spine-stage.ts` 14–16，`foot-stage.ts` 17。
 * 号里有三处需要解释（6 / 10 是拆层时漏标的，13 已作废），不是笔误：
 *
 * | 段 | 函数 | 产出（下一段要用） |
 * | --- | --- | --- |
 * | 1 | `stepArmedIdle` | `readyW`（站姿强度）、`landPulse` |
 * | 2 | `stepAttackLayer` | `attacking` / `turnActive` / `fx,fz` / `turnRateGame` |
 * | 3 | `stepHipYaw` | `speed` / `latRatio` / `backKeep` / 击退并入后的 `gaitSpeed` |
 * | 4 | `stepStopYawDigest` | `dtw`（游戏时间步长）、`motion.hipYaw` |
 * | 5 | `stepGait` | `realDrive`（真实位移）、`drive`（装配后，可能含攻击等效驱动） |
 * | **6** | `stepTurnBlend` | `driveS.dirDriveF/R` 的平滑值 |
 * | 1.05 | `footIntents` | `framePose.footModes` —— **只观测**，不参与求解 |
 * | 7 | `stepStopSettle` | `inStop` / `plantPhase` / `gaitPose` |
 * | 8 | `stepMoveTakeover` | 改写后的 `gaitPose` |
 * | 9 | `stepIdlePosture` | `idleW` / `sink` / `shift` / 重混后的 `gaitPose` |
 * | **10** | `stepTurnInPlace` | `motion.lastTurnStep` |
 * | 11 | `stepStopInertia` | 把 `gait` 落到髋 / 膝 / 肩 / 肘（惯性本身已删） |
 * | — | `stepStartWindow` | `motion.startWin`（没有全局号：它夹在 11 与 12 之间） |
 * | 12 | `stepLowerOffsets` | `ikBase` / `ikCfg` + 骨盆的 **4 笔增量** |
 *
 * **13 号已不存在**：它曾是「上半身叠加层」，v0.9.324 拆成 `14/15/16` 三段。
 * 6 与 10 是拆层时补标的（原来写成 `—`），所以中间会看到跳号。
 *
 * ## 骨盆 y 的 6 笔账（读这一层最常卡住的地方）
 *
 * 一帧往骨盆 y 上写数的有 6 个来源，**只有第 1 笔是整体赋值**，其余都是累加：
 *
 * | # | 来源 | 写法 | 在哪 |
 * | --- | --- | --- | --- |
 * | 1 | 步态起伏 `gait.pelvisY` | `hipsP.y = …`（基准） | 第 11 段 |
 * | 2 | 停步惯性 `stopBodyDip` | `'free'` | 第 12 段 ①（v0.9.310 起恒 0） |
 * | 3 | 斜跨站姿 `postureS.sink` | `follow` / `held` | 第 12 段 ② |
 * | 4 | 移动压低 `inertia.crouch` | `follow` / `ride` | 第 12 段 ③ |
 * | 5 | 驼背常驻 `kneeSink` | `follow` | 第 12 段 ③ 之后 |
 * | 6 | 体态升降 `pelvisLift/Drop` | `follow` / `ride` | 第 12 段 ④ |
 *
 * 第 1 笔和第 12 段之间隔着一次 `flushPelvis`（第 11 段末尾）—— 那是 IK 基准，
 * 之后的每一笔都留成「脚由 IK 拉回」的残差。**账本不全**：`sink-ledger.ts` 只记
 * `land / posture / stop / knee`，第 4 笔（量最大）不在里面，见该文件注释。
 */

import type { FootModes, JointPose } from '../anim/pose';
import { addJoint, editJoint, setJoint } from '../anim/pose';
import { captureIKBase } from '../rig-ik';
import { applyPelvisOffset, flushPelvis } from './apply';
import type { PelvisAccum, PelvisNodes } from './apply';
import { createChassisLag, stepChassisOnce } from '../chassis';
import { moveCrouchWeight } from '../anim/pelvis-drop';
import { leanAxes } from '../anim/lean-axis';
import { solveInertiaPose } from '../inertia';
import {
  assembleGaitDrive, projectGaitDrive, stepTurnBlend,
} from '../anim/locomotion';
import {
  stepMoveTakeover as stepMoveTakeoverImpl, stepStopSettle as stepStopSettleImpl,
} from '../anim/locomotion-stop';
import type { MoveTakeoverInput, StopSettleInput } from '../anim/locomotion-stop';
import { stepAttackWeights } from '../anim/combat';
import type { CombatLayerState } from '../anim/combat';
import type { GaitAssembleInput, GaitAssembleState } from '../anim/locomotion';
import type {
  CharacterState, CombatState, GaitViewConfig, HurtState, IKViewConfig,
  LeanViewConfig, OrientationViewConfig, ProgramAnimViewConfig, SheathSwayConfig,
  LinkState, StanceViewConfig, TurnInPlaceState, WeaponId,
} from '../../core';
import type { FrameBoard } from '../anim/frame-board';
import type { LowerClock, LowerMotion } from './lower-motion';
import {
  backHipYawTarget, backStrafeKeep, footIntents, hipFlipWeight, hipTrackRate,
  idleStanceConfig, slewGate, slewHipTarget, strafeHipYaw, stopYawFade, turnSpinGate,
} from '../gait';
import { stepIdlePosture } from '../anim/posture';
import { stepTurnInPlace } from '../anim/locomotion';
import { createStartWindowState, stepStartWindow } from '../anim/locomotion-start';
import { wrapAngle } from '../../core';
import type { IKBase } from '../rig-ik';
import type { GaitDrive } from '../program-anim';
import type { StopSettleState } from '../anim/locomotion-stop';
import type { PostureState } from '../anim/posture';
import type { GaitDriveState } from '../program-anim';
import type { GaitPose } from '../gait';
import type { PostureBase } from '../rig-base';
import type { SinkLedger } from './sink-ledger';
import { advanceGaitPhaseShadow, createGaitPhaseShadow, gaitPhaseShadowDebug } from '../anim/gait-phase';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 速度 / 长度比较的通用死区（与 `voxel-rig.ts` 同值） */
const EPS = 1e-6;
/** 这一层写姿态用的骨骼槽（构造期从 `buildSkeleton()` 的结果里取）。 */
export type LowerBones = {
  hipRj: JointPose; hipLj: JointPose;
  kneeRj: JointPose; kneeLj: JointPose;
  shR: JointPose; shL: JointPose;
  elR: JointPose; elL: JointPose;
  hipsJ: JointPose;
  /** 骨盆位移的语义槽（`framePose.joints[J.hips].p` 本身） */
  hipsP: { x: number; y: number; z: number };
  /** 髋 / 肩的 Euler 分解顺序（两者不同：`ZYX` / `YXZ`，写错就是「角度对、姿态歪」） */
  hipOrder: 'ZYX'; shoulderOrder: 'YXZ';
};

export type LowerStageDeps = {
  bones: LowerBones;
  /** 骨盆累加器与真实节点（`applyPelvisOffset` / `flushPelvis` / IK 基准） */
  pelvis: {
    acc: PelvisAccum;
    nodes: PelvisNodes;
    realPelvis: unknown;
    realLower: unknown;
  };
  cfg: {
    animCfg: ProgramAnimViewConfig;
    gaitCfg: GaitViewConfig;
    leanCfg: LeanViewConfig;
    ikConfig: IKViewConfig;
    ori: OrientationViewConfig;
    sheathCfg: SheathSwayConfig | undefined;
    moveSpeed: number;
    /** 骨盆位移的米 / 角度换算（`rigScaleFor(legLength)`） */
    pelvisScale: number;
    /** 驼背体型的常驻下沉（m） */
    kneeSink: number;
    legLength: number;
    /** 待机斜跨参数（`idleStanceConfig(gaitCfg)`；`null` = 整层关闭） */
    idleCfg: ReturnType<typeof idleStanceConfig> | null;
    /** 角色个性站姿（`PostureBase`；`undefined` = 标准人） */
    posture: PostureBase | undefined;
  };
  st: {
    motion: LowerMotion;
    weaponS: WeaponStanceState;
    combatS: CombatLayerState;
    driveS: GaitDriveState;
    stopS: StopSettleState;
    postureS: PostureState;
    sinkL: SinkLedger;
    gaitAsmS: GaitAssembleState;
    gaitAsmInput: GaitAssembleInput;
    stopSettleIn: StopSettleInput;
    takeoverIn: MoveTakeoverInput;
    /** 起步窗口状态（`createStartWindowState()`） */
    startS: ReturnType<typeof createStartWindowState>;
    /** 收放武器的权重（`sheathS.sheathW`，1 = 背在背上） */
    sheathS: { sheathW: number };
    /** 帧时钟（`localTime` / `lastNow`） */
    clock: LowerClock;
  };
  /** 帧内黑板：本层写输入，`1.x` 层读 */
  frame: FrameBoard;
  /** 姿态本体（只写 `footModes`，其余层写） */
  framePose: { footModes: FootModes };
  /** 诊断表的层边界标记（`anim-probe` / `anim-stages` 的同一个入口） */
  mark: (label: string) => void;
  /** 落地脉冲（写 `pulseS`，属于帧时钟那一家，不在本层） */
  landPulse: (c: CharacterState, now: number) => number;
  /** 持械站姿的移动量插值（`mixStance`，属于 `upper` 族的静态数据） */
  mixStance: (base: StanceViewConfig | null, moveK: number) => StanceViewConfig | null;
};

/** `weaponS` 里本层读写的那一份（完整定义在 `voxel-rig.ts` 的逐帧状态段） */
export type WeaponStanceState = {
  stanceCfgNow: StanceViewConfig | null;
  stanceWeapon: WeaponId | null;
  stanceWeight: number;
  stanceEffW: number;
  stancePitch: number;
  stancePitchOff: number;
  stanceYaw: number;
};

export type LowerStage = {
  runLower: (g: LowerGlobals) => void;
  /**
   * v0.9.379 · 相位诊断：本层推进出来的相位与 Core 同名量的累计偏差。
   * 只在迁移期用；接管完成后可以删。
   */
  phaseDebug: () => { phase: number; devFrames: number; devMax: number };
};

/** 本帧共享的只读输入（`makeGlobals()` 的产出，与 `voxel-rig.ts` 同一份类型） */
export type LowerGlobals = {
  c: CharacterState; combat: CombatState; hurt: HurtState;
  frameDt: number; dt: number; gameDt: number;
  coreTime: number | undefined;
  channeling: boolean;
  link: LinkState | undefined;
  turn: TurnInPlaceState | undefined;
  /** v0.9.370 · 只留朝向：腿的输入换成常量，下盘 / 倾斜照常 */
  poseOnly: boolean;
};

export function createLowerStage(d: LowerStageDeps): LowerStage {
  const {
    hipRj, hipLj, kneeRj, kneeLj, shR, shL, elR, elL, hipsJ, hipsP,
    hipOrder: HIP_ORDER, shoulderOrder: SHOULDER_ORDER,
  } = d.bones;
  const pelvisAccum = d.pelvis.acc;
  const pelvisOffsetNodes = d.pelvis.nodes;
  /** v0.9.369 · 底盘落后量的状态（表现层，不进快照，与 `hipYaw` 同类） */
  const chassisLagS = createChassisLag();
  /**
   * v0.9.379 · 步态相位（**本层拥有**）。
   *
   * 从 Core 的 `c.gaitPhase` 搬来：累加式子逐位相同（`位移 / 步幅 × TAU`），
   * 停步重置只借 Core 的 `gaitStandT` 时刻信号（判据需要「摇杆回中」，那不在
   * `CharacterState` 里）。Core 的同名量暂时继续写，用来对拍 —— 两边不同时
   * `phaseDebug()` 的 `devFrames` 会涨。
   */
  const gaitPhaseS = createGaitPhaseShadow();
  const pelvisReal = d.pelvis.realPelvis as Parameters<typeof captureIKBase>[0];
  const lowerReal = d.pelvis.realLower as Parameters<typeof captureIKBase>[1];
  const {
    animCfg, gaitCfg, leanCfg, ikConfig, ori, sheathCfg,
    moveSpeed, pelvisScale, kneeSink, legLength,
  } = d.cfg;
  const {
    motion, weaponS, combatS, driveS, stopS, postureS, sinkL,
    gaitAsmS, gaitAsmInput, stopSettleIn, takeoverIn, startS, sheathS, clock,
  } = d.st;
  const frame = d.frame;
  const framePose = d.framePose;
  const idleCfg = d.cfg.idleCfg;
  const posture = d.cfg.posture;
  const mark = d.mark;
  const stepLandPulse = d.landPulse;
  const mixStance = d.mixStance;

  // ==========================================================================
  // 以下正文逐字搬自 `voxel-rig.ts`（v0.9.338 的 [8/9] 段），只删掉了一层缩进。
  // **不要在这里重排段落**：这一层是流水线不是叠加，段的先后就是数据依赖。
  // ==========================================================================

  /** 1/17 · v9s.32 持械待机姿态：按武器取基准偏移，换武器时淡入 */
  function stepArmedIdle(c: CharacterState, combat: CombatState, frameDt: number, coreTime: number | undefined, dt: number): { readyW: number; landPulse: number } {
    // 只改「非攻击」基准（步态摆臂 + 躯干朝向）；攻击时 applyCombatPose 会整体
    // 覆盖手臂 / 躯干，交叉淡出仍以这里写好的姿态为起点，所以起手不再从
    // 「统一徒手站姿」开始，而是从「这把武器的持械站姿」开始。
    // v9s.89：移动量（0 = 站住 / 1 = 走起来）。取上一帧的 `crouchSmooth`
    // （本帧的它要到 1.3 体态层才更新，差一帧对 0.2s 的过渡无感），
    // 用 smoothstep 而不是线性：起停两端才不会「到点卡一下」。
    const moveRaw = clamp((motion.crouchSmooth - 0.1) / 0.4, 0, 1);
    const moveK = moveRaw * moveRaw * (3 - 2 * moveRaw);
    // v9s.93：接敌权重。武器收在背上（sheathW → 1）时，**持械姿态整体不成立** ——
    // 手是空的，摆出「双手端剑」的架子只会显得在演。所有 stance 通道统一乘这个系数，
    // 于是非接敌时骨架回到「步态 + 体态」的裸基准，也就是自然站立 / 走路。
    // 差一帧读取（sheathW 在帧尾更新）对 0.34s 的过渡无感。
    const readyW = sheathCfg?.enabled ? clamp(1 - sheathS.sheathW, 0, 1) : 1;
    weaponS.stanceCfgNow = mixStance(animCfg.stance?.[combat.weapon] ?? null, moveK);
    if (weaponS.stanceWeapon !== combat.weapon) {
      weaponS.stanceWeapon = combat.weapon;
      weaponS.stanceWeight = weaponS.stanceCfgNow ? 0 : 1;
    }
    const stanceDur = Math.max(0.01, weaponS.stanceCfgNow?.blend ?? 0.22);
    weaponS.stanceWeight = Math.min(1, weaponS.stanceWeight + dt / stanceDur);
    weaponS.stanceEffW = (weaponS.stanceCfgNow ? weaponS.stanceWeight : 0) * readyW;
    const stanceK = weaponS.stanceEffW;
    weaponS.stancePitch = ((weaponS.stanceCfgNow?.bladePitchDeg ?? 0) * Math.PI) / 180 * stanceK;
    weaponS.stancePitchOff = ((weaponS.stanceCfgNow?.bladePitchOffDeg ?? 0) * Math.PI) / 180 * stanceK;
    // v9s.86：剑身水平偏转（「端在身侧」需要绕竖直轴的那一档，仰角给不了）
    weaponS.stanceYaw = ((weaponS.stanceCfgNow?.bladeYawDeg ?? 0) * Math.PI) / 180 * stanceK;

    const now = coreTime === undefined ? (clock.localTime += frameDt) : coreTime;
    clock.lastNow = now;
    const landPulse = stepLandPulse(c, now);

    return { readyW, landPulse };
  }

  /** 2/17 · v8c/v8d 攻击分层：charging / 法杖引导保持真实步态 */
  function stepAttackLayer(c: CharacterState, combat: CombatState, turn: TurnInPlaceState | undefined, gameDt: number, dt: number): { attacking: boolean; turnActive: boolean; fx: number; fz: number; k: number; turnRateGame: number } {
    // 二者 combat.phase 仍 idle → attacking=false，不进近战分层（见 stepAttackWeights）。
    const attacking = combat.phase !== 'idle';
    /** v9s：Core 的原地转身状态机是否正在驱动一次转身（静止盯视目标绕到背后） */
    const turnActive = turn?.phase === 'active';
    stepAttackWeights(combatS, attacking, dt, animCfg.attack);

    const fx = Math.sin(c.bodyYaw);
    const fz = Math.cos(c.bodyYaw);
    // v9s.93：首帧用当前速度/朝向做基准，避免 (v−0)/dt 的假加速度脉冲。
    if (!motion.prevInitialized) {
      motion.prevVx = c.velocity.x; motion.prevVz = c.velocity.z; motion.prevBodyYaw = c.bodyYaw;
      motion.prevInitialized = true;
    }
    const rawAx = (c.velocity.x - motion.prevVx) / dt;
    const rawAz = (c.velocity.z - motion.prevVz) / dt;
    // 限幅：复位 / 传送 / 受击击退带来的速度突变不应造成抽搐
    const ax = clamp(rawAx, -60, 60);
    const az = clamp(rawAz, -60, 60);
    const k = 1 - Math.exp(-leanCfg.smoothing * dt);
    // v9s.93：低通作用在**世界空间加速度矢量**上（惯性本体与朝向解耦），
    //   再用当帧 f 投影出「身体前后」分量。朝向恒定时 LPF[a]·f ≡ LPF[a·f]，
    //   逐帧等价旧行为；转身时不再把坐标系旋转滤成虚假的加减速。
    motion.smoothAx += (ax - motion.smoothAx) * k;
    motion.smoothAz += (az - motion.smoothAz) * k;
    // v0.9.383 · **轴统一**：前后与左右是同一个世界加速度矢量在当帧身体两轴上的投影。
    // 旧版前向走 `smoothA·f`、侧向走 `−turnRate·speed`（标量）—— 两条不同的物理量、
    // 两套时间常数，于是「朝向与加速度方向不一致」时只会前倾、不会侧压。
    const axes = leanAxes(motion.smoothAx, motion.smoothAz, c.bodyYaw);
    const along = axes.along;
    const lat = axes.lat;
    const turnRate = wrapAngle(c.bodyYaw - motion.prevBodyYaw) / dt;
    /** v9s.45：同一段转角按**游戏时间**再算一次 —— 只给转身闸门用。
     *  常速下 gameDt ≡ frameDt，两者逐位相同；慢放时闸门才不会半开。 */
    const turnRateGame = gameDt > 1e-6
      ? wrapAngle(c.bodyYaw - motion.prevBodyYaw) / gameDt
      : 0;
    const maxF = (leanCfg.maxForwardDeg * Math.PI) / 180;
    const maxS = (leanCfg.maxSideDeg * Math.PI) / 180;
    // 加速前倾（+），刹车后仰（-）；惯性已体现在 smoothA 上。
    // 侧倾吃横向加速度（绕圈时就是向心加速度 ω·v，与旧式同量级，见 `sideAccelGain`）。
    //
    // 两侧输入的形状不同：加速受 `accel` 限制、渐进；松手时 `friction=14` 给一个阶跃。
    // 早期版本因此给后仰单独限幅（`maxBackDeg`），再单独缓释（`backSmoothing` →
    // `decelSmoothing`），判据从「沿向加速度为负」一路修到 `v·a < 0` + 门闩。
    //
    // v0.9.387：**特例本身就是问题**。
    //
    // 每一版都在回答「哪些变化该慢」，而正确答案是「所有变化都慢」—— 身体不能瞬间
    // 改变倾角，这是几何事实，不是某个方向的特权。判据越精细，漏掉的边越多：
    // 锁定朝向前后拖（W/S 交替）时加速度一帧从 −50 翻到 +50，`smoothA` 一帧走 +7，
    // `targetF` 从 3° 顶到 13°，赋值分支原样送出去 —— 实测单帧 **9.97°**、总俯仰
    // 3.89°，就是「生硬的俯身和仰头」。同一套代码的侧向只有 1.5°/帧，因为侧向
    // 从来只有一阶惯性、**没有赋值分支**。
    //
    // 现在两条轴只有一条规则：`lean += (target − lean) · k`，同一个 `k`。
    // - 加速：目标在长，身体按 k 追上去（起步 0.125s 建立前倾，与真人一致）；
    // - 减速：目标翻负，身体按同一个 k 跟过去（后仰保留，只是不再一帧到位）；
    // - 前后拖：目标在 ±限幅之间来回，输出是连续的指数曲线；
    // - 撞墙 / 转身 / 斜向：没有分支，自然一样。
    //
    // 代价：v9s.93 的「转身一帧反号」不再成立（身体要 4~5 帧才转过去）。那条契约
    // 本来是用「赋值」实现的，现在改由「世界矢量与朝向解耦」本身来守。
    const backMax = Number.isFinite(leanCfg.maxBackDeg)
      ? (Math.max(0, leanCfg.maxBackDeg) * Math.PI) / 180
      : maxF;
    // 加速前倾（+），刹车后仰（−）；惯性已体现在 `smoothA` 上。
    const targetF = clamp(along * leanCfg.accelGain, -backMax, maxF);
    // `lat > 0` = 世界加速度指向身体右侧 → 向右倾（`torso.z` / `pelvisRoll` 负）。
    const targetS = clamp(-lat * leanCfg.sideAccelGain, -maxS, maxS);
    motion.leanForward += (targetF - motion.leanForward) * k;
    motion.leanSide += (targetS - motion.leanSide) * k;
    // v0.9.381 · 侧倾的「稳态 / 波动」分解 → 共线度。
    //
    // 用户口径：「左右晃时上半身倾斜小些，连续一个方向转时上半身倾斜趋向骨盆和脚支撑点的
    // 连线方向」。这两件事的差别只是**稳态分量占比**，所以用两遍一阶低通拆：
    //   d = LPF(leanSide)                稳态（过弯的向心分量）
    //   e = LPF(|leanSide − d|)          波动的平滑包络（左右换向）
    //   k = |d| / (|d| + e)              共线度 0..1
    //
    // 实测横移 8 帧换向 k≈0.03、前进 +1.5°/帧 过弯 k≈0.82（`tests/inertia-cohesion`）。
    // 用包络做分母而不是瞬时值：`leanSide` 过零点时 `|leanSide| → 0`，
    // 直接除会跳；两个慢变量相除本身连续，不需要再平滑一次。
    //
    // **dt = 0 的帧（0 步帧）不动状态** —— `1 - exp(0) = 0`，两行 `+=` 自然跳过；
    // `sideCohesion` 用上一帧的 d/e 重算，值不变。
    const cohRate = Number.isFinite(leanCfg.sideCohesionSmoothing)
      ? Math.max(0, leanCfg.sideCohesionSmoothing) : 0;
    if (cohRate > 0) {
      const kc = 1 - Math.exp(-cohRate * dt);
      motion.sideD += (motion.leanSide - motion.sideD) * kc;
      motion.sideE += (Math.abs(motion.leanSide - motion.sideD) - motion.sideE) * kc;
      motion.sideCohesion = Math.abs(motion.sideD)
        / Math.max(Math.abs(motion.sideD) + motion.sideE, 1e-6);
    } else {
      // 配置关掉：恒 0 = 「腰上折」那一半。d/e 不更新也没有读者，不必清。
      motion.sideCohesion = 0;
    }
    motion.prevVx = c.velocity.x;
    motion.prevVz = c.velocity.z;
    motion.prevBodyYaw = c.bodyYaw;

    return { attacking, turnActive, fx, fz, k, turnRateGame };
  }

  /** 3/17 · 下盘偏航（v8b）：连续、限幅、指数平滑，绝不 angle-wrap */
  function stepHipYaw(c: CharacterState, hurt: HurtState, fx: number, fz: number): { speed: number; knockActive: boolean; gaitVX: number; gaitVZ: number; gaitSpeed: number; latRatio: number; bodyFwdRatio: number; backKeep: number } {
    // 旧版 whole-lower 转向用 wrapAngle(moveYaw - bodyYaw)：这个角度差在 ±π 处
    // 从 +π 翻到 -π，引导飞弹（身体朝瞄准方向、移动方向任意，尤其后退 / 瞄准与移动
    // 反向）时下盘会瞬间翻转约 2×幅度，观感就是「跨朝向跳变」。
    // 改用「速度在身体局部的侧向占比」驱动：latRatio ∈[-1,1] 连续，前进/后退≈0
    // （倒着走下盘不翻转）、纯侧移±1；再乘 legYawScale 限幅到 hipYawMaxDeg，
    // 最后指数平滑。全链路没有 atan2 / wrapAngle，任何朝向都不可能跳变。
    const speed = Math.hypot(c.velocity.x, c.velocity.z);
    // v9q：击退冲量由 Core 直接加到 position、不进 velocity（movement.ts 第 4 步），
    // 所以只看 velocity 的步态会「身体被推走、腿却不动」= 整体平移滑步。按配置比例
    // 把击退速度并入**步态驱动**，让下盘沿击退方向迈出后撤步；hipYaw / 惯性倾斜 /
    // 停步门控仍只用原 velocity，击退不会误触发侧移偏转或收相。纯表现层，不进快照。
    const knockScale = clamp(gaitCfg.knockGaitScale ?? 0, 0, 1);
    const knockX = hurt.knockX * knockScale;
    const knockZ = hurt.knockZ * knockScale;
    // 拉 0 时连「击退期间不收相」也一并关掉，精确回到旧行为
    const knockActive = knockScale > 0 && Math.hypot(hurt.knockX, hurt.knockZ) > 1e-3;
    const gaitVX = c.velocity.x + knockX;
    const gaitVZ = c.velocity.z + knockZ;
    const gaitSpeed = Math.hypot(gaitVX, gaitVZ);
    stopS.lastGaitSpeed = gaitSpeed;
    const bRightX = Math.cos(c.bodyYaw);
    const bRightZ = -Math.sin(c.bodyYaw);
    const bodyLocalRight = c.velocity.x * bRightX + c.velocity.z * bRightZ;
    const latRatio = speed > EPS ? clamp(bodyLocalRight / speed, -1, 1) : 0;
    // v9s.14：侧后方走后退步时，下盘不是回正、而是朝**移动方向的反侧**转
    // （h = θ − 180°）—— 腿在后退摆，脚往移动方向蹬、膝盖朝反侧，下盘前后轴
    // 才与真实位移平行，脚掌才能钉住地面。v9s.13 的「归零」让轴停在身体正前方，
    // 与斜向移动差 45°，那部分横向位移没有脚补偿 = 滑步。
    const bodyFwdRatio = speed > EPS
      ? clamp((c.velocity.x * fx + c.velocity.z * fz) / speed, -1, 1)
      : 1;
    const backKeep = backStrafeKeep(
      bodyFwdRatio, gaitCfg.backStrafeStartDeg, gaitCfg.backStrafeFullDeg,
    );
    // v9n：纯侧移（|latRatio|→1）时多带转一点下盘，把一部分侧移分量变成前后迈步，
    // 避免两腿只有左右摆、看起来「双脚平行拖着走」。前进/后退 lat≈0 时增益为 0，完全不变。
    return { speed, knockActive, gaitVX, gaitVZ, gaitSpeed, latRatio, bodyFwdRatio, backKeep };
  }

  /** 4/17 · v9s · 停步下盘偏差消化 */
  function stepStopYawDigest(
    frameDt: number, gameDt: number, dt: number, turnRateGame: number,
    speed: number, latRatio: number, bodyFwdRatio: number, backKeep: number,
    bodyYaw: number, turnActive: boolean, attacking: boolean,
  ): { dtw: number } {
    // 缩的是「偏转目标」而不是 hipYaw 本身：latRatio 是方向比值，减速时目标仍保持
    // 停步前的偏转，若直接覆盖 hipYaw，下一帧就会被常规平滑拉回去，尾巴照样抽一下。
    // 淡出用上一帧缓存的收相状态（门控在下方才算完），一帧延迟在指数平滑下无可见差。
    if (stopS.stopYawPhase === 'settled' && stopS.lastGateResume
        && stopS.lastSpeed > stopS.lastPrevSpeed * 1.02 + 1e-4) {
      // 重新加速 = 玩家起步，交还常规平滑（低速巡航不走收相，不会误伤）
      stopS.stopYawPhase = 'none';
    }
    let yawFade = 1;
    if (stopS.stopYawPhase === 'blend') {
      const prog = stopS.lastInStop ? stopS.lastStopT : stopS.stopYawDrain;
      yawFade = stopYawFade(prog, gaitCfg.stopYawBlendMode, stopS.lastInStop);
      if (!stopS.lastInStop) {
        // 收相结束：afterStop 模式按独立计时继续消化（不依赖 turnInPlace 触发），
        // inStop 模式已消化完，或收相被 resume 中止 → 直接归零并进入 settled。
        stopS.stopYawDrain = Math.min(1, stopS.stopYawDrain + dt / Math.max(0.01, gaitCfg.stopYawAfterSec));
        const done = stopS.stopYawDrain >= 1
          || gaitCfg.stopYawBlendMode === 'inStop'
          || stopS.lastGateResume;
        if (done) {
          stopS.stopYawPhase = 'settled';
          yawFade = 0;
        }
      }
    } else if (stopS.stopYawPhase === 'settled') {
      // 已消化完：静止时精确归零；但用「速度 / 进入收相阈值」给偏转留回弹通道 ——
      // 重新加速时自然恢复侧移偏转，不必依赖隐晦的「连续两帧增速」判据。
      // 同时避免「进入下一次收相的第一帧」仍沿用 settled 的 0、下一帧又跳回 1 的抖动。
      yawFade = clamp(speed / Math.max(EPS, gaitCfg.stopEnterRatio * moveSpeed), 0, 1);
    }
    stopS.lastStopYawFade = yawFade;
    const strafeYaw = strafeHipYaw(
      latRatio, ori.legYawScale, ori.hipYawMaxDeg, gaitCfg.strafeHipBoost,
    );
    // v9s.44：身体自己在转的时候（朝向切换），① 不让「后退族」把胯拧向移动方向的反侧，
    // ② 目标推进限速 —— 两者合起来，转身只是一个干净的单向带转，不再「拧出去再拧回来」。
    // 一个开关管住整套对策：拉到 0 = 精确回到旧行为（A/B 用）
    const hipRate = (gaitCfg.hipYawTrackRateDeg ?? 0) * Math.PI / 180;
    const hipBackRate = (gaitCfg.hipYawBackRateDeg ?? 0) * Math.PI / 180;
    // v9s.45：闸门改成**一阶状态**（上升 0.06s / 下降 0.22s），并用游戏时间角速度判定。
    // 旧的瞬时值会在转身尾部几帧里从 1 掉到 0，「半开」时目标一帧能蹿 18~24°。
    /** 表现层「游戏时间」步长：常速下等于 frameDt，慢放时按时间缩放缩短。
     *  所有跟手感有关的积分（闸门、目标限速、下盘平滑）都用它 —— 慢放才是纯放大，
     *  不会把时间常数摊薄成「跟不上」。 */
    const dtw = gameDt > 1e-6 ? gameDt : frameDt;
    motion.spinBlend = hipRate > 0
      ? slewGate(motion.spinBlend, turnSpinGate(turnRateGame), dtw)
      : 0;
    // v9s.45：前 / 后相位共用一个权重（目标与限速必须一致，否则互相打架）
    const flip = hipFlipWeight(backKeep, motion.spinBlend);
    // v9s.45：`latRatio` / `bodyFwdRatio` 都是**方向比值**，速度趋零时方向全是噪声
    // （贴着墙被夹住时 v 只剩 1e-5，方向能一夜之间翻 90°）。按速度大小淡出偏转目标：
    // 正常走起来（>0.5 m/s）逐位不变，停下 / 被挡住时下盘回到正中，不再被噪声带着拧。
    const hipSpeedFade = clamp(speed / 0.5, 0, 1);
    // v0.9.369 · 底盘记忆（S1）：身体转了、下盘还没跟上的那一笔。
    //   移动           → 以 `MOVE_RATE_DEG` 追
    //   静止 + 转身    → 以 `TURN_RATE_DEG` 追（故意慢于 turnInPlace 的 260°/s）
    //   静止 + 不转身  → 冻结，落后原样留着（上半身自己转）
    //   任何状态       → 落后夹在 ±45°，超出把底盘拖着走 → `turnFeet` 抬脚
    // 用 `dtw`（游戏时间）积分：慢放时 `bodyDelta` 与 `dtw` 同步缩小，轨迹逐位一致。
    // 首帧对齐：rig 挂上来时 `bodyYaw` 可能已经不是 0（热重载 / 场景切换 /
    // 测试里手写朝向）。不锚定的话第一帧会记成「身体瞬移了一个角度」，
    // 底盘按规则落后 45°，而这一帧根本没人转身。
    if (!motion.chassisInit) {
      motion.lagBodyYaw = bodyYaw;
      motion.chassisInit = true;
    }
    const bodyDelta = frameDt > 1e-9 ? wrapAngle(bodyYaw - motion.lagBodyYaw) : 0;
    motion.lagBodyYaw = bodyYaw;
    const chassisMoving = speed > Math.max(0.05, moveSpeed * 0.05);
    // `hipYawTrackRateDeg = 0` 是 v9s.44 的 A/B 开关：「精确回到旧行为」。底盘记忆
    // 属于同一套对策，开关关掉时必须一起关 —— 否则 A/B 对照组里混进了半套新行为。
    const chassisOn = hipRate > 0;
    if (!chassisOn) chassisLagS.lag = 0;
    // 攻击期间也算「在动」：挥砍时身体会持续微调朝向（锁敌 / 追敌），底盘若冻结，
    // 腰会一路拧到 11° 还留在那儿（实测收招后 `hipYaw = −0.20 rad`，60 帧才回正）。
    const chassisTurning = turnActive || attacking;
    const rawTargetHipYaw = backHipYawTarget(
      bodyFwdRatio, latRatio, strafeYaw, flip,
    ) * yawFade * hipSpeedFade;
    // v9s.44/v9s.45：目标限速（度/秒 → rad/s）。短促的方向扫掠会被它削平：身体转身时
    // 下盘不再「先朝一侧拧过去、再拧回来」；后退相位单独一档更慢的上限。
    const targetHipYaw = slewHipTarget(
      motion.lastHipYawTarget, rawTargetHipYaw,
      hipTrackRate(hipRate, hipBackRate, flip), dtw, motion.spinBlend,
    );
    motion.lastHipYawTarget = targetHipYaw;
    // v9s.45：平滑也用游戏时间 —— 慢放时下盘的跟随速度与常速逐位一致，
    // 否则 0.25× 会把 83ms 的时间常数摊成 330ms，看起来「跟不上、追得慢」。
    // 底盘推进与 `hipYaw` 平滑**必须同一个子步循环**：只切其中一层，另一层的
    // 一阶离散化误差会在低帧率下放大（实测 13.1°，上限 1°）。
    const maxHip = (Math.max(0, ori.hipYawMaxDeg) * Math.PI) / 180;
    const nSub = Math.max(1, Math.round(dtw / (1 / 60)));
    const subDt = dtw / nSub;
    const subDelta = bodyDelta / nSub;
    const kSmooth = 1 - Math.exp(-ori.hipYawSmoothing * subDt);
    for (let i = 0; i < nSub; i++) {
      const off = chassisOn
        ? (stepChassisOnce(chassisLagS, {
          bodyDelta: subDelta, moving: chassisMoving, turning: chassisTurning, dt: subDt,
        }), -chassisLagS.lag)
        : 0;
      motion.hipYaw += (clamp(targetHipYaw + off, -maxHip, maxHip) - motion.hipYaw) * kSmooth;
    }
    // 诊断：本帧末的落后量与冻结状态
    motion.chassisOff = -chassisLagS.lag;
    motion.chassisHeld = chassisLagS.held;

    return { dtw };
  }

  /** 5/17 · 程序化步态（v8 / v8b） */
  function stepGait(c: CharacterState, combat: CombatState, attacking: boolean, gaitVX: number, gaitVZ: number, gaitSpeed: number, dtw: number, frameStep: number): { gaitYaw: number; realDrive: GaitDrive; drive: GaitDrive } {
    // 关键：腿挂在 lower 下（lower.rotation.y = hipYaw），所以腿的局部坐标系朝向是
    // bodyYaw + hipYaw，不是 bodyYaw。gait 必须用「下盘实际朝向」投影速度（见
    // `projectGaitDrive` 的注释），统一到同一基准后，下盘转向与腿摆动是协同而非重复叠加：
    // 下盘朝移动方向带转一点，腿再沿该局部方向迈步，世界方向始终等于真实速度方向。
    const gaitYaw = c.bodyYaw + motion.hipYaw;
    motion.lastGaitYaw = gaitYaw;
    // v0.9.367：同一个数，另一个名字 —— 下盘在世界里的朝向。S0 只命名、不驱动：
    // 写者仍是 `hipYaw`，这里跟着算，行为逐位不变（四份 golden 一条不动）。
    motion.chassisYaw = gaitYaw;
    // v9q：步态看的是「velocity + 击退冲量」，被推开时下盘才会跟着迈步。
    // v0.9.379：相位由本层推进（`gaitPhaseS`），Core 的同名量只用来对拍。
    // 用 `frameStep`（本帧逻辑时间）而不是 `dtw`（游戏时间）：慢放时位移仍按逻辑步
    // 累加，相位必须同源，否则慢放下腿会越走越慢。
    const phase = advanceGaitPhaseShadow(
      gaitPhaseS, c.position.x, c.position.z, frameStep, c.stride, c.gaitPhase, c.gaitStandT,
    );
    const realDrive = projectGaitDrive(
      phase, c.stride, gaitSpeed, gaitVX, gaitVZ, gaitYaw,
    );
    // 装配（攻击段识别 → 等效驱动 → 段间步幅过渡）整体在 `locomotion` 族里，
    // 状态跟着逻辑走：`gaitAsmS`。这里只喂本帧读数、收本帧结果。
    gaitAsmInput.realDrive = realDrive;
    gaitAsmInput.attacking = attacking;
    gaitAsmInput.attackId = combat.attackId;
    gaitAsmInput.attackProgress = combat.attackProgress;
    gaitAsmInput.attackBlend = combatS.attackBlend;
    // v0.9.392：本段预测位移 → 步数（见 `attackGaitDrive`）。`timings.lunge` 是 Core
    // 已经按目标距离缩放过的值，换目标 / 贴脸打都自动跟着变。
    gaitAsmInput.attackLunge = combat.timings.lunge ?? 0;
    gaitAsmInput.prevStride = driveS.lastDrive.stride ?? 0;
    gaitAsmInput.strideCfg = animCfg.stride;
    gaitAsmInput.dtw = dtw;
    const drive = assembleGaitDrive(gaitAsmS, gaitAsmInput);
    driveS.lastDrive = drive;

    return { gaitYaw, realDrive, drive };
  }

  /** 7/17 · v9n 停步收相（门控与相位扫掠在 `anim/locomotion-stop.ts`） */
  function stepStopSettle(c: CharacterState, dt: number, attacking: boolean, speed: number, knockActive: boolean, realDrive: GaitDrive, drive: GaitDrive, frozen = false): { inStop: boolean; plantPhase: number; gaitPose: GaitPose } {
    stopSettleIn.dt = dt;
    stopSettleIn.attacking = attacking;
    // v0.9.318：攻击期站距。按 `attackBlend` 淡入淡出（不用 `attacking` 布尔：
    // 起手 / 收势那几十毫秒里布尔的跳变会让两条腿一帧外展、一帧收回）。
    // v0.9.370：`frozen`（只留朝向）时不带攻击站距 —— 那条线的目的是把腿钉在
    // 一个静态跨步上，任何随攻击进度外展会变成「没被屏蔽的动作」。
    stopSettleIn.stanceW = frozen
      ? 0
      : Math.max(0, gaitCfg.stanceWidth ?? 0) * clamp(combatS.attackBlend, 0, 1);
    stopSettleIn.speed = speed;
    stopSettleIn.knockActive = knockActive;
    stopSettleIn.realDrive = realDrive;
    stopSettleIn.drive = drive;
    stopSettleIn.cfg = gaitCfg;
    stopSettleIn.moveSpeed = moveSpeed;
    stopSettleIn.legLength = legLength;
    // v0.9.379：相位改吃本层推进出来的 `realDrive.phase`（与 `c.gaitPhase` 逐位一致，
    // 但所有权已经在表现层）。`gaitStandT` 仍读 Core —— 它只提供「何时重置」的时刻。
    stopSettleIn.gaitPhase = realDrive.phase;
    // v0.9.306：Core 自己会把相位扫到并拢点（`gaitStandT`）；它在接管时，
    // 收相姿态与落脚 IK 都吃这个数，本模块不再二次插值。
    stopSettleIn.corePhase = realDrive.phase;
    stopSettleIn.coreStanding = c.gaitStandT >= 0;
    stopSettleIn.stride = c.stride;
    // v0.9.370：`frozen` 下速度必须报 0 —— 收相门控吃的是这两个分量，
    // 身体真的在走（`speed` 另有来源）而腿要静态时，这里不归零就会一直判「在移动」。
    stopSettleIn.velX = frozen ? 0 : c.velocity.x;
    stopSettleIn.velZ = frozen ? 0 : c.velocity.z;
    stopSettleIn.grounded = c.grounded;
    stopSettleIn.dirF = driveS.dirDriveF;
    stopSettleIn.dirR = driveS.dirDriveR;
    return stepStopSettleImpl(stopS, stopSettleIn);
  }

  /** 8/17 · v9s.33 移动接管（权重曲线与混合在 `anim/locomotion-stop.ts`） */
  function stepMoveTakeover(c: CharacterState, combat: CombatState, dt: number, realDrive: GaitDrive, inStop: boolean, gaitPose: GaitPose): { gaitPose: GaitPose } {
    takeoverIn.dt = dt;
    takeoverIn.phase = combat.phase;
    takeoverIn.inStop = inStop;
    takeoverIn.realSpeed = realDrive.speed;
    takeoverIn.realDrive = realDrive;
    takeoverIn.cfg = animCfg.attack.moveTakeover;
    takeoverIn.gaitCfg = gaitCfg;
    takeoverIn.moveSpeed = moveSpeed;
    takeoverIn.legLength = legLength;
    takeoverIn.grounded = c.grounded;
    takeoverIn.dirF = driveS.dirDriveF;
    takeoverIn.dirR = driveS.dirDriveR;
    takeoverIn.gaitPose = gaitPose;
    const r = stepMoveTakeoverImpl(combatS.legTakeoverSm, takeoverIn);
    combatS.legTakeoverSm = r.sm;
    return { gaitPose: r.gaitPose };
  }

  /** 11/17 · v9p 停步惯性：最后一步踩出去 + 身体跟着惯性微前移，再收回待机 */
  function stepStopInertia(c: CharacterState, inStop: boolean, gait: GaitPose): { stopBodyX: number; stopBodyZ: number; stopBodyDip: number; stopChest: number } {
    // 腿角增量落在步态层；**骨盆位移必须放到 IK 基准之后**（见下方 1.1），
    // 否则锚点会把「被惯性推走的骨盆」当成落点，脚跟着一起往前滑。
    // t→1 脉冲归零，与 solveStopGait 的淡出一起平滑接回 idle，不残留姿态。
    // v0.9.310：停步惯性（前脚踩出 / 身体前移 / 骨盆下沉 / 胸俯）整套删除。
    // 它曾与「收相扫相」叠在**同一段时间**里：相位在扫、身体在往前顶、骨盆在下沉，
    // 三份运动互相不成比例 —— 实机上就是用户报的「停步时腿晃很多」。
    // 现在停步只做一件事：Core 在减速期把相位预判到跨步极值（movement.ts 第 11 步），
    // 停稳那一帧两脚已经一前一后，身体不需要再动。
    const stopBodyX = 0;
    const stopBodyZ = 0;
    const stopBodyDip = 0;
    const stopChest = 0;
    stopS.lastStopStep = 0;
    stopS.lastStopShift = 0;
    stopS.lastStopDip = 0;
    void c;
    void inStop;
    driveS.lastLegs = {
      lp: gait.legR.pitchX, lr: gait.legR.rollZ,
      rp: gait.legL.pitchX, rr: gait.legL.rollZ,
    };

    // 持械偏移（两个分支共用）：空中也要带外张 / 内收，否则起跳那几帧手臂
    // 会把 yaw / roll 丢掉 —— 旧代码是「空中只写 x」，y / z 靠跨帧残值恰好留住，
    // 那是泄漏而不是设计（语义槽每帧复位，残值不再存在）。
    const sk = weaponS.stanceEffW;
    const swingScale = 1 + (((weaponS.stanceCfgNow?.armSwing ?? 1) - 1) * sk);
    const offL = weaponS.stanceCfgNow?.armL;
    const offR = weaponS.stanceCfgNow?.armR;

    // 1) 基础步态：两腿各自俯仰 / 侧摆 / 抬膝，骨盆重心转移与起伏
    if (!c.grounded) {
      // 只写 x / z，**y 留着** —— 见 `hipResidualY` 的注释。
      editJoint(hipRj, HIP_ORDER, (e) => { e.x = -0.55; e.z = 0; });
      editJoint(hipLj, HIP_ORDER, (e) => { e.x = -0.25; e.z = 0; });
      setJoint(kneeRj, 0.75, 0, 0);
      setJoint(kneeLj, 0.55, 0, 0);
      editJoint(shR, SHOULDER_ORDER, (e) => {
        e.x = -0.9;
        e.y = (offR?.yaw ?? 0) * sk;
        e.z = (offR?.roll ?? 0) * sk;
      });
      editJoint(shL, SHOULDER_ORDER, (e) => {
        e.x = -0.7;
        e.y = (offL?.yaw ?? 0) * sk;
        e.z = (offL?.roll ?? 0) * sk;
      });
      editJoint(elR, 'XYZ', (e) => { e.x = -0.6; });
      editJoint(elL, 'XYZ', (e) => { e.x = -0.6; });
      // 空中：髋的侧摆已由上面的 `setJoint` 写成 0，骨盆保持髋部基准（不做起伏 / 侧倾）
    } else {
      editJoint(hipRj, HIP_ORDER, (e) => { e.x = gait.legR.pitchX; e.z = gait.legR.rollZ; });
      editJoint(hipLj, HIP_ORDER, (e) => { e.x = gait.legL.pitchX; e.z = gait.legL.rollZ; });
      setJoint(kneeRj, gait.legR.kneeX, 0, 0);
      setJoint(kneeLj, gait.legL.kneeX, 0, 0);
      // v9s.32：持械姿态 = 步态摆臂 × 该武器的摆臂倍率 + 基础偏移。
      // 偏移是「相对」的，所以走路时依然保留步伐摆动（只是重武器摆得更少），
      // 站住时则停在武器自己的持械角度上。
      const armRx = gait.armR * swingScale + (offR?.pitch ?? 0) * sk;
      const armLx = gait.armL * swingScale + (offL?.pitch ?? 0) * sk;
      // 三轴一起覆盖：改造前是逐分量的三次赋值，三次都只是改缓存再重组，
      // 最终欧拉三元组相同 —— 合成一次 `setJoint` 逐位等价，少两次重组。
      // yaw / roll 每帧都写：`applyCombatPose` 的大剑双手分支会写这两项。
      setJoint(shR, armRx, (offR?.yaw ?? 0) * sk, (offR?.roll ?? 0) * sk, SHOULDER_ORDER);
      setJoint(shL, armLx, (offL?.yaw ?? 0) * sk, (offL?.roll ?? 0) * sk, SHOULDER_ORDER);
      // v8g：肘朝身前折（负号）；顺手修旧版 armL 误用 gait.armR 的取值
      editJoint(elR, 'XYZ', (e) => { e.x = -(0.18 + armRx * 0.2) + (offR?.elbow ?? 0) * sk; });
      editJoint(elL, 'XYZ', (e) => { e.x = -(0.18 + armLx * 0.2) + (offL?.elbow ?? 0) * sk; });
      // 骨盆起伏 / 左右重心转移 / 侧倾统一写在共享 pelvis 上：
      // 上下半身由层级自动联动，不必再分别给两个并列组手动对齐同一份位移。
      // 写的是**语义增量**（零 = 站姿），髋高由 `flushPelvis` 从 `BASE_POSE` 带进来 ——
      // 这里再写 `legLen + …` 就是第二个基准（口径统一前就是这么写的）。
      hipsP.x = gait.pelvisX;
      hipsP.y = gait.pelvisY;
      // v9q：惯性位移不写在这里（IK 基准之前），改到下方 captureIKBase 之后叠加
      hipsP.z = 0;
      // 只改 z：这是步态的**绝对**侧倾（不是增量），x 那一笔归惯性层，别覆盖它。
      editJoint(hipsJ, 'XYZ', (e) => { e.z = gait.pelvisRoll; });
    }

    // 步态写完立刻落一次：`captureIKBase` 要拿「含步态起伏」的骨盆当基准，
    // 而基准之后的增量（1.3 / 1.5 / 1.7 / 跨步 / 重心转移）走第二次 `flushPelvis`。
    flushPelvis(pelvisOffsetNodes, pelvisAccum);

    return { stopBodyX, stopBodyZ, stopBodyDip, stopChest };
  }

  /** 一帧内姿态层共享的**只读**输入。
   *
   *  只放「本帧算出来、若干层都要用」的量 —— 跨帧的 `let`（步态相位、平滑速度、
   *  惯性脉冲…）不进来，各层直接读写闭包，免得一个值有两个入口。
   *  `frameDt` 是真实帧步长（暂停 / 定格为 0，腕部要真的冻住），`dt` 是钳过的
   *  游戏步长（下限 1/240，所有平滑 / 衰减用它）—— 两者不能混。 */
  /**
   * 帧内黑板（v0.9.323）。原先是这里的 `interface PoseFrame` + 一个局部 `const frame`，
   * 只在 `runLegacyStack` 的作用域里活着 —— 段一拆成层就拿不到。
   *
   * 现在提到闭包级、每帧复用（零分配）：`runLower` 帧首赋值输入，`1.x` 层写产出，
   * `2.x` / `3.x` 只读。字段归属见 `anim/frame-board.ts`。
   */
  /** 12/17 · 下盘偏移：先把「还没被上层推走」的骨盆 / 下盘记成 IK 基准，
   *  再把惯性 / 驼背 / 体态 / 停步的位移摊上去 —— 每一笔都留成「脚由 IK 拉回」的残差。
   *
   *  顺序不能换：基准必须在偏移之前捕获，否则 IK 会把偏移当成新的正确落点，
   *  脚会跟着身体一起走（观感就是「下半身和上半身分离」）。 */
  function stepLowerOffsets(f: FrameBoard): {
    ikBase: IKBase; ikCfg: IKViewConfig; speedRatio: number; kc: number; postureK: number;
  } {
    const { c, dt, attacking, turnActive, inStop, speed, stopBodyX, stopBodyZ, stopBodyDip } = f;
    // 受击后坐 / 落地缓冲 / 攻击跨步 / 惯性下沉都会改写这些值，末尾的 IK 层
    // 会把差值吸收进髋 / 膝角，让脚仍踩在步态决定的落点上。
    mark('1.2 gait');
    // 基准要在真实节点上取（前面已 `pose.commit()`，值是最新的）
    const ikBase = captureIKBase(pelvisReal, lowerReal);
    // v9s：本帧实际采用的 IK 配置。
    //  - 停步惯性期间强制 weight=1：默认 0.9 会留下约 10% 的水平钉地残差，
    //    满权重才能让 applyFootIK 把脚精确拉回「未位移」的锚点；
    //  - 原地转身期间 weight=0：转身本来就是脚在挪，钉死反而看不到踏步；
    //  - 其余帧沿用全局配置（enabled=false 时整层降级，见下）。
    const ikCfg = turnActive
      ? { ...ikConfig, weight: 0 }
      : inStop && ikConfig.enabled
        ? { ...ikConfig, weight: 1 }
        : ikConfig;
    const ikW = ikCfg.enabled && c.grounded && ikCfg.weight > 0
      ? clamp(ikCfg.weight, 0, 1) * (attacking ? clamp(ikCfg.attackScale, 0, 1) : 1)
      : 0;

    // 1.1) v9s：停步惯性 —— 身体（骨盆 + 下半身）一起被惯性带走，脚由 IK 拉回原位。
    // 旧版给 lower 等量反向补偿（脚净位移 0），结果下半身完全不动、只有骨盆 / 上身
    // 前移，观感就是「上身和下半身分离」。现在水平方向 lower 不再补偿：它是 pelvis
    // 的子节点，会随骨盆一起走，上下半身同步；脚的世界位置多出 (dx, dz)，由
    // applyFootIK（base 捕获的是未位移的脚位）反解髋膝角精确拉回。
    //
    // 垂直下沉必须单独补偿，不能只靠 IK：骨盆下沉后 hip 也变低，原脚位锚点相对 hip
    // 超出了腿的臂展（l1+l2），IK 解被 clamped，脚仍会陷进地面 —— 这正是用户反馈的
    // 「下沉导致脚步穿地」。给 lower 等量抬回，相当于一根「不跟随下沉的 IK 辅助基准」，
    // 无需真的增加辅助骨骼。IK 全局关闭时水平位移也降级为反向补偿，保证脚不滑。
    // 下沉多少、挪多少，这一层只说数；「用 IK 吸收还是用下盘兜底」是驱动层的决定
    // （`rig/apply.ts`，原来这里有 4 行手抄的 `* (1 - ikW)`）。
    // 停步惯性用 `free`：这一笔位移可能大过腿的射程，下盘不跟随、整笔补回，
    // 剩下的水平差交给 IK —— 这是它和「重心压低」唯一不同的一点。
    // ── 第 2 笔（v0.9.310 起 `stopBodyDip` 恒 0，此调用保留是因为停步惯性随时可能回来）
    applyPelvisOffset(pelvisAccum, stopBodyX, -stopBodyDip, stopBodyZ, ikW, 'free');
    if (stopBodyDip > 0) sinkL.add('stop', stopBodyDip);
    // v9s.55：斜跨的下沉 / 重心侧移同样写在 IK 基准之后 —— 锚点取的是「还没沉、
    // 还没偏」的脚位，所以脚被钉在原地，IK 把差值反解成承重腿的屈膝与髋侧摆。
    // 写进步态层（pelvisY / pelvisX）会连脚一起搬走，等于把走歪的落点当成正确落点。
    // ── 第 3 笔
    if (postureS.sink > 0 || postureS.shift !== 0) {
      applyPelvisOffset(pelvisAccum, postureS.shift, -postureS.sink, 0, ikW);
      if (postureS.sink > 0) sinkL.add('posture', postureS.sink);
    }
    mark('1.3 stop');

    // 1.5) v8g 惯性分层：盆骨带一点倾斜 + 小幅重心平移 + 移动时略微下沉。
    // 旧版只把惯性倾到 upper，盆骨完全不动，像「上身自己往前折」。现在同一份惯性
    // 在盆骨上取小比例（腿只带一点点），并让跑动时重心压低；脚由 IK 钉地。
    const speedRatio = speed / Math.max(moveSpeed, EPS);
    const crouchRate = Number.isFinite(leanCfg.crouchSmoothing) ? leanCfg.crouchSmoothing : 8;
    const kc = 1 - Math.exp(-Math.max(0, crouchRate) * dt);
    // v0.9.385 · 速度体态可以单独给时间常数：`crouchSmoothing` 同时管下沉与步态收放，
    // 想只改「速度前倾跟上速度的快慢」就得有一根自己的旋钮。不填时逐位等价旧行为。
    const postureRate = Number.isFinite(leanCfg.speedPostureSmoothing)
      ? Math.max(0, leanCfg.speedPostureSmoothing as number)
      : Math.max(0, crouchRate);
    const postureK = 1 - Math.exp(-postureRate * dt);
    motion.crouchSmooth += (clamp(speedRatio, 0, 1) - motion.crouchSmooth) * kc;
    // v9s.x：下沉权重按**绝对速度**给，不按「speed / 冲刺速度」。
    //
    // 平滑后的比值乘回基准速度就是平滑速度（m/s）—— 拿它过 `moveCrouchWeight` 的形状
    // （死区 0.2 / 满额 1.2 m/s）。旧写法直接把 `crouchSmooth` 当权重：走路 1.5 m/s 只沉
    // 36%，而直腿 / 超伸集中在**慢速横移与斜退**（横移 26cm 的侧向半步），那里几乎没沉。
    // 形状见 `anim/pelvis-drop.ts`。
    const crouchW = moveCrouchWeight(motion.crouchSmooth * Math.max(moveSpeed, EPS), leanCfg);
    // v0.9.381 · 共线度上限。`sideCohesion` 是「信号有多像过弯」，这个上限是
    // 「敢让它兑现多少」—— 两者分开，是因为兑现的代价落在腿上：
    // 骨盆绕 Z 转 θ，一侧髋升高 `hipHalf·sinθ`，而默认站姿直腿、脚间距窄，
    // 横向没有余量（`docs/systems/leg-reach-budget.md` §1 同源）。实测（standard, 356 帧）：
    //
    // | 上限 | 最大超伸 | 直腿帧 | 浮脚帧 |
    // | --- | --- | --- | --- |
    // | 不共线（k 恒 0） | 9.6mm | 0 | 69 |
    // | ×0.3 | 14.1mm | 0 | 64 |
    // | ×0.5 | 17.1mm | 0 | 64 |
    // | ×1.0 | 22.1mm | 1 | 66 |
    //
    // 取 0.5：直腿帧仍是 0，浮脚比旧值少 5 帧，超伸 17.1mm 记进债务表
    // （写在「为什么这次允许变差」那一栏）。拉满 1.0 会多出一帧直腿 —— 那一条不能放。
    const cohMax = Number.isFinite(leanCfg.sideCohesionMax)
      ? Math.max(0, Math.min(1, leanCfg.sideCohesionMax)) : 1;
    const inertia = solveInertiaPose(
      {
        leanForward: motion.leanForward, leanSide: motion.leanSide, crouchW,
        // v0.9.380：支点几何的转臂。`pelvisPivot` 缺省时它不被读（旧式线性位移）。
        legLen: legLength,
        // v0.9.381：侧倾在「骨盆 / 上身」之间怎么分。0 = 腰上折，1 = 一根杆。
        cohesion: motion.sideCohesion * cohMax,
      }, leanCfg,
    );
    // v0.9.381：分配结果交给 `2.6 lean`。以前它自己再乘一遍 `leanSide`，
    // 于是骨盆 0.35T + 上身 1.0T = 1.35T —— 两处各算一遍，总倾角必然漂。
    f.inertia = inertia;
    // 惯性给骨盆的是一份「小比例」的躯干倾角（腿只带一点点）。
    // 两轴都是 `+=`（与旧写法同一条欧拉路径），只是落点从骨骼换成语义槽。
    addJoint(hipsJ, inertia.pelvisPitch, 0, inertia.pelvisRoll, 'XYZ');
    // IK 关闭时把下沉量补偿回下盘，脚不穿地；IK 开启时由锚定层吸收（腿自然屈膝）。
    // 水平走 `ride`：跑动时的重心左右偏移是**上下半身一起**的，旧代码也没有水平补偿。
    // 只有**垂直**那一项要等比：`inertia.crouch` 的满额是 `lean.moveCrouchM`（配置米），
    // 而 `pelvisX/Z` 是倾斜角乘身高的几何量（倾斜角不变、位移自然随身体变高）。
    // ── 第 4 笔（量最大的一笔；`sink-ledger.ts` **不记它**，所以面板上查不到来源）
    applyPelvisOffset(
      pelvisAccum, inertia.pelvisX, -inertia.crouch * pelvisScale, inertia.pelvisZ, ikW,
      'follow', 'ride',
    );
    // v0.9.384 · 过弯时**腿整体外展**（脚比髋走的圆大）。
    //
    // 与上面那一笔是同一件事的两半，只做一半不够：骨盆横移让髋「离开」脚，腿自然
    // 斜过去；但实测只兑现六成（落点跟着髋、IK 锚点、可达性各吃一点）。补的这一笔
    // 是**直接转腿**——两个髋同一方向、同一角度，脚一起往外挪 `legLen·sinθ`，
    // 不经过骨盆那条链，所以不会被吃掉。
    //
    // 放在 `captureIKBase` 之后是安全的：IK 基准只恢复**骨盆**变换，腿的 FK 角按
    // 「本帧最终值」取锚点（`rig-ik.ts` 第 2 步），所以脚的新落点会跟着一起外移，
    // 不会被 IK 拉回原处。
    //
    // 取 `leanSide` 而不是 `pelvisRoll`：这一笔描述的是「身体轴倒了多少」，
    // 与上面转臂同一个理由。正号 = 脚朝倾斜的反方向撑出去（向右倾 → 脚往左）。
    const legLeanGain = leanCfg.leanLegGain ?? 0;
    if (Math.abs(legLeanGain) > 1e-9) {
      const add = motion.leanSide * legLeanGain;
      editJoint(hipRj, HIP_ORDER, (e) => { e.z += add; });
      editJoint(hipLj, HIP_ORDER, (e) => { e.z += add; });
      // 外展把脚抬起来 `L·(1−cosθ)`，而 IK 锚点取的是「本帧 FK 脚位」（含这个高度）
      // —— 不补，脚就虚在地面上。与步态里 `stSink`（站距的同一笔补偿）同一条式子：
      // `h − sqrt(h² − w²)`，h 取站姿髋高 0.975L、w 是脚外移量 `L·sinθ`。
      const w = legLength * Math.sin(Math.abs(add));
      const h = Math.max(0.1, legLength * 0.975);
      const splaySink = w > 1e-6 && w < h ? h - Math.sqrt(h * h - w * w) : 0;
      if (splaySink > 0) applyPelvisOffset(pelvisAccum, 0, -splaySink, 0, ikW);
    }
    // v9s.52：驼背体型的**常驻屈膝**。和 crouch 同一套机制 —— 骨盆整体下沉，
    // 足部 IK 把脚钉回地面，膝盖就被「压」出一个固定前屈角。
    // 不用额外写膝角：IK 已经知道脚该在哪，写死角度反而会跟步态 / 受击打架。
    // ── 第 5 笔（标准体型 `kneeSink = 0`，整段跳过）
    if (kneeSink > 0) applyPelvisOffset(pelvisAccum, 0, -kneeSink * pelvisScale, 0, ikW);
    mark('1.5 inertia');

    // 1.7) v9s.64 基础体态 · 骨盆升降 / 后坐。
    //   为什么在惯性层之后、战斗姿态之前：它是一个**静止基准**，不能被攻击姿态的
    //   混合权重稀释成「打起来就消失」；同时步态已经写完 pelvis，叠加不会互相覆盖。
    //   为什么抬得动：足 IK 在 4) 才跑，骨盆抬 / 沉都会反解成屈膝，脚仍钉在地面。
    //   ⚠ 硬边界：两骨 IK 的可达上限 = legLength，而默认站姿已经用满（腿是直的），
    //   所以 pelvisLift 单独用会让脚离地；必须配 pelvisDrop 先屈膝换行程。
    if (posture && ((posture.pelvisLift ?? 0) !== 0 || (posture.pelvisDrop ?? 0) !== 0
      || (posture.pelvisBack ?? 0) !== 0)) {
      const lift = ((posture.pelvisLift ?? 0) - (posture.pelvisDrop ?? 0)) * pelvisScale;
      // 正 = 后坐（-Z 是屁股方向）；IK 关闭时把升降补回下盘，脚不跟着飞
      // （与 crouch / kneeSink 同一处理）。水平同理走 `ride`。
      // ── 第 6 笔（仅 `PostureBase` 定制的角色可能非 0；标准人为 0）
      applyPelvisOffset(
        pelvisAccum, 0, lift, -(posture.pelvisBack ?? 0) * pelvisScale, ikW, 'follow', 'ride',
      );
    }
    mark('1.7 posture-pelvis');

    return { ikBase, ikCfg, speedRatio, kc, postureK };
  }
  /**
   * 过渡层：现在仍是原来那十几段（`blend` 语义，内部一律 `+=`）。
   *
   * 它按 `additive` 声明 —— 因为它就是「在站姿之上的增量」。权重由框架在
   * 本层前后夹一次快照混合实现，层内部**不知道自己的权重**（ADR-013 §4.1）。
   */
  function runLower(g: LowerGlobals): void {
    const { c, combat, hurt, frameDt, dt, gameDt, coreTime, channeling, link, turn } = g;

    // 每段一行：左边是「本段产出（下一段要用）」，右边是「本段消费（上一段给的）」。
    const { readyW, landPulse } = stepArmedIdle(c, combat, frameDt, coreTime, dt);
    const { attacking, turnActive, fx, fz, turnRateGame } =
      stepAttackLayer(c, combat, turn, gameDt, dt);
    const { speed, knockActive, gaitVX, gaitVZ, gaitSpeed, latRatio, bodyFwdRatio, backKeep } =
      stepHipYaw(c, hurt, fx, fz);
    const { dtw } = stepStopYawDigest(
      frameDt, gameDt, dt, turnRateGame, speed, latRatio, bodyFwdRatio, backKeep,
      c.bodyYaw, turnActive, attacking,
    );
    /*
     * v0.9.370 · 「只留朝向」（手感面板的按钮，`g.poseOnly`）。
     *
     * 分界线画在**腿**上，不画在「速度」上：下盘（`hipYaw` + 底盘 lag）、`lean`、
     * 脊柱照旧吃真实的速度 / 加速度 / `bodyYaw` —— 那些正是要观察的量；被换成
     * 常量的只有喂给步态解算的那一路输入，于是两腿停在一个静态跨步上不动。
     *
     * 为什么不是「把 `speed` 归零了事」：`speed` 同时喂 `stepHipYaw` 的
     * `latRatio` / `bodyFwdRatio`（下盘该偏多少由它们定），归零等于把要观察的
     * 对象本身改掉。所以下面只造一份 `leg*` 影子量，真实读数一个不动。
     */
    const legSpeed = g.poseOnly ? 0 : speed;
    const legVX = g.poseOnly ? 0 : gaitVX;
    const legVZ = g.poseOnly ? 0 : gaitVZ;
    const legGaitSpeed = g.poseOnly ? 0 : gaitSpeed;
    const legKnock = g.poseOnly ? false : knockActive;
    const legAttacking = g.poseOnly ? false : attacking;
    const legTurn = g.poseOnly ? false : turnActive;
    const { realDrive, drive } = stepGait(c, combat, legAttacking, legVX, legVZ, legGaitSpeed, dtw, frameDt);
    // 6/17：换向符号平滑。它夹在「步态解算」与「停步门控」之间，**没有自己的状态机**，
    // 只是把 `driveS.dirDriveF/R` 推向真实方向 —— 所以拆层时漏标了号，这里补上。
    stepTurnBlend(driveS, drive, gaitCfg, dt);

    // 1.05) 定地意图（`FootMode`）：动画层对「这一帧脚该不该动」的唯一表态。
    // 判据与理由全在 `gait.ts` 的 `footIntents()` —— 纯函数，能单独测、不必造骨架。
    // 本层只把读数落到帧板上；它**不参与任何求解**（只进诊断与对拍）。
    const feet = footIntents(c.grounded, legGaitSpeed, drive.phase);
    framePose.footModes[0] = feet[0];
    framePose.footModes[1] = feet[1];

    // 停步收相 → 移动接管 → 待机站姿：三段都会改写 gaitPose，所以它必须是可回写的量
    let { inStop, plantPhase, gaitPose } = stepStopSettle(
      c, dt, legAttacking, legSpeed, legKnock, realDrive, drive, g.poseOnly,
    );
    gaitPose = stepMoveTakeover(c, combat, dt, realDrive, inStop, gaitPose).gaitPose;
    // 9/17：待机站姿归 `posture` 族（`anim/posture.ts`）—— 它把步态重混成站姿，
    // 所以必须排在移动接管之后、转身踏步之前。
    const stance = stepIdlePosture(postureS, {
      dt, speed: legSpeed, readyW, gaitPose,
      // v0.9.372：站姿的腿改由 `solveGait` 在 `reachOverride` 下重解 —— 需要相位与几何量。
      // 传的是**真实驱动**（不是 `leg*` 影子）：`poseOnly` 要看的正是「站姿解本身连续不连续」。
      drive, legLength, moveSpeed, gaitCfg, grounded: c.grounded,
      // v0.9.308：诊断总闸关掉时，待机斜跨也一起停 —— 否则「屏蔽 stop」之后腿还在被
      // 站姿慢慢拉（实测 `?stop=0` 下 idleW 仍从 0.03 爬到 1.0、重心挪 5.4cm），
      // 对照组不干净，归因会错。放在调用点判断而不是缓存 `idleCfg`：面板勾选要即时生效。
      cfg: gaitCfg.stopEnabled === false ? null : idleCfg,
      gaitScale: combatS.lastGaitScale,
      allowed: c.grounded && !legAttacking && !legKnock && !legTurn,
    });
    const { gait } = stance;
    gaitPose = stance.gaitPose;
    // 10/17：原地转身踏步。纯函数，**只读 gait 不改它** —— 返回的脉冲进 `motion.lastTurnStep`，
    // 由 `stepStopInertia` 之后的层消费。排在 9 之后意味着踏步叠在站姿上（这是有意的：
    // 转身时 `idleW` 会因为 `allowed` 掉到 0，但淡出有延迟，开头几帧两者同时压腿）。
    motion.lastTurnStep = stepTurnInPlace(turn, legTurn, gait, combatS.lastGaitScale, gaitCfg);
    const { stopBodyX, stopBodyZ, stopBodyDip, stopChest } = stepStopInertia(c, inStop, gait);
    // v0.9.301 · 起步窗口：`inStop` 已定，这里判「静止 → 有速度」的前 0.5s。
    // 放在停步之后、姿态栈之前：两头都是「这一帧下盘归谁」的判定，挨着写才看得出互斥。
    motion.startWin = stepStartWindow(startS, { dt, speed: legSpeed, grounded: c.grounded, inStop, attacking: legAttacking });
    // 13~17 段共用同一份本帧输入：姿态栈是「一条流水线」，不是五个独立阶段。
    frame.c = c; frame.combat = combat; frame.hurt = hurt;
    frame.frameDt = frameDt; frame.dt = dt;
    frame.channeling = channeling; frame.link = link;
    frame.readyW = readyW; frame.landPulse = landPulse;
    // v0.9.370：`attacking` / `turnActive` 报的是**腿**这一路的口径 —— 它们只被姿态层
    // 用来决定「腿归谁」。真实布尔值已经喂过 `stepStopYawDigest`（下盘与底盘要它）。
    frame.attacking = legAttacking; frame.turnActive = legTurn;
    frame.speed = speed; frame.gaitSpeed = gaitSpeed; frame.drive = drive;
    frame.inStop = inStop; frame.gait = gait;
    frame.stopBodyX = stopBodyX; frame.stopBodyZ = stopBodyZ;
    frame.stopBodyDip = stopBodyDip; frame.stopChest = stopChest;
    const lower = stepLowerOffsets(frame);
    frame.lower.ikBase = lower.ikBase;
    frame.lower.ikCfg = lower.ikCfg;
    frame.lower.speedRatio = lower.speedRatio;
    frame.lower.kc = lower.kc;
    frame.lower.postureK = lower.postureK;
    frame.plantPhase = plantPhase;
    // 1.1 ~ 2.5 已拆成独立层（`stepStanceLayer` 等，注册在 `layers` 里，order 110~160）。
    // 这一层只负责「下盘 + 帧首输入」；`2.6` 起由后面的层接着叠。
  }

  return { runLower, phaseDebug: () => gaitPhaseShadowDebug(gaitPhaseS) };
}
