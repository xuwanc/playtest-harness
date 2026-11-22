/**
 * 挥击跨帧状态（`swing` 段间过渡 + 本帧剑身 / 盾牌目标）。
 *
 * ## 为什么单独一个文件
 *
 * 这组量是「一次挥击从起手到收势」的全部跨帧缓存：上一段姿态（插值起点）、段号、
 * 过渡进度，以及本帧要写进骨架的剑身角度。它们只在
 * `solveSwingFor → writeSwingPose → applyCombatPose` 这条链上流转，与腿部 / 平衡 /
 * 受击不交叉 —— 是 `update()` 里可以整块搬走的第一段。
 *
 * 以前它的初始化是 20 行字面量、收招复位是 13 行手写赋值，两处**互不知道对方存在**：
 * 加一个字段只改初始化，收招后就带着上一轮的值进待机（v9s.137 的段间插值起点就是这么
 * 漏过一次）。现在两者共用一张 `SWING_RESET` 表，加字段只改一处。
 *
 * ## 哪些字段不进复位表
 *
 * | 字段 | 为什么不复位 |
 * | --- | --- |
 * | `prevSwingVal` | 是「上一帧曲线值」，复位 = 伪造一次「从高位回落」的拐点 |
 * | `clipLabT` | 工具覆盖，复位会把 clip-lab 的拖拽打断 |
 * | `lastShoulder` / `lastRootTurn` | 诊断读数，每帧都会被覆盖 |
 * | `swingSpan` | 复位值来自配置（`segBlend`），不是常量 |
 */
import type { SwingPose } from '../swing-pose';

export type SwingShoulder = { lx: number; ly: number; lz: number; rx: number; ry: number; rz: number };

/**
 * v9s.137 · 挥击姿态状态组。
 *
 * 字段分三类，读的时候别混：
 *  - **段间过渡**：`swingPose` / `swingFrom` / `swingSeg` / `swingFade` / `swingSpan`
 *    —— 决定「上一段收势 → 这一段起手」怎么插值；
 *  - **本帧目标**：`swingBlade*`（六项）/ `swingShield*`（三项）/ `swingLead`
 *    —— `solveSwingFor` 每帧重写，`applyCombatPose` 只读；
 *  - **诊断**：`lastShoulder` / `lastRootTurn` / `prevSwingVal` / `clipLabT`。
 */
export type SwingState = {
  /** 上一帧解出的挥击姿态：段切换时作为插值起点，消掉「上段收势 → 下段起手」的单帧跳变 */
  swingPose: SwingPose | null;
  /** 段切换瞬间冻结的起点姿态 */
  swingFrom: SwingPose | null;
  swingSeg: number;
  /** 段间过渡进度 0..1 */
  swingFade: number;
  /** v9s.31：本次换段冻结的混合时长（秒）—— 按两段姿态差自动算，不逐帧重算 */
  swingSpan: number;
  /** 上一帧挥击曲线值，用于检测「从高位回落」这个拐点 */
  prevSwingVal: number;
  /**
   * v9s.28：clip-lab 专用的「直接指定剪辑时间轴 0..1」覆盖。
   *
   * 正常游戏里剪辑 t 由 `swingCurve(attackProgress)` 映射（蓄势 → 挥出 → 保持 → 收势），
   * 工具若也把 attackProgress 当 t 用，就会在 t=0.5 时实际采样到 t=1 那一帧 —— 改关键帧
   * 看着没反应。设置本值后 solveSwingFor 直接用它当 t，工具调动作才和真实链路同一语义。
   * 只由 `__harness.clipLab` 写入，正常游玩恒为 null。
   */
  clipLabT: number | null;
  /** 本帧实际采用的肩部位移（诊断用） */
  lastShoulder: SwingShoulder;
  /** 本帧挥击层要求的剑身仰角（null = 用武器默认挂点） */
  swingBladePitch: number | null;
  /** v9s.26：本帧副手武器挂点仰角（null = 用副手默认挂点） */
  swingBladePitchOff: number | null;
  /** v9s.29：本帧刃面滚转 / 刃身外撇（主手与副手各一份；null = 回默认，刃面朝侧面、不外撇） */
  swingBladeTwist: number | null;
  swingBladeTwistOff: number | null;
  /** v0.9.395：刃身相对手掌的俯仰偏转（rad，绕握把局部 +X） */
  swingBladeTilt: number | null;
  swingBladeTiltOff: number | null;
  swingBladeYaw: number | null;
  swingBladeYawOff: number | null;
  /** v9s.150：本帧盾面水平侧旋（rad，+ = 转向角色右侧）；0 = 盾面仍朝前 */
  swingShieldSweep: number;
  /** v9s.169：本帧盾面滚转（rad，绕盾面法线）；0 = 盾板仍竖直 */
  swingShieldRoll: number;
  /** v9s.169：本帧盾面跟随小臂的比例（0 = 朝躯干水平前方，旧行为） */
  swingShieldFollow: number;
  /** 本帧主挥手：决定按哪条手臂链反解挂点 */
  swingLead: 'R' | 'L';
  /** 本帧整体转体（rootYaw + spinYaw），供 swingDebug 读 */
  lastRootTurn: number;
};

/** 「收招 = 回到待机」时要归位的字段。加字段先想清楚它属于哪一类（见文件头）。 */
export const SWING_RESET = {
  swingPose: null,
  swingFrom: null,
  swingSeg: 0,
  swingFade: 1,
  swingBladePitch: null,
  swingBladePitchOff: null,
  swingBladeTwist: null,
  swingBladeTwistOff: null,
  swingBladeTilt: null,
  swingBladeTiltOff: null,
  swingBladeYaw: null,
  swingBladeYawOff: null,
  swingShieldSweep: 0,
  swingShieldRoll: 0,
  swingShieldFollow: 0,
  swingLead: 'R',
} satisfies Partial<SwingState>;

/** `swingCfg.segBlend` 缺失时的段间混合时长（秒），与旧字面量一致。 */
export const SWING_DEFAULT_SPAN = 0.1;

export function createSwingState(): SwingState {
  return {
    ...SWING_RESET,
    swingSpan: SWING_DEFAULT_SPAN,
    prevSwingVal: 0,
    clipLabT: null,
    lastShoulder: { lx: 0, ly: 0, lz: 0, rx: 0, ry: 0, rz: 0 },
    lastRootTurn: 0,
  };
}

/**
 * 收招复位（原 `applyCombatPose` 里那段 13 行手写赋值）。
 *
 * `segBlend` 从 `swingCfg` 传进来而不是读全局：这个函数要能被单测直接调，
 * 不能依赖「某处已经加载过配置」。
 */
export function resetSwingState(s: SwingState, segBlend?: number): void {
  Object.assign(s, SWING_RESET);
  s.swingSpan = Math.max(0.008, Number.isFinite(segBlend) ? (segBlend as number) : SWING_DEFAULT_SPAN);
}
