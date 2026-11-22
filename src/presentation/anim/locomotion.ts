/**
 * `locomotion` 族 —— 步态 / 停步 / 转身 / 落地 / 原地换脚（ADR-013 §6.1 的五族之一）。
 *
 * ## 为什么这几段要住在一起
 *
 * 它们共享三样跨帧状态，拆开就得塞进共享 context、反而更绕：
 *
 *  · **换向符号**（这里）：前 / 右两个方向的 `±1` 目标、去抖计时、平滑过的 `−1..1`；
 *  · **步态相位**：`c.gaitPhase` 的镜像、攻击跨步的起点相位、段间步幅过渡；
 *  · **落脚锚**：停步收相 / 移动接管 / 原地换脚在交接时的「上一脚踩在哪」。
 *
 * ## 迁移进度（阶段 2，逐段搬，每段都要 422 帧零漂移）
 *
 * | 段 | 状态 | 出处 |
 * | --- | --- | --- |
 * | 换向符号去抖 + 平滑（`stepTurnBlend`） | **已搬** | 本文件 |
 * | 原地转身踏步（`stepTurnInPlaceStep`） | **已搬** | 本文件 |
 * | 步态驱动装配（`stepGait` 的 realDrive 半） | **已搬** | 本文件 |
 * | 停步收相 / 移动接管 / 待机站姿 | 待搬 | `voxel-rig.ts` |
 * | 原地换脚 / 停步惯性 | 待搬 | `voxel-rig.ts` |
 *
 * 搬的顺序按「依赖少 → 依赖多」：换向符号只依赖自己的状态和一个 `GaitDrive`，
 * 所以先搬它 —— 搬完能被单测（`tests/anim-locomotion.test.ts`）直接钉住，
 * 而在此之前这段逻辑只被 422 帧对拍间接覆盖。
 */
import { slewDirSign, solveTurnStep } from '../gait';
import type { GaitPose } from '../gait';
import { attackGaitDrive } from '../program-anim';
import type { GaitDrive } from '../program-anim';
import type { AttackStrideViewConfig, GaitViewConfig, TurnInPlaceState } from '../../core';

/**
 * 换向符号的跨帧状态。
 *
 * `*Sign` 是**去抖后的目标**（±1），`*Drive` 是**平滑后的实际值**（−1..1）。
 * 两者分开是因为它们回答两个不同的问题：目标「该往哪走」，实际「这一帧摆多少」。
 */
export type GaitSignState = {
  /** 去抖后的前向目标符号（±1） */
  dirSignF: number;
  /** 去抖后的右向目标符号（±1） */
  dirSignR: number;
  /** 目标与现状不一致已经持续了多久（s） */
  signHoldF: number;
  signHoldR: number;
  /** 平滑后的前向 / 右向驱动（−1..1） */
  dirDriveF: number;
  dirDriveR: number;
};

export function createGaitSignState(): GaitSignState {
  return { dirSignF: 1, dirSignR: 1, signHoldF: 0, signHoldR: 0, dirDriveF: 1, dirDriveR: 1 };
}

export type GaitSignConfig = {
  /** 符号从 −1 走到 +1 花多久（s）；0 = 直接翻 */
  dirFlipSec?: number;
  /** 目标要稳定多久才采纳（s）；0 = 不设防 */
  dirSignDebounce?: number;
};

