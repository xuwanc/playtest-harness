import type { LeanViewConfig } from '../core';

/**
 * 惯性倾斜的分层解算（v8g），纯函数：零 THREE、零本地时间、零随机。
 *
 * 旧版只把 leanForward / leanSide 写到 upper（上半身绕腰倾斜），盆骨完全不动，
 * 于是加速时像「上身自己往前折」，而且移动时身体没有任何下沉。这里把同一份惯性
 * 拆成「盆骨小幅跟随 + 重心平移 + 稳态下沉」：
 *   - 盆骨倾角 = 上身倾角 × pelvisTiltGain（明显小于 1，腿只带一点点）；
 *   - 盆骨沿倾斜方向小幅平移，让重心跟着走；
 *   - 移动时按下沉权重略微下沉（压低重心，跑动更稳），脚由 IK 钉在地面。
 *     权重形状（绝对速度 + 死区 + smoothstep）在 `anim/pelvis-drop.ts`，不在这里 ——
 *     这里只管「按比例取用上限」。
 *
 * 输入都是表现层已平滑好的量，函数本身无状态；可直接单测、可跨语言对照重写。
 * 对应 C# 形态：static InertiaPose SolveInertiaPose(in InertiaInput i, in LeanConfig c)
 */
export type InertiaPose = {
  /** 盆骨绕 X（与上身前后倾斜同向） */
  pelvisPitch: number;
  /** 盆骨绕 Z（与上身侧倾同向） */
  pelvisRoll: number;
  /** 盆骨沿侧向的小幅重心平移（m） */
  pelvisX: number;
  /** 盆骨沿前后的小幅重心平移（m） */
  pelvisZ: number;
  /** 移动下沉深度（m，>= 0，调用方减到 pelvis.position.y） */
  crouch: number;
  /**
   * v0.9.381 · 上身（`upper`）**相对骨盆**的侧倾残差（rad）。
   *
   * 不变量：`pelvisRoll + upperRoll = leanSide`（总倾角守恒，见 `solveInertiaPose`）。
   * 消费方是 `2.6 lean` 的 `addTorso(..., 'inertia.side')` —— 它以前直接吃
   * `motion.leanSide`，等于「上身折满 + 骨盆再额外折 35%」，总倾角是 1.35 倍。
   */
  upperRoll: number;
};

export type InertiaInput = {
  /** 已平滑的前后惯性倾角（rad） */
  leanForward: number;
  /** 已平滑的侧向惯性倾角（rad） */
  leanSide: number;
  /**
   * 移动下沉权重（0..1）。**不是速度比** —— 形状由 `anim/pelvis-drop.ts` 的
   * `moveCrouchWeight()` 按绝对速度 + 死区给出（走路就满额），这里只负责乘上上限。
   * 拆开的理由：速度比的基准是冲刺速度 4.2 m/s，线性乘它等于「只有冲刺才沉」，
   * 而直腿 / 超伸恰恰集中在慢速横移与斜退上。
   */
  crouchW: number;
  /**
   * v0.9.380 · 腿长（m）—— 只被 `pelvisPivot` 的支点几何用到。
   *
   * 为什么不从 cfg 拿：它属于**这副骨架**，不是视图常量。缺省 / 非法时按 0 处理，
   * 退化回「支点在髋、零平移」，不抛错（宁可不平移，也不要把 NaN 写进骨骼）。
   */
  legLen?: number;
  /**
   * v0.9.381 · 侧倾共线度 0..1（0 = 腰上折，1 = 支撑点→骨盆→上身一根杆）。
   *
   * 由 `1.3 hip-yaw` 段的低通分解算出（`d / (d + e)`），本函数只负责**分配**。
   * 缺省 0：无状态调用方（假人 / 单测）按「腰上折」那一半走，不会读到 NaN。
   */
  cohesion?: number;
};

/**
 * 把一份惯性侧倾拆给「骨盆」与「上身」。
 *
 * ## 为什么不变量是「总倾角 = leanSide」
 *
 * 旧写法 `pelvisRoll = s·g` + `upper = s`（`2.6 lean` 直接吃 `leanSide`），
 * 加起来的**总倾角是 `s·(1+g)`** —— 上身折得比骨盆多近三倍，观感是「身体原地摇、
 * 重心没动」。改成两段之和恒等于 `s`，`k` 就只决定**折点在哪**，不改变倾多少：
 *
 * | k | 骨盆 | 上身残差 | 总倾 | 形态 |
 * | --- | --- | --- | --- | --- |
 * | 0 | `s·g` | `s·(1−g)` | `s` | 腰上折（左右晃） |
 * | 1 | `s` | `0` | `s` | 一根杆（过弯） |
 *
 * 好处是调 `k` 时不会出现「忽然更倾 / 忽然更正」，只有几何形状在变。
 */
