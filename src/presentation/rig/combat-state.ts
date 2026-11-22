import type { PoseSample } from '../../core/pose-clip';
import type { CombatBlendBase } from '../anim/pose-blender';

/**
 * `2.0 combat` 的跨帧状态（v0.9.342 从 `voxel-rig.ts` 的闭包里提出）。
 *
 * 这一组量的共同点：**只有这一层读写**，而且都是「上一帧停在哪个值」的残留 ——
 * 跨步位移（`step*`）、攻击基准快照、基准躯干、弓的撒放过渡。搬文件之前必须
 * 对象化，否则 `deps` 捕获的是搬出去那一刻的标量副本。
 *
 * 不收进来的那些（`swingS` / `handS` / `weaponS` / `gaitAsmS`）所有权在别处：
 * `swingS` 被 `2.85 shoulder` 与调试读数读、`handS` 被腕部与副手 IK 写、
 * `weaponS` 是站姿层的中场。它们走 deps 引用。
 */
export type CombatStageState = {
  /**
   * 攻击跨步的骨盆位移（米）：前 / 侧 / 下沉。
   *
   * 三个都是**指数趋近**而非直给：连击在 recovery 中途接续时 `attackProgress`
   * 归零，直给会让骨盆一帧内退回 8.7cm（读起来是「被打回原地重新起步」）。
   * 收招与蓄力期间**冻结不清零** —— 见 `applyStep` 的调用条件。
   */
  stepZ: number;
  stepX: number;
  stepDip: number;
  /** 「不打这一击时」的姿态快照；`null` = 还没 capture 过，`blendCombatPose` 直接返回 */
  combatBase: CombatBlendBase | null;
  /** 攻击姿态混过去时的基准躯干（持械站姿的扭转 + 前后倾），由 `buildAttackReference` 每帧重建 */
  refTorso: { x: number; y: number; z: number };
  /**
   * 弓的释放过渡状态。
   *
   * - `wasCharging` 抓「蓄力 → 释放」的下降沿，过渡只在那一帧开始；
   * - `fade` 过渡进度 0..1，按 `bowShot.blend` 秒推进；
   * - `lastDraw` 蓄力最后一帧的姿态快照。存引用不存克隆：
   *   `samplePoseClip` 每次返回新对象，没人会回头改它。
   */
  bowShot: { wasCharging: boolean; fade: number; lastDraw: PoseSample | null };
};

export function createCombatStageState(): CombatStageState {
  return {
    stepZ: 0,
    stepX: 0,
    stepDip: 0,
    combatBase: null,
    refTorso: { x: 0, y: 0, z: 0 },
    bowShot: { wasCharging: false, fade: 1, lastDraw: null },
  };
}

/**
 * v9s.137 · 手部 / 腕部状态组。
 *
 * 腕部滞后、副手握点、上一帧手臂角度是同一条链上的一串量：解算顺序是
 * 「副握点 → 腕部滞后 → 肩/肘」，任一环的缓存值都要留给下一帧。
 *
 * 它**不归 combat 层**（写点在 `3.0 spine` 的握持段与副手 IK），但类型定义
 * 一直长在组合根的闭包里。v0.9.342 起挪到这里：`combat-stage` 要读
 * `wristPitch/Twist` 写剑身，而闭包里的类型没法跨文件引用。
 */
export type HandState = {
  /** v9s.22：副手握持诊断读数 */
  lastGrip: {
    active: boolean; dist: number; gy: number; pitch: number; joint: number; grip: number;
  };
  /** v9s.24：副握点沿柄的当前位置（NaN = 未初始化，下次握持从默认点起步） */
  gripSlide: number;
  /** v9s.24：腕部滞后状态（一阶指数平滑，对任意 dt 都收敛） */
  wristPitch: number;
  /**
   * 绕**前臂长轴**（`hand` 局部 −Y）的自转 = 旋前 / 旋后。
   *
   * 与 `wristTwist` 不是一回事：后者绕局部 Z（横甩）。`pitch` / `spin` / `twist`
   * 三轴齐全才算「7 自由度」里的腕 —— 在此之前 `hand` 的 y **恒为 0**
   * （`setJoint(hL, pitch, 0, twist)`），「虎口朝哪」完全由链（= `pole`）决定，
   * 模型只好借武器侧的 `bladeTwist` 去补这个洞。
   *
   * 默认 0 = 与旧版逐帧一致；本版本只开通道，驱动留到 `endTwist` 落地时接。
   */
  wristSpin: number;
  wristTwist: number;
  prevArmPitch: number;
  prevTorsoYaw: number;
  /** 上一帧的连击段号（变化即代表「换姿势」而不是「挥击」） */
  prevSeg: number;
};

export function createHandState(): HandState {
  return {
    lastGrip: { active: false, dist: 0, gy: 0, pitch: 0, joint: 0, grip: 1 },
    gripSlide: NaN,
    wristPitch: 0,
    wristSpin: 0,
    wristTwist: 0,
    prevArmPitch: NaN,
    prevTorsoYaw: NaN,
    prevSeg: -1,
  };
}