/**
 * 换向融合：把「移动方向」翻译成腿的摆动符号，并让符号**连续**地翻过去。
 *
 * 为什么不直接翻：`solveGait` 的前后摆幅 = `dirF × wF × 步幅/4`。`dirF` 硬翻会让整条腿
 * 在一帧里镜像过去 —— 实测单帧腿角跳变 1.0rad 以上，读作「抽了一下」。让符号在
 * `dirFlipSec` 内走过 0，摆幅随之收放，等价于两个方向的姿态交叉淡入：先并腿再迈出去。
 *
 * 为什么要去抖（v9s.149）：180° 转身途中，速度在**下盘局部**的前向投影会先翻负、
 * 转过去之后再翻正 —— `dirF` 追着目标走就是一个 V 形，两次穿过 0，于是「并两次腿」。
 * 旧版靠「转身期间冻结符号」压住它，代价是把摆幅的**世界方向**交给躯干：转身要
 * 0.3~0.7s，这段时间腿的迈步轴被躯干带着扫过整圈，实测「人在后退、腿在向前走」夹角
 * 峰值 163°。两类换向必须靠**目标的稳定性**区分，而不是靠身体在不在转：
 *
 *  · 纯倒走 / 接敌锁定：目标稳定为 −1 → 0.1s 后采纳，之后是正常倒退迈步；
 *  · 180° 转身：目标在 0.08~0.1s 内又翻回 +1（身体转过 90° 就翻回）→ 不采纳。
 *
 * 改 `drive`（原地写回），不返回值 —— 它是「同一份驱动量的第二步加工」。
 */
export function stepTurnBlend(
  st: GaitSignState,
  drive: GaitDrive,
  cfg: GaitSignConfig,
  dt: number,
): void {
  const flipSec = Math.max(0, cfg.dirFlipSec ?? 0);
  const debounce = Math.max(0, cfg.dirSignDebounce ?? 0);
  const wantF = drive.localForward >= 0 ? 1 : -1;
  const wantR = drive.localRight >= 0 ? 1 : -1;
  st.signHoldF = wantF === st.dirSignF ? 0 : st.signHoldF + dt;
  st.signHoldR = wantR === st.dirSignR ? 0 : st.signHoldR + dt;
  if (debounce <= 0 || st.signHoldF >= debounce) st.dirSignF = wantF;
  if (debounce <= 0 || st.signHoldR >= debounce) st.dirSignR = wantR;
  const tgtF = st.dirSignF;
  const tgtR = st.dirSignR;
  if (flipSec > 0) {
    st.dirDriveF = slewDirSign(st.dirDriveF, tgtF, dt, flipSec);
    st.dirDriveR = slewDirSign(st.dirDriveR, tgtR, dt, flipSec);
  } else {
    st.dirDriveF = tgtF;
    st.dirDriveR = tgtR;
  }
}

/**
 * 原地转身踏步（v9s）：速度≈0 时 `solveGait` 返回 idle，若不再补一层，身体转向时
 * 两腿完全不动 —— 就是「平滑差值下半身整个滑过去」。
 *
 * 按转身进度叠加一次交替的抬膝 / 前迈 / 侧摆（轴脚小、摆动脚大），两端包络归零：
 * `env = sin²(πt)` 在 `t = 0 / 1` 处为 0，所以进出转身不会抽动。同时调用方要把
 * IK 权重临时压到 0，脚才真的挪得起来（不然人转了、脚被钉在原地）。
 *
 * @returns 本帧包络 0..1（`gaitDebug().turnStep` 直接读它；0 = 这一帧没踏步）
 */
export function stepTurnInPlace(
  turn: TurnInPlaceState | undefined,
  turnActive: boolean,
  gait: GaitPose,
  gaitScale: number,
  cfg: GaitViewConfig,
): number {
  if (!turnActive || !turn) return 0;
  const ts = solveTurnStep(turn.progress, turn.dir, cfg);
  const w = gaitScale;
  gait.legR.pitchX += ts.legR.pitchX * w;
  gait.legR.rollZ += ts.legR.rollZ * w;
  gait.legR.kneeX += ts.legR.kneeX * w;
  gait.legL.pitchX += ts.legL.pitchX * w;
  gait.legL.rollZ += ts.legL.rollZ * w;
  gait.legL.kneeX += ts.legL.kneeX * w;
  gait.pelvisY += ts.pelvisY * w;
  return ts.env;
}