export function solveInertiaPose(input: InertiaInput, cfg: LeanViewConfig): InertiaPose {
  const gain = Math.max(0, cfg.pelvisTiltGain);
  // 分配用的份额必须落在 0..1：`gain > 1` 时骨盆已经承担全部，再大会让上身**反向折**
  // （数学上总倾角仍守恒，观感是腰反关节）。夹取只影响这个极端配置，默认 0.35 无感。
  const gc = Math.min(1, gain);
  const shift = Math.max(0, cfg.pelvisShift);
  const f = Number.isFinite(input.leanForward) ? input.leanForward : 0;
  const s = Number.isFinite(input.leanSide) ? input.leanSide : 0;
  const u = Number.isFinite(input.crouchW) ? Math.max(0, Math.min(1, input.crouchW)) : 0;
  // 用 `isNaN` 而不是 `isFinite`：`Infinity` 该夹到 1（「无穷共线」= 完全共线），
  // 归零反而会在上游算出大数时把行为翻到另一头。
  const rawCoh = input.cohesion;
  const coh = typeof rawCoh === 'number' && !Number.isNaN(rawCoh)
    ? Math.max(0, Math.min(1, rawCoh)) : 0;
  const pitch = f * gain;
  const roll = s * (gc + (1 - gc) * coh);
  const upperRoll = s * (1 - coh) * (1 - gc);
  // v0.9.380 · 支点几何。`pelvisPivot` 存在时位移由「绕支点转」算出，
  // 缺省走旧的线性式（逐位兼容，旧配置与假人一个字节不变）。
  //
  // 绕支点 P 转 θ 的等价分解是 `旋转 θ + 平移 (R−I)(C−P)`；C 是骨盆中心（支点上方
  // `legLen·pivot` 处），小角度下水平分量 ≈ `legLen · pivot · sin θ`。
  // pivot = 0 → 支点在髋 → 平移 0（纯原地转，脚被甩）；pivot = 1 → 支点在脚底 → 脚不动。
  let shiftX = -s * shift;
  let shiftZ = f * shift;
  const pivotPitch = cfg.pelvisPivot;
  // roll 缺省跟 pitch，所以只设 `pelvisPivot` 时两轴一起生效；设了 `pelvisPivotRoll`
  // 才分轴（例如「侧倾给足、前后保守」）。
  const pivotRoll = cfg.pelvisPivotRoll ?? cfg.pelvisPivot;
  // `legLen` 可能缺省 / 为 NaN（换骨架时构造顺序不同）：`Math.max(0, NaN)` 仍是 NaN，
  // 会把 NaN 一路写进 `pelvis.position`。先过滤再取上界，宁可不平移。
  const raw = input.legLen;
  const len = Number.isFinite(raw) ? Math.max(0, raw as number) : 0;
  const leverOf = (p: number | undefined) => (
    p !== undefined && Number.isFinite(p) ? Math.max(0, Math.min(1, p)) * len : 0
  );
  // v0.9.384 · **侧向**的转臂要乘整条身体轴的倾角（`s`），不是骨盆自己那一份
  // （`roll`）。
  //
  // 骨盆是身体轴上的一个点：轴倾 θ、髋高 `h`，它就该平移 `h·sin θ`。拿 `pelvisRoll`
  // 算，等于「骨盆只搬了自己那 65% 的倾角」—— 上身那一份（`upperRoll`）把头顶推出去
  // 了，却没把髋推出去。实测过弯（leanSide 11°、pivot 0.4、coh 0.47）：
  //
  // | 转臂用谁 | 骨盆横移 | 腰→脚底 | 腰→头 |
  // | --- | --- | --- | --- |
  // | `pelvisRoll`（7.3°） | 20mm | +1.2°（和躯干同侧 = 腿几乎竖直） | 8.4° |
  // | `leanSide`（11°） | 30mm | −0.1° | 8.4° |
  //
  // 用户 2026-11-21 报的「像直着站探肩」就是第一行：腰往右倒、脚还留在原地右侧，
  // 腿竖直，只有上身折过去。乘总倾角之后腿开始反着倾，形状对了，量还不够
  // （`leanLegGain` 补剩下的那一半，见 `docs/systems/inertia-lean.md` §3.3）。
  //
  // **前后那一轴故意仍是 `pitch`**：腿在前后没有余量（站姿髋脚距已经是 0.975 腿长），
  // 乘总倾角会把脚顶出臂展 —— 实测 tall 的直腿帧 0 → 2。侧向有余量、前后没有，
  // 这个不对称是骨架的事，等 `leg-reach-budget` 把横向余量做出来再一起看。
  if (pivotPitch !== undefined && Number.isFinite(pivotPitch)) {
    shiftZ = Math.sin(pitch) * leverOf(pivotPitch);
  }
  if (pivotRoll !== undefined && Number.isFinite(pivotRoll)) {
    // 符号与旧式一致：`upper.rotation.z` 正 = 躯干往 −X 倾，故骨盆平移取负号。
    shiftX = -Math.sin(s) * leverOf(pivotRoll);
  }
  return {
    pelvisPitch: pitch,
    pelvisRoll: roll,
    pelvisX: shiftX,
    pelvisZ: shiftZ,
    crouch: Math.max(0, cfg.moveCrouchM) * u,
    upperRoll,
  };
}
