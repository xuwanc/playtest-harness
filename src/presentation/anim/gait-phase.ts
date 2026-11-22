/**
 * 步态相位的**表现层影子推进** —— 迁移的第一步。
 *
 * ## 为什么要有这个文件
 *
 * 相位今天由 Core 推进（`core/movement.ts`）：`c.gaitPhase += (phaseSpeed · dt / stride) · TAU`，
 * 其中 `phaseSpeed = max(实际位移速度, 起步窗口内的目标速度)`。表现层只读 `c.gaitPhase`，
 * 却要用它做三件互不相同的事：
 *
 *  · 判「这只脚该不该踩地」（`footModes` 的 `sin(p) ≥ 0`）；
 *  · 算脚的**水平**位置（`plantOffset` 的支撑相线性段）；
 *  · 算脚的**垂直**抬起（`liftWeight = (1 − sin p)/2`，支撑相两端各抬一半）。
 *
 * 相位归 Core 的后果是：任何表现层的判据调整都要回头改 Core，而 Core 的确定性对拍
 * （`determinism` 的哈希快照）对相位的一点点变化都很敏感。ADR 的方向是让动画层拥有
 * 相位、Core 只提供运动学量。
 *
 * ## 这一版只做「影子」，不接管
 *
 * `advanceGaitPhaseShadow` 复刻 Core 的**主式子**（不含 `gaitIntentLead` 与停步重置），
 * 每帧与 `c.gaitPhase` 对比、把偏差记进诊断。目的是先量清楚：
 *
 *  1. 直走 / 后退 / 侧移 / 攻击这些稳态段，两边是否逐位一致；
 *  2. 偏差只出现在起步窗口（0.12s）与停步重置（相位跳到 π/2）这两处吗；
 *  3. 停步重置的那一跳，在 `amp ≈ 0` 时是否真的不影响姿态（Core 的注释说「退化」）。
 *
 * 量完再决定接管顺序：如果偏差只在两处，接管时把那两条规则一起搬过去；
 * 如果处处有偏差，说明 `phaseSpeed` 的输入（目标速度 / 输入幅度）必须先搬。
 *
 * ## 与 Core 的式子逐位一致
 *
 * Core：`phaseSpeed = max(stepSpeed, intentStep)`，`stepSpeed = frameDist / max(dt, EPS)`，
 * 再加 `(phaseSpeed · dt / stride) · TAU`。关掉 intentLead 时就是
 * `(frameDist / stride) · TAU` —— 与 `core/dummies.ts` 的写法相同。
 * 本文件按**同一个浮点顺序**写，别「化简」成 `frameDist / stride * TAU` 之外的形式。
 */

const TAU = Math.PI * 2;
const EPS = 1e-6;

export type GaitPhaseShadowState = {
  /** 影子相位（rad，0..TAU） */
  phase: number;
  /** 上一帧位置（差分位移用） */
  prevX: number;
  prevZ: number;
  /** 首帧标记：没有上一帧时位移记 0，不能拿 (0,0) 当起点 */
  init: boolean;
  /** 停稳过（Core 的 `gaitStandT === 1` 的镜像），用于起步时重置相位 */
  stood: boolean;
  /** 与 Core 相位不同的帧数（诊断） */
  devFrames: number;
  /** 最大偏差（rad，诊断；按 wrap 后的绝对值） */
  devMax: number;
};

export function createGaitPhaseShadow(): GaitPhaseShadowState {
  return { phase: 0, prevX: 0, prevZ: 0, init: false, stood: false, devFrames: 0, devMax: 0 };
}

/** 两个角度之间的最短差（−π..π）。 */
function wrapPi(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * 推进一步（每渲染帧一次）。
 *
 * `dt` 是**本帧推进的逻辑时间**（`view.advance` 走几步就乘几倍，见 v0.9.376），
 * 不是真实帧间隔 —— 相位必须与骨架同步，否则 0 步帧里相位会空转。
 */
export function advanceGaitPhaseShadow(
  s: GaitPhaseShadowState,
  x: number,
  z: number,
  dt: number,
  stride: number,
  corePhase?: number,
  coreStandT?: number,
): number {
  /**
   * 首帧：**直接对齐 Core**，不做差分。
   *
   * Core 的相位从世界出生那一步就开始推进（它的位移基准是 `prevX/prevZ` 的初值），
   * 而表现层第一帧既没有上一帧位置、也不知道角色的初始站位。拿 0 当起点会留下一个
   * 恒定偏移 —— 实测 v9s161 的松手扫描里差 **5.36°**，之后一直差这么多（后脚位置
   * 从 0.190 漂到 0.202，擦破 0.20 的阈值）。
   */
  if (!s.init) {
    s.init = true;
    s.prevX = x;
    s.prevZ = z;
    if (corePhase !== undefined) s.phase = corePhase;
    return s.phase;
  }
  const frameDist = Math.hypot(x - s.prevX, z - s.prevZ);
  s.prevX = x;
  s.prevZ = z;
  const stepSpeed = frameDist / Math.max(dt, EPS);
  const st = Math.max(stride, EPS);
  s.phase = (s.phase + ((stepSpeed * dt) / st) * TAU) % TAU;
  /**
   * 停步重置：**只跟随 Core 的时刻信号**，不复刻它的判据。
   *
   * `gaitStandT` 的语义是两态：`1` = 停稳过、`-1` = 没停过或已经起步。Core 在「起步」
   * 那一帧把相位硬重置到并拢点 π/2（那时 `amp ≈ 0`，姿态上无跳变）。
   *
   * 表现层要复刻这个判据还需要「摇杆是否回中」（`ilen`），而它不在 `CharacterState` 里 ——
   * 从速度反推会把轻推 0.15m/s 误判成静止。所以第一阶段只借这个**时刻**：相位累加
   * 已经归表现层，重置在什么时候发生仍听 Core 的。等 `inputLen` 进状态再一起搬。
   */
  if (coreStandT !== undefined) {
    if (coreStandT >= 1) s.stood = true;
    else if (coreStandT < 0 && s.stood) {
      s.phase = Math.PI / 2;
      s.stood = false;
    }
  }
  if (corePhase !== undefined) {
    const dev = wrapPi(s.phase - corePhase);
    if (Math.abs(dev) > 1e-9) {
      s.devFrames++;
      if (Math.abs(dev) > Math.abs(s.devMax)) s.devMax = dev;
    }
  }
  return s.phase;
}

/** 诊断快照（不进 `gaitDebug()`：那份对象是逐帧对拍的哈希，加字段会全量重录 golden）。 */
export function gaitPhaseShadowDebug(s: GaitPhaseShadowState): {
  phase: number; devFrames: number; devMax: number;
} {
  return { phase: s.phase, devFrames: s.devFrames, devMax: s.devMax };
}