/**
 * v9s.142 · 换段时把**步幅振幅**从上一段的值过渡过来的时长（秒）。
 * Core 的 stride 按段给：起手盾顶带 0.95m 突进、横斩 0.45m —— 相位连续而振幅阶跃时，
 * 台阶全落在腿上（实测单帧腿角跳 0.25 rad ≈ 14°，读成「脚被拽一下」）。
 * 90ms ≈ 5 帧，比一个跨步短得多，肉眼看不出「慢慢张开」，但单帧跳变降到 1/6。
 */
export const STRIDE_SETTLE_SEC = 0.09;

/**
 * 步态驱动装配的跨帧状态。
 *
 * 全是「攻击跨步」这件事的记忆：上一段是哪一刀、这一段腿该谁领先、起点相位接哪里、
 * 步幅从多少过渡过来。它们不进 Core / 快照 —— 纯表现层记账。
 */
export type GaitAssembleState = {
  /** 已处理的 Core attackId（识别「新的一段」，连击取消窗口提前接续也算新段） */
  lastAttackId: number;
  /**
   * 单调步序：每次起手 / 每段连击 +1。奇偶决定这一刀哪条腿领先。
   * 不能用 comboIndex —— 3 连击后它回到 1，第 3 段与下一轮第 1 段同奇偶。
   */
  attackStepIndex: number;
  /** 本段攻击跨步的起始相位（v9s.41：连段时接上一段停下的相位，不再每段重置） */
  attackPhaseBase: number;
  /** 上一帧实际输出的攻击相位：换段 / 换次攻击时用它接续，保证腿不跳 */
  attackPhasePrev: number;
  /** 是否已经有过一次攻击（第一刀没有「上一段」可接，对齐真实步态相位） */
  attackPhaseSeen: boolean;
  /** 上一帧在不在攻击（区分「全新起手」与「连段换段」） */
  wasAttacking: boolean;
  /** 换段那一刻上一段的步幅，`strideSettle` 0→1 期间从它过渡到新值 */
  strideFrom: number;
  strideSettle: number;
};

export function createGaitAssembleState(): GaitAssembleState {
  return {
    lastAttackId: -1, attackStepIndex: 0,
    attackPhaseBase: 0, attackPhasePrev: 0, attackPhaseSeen: false,
    wasAttacking: false, strideFrom: 0, strideSettle: 1,
  };
}

/** 每帧装配的输入。热路径上预分配一份、逐帧写字段（ADR-013 §1.2：不每帧 new）。 */
export type GaitAssembleInput = {
  /** 真实驱动（速度 / 相位 / 方向投影 / 步幅） */
  realDrive: GaitDrive;
  attacking: boolean;
  attackId: number;
  attackProgress: number;
  /** 攻击权重 0..1（淡出期 > 0 也要继续走等效驱动，见 `assembleGaitDrive`） */
  attackBlend: number;
  /**
   * v0.9.392：本段攻击的**预测位移**（米，`combat.timings.lunge`：Core 已按目标距离
   * 缩放过的实际值）。步数 = `attackLunge / strideCfg.stepSpanM`，见
   * `attackGaitDrive` 与 `docs/systems/foot-ik.md` §6.11。
   */
  attackLunge?: number;
  /** 上一帧实际输出的步幅：换段时从这里接 */
  prevStride: number;
  strideCfg: AttackStrideViewConfig;
  /** 游戏时间步长（慢放时步幅过渡与常速一致） */
  dtw: number;
};

/**
 * 世界速度 → gait 局部投影。
 *
 * 腿挂在 `lower` 下（`lower.rotation.y = hipYaw`），腿的局部坐标系朝向是
 * `bodyYaw + hipYaw`，不是 `bodyYaw`。必须用下盘实际朝向投影，否则解算器认定的
 * 移动方向与腿坐标系差一个 hipYaw，非正前方时腿摆方向被歪掉（用户反馈 #2）。
 */
