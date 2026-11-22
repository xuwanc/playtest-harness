/**
 * 一帧内所有动画层共享的**只读输入**（ADR-013 §2）。
 *
 * ## 为什么是对象，不是 19 个位置参数
 *
 * 之前 18 段之间靠 19 个位置参数交接（`speed` / `gaitSpeed` / `dt` / `frameDt` 全是
 * 同类型短名相邻），传反了 `tsc` 一声不响，只有几百帧后对拍才红 —— 那时已经很难
 * 定位是谁传错。收成一个只读对象后，漏取一个字段就是编译错。
 *
 * ## 它是**只读**的
 *
 * 层可以读 `g.c` / `g.dt`，**不许写**。跨帧状态（步态相位、平滑速度）留在族模块内部，
 * 由层自己读写 —— 把它塞进 `g` 会让一个值有两个入口，`g` 就从「本帧事实」退化成
 * 「谁都能改的黑板」，那正是这套结构要消灭的东西。
 *
 * ## 派生的世界量也在这里
 *
 * 驱动层不许读 Core（ADR-013 §2），但次级动画要「角色的世界速度 / 朝向 / 加速度」。
 * 所以这些量在 `update()` 入口算一次、放进这里，两层共用 —— 而不是各自拿 `c.velocity`
 * 再转一遍局部坐标（现在有三处各转了一遍，其中一处忘了回绕 yaw）。
 */
import type {
  CharacterState, CombatState, HurtState, LinkState, TurnInPlaceState,
} from '../../core';

export interface AnimGlobals {
  /** 角色逻辑层（Core）的三份状态快照 —— 动画层只读 */
  readonly c: CharacterState;
  readonly combat: CombatState;
  readonly hurt: HurtState;
  /** 真实帧步长（暂停 / 定格为 0；腕部滞后要用它才真的冻住） */
  readonly frameDt: number;
  /** 钳过的游戏步长（下限 1/240，所有平滑 / 衰减用它） */
  readonly dt: number;
  /** 与时间缩放无关的步长（原地转身闸门用；慢放时不能被除以 4） */
  readonly gameDt: number;
  readonly coreTime: number | undefined;
  readonly channeling: boolean;
  readonly link: LinkState | undefined;
  readonly turn: TurnInPlaceState | undefined;
  /**
   * v0.9.370 · 调试：只留「朝向 / 倾斜」的骨架。步态驱动被清零、动作层权重 0，
   * 用来肉眼确认 bodyYaw / headYaw / hipYaw / lag / lean 这些量本身是否连续。
   */
  readonly poseOnly: boolean;

  /** 世界速度（m/s）。`c.velocity` 可能是 undefined，这里统一成 0 */
  readonly worldVel: { readonly x: number; readonly z: number };
  /** 角色朝向（rad，绕 Y）。`c.bodyYaw` 的兜底版本，次级解算与速度投影共用 */
  readonly bodyYaw: number;
}
