/**
 * 帧内黑板：`1.x`（下盘 / 步态 / 停步）算出来的量，`2.x`（姿态叠加）与 `3.x`（脊柱 / 握持 / IK）
 * 都要读 —— 它们是**本帧的事实**，不是跨帧状态。
 *
 * ## 为什么不是 `AnimGlobals`
 *
 * `AnimGlobals` 是**只读输入**：Core 的三份状态快照 + 派生的世界速度。它的纪律是「层只许读」，
 * 所以它不能承载「本层刚算出来的 `gaitPose` / `attacking` / `ikBase`」。
 *
 * 以前这些量是 `runLegacyStack` 里的局部 `const`，靠**解构顺序**传递：
 *
 * ```ts
 * const { readyW, landPulse } = stepArmedIdle(...);
 * const { attacking, ... } = stepAttackLayer(...);
 * ```
 *
 * 一条 85 行的流水线，20 个局部量，只有读到底才知道谁依赖谁；想单独关掉「落地缓冲」这一层
 * 做 A/B，做不到 —— 它不是一个层，是一段 `if`。
 *
 * ## 它不是「谁都能改的黑板」
 *
 * 每个字段有**唯一的生产者**，写在字段注释里。消费者只读。判据是「这一帧有没有第二个地方
 * 写它」——有的话说明那段逻辑还没搬完，先别加字段。
 *
 * 为什么允许这样做而 `AnimGlobals` 不允许：`AnimGlobals` 里放的是 Core 的事实，改它等于
 * 篡改输入；这里放的是表现层自己的中间结果，本来就要在段之间传递，只是从「局部变量」
 * 变成「有名字、有归属的字段」。
 */

import type {
  CharacterState, CombatState, HurtState, IKViewConfig, LinkState,
} from '../../core';
import type { GaitPose } from '../gait';
import type { GaitDrive } from '../program-anim';
import type { IKBase } from '../rig-ik';
import type { InertiaPose } from '../inertia';

export type FrameBoard = {
  // ---- 输入（`runLower` 帧首从 `AnimGlobals` 抄进来，只为少一层解构）----
  c: CharacterState;
  combat: CombatState;
  hurt: HurtState;
  frameDt: number;
  dt: number;
  channeling: boolean;
  link: LinkState | undefined;

  // ---- 1.x 产出 ----
  /** `1.1 armed-idle` 写：接敌权重（0 = 武器在背上） */
  readyW: number;
  /** `1.1 armed-idle` 写：落地 / 跳跃脉冲 0..1 */
  landPulse: number;
  /** `1.2 attack-layer` 写：这一帧算不算在攻击 */
  attacking: boolean;
  /** `1.2 attack-layer` 写：Core 的原地转身是否在驱动 */
  turnActive: boolean;
  /** `1.3 hip-yaw` 写：平滑后的移动速度（m/s） */
  speed: number;
  /** `1.3 hip-yaw` 写：步态速度（扣掉侧移等之后的「步幅速度」） */
  gaitSpeed: number;
  /** `1.5 gait` 写：本帧步态驱动（相位 / 步幅 / 权重） */
  drive: GaitDrive;
  /** `1.6 stop-settle` 写：是否处于停步收相 */
  inStop: boolean;
  /** `1.6 stop-settle` 写：停步收敛后的步态姿态（跨步 / 站姿已重混） */
  gait: GaitPose;
  /** `1.6 stop-settle` 写：本帧喂给落脚 IK 的相位（`stepStopSettle` 的 `plantPhase`） */
  plantPhase: number;
  /** `1.6 stop-inertia` 写：停步惯性的躯干前倾 */
  stopChest: number;
  /**
   * `1.5 inertia` 写：惯性倾斜的「骨盆 / 上身」分配结果（`2.6 lean` 读）。
   *
   * 为什么必须过黑板、而不是让 `2.6` 自己再乘一遍 `linSide`：分配是**一个**决定
   * （两者之和恒等于 `leanSide`），分成两处各算就必然漂。v0.9.381 之前正是那样 ——
   * 骨盆在 `1.5` 乘 `pelvisTiltGain`，上身在 `2.6` 吃满额，总倾角成了 1.35 倍。
   */
  inertia: InertiaPose;
  stopBodyX: number;
  stopBodyZ: number;
  stopBodyDip: number;

  // ---- 3.x 产出 ----
  /** `3.0 lower` 写：IK 基准 + 本帧实际采用的 IK 配置 + 两个比例 */
  lower: {
    ikBase: IKBase;
    ikCfg: IKViewConfig;
    /** 速度比 0..1（体态 / 拉长用） */
    speedRatio: number;
    /** 膝偏转系数 */
    kc: number;
    /**
     * 速度体态（`2.96`）的平滑系数。
     *
     * 与 `kc` 分开：`kc` 同时管「移动量 → 下沉 / 步态收放」，改它会顺手改步态；
     * 这一个只管「世界速度矢量 → 倾斜」。默认仍由 `lean.crouchSmoothing` 推出来
     * （不填 `speedPostureSmoothing` 时逐位等价旧行为）。
     */
    postureK: number;
  };

  // ---- 2.x 产出给 3.x ----
  /**
   * `2.0 combat` 之后、`2.6 lean` 之前的躯干俯仰。
   *
   * 剑身仰角要抵消的是**它** —— 而不是把后面受击后仰 / 惯性前倾也一起抵消掉。
   * 必须在 `2.5 hurt` 之前取，之后 `torsoPose.x` 就含了受击的份额。
   */
  torsoPitchForBlade: number;
  /**
   * 攻击**主动旋身**角（`torsoPose.y`），在 `2.5 hurt` 之前取。
   *
   * 头部补偿只抵消主动旋身；受击带来的肩部扭转应让头跟着一起偏，不该被反向抵消。
   */
  combatSpin: number;
};

/**
 * 每帧复用的黑板。对象字段全部预置零值 —— **对象类型的字段是占位**，
 * 由 `1.x` / `3.0` 层在本帧写入；在写入之前读它属于顺序错误（`needs` 声明会先拦住
 * 缺层的情况，运行期读到占位值说明有人绕过了层栈）。
 */
export function createFrameBoard(): FrameBoard {
  return {
    c: null as unknown as CharacterState,
    combat: null as unknown as CombatState,
    hurt: null as unknown as HurtState,
    frameDt: 0,
    dt: 0,
    channeling: false,
    link: undefined,
    readyW: 1,
    landPulse: 0,
    attacking: false,
    turnActive: false,
    speed: 0,
    gaitSpeed: 0,
    drive: null as unknown as GaitDrive,
    inStop: false,
    gait: null as unknown as GaitPose,
    plantPhase: 0,
    stopChest: 0,
    inertia: null as unknown as InertiaPose,
    stopBodyX: 0,
    stopBodyZ: 0,
    stopBodyDip: 0,
    lower: {
      ikBase: null as unknown as IKBase,
      ikCfg: null as unknown as IKViewConfig,
      speedRatio: 0,
      kc: 0,
      postureK: 0,
    },
    torsoPitchForBlade: 0,
    combatSpin: 0,
  };
}
