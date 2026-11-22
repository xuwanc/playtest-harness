/**
 * `posture` 族 —— 站姿 / 呼吸 / 惯性倾斜（ADR-013 §6.1 的五族之一）。
 *
 * ## 第一片：待机斜跨站姿（`stepIdleStance`）
 *
 * 为什么它排在 `locomotion` 之后、却不算 locomotion 的尾巴：它的输入是**步态姿态**
 * （`GaitPose`），输出也是 —— 站姿不是「新增一层」，而是「把步态收成站姿」的一次
 * 重混合（`mixIdleStance`）。所以它天然在步态装配之后，和新搬的五段不在同一条依赖链上。
 *
 * 搬出来的收益：30 行状态推进 + 四个跨帧量（计时 / 权重 / 下沉 / 侧移 / 胯偏航）
 * 收进一个 `PostureState`，不再散落在 `voxel-rig.ts` 的模块级变量里；
 * 目标权重与混合本身早就是 `gait.ts` 的纯函数，现在编排也能被直接单测。
 *
 * ## 权重为什么按速度、不按「接不接敌」
 *
 * v9s.93 一度把「格斗站姿」当战斗姿态的一部分（收刀就归零）；v9s.154 改回来了 ——
 * 用户报「非接敌状态没有左右跨步站立了」。接敌与否改成**换档**
 * （`blendIdleStance`：错步 / 侧身收小，重心侧移与胯侧倾反而放大），
 * 于是收刀后是「单腿承重的自然站姿」而不是笔直方块人。
 */
import {
  blendIdleStance, idleStanceReach, idleStanceTarget, leadFootIsRight, mixIdleStance,
  settleStepPhase, solveGait, solveIdleStance,
} from '../gait';
import type { GaitPose, IdleStanceTuning } from '../gait';
import type { GaitViewConfig } from '../../core';
import { scaleGaitPose } from '../program-anim';
import type { GaitDrive } from '../program-anim';

/** 站姿的跨帧状态。四个派生量每帧先归零再按权重赋值。 */
export type PostureState = {
  /** 站姿计时（s）—— 只喂 `sin(idleT × 1.15)` 的微动相位 */
  idleT: number;
  /** 站姿权重 0..1（按速度平滑；走路恒 0，几何与旧版逐字节相同） */
  idleW: number;
  /** 本帧站姿让出的骨盆下沉（m，已乘权重） */
  sink: number;
  /** 本帧站姿的重心侧移（m，已乘权重） */
  shift: number;
  /** 本帧站姿的胯偏航（rad，已乘权重）—— 走路时精确为 0 */
  hipYaw: number;
  /** 呼吸计时（s）—— 只在呼吸开启时推进（关掉时不走，再开从原地接上） */
  breathT: number;
  /**
   * v0.9.372：本帧斜跨**领先的是不是右腿**（`true` = 右腿在前）。
   *
   * 以前这个值在 `locomotion-stop` 里按 Core 相位算好存进 `stopS.frontLeft`，
   * 现在腿由 `solveGait` 在吸附相位上重解，前脚就由那次解算定 —— 诊断读数必须
   * 跟着走，否则面板报的和腿摆的不是一回事。
   */
  leadRight: boolean;
  /**
   * v0.9.372：本次停步吸附到的步态相位（`kπ`）。
   *
   * **进入待机时锁一次**，之后不动。不锁的话 `drive.phase` 仍会被 Core 推进
   * （原地转身、被推、`poseOnly` 下 Core 自己在跑），每跨过一个 `π/2` 边界
   * `settleStepPhase` 就翻到另一边 —— 站姿会突然换脚。
   */
  settlePhase: number;
  /** 上面那个相位是否已锁定（`idleW` 归零时解锁，下次停步重新取） */
  settled: boolean;
};

export function createPostureState(): PostureState {
  return {
    idleT: 0, idleW: 0, sink: 0, shift: 0, hipYaw: 0, breathT: 0,
    leadRight: true, settlePhase: 0, settled: false,
  };
}

export type IdleStanceStepInput = {
  dt: number;
  /** 这一帧允许站姿吗：在地面 + 非攻击 + 非击退 + 非转身 */
  allowed: boolean;
  /** 速度（m/s）：目标权重由它决定（`enterSpeed` / `exitSpeed` 之间） */
  speed: number;
  /** 换档权重：接敌 1 / 收刀 0 */
  readyW: number;
  /** 步态姿态 —— 会被重混成站姿 */
  gaitPose: GaitPose;
  /** 步态整体缩放（`combatS.lastGaitScale`，收招期间的姿态淡出） */
  gaitScale: number;
  /** 站姿配置；缺省 = 这一层不存在 */
  cfg: IdleStanceTuning | null;
  /**
   * v0.9.372 · 步态驱动（相位 / 速度 / 方向投影）。
   *
   * 站姿的**腿**不再来自 `solveIdleStance` 那套手调腿角，而是由同一个 `solveGait`
   * 在 `reachOverride` 下重解 —— 相位决定哪只脚在前、跨多远。这样「停步（步态解）」
   * 与「待机（站姿解）」是同一个解算器的两个端点，中间按权重插值不会脱离地面。
   */
  drive: GaitDrive;
  legLength: number;
  moveSpeed: number;
  gaitCfg: GaitViewConfig;
  /** 在地面（`solveGait` 的空中分支要它：离地时腿应回到垂直，不摆站姿） */
  grounded: boolean;
};

/**
 * 推进一步站姿，返回「缩放后的步态」与「重混后的步态姿态」。
 *
 * 两个返回值不是一个东西：`gait` 是驱动层要落到骨骼上的量（已乘 `gaitScale`），
 * `gaitPose` 是留给下一段（落脚 IK 的目标 / 接触观测）的姿态。旧代码就是这样
 * 分开返回的，搬的时候逐字保留，不合并。
 */
