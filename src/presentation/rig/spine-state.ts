/**
 * `3.0 spine` 那一层的跨帧状态（v0.9.341 从 `voxel-rig.ts` 的闭包里提出）。
 *
 * 这一组量有三个特点，决定了它们必须住在同一个对象里：
 *
 *  1. **跨层共享** —— `2.x` 的七个层往里加（受击、持械、惯性），`3.x` 一次定稿
 *     （`splitSpine` 摊分、`putHead` 合成朝向），帧尾读数再读。它们不是某一层的私产。
 *  2. **多个写点、单一定稿点** —— `headYaw` 在 3.0 定稿前会被 `2.5 hurt` 追加；
 *     `headPitch` 甚至会被 `splitSpine` 的颈段再改一次。裸 `let` 的写法里
 *     「谁最后写」只靠语句顺序，搬出去之后必须显式成字段。
 *  3. **整体重新赋值** —— `lastSpeedPosture` / `intendedTorso` 是整份替换的，
 *     被 deps 捕获的会是旧引用，所以只能住在这里（与 `LowerMotion.startWin` 同一条）。
 *
 * 命名沿用搬出前的局部名：调试面板、golden 与三份文档都在读这些键，
 * 改名只会制造一次无声的错位。
 */

export type SpineState = {
  /** 头的视线偏航 / 俯仰**来源**（零 = 正视前方）。朝向由 `putHead()` 合成。 */
  headYaw: number;
  headPitch: number;
  /** 胸随下盘带转的角度（`chestYawFromHip` 的结果），属于躯干总角的一部分 */
  chestYaw: number;

  /** 本帧真正吃进躯干的体态角（预算夹过之后）；拆分后的腰折也按这个比例走 */
  postureAppliedPitch: number;
  postureAppliedWaist: number;
  /** v0.9.383 · 体态随速度的**侧向**那一笔（写进 `torso.z`，rad）。头的 roll 跟随读它 */
  postureAppliedSide: number;

  /** 体态随速度的**世界空间**平滑速度矢量（惯性本体，与 bodyYaw 完全解耦） */
  postureVX: number;
  postureVZ: number;
  /** v0.9.383 · 速度**模长**的标量低通。矢量低通在方向旋转时模长会缩，幅度不能取它 */
  postureSpeed: number;
  /** 本帧速度体态读数（诊断，不进 Core / 快照） */
  lastSpeedPosture: {
    enabled: boolean; speedRatio: number; signedRatio: number; smooth: number; dir: number;
    weight: number; backScale: number;
    keep: number; room: number; wanted: number; pitch: number; clipped: boolean;
    /** v0.9.383 · 与朝向无关的速度幅度比（`|v| / (moveSpeed · speedRef)`，0..1） */
    mag: number;
    /** v0.9.383 · 世界速度在身体前 / 右两轴上的分量比（-2..2） */
    alongRatio: number;
    latRatio: number;
    /** v0.9.383 · 本层写进 `torso.z` 的侧倾（rad） */
    side: number;
    worldVx: number; worldVz: number;
  };

  /**
   * 拆分时的「各段之和应该等于多少」：总角 + 腰额外折。帧尾守卫比它。
   * `splitSpine` 写，`stepFrameTail` 读。
   */
  intendedTorso: { x: number; y: number; z: number } | null;
  /** 帧尾校验的残差：> 0 说明有代码在 splitSpine 之后又把 upper 当总角写 */
  spineLeak: number;
};

export function createSpineState(): SpineState {
  return {
    headYaw: 0,
    headPitch: 0,
    chestYaw: 0,
    postureAppliedPitch: 0,
    postureAppliedWaist: 0,
    postureAppliedSide: 0,
    postureVX: 0,
    postureVZ: 0,
    postureSpeed: 0,
    lastSpeedPosture: {
      enabled: false, speedRatio: 0, signedRatio: 0, smooth: 0, dir: 1,
      weight: 0, backScale: 0.5,
      keep: 1, room: 0, wanted: 0, pitch: 0, clipped: false,
      mag: 0, alongRatio: 0, latRatio: 0, side: 0,
      worldVx: 0, worldVz: 0,
    },
    intendedTorso: null,
    spineLeak: 0,
  };
}