export function projectGaitDrive(
  phase: number,
  stride: number,
  speed: number,
  vx: number,
  vz: number,
  gaitYaw: number,
): GaitDrive {
  const fwdX = Math.sin(gaitYaw);
  const fwdZ = Math.cos(gaitYaw);
  const rightX = Math.cos(gaitYaw);
  const rightZ = -Math.sin(gaitYaw);
  return {
    speed,
    phase,
    localForward: vx * fwdX + vz * fwdZ,
    localRight: vx * rightX + vz * rightZ,
    stride,
  };
}

/**
 * 步态驱动的最终装配：把「玩家真实速度」和「这一刀在打到第几成」合成解算器的输入。
 *
 * 三件事按顺序发生，**顺序就是语义**：
 *
 *  1. **识别新的一段**（Core `attackId` 变了）→ 步序 +1（决定哪条腿领先）；
 *     起点相位接「上一帧实际输出的相位」，段间零跳变（哪怕在 recovery 中途取消）；
 *     只有全新一次攻击且玩家在移动时才对齐真实 `gaitPhase` —— 站着连点时 Core 的
 *     相位是冻住的，用它当基准等于永远同一条腿。
 *  2. **等效驱动替换**：攻击锁速 → `real.speed = 0` → `solveGait` 首行直接返回 idle。
 *     不补这一步，`gaitWeight` 拉到 1 也拿不到任何姿态（v8d 的旧 bug 根因）。
 *     淡出期（`attacking=false` 但 `attackBlend>0`）也继续走等效驱动，让相位 / 摆幅
 *     按 blend 平滑回落到真实步态 —— 直接切回 `realDrive` 会在收势那帧弹一下。
 *  3. **段间步幅过渡**：相位连续而振幅阶跃时，台阶全落在腿上。
 *
 * @returns 本帧喂给 `solveGait` 的驱动；`st.attackStepIndex` 等状态供外部读（跨步姿态 / 调试）
 */
export function assembleGaitDrive(st: GaitAssembleState, input: GaitAssembleInput): GaitDrive {
  const { realDrive, attacking, strideCfg, dtw } = input;
  if (attacking && input.attackId !== st.lastAttackId) {
    const freshAttack = !st.wasAttacking;
    st.lastAttackId = input.attackId;
    st.attackStepIndex += 1;
    // 走动中起手 / 第一次起手 → 对齐真实步态相位；站着连点 → 接上一刀的收尾相位
    const alignReal = freshAttack && (!st.attackPhaseSeen || realDrive.speed > 0.05);
    st.attackPhaseBase = alignReal ? realDrive.phase : st.attackPhasePrev;
    st.attackPhaseSeen = true;
    // 连段换段时步幅从「上一段的实际值」接着过渡。全新一次起手不接 —— 那时
    // attackBlend 本来就是从 0 淡入，再叠一层过渡会把手臂摆动（跟步幅耦合）拖后
    // 一帧，反而在起手那一帧造出一个更大的台阶。
    if (!freshAttack) {
      st.strideFrom = input.prevStride;
      st.strideSettle = 0;
    }
  }
  st.wasAttacking = attacking;
  const drive = input.attackBlend > 0
    ? attackGaitDrive(
      realDrive, input.attackProgress, st.attackStepIndex, input.attackBlend,
      strideCfg, st.attackPhaseBase, input.attackLunge ?? 0,
    )
    : realDrive;
  if (input.attackBlend > 0 && st.strideSettle < 1) {
    st.strideSettle = Math.min(1, st.strideSettle + dtw / STRIDE_SETTLE_SEC);
    const k = st.strideSettle * st.strideSettle * (3 - 2 * st.strideSettle);
    drive.stride = st.strideFrom + ((drive.stride ?? 0) - st.strideFrom) * k;
  }
  // 只在攻击进行中记录「本段实际相位」，淡出期不记（那时 drive.phase 正在往
  // real.phase 上靠，记进去会把下一段的起点拽回去）。
  if (attacking) st.attackPhasePrev = drive.phase;
  return drive;
}