export function stepIdlePosture(
  state: PostureState, input: IdleStanceStepInput,
): { gait: GaitPose; gaitPose: GaitPose } {
  state.idleT += input.dt;
  state.sink = 0;
  state.shift = 0;
  state.hipYaw = 0;
  let gaitPose = input.gaitPose;
  const cfg = input.cfg;
  if (cfg) {
    const targetIdle = input.allowed ? idleStanceTarget(input.speed, cfg) : 0;
    // 进入略慢（重心沉下去）、退出略快（起步先把腿交给步态），两端都不会突跳
    const rate = targetIdle > state.idleW ? cfg.smoothing : cfg.smoothing * 0.85;
    state.idleW += (targetIdle - state.idleW) * (1 - Math.exp(-rate * Math.max(0, input.dt)));
    if (state.idleW < 1e-4) {
      state.idleW = 0;
      // 解锁：下一次停步重新取最近的跨步点（角色可能已经走了很远、相位换了好几圈）
      state.settled = false;
    }
    if (state.idleW > 0) {
      const tuning = blendIdleStance(cfg, input.readyW);
      /**
       * v0.9.372 · 相位吸附。
       *
       * 停步那一刻 Core 的相位是随机的（取决于最后一步落在周期哪一段），而站姿要求
       * 「两脚一前一后」。所以把相位朝**最近的最大跨步点**（`kπ`，`footOffset = ±1`）
       * 按权重挪过去：`idleW = 0` 时原样、`= 1` 时正好落在跨步点。
       *
       * 为什么不是一步到位：这个插值就是「收最后半步」。权重 7/s 走完约 0.3s，
       * 脚在这段时间里贴地滑到站姿位置 —— 幅度受 `reach` 同期限幅，看着是收脚不是抽搐。
       */
      if (!state.settled) {
        state.settlePhase = settleStepPhase(input.drive.phase);
        state.settled = true;
      }
      const settle = state.settlePhase;
      // 前脚必须由**吸附后**的相位定，不能用停步那一帧算出来的 `frontLeft`：
      // 两者在相位跨过 π/2 时会打架，重心就会压到前脚那一侧（读作「站反了」）。
      const leadRight = leadFootIsRight(settle);
      state.leadRight = leadRight;
      const st = solveIdleStance(leadRight, state.idleW, Math.sin(state.idleT * 1.15), tuning);
      // 腿：由同一个 `solveGait` 产出（`reachOverride` = 站姿跨距、`ampScale = 0` →
      // 膝盖不抬、重心不晃）。**其余字段仍取站姿解** —— 骨盆侧倾 / 上身反倾 / 下沉
      // 是站姿特有的叠加，`solveGait` 在 amp = 0 时它们的输出本来就是 0。
      const stance = solveGait({
        // 站姿解用**锁定**的相位（不是 `drive.phase`）：两个端点之间由 `mixIdleStance`
        // 按 `idleW` 插值，插值是「步态姿态 → 站姿姿态」，不需要相位再单独插一遍。
        phase: settle,
        speed: 0,
        moveSpeed: input.moveSpeed,
        localForward: 0,
        localRight: 0,
        dirF: 1,
        dirR: 1,
        legLength: input.legLength,
        stride: 0,
        grounded: input.grounded,
        reachOverride: idleStanceReach(tuning, input.legLength),
        ampScale: 0,
      }, input.gaitCfg);
      gaitPose = mixIdleStance(gaitPose, { ...st.pose, legR: stance.legR, legL: stance.legL }, state.idleW);
      /**
       * v0.9.377：站姿屈膝的**骨盆补偿**。`solveGait` 的 `pelvisY` 里带 `−kneeSink`
       * （屈膝让腿变短多少，髋就该降多少），但站姿分支只取它的腿角 —— 之前这一截由
       * IK 的 3.4「够不着就沉髋」代劳，3.4 删掉后脚会陷进地面（实测 3~4.6cm）。
       * 现在由解算器自己给：站姿屈膝多少，骨盆就降多少，脚仍贴地。
       */
      const stanceKneeSink = Math.max(0, -stance.pelvisY);
      state.sink = (st.sink + stanceKneeSink) * state.idleW;
      state.shift = st.shift * state.idleW;
      state.hipYaw = st.hipYaw * state.idleW;
    }
  }
  return { gait: scaleGaitPose(gaitPose, input.gaitScale), gaitPose };
}

/**
 * `posture` 族第二片：**呼吸**（v9s.54）。
 *
 * 这是全项目**唯一写 `scale` 的一层** —— 刻意不写旋转：写旋转会与脊柱拆分、足部 IK
 * 抢同一根骨头（一个说「胸转 12°」、一个说「脚在这」），而 scale 是正交通道，
 * 谁也碰不到，所以它可以放在帧尾、所有姿态落盘之后。
 *
 * 幅度 2% 躯干厚度，再大就成「喘」。按速度淡出（0.6 m/s 以上完全停），
 * 否则走路时整个躯干在呼吸，读作「胸口在抖」。
 *
 * 关掉时**不推进计时器**：配置里关掉再打开，相位从原地接着走，不会因为停了半小时
 * 而在重开的第一帧恰好吸到最深。
 */
export function breathScale(
  state: PostureState, dt: number, speed: number, on: boolean,
): number {
  if (!on) return 1;
  state.breathT += dt;
  const w = Math.max(0, Math.min(1, 1 - speed / 0.6));
  return 1 + Math.sin(state.breathT * 1.4) * 0.02 * w;
}
