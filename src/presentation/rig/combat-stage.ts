/**
 * `2.0 combat` 层 —— v0.9.342 从 `voxel-rig.ts` 抽出。
 *
 * 这一层做一件事：**在步态姿态之上叠一层「这一击该长什么样」**，然后按
 * `combatPoseW` 混回去。剪辑 / 关键帧给的是绝对量（躯干该转到哪、剑身仰角多少），
 * 所以它必须先记下「不打这一击是什么姿态」，写完全套再来混合。
 *
 * ## 为什么它和 1c 是同一团
 *
 * `applyCombatPose` 只是「按武器分派」，真正的观感参数在三个下游：
 * `solveSwingFor`（段间过渡与剪辑时间轴）、`writeSwingPose`（写骨骼）、
 * `writeBowShot`（弓的两条剪辑 + 下降沿混合）。这三个只被它调，
 * 任何试图「只搬一层壳」的做法都会把参数留在原地 —— 等于没搬。
 *
 * ## 顺序约束（唯一的硬约束）
 *
 * `applyStep` 与 `writeSwingPose` 都写 `pelvisAccum.hips`，而 `acc.hips` **就是**
 * `framePose.joints[J.hips].p`（别名，见 `createPelvisAccum`）。所以它们必须排在
 * `blendCombatPose` 之前 —— 否则位移逃出权重之外。v0.9.336 实测：挪到 blend 之后
 * 132 帧漂。守卫在 `tests/combat-pelvis-order.test.ts`。
 *
 * ## 状态归属
 *
 * 私有：`stepZ/stepX/stepDip`、攻击基准快照、基准躯干、弓的撒放过渡 →
 * `rig/combat-state.ts` 的 `CombatStageState`。
 *
 * 借用：`swingS`（2.85 与调试读数也读）、`handS`（腕部与副手 IK 写）、
 * `weaponS`（站姿层的中场）、`gaitAsmS`（跨步段号的来源）—— 走 deps 引用。
 */

import type {
  CombatState, ProgramAnimViewConfig, StanceViewConfig, SwingPoseViewConfig, WeaponId,
} from '../../core';
import { samplePoseClip } from '../../core';
import type { ClipMark } from '../../core';
import type { WeaponTraits } from '../../core/weapon-traits';
import type { AnimPose, JointPose } from '../anim/pose';
import { editJoint, jointEuler, setJoint } from '../anim/pose';
import { addTorso, setTorsoYaw } from '../anim/torso';
import { resetSwingState } from '../anim/swing-state';
import type { SwingState } from '../anim/swing-state';
import { resetWeaponProps, WEAPON_PROP_DEFAULT } from './weapon-props';
import type { WeaponProps } from './weapon-props';
import type { CombatLayerState } from '../anim/combat';
import type { FrameBoard } from '../anim/frame-board';
import type { GaitAssembleState } from '../anim/locomotion';
import { addPelvisY } from './apply';
import type { PelvisAccum } from './apply';
import type { CombatStageState } from './combat-state';
import { HIP_ORDER, SHOULDER_ORDER } from './orders';
import type { WeaponStanceState } from './lower-stage';
import { createCombatBlendBase, captureCombatBase, blendCombatInto } from '../anim/pose-blender';
import { mixSamples, writeClipArms } from '../anim/clip-arms';
import {
  autoSegBlend, blendSwingPose, segEase, segmentClip, solveSwingPose,
} from '../swing-pose';
import type { SwingPose } from '../swing-pose';
import type { PoseClip, PoseSample } from '../../core/pose-clip';

/** 与组合根同值的死区 / 夹取工具 */
function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export type CombatStageDeps = {
  bones: {
    shL: JointPose; shR: JointPose;
    elL: JointPose; elR: JointPose;
    hipRj: JointPose; hipLj: JointPose;
    kneeRj: JointPose; kneeLj: JointPose;
  };
  pelvis: { acc: PelvisAccum };
  pose: { framePose: AnimPose; torsoPose: AnimPose['torso'] };
  /** 本层私有状态（跨步位移 / 基准快照 / 弓过渡） */
  state: CombatStageState;
  /** 借用状态：所有权在别处 */
  shared: {
    swingS: SwingState;
    combatS: CombatLayerState;
    /** 站姿层的中场：`stanceCfgNow` / `stanceEffW` 由 `1.1 stance` 写 */
    weaponS: WeaponStanceState;
    gaitAsmS: GaitAssembleState;
    /** 副手握点沿柄的位置（收招时要复位） */
    handS: { gripSlide: number; wristPitch: number; wristTwist: number };
    weaponProps: WeaponProps;
  };
  cfg: {
    animCfg: ProgramAnimViewConfig;
    swingCfg: SwingPoseViewConfig;
    /** 体型等比（骨盆位移按它换算） */
    pelvisScale: number;
    traitsOfWeapon: (w: WeaponId | null | undefined) => WeaponTraits;
    mountProfile: (w: WeaponId) => { insetX: number };
  };
  io: {
    /** 标记扫掠：`enqueueMarks('combat', markSweeps.combat.poll(...))` */
    enqueueMarks: (track: 'combat' | 'link', marks: readonly ClipMark[]) => void;
    sweepCombat: { poll: (clip: PoseClip | null | undefined, u: number) => readonly ClipMark[] };
    mark: (label: string) => void;
  };
};

export type CombatStage = {
  state: CombatStageState;
  /** 帧入口（层 `2.0 combat`）。字段名与函数名一致，盘点脚本据此展开 */
  stepCombatLayer: (f: FrameBoard) => void;
  /** 剪辑时间轴进度（`2.0` 与冲击脉冲共用） */
  posePhaseU: (combat: CombatState) => number;
  /** 挥击曲线 −1..1（冲击脉冲层也用） */
  swingCurve: (t: number) => number;
  /** 写挥击姿态：`2.06 link` 的剪辑回放也走这里 */
  writeSwingPose: (p: SwingPose, rootWeight?: number) => void;
};

export function createCombatStage(d: CombatStageDeps): CombatStage {
  const st = d.state;
  const { shL, shR, elL, elR, hipRj, hipLj, kneeRj, kneeLj } = d.bones;
  const pelvisAccum = d.pelvis.acc;
  const { framePose, torsoPose } = d.pose;
  const { swingS, combatS, weaponS, gaitAsmS, handS, weaponProps } = d.shared;
  const { animCfg, swingCfg, pelvisScale, traitsOfWeapon, mountProfile } = d.cfg;
  const { enqueueMarks, sweepCombat, mark } = d.io;

  // ===== 原文 1881..1934 =====
  /**
   * v9s.55 · 本帧的「剪辑时间轴」0..1（0 = 蓄势满，1 = 挥出满）。
   *
   * 用阶段与阶段内进度决定，而不是从 attackProgress 反推：`attackProgress` 把
   * windup / active / recovery 三段按**时长**压成 0..1，而剪辑的关键帧是**动作弧线**
   * 上的位置，两者不是一条线性关系（剑盾 windup 只有 0.09s，占整段 20%，却要独享
   * 蓄势帧）。按阶段取才能让「蓄势 → 挥出 → 保持」与 Core 的判定节奏严格对齐。
   */
  function posePhaseU(combat: CombatState): number {
    const t = combat.timings;
    const total = t.windup + t.active + t.recovery;
    // 夹具 / clip-lab 只写 phase + attackProgress（timings 全 0）时退回旧的刻度曲线，
    // 否则「progress 0.45 = 已挥出满」这类基于绝对刻度的读数会全部失准。
    if (!(total > 1e-4)) return clamp((swingCurve(combat.attackProgress) + 1) / 2, 0, 1);
    // 直接由 attackProgress 换算成「动作本体已走过的时间」，再按阶段切分。
    // 不用 phaseTimer 是因为它只在 Core 的推进里同步，夹具 / clip-lab 只写
    // attackProgress 时两者会脱节 —— 姿态采样必须只依赖一个真实来源。
    const elapsed = clamp(combat.attackProgress, 0, 1) * total;
    // v9s.134：剪辑弧线的三个锚点。缺省 `w=0 / tail=1` 时以下全部退化为旧行为
    // （windup 停在首帧、active 从 0 走到 1、recovery 恒 1）。
    //   w    = windup 末落在剪辑的第几帧（蓄势姿态有没有地方放）
    //   tail = active 末（= recovery 起点）落在第几帧
    const w = clamp(t.poseWindup ?? 0, 0, 1);
    const tail = clamp(t.poseTail ?? 1, 0, 1);
    if (elapsed <= t.windup) {
      // 旧版这里恒 0：整段蓄势都停在剪辑首帧，「后拉蓄势」只能靠 Core 的 recoil 位移读出来。
      const u = t.windup > 1e-4 ? clamp(elapsed / t.windup, 0, 1) : 1;
      return w * u;
    }
    const inActive = elapsed - t.windup;
    // 挥出在 active 的前 70% 完成、后 30% 保持满幅：`cancelWindow`（默认 progress 0.45）
    // 允许玩家在最晚这一刻接下一段，此时剑必须已经挥到位，否则换段就是「抡到一半改道」。
    // 这也是旧 `swingCurve` 的观感（0.42 走满），只是现在由阶段时间表达、不再靠魔数刻度。
    const act = Math.max(t.active * 0.7, 1e-4);
    if (inActive < t.active * 0.7) return w + (tail - w) * clamp(inActive / act, 0, 1);
    // recovery / settle：v9s.134 起按 `tail → 1` 继续推进剪辑的收势段。
    // 旧版恒 1 —— 收招阶段所有动作数据都被「定格在末帧」，像「顶住 → 撕拉 → 回架」
    // 这种跨在 recovery 上的二段动作永远播不出来。
    const inRec = elapsed - t.windup - t.active;
    const u = t.recovery > 1e-4 ? clamp(inRec / t.recovery, 0, 1) : 1;
    return tail + (1 - tail) * u;
  }

  function swingCurve(t: number): number {
    if (t < 0.22) return -1;
    // v9s.28：挥出从 0.22~0.50 提前到 0.22~0.42。
    // 原因是 `cancelWindow`（默认 0.45）早于旧的挥出完成点 0.50 —— 玩家连打时
    // 剑才走到 64% 就被切到下一段，衔接处实测跳 85~117°。提前 8% 之后，
    // 「最早可取消那一刻」动作已经到位，换段靠 0.08s 的 segBlend 就能平顺过去；
    // 同时挥出占比从 28% 压到 20%，打击更短促（符合「慢-快-慢」里的快）。
    if (t < 0.42) return -1 + ((t - 0.22) / 0.2) * 2;
    if (t < 0.5) return 1;
    return Math.max(0, 1 - (t - 0.5) / 0.5);
  }
  // ===== 原文 2674..2733 =====
  /**
   * v9s.23：把解出的挥击姿态写进骨骼。
   *
   * 只写「绝对量」的节点（手臂三轴 + 肘）与「叠加量」的节点（躯干 / 骨盆），
   * 因为 update() 已在开头把 upper.rotation.x/z、pelvis.position 归零，
   * 而 2.6 / 2.8 的惯性、落地缓冲、跨步层都在本函数之后才 +=，可以安全叠上去。
   */
  function writeSwingPose(p: SwingPose, rootWeight = clamp(combatS.combatPoseW, 0, 1)): void {
    swingS.swingBladePitch = p.bladePitch;
    swingS.swingBladePitchOff = p.bladePitchOff;
    swingS.swingBladeTwist = p.bladeTwist;
    swingS.swingBladeTwistOff = p.bladeTwistOff;
    swingS.swingBladeTilt = p.bladeTilt;
    swingS.swingBladeTiltOff = p.bladeTiltOff;
    swingS.swingBladeYaw = p.bladeYaw;
    swingS.swingBladeYawOff = p.bladeYawOff;
    swingS.swingShieldSweep = p.shieldSweep;
    swingS.swingShieldRoll = p.shieldRoll;
    swingS.swingShieldFollow = p.shieldFollow;
    swingS.swingLead = p.lead;
    // v9s.26 整体转体：落在 `framePose.turn`（整圈角标量），由 `applyPose()` 合到
    // `root` 的四元数上（three-scene 设的是外层 playerRoot，两者叠加，不冲突）。
    // rootYaw 是随挥击曲线摆的带转，spinYaw 是按攻击进度单调推的整圈；两者直接相加，
    // 收招时 spinYaw=2π≡0、rootYaw=0，root 自动回正，不需要额外的归零过渡。
    //
    // v9s.55：带转同样按 combatPoseW 缩放。1.0 reset 每帧把 turn 归零，
    // 收招淡出期间权重已经很低、带转却还是满值，w 归零那帧直接抹掉 0.35 rad（20°）
    // —— 与剑身仰角是同一个毛病。spin 不缩放：它是整圈，末帧 2π≡0，缩放反而会让
    // 角色「倒着转回来」。
    swingS.lastRootTurn = p.rootYaw * rootWeight + p.spinYaw;
    // 写**语义槽**，不写骨骼：落盘统一在 `commitPose()` → `applyPose()`。
    // 以前这里直接 `root.rotation.y = …`，那个量每帧又被 1.0 reset 归零 ——
    // 「谁在写、什么时候归零」全靠读三处注释才对得起来。
    framePose.turn = swingS.lastRootTurn;
    addTorso(torsoPose, p.pitch, p.yaw, p.roll, 'link');
    // 剪辑里的骨盆位移是按标准体型作者化的，同样是配置米 → 等比
    pelvisAccum.hips.z += p.pelvisZ * pelvisScale;
    pelvisAccum.hips.x += p.pelvisX * pelvisScale;
    // 剪辑的肩是**绝对量**（作者在持械站姿上量的三个欧拉分量）→ `setJoint` 覆盖；
    // 肘只有 x 一个自由度，只写 x、其余保持 —— 与骨骼时代逐位相同。
    const armLPose = p.armL;
    const armRPose = p.armR;
    if (armLPose) {
      setJoint(shL, armLPose.pitch, armLPose.yaw, armLPose.roll, SHOULDER_ORDER);
      editJoint(elL, 'XYZ', (e) => { e.x = armLPose.elbow; });
    }
    if (armRPose) {
      setJoint(shR, armRPose.pitch, armRPose.yaw, armRPose.roll, SHOULDER_ORDER);
      editJoint(elR, 'XYZ', (e) => { e.x = armRPose.elbow; });
    }
    // v9s.166：剪辑接管双腿（俯冲砍的收腿 / 蹬地 / 错步）。
    // 由 `applyCombatPose` 在基础步态之后调用，所以这里是**覆盖**而不是叠加；
    // 侧摆归零 —— 剪辑没给 roll 通道，留着步态残值会让腿歪着收起来。
    // （`setJoint` 一次写三轴，`z = 0` 就是那句「侧摆归零」。）
    if (p.legs) {
      // 侧摆归零（剪辑没给 roll 通道）；y 不动 —— 那是 IK 的膝偏转，见 `hipResidualY`。
      editJoint(hipRj, HIP_ORDER, (e) => { e.x = p.legs!.hipR; e.z = 0; });
      editJoint(hipLj, HIP_ORDER, (e) => { e.x = p.legs!.hipL; e.z = 0; });
      setJoint(kneeRj, p.legs.kneeR, 0, 0);
      setJoint(kneeLj, p.legs.kneeL, 0, 0);
    }
  }
  // ===== 原文 2735..2788 =====
  /**
   * v9s.23：解出本帧姿态，并在**段切换**处做一次短过渡。
   *
   * 连击换段时 `attackProgress` 从 1 直接跳回 0，上一段的收势姿态与本段起手
   * （尤其段 2 起手在左侧、段 3 起手举顶）差得很远，不插值就是「啪」地换姿势。
   * 这里只在 comboIndex 变化的那一帧冻结起点，用 `segBlend` 秒数平滑过去；
   * 段内的挥出速度完全不受影响（不引入逐帧平滑，否则会吃掉冲击力）。
   */
  function solveSwingFor(combat: CombatState, dt: number): SwingPose {
    // v9s.55：姿态采样改成「按阶段推进的剪辑时间轴」，不再走 `swingCurve`。
    //
    // 旧链路是 swing ∈ [−1, 1] 过 `(swing+1)/2` 映射到剪辑 t，于是：
    //   · 起手 t<0.22 恒为 −1（u=0，蓄势）—— 正确，但只有 0.1s 的 poseIn 去接；
    //   · **收势** swing 从 +1 掉到 0 ⇒ u 从 1 回到 **0.5**，停在「挥到中途」那一帧
    //     （手臂还举着、身体已转回正前），再淡出到待机 —— 这是「结束 Pose 接不上」
    //     的直接原因；settle 阶段还把这个半挥姿态定格了整整 0.16s。
    // 现在按阶段取 u：蓄势段恒 0、挥出段随 active 进度 0→1、收招段恒 1。收势
    // 交给 `combatPoseW` 的交叉淡出（待机 ↔ 挥出满），时长跟 recovery 走。
    // clip-lab 的 `setClipT` 语义同步修正为「剪辑时间轴 0..1」（见 app.ts clipLab.preview）。
    const u = swingS.clipLabT !== null ? clamp(swingS.clipLabT, 0, 1) : posePhaseU(combat);
    // v0.9.333 · 标记扫掠用**同一个** u：标记的位置与姿态走到哪必须是同一件事，
    // 另算一条进度迟早会漂（`swingCurve` 与 `posePhaseU` 就不是一条曲线）。
    // clip-lab 的 `setClipT` 是把时间轴钉死的工具模式，拖滑块会把标记刷爆 —— 不投递。
    if (swingS.clipLabT === null) {
      enqueueMarks('combat', sweepCombat.poll(
        segmentClip(swingCfg, combat.weapon, combat.comboIndex), u,
      ));
    }
    const target = solveSwingPose(
      combat.weapon, combat.comboIndex, u * 2 - 1, swingCfg,
      combat.attackProgress,
      traitsOfWeapon(combat.weapon).offHand,
      traitsOfWeapon(combat.weapon).heavy,
    );
    if (combat.comboIndex !== swingS.swingSeg) {
      swingS.swingFrom = swingS.swingPose;
      swingS.swingFade = 0;
      swingS.swingSeg = combat.comboIndex;
      // v9s.31：混合时长按「两段姿态差 / 目标角速度」算一次并冻结 ——
      // 快刀（差小）更短不发黏，重击（差大）更长不硬切；段级 blend 可覆写。
      // 上限用「本段总时长 × 22%」而不是固定值：双剑整段只有 0.35s，
      // 混合拖到 0.14s 就把挥击本身吃掉了。
      const segDur = combat.timings.windup + combat.timings.active + combat.timings.recovery;
      const budget = Math.max(swingCfg.segBlendMin ?? 0.03, segDur * 0.22);
      swingS.swingSpan = autoSegBlend(swingS.swingFrom, target, swingCfg, target.blend ?? null, budget);
    }
    const span = Math.max(0.008, swingS.swingSpan);
    swingS.swingFade = Math.min(1, swingS.swingFade + dt / span);
    const pose = swingS.swingFrom && swingS.swingFade < 1
      ? blendSwingPose(swingS.swingFrom, target, segEase(swingS.swingFade))
      : target;
    swingS.swingPose = pose;
    return pose;
  }
  // ===== 原文 2869..3016 =====
  /**
   * 攻击跨步：每段攻击在挥出时向前跨一步，连击左右腿交替（单调步序的奇偶决定方向），
   * 同时重心下沉，让「每一次前移动画都表现出一个跨步」，且连击节奏连贯而非原地比划。
   *
   * ## 它为什么不再住在 `applyCombatPose` 里
   *
   * 它写的是 `pelvisAccum.hips`（骨盆位移累加器），不是任何关节 —— 语义上属于**下盘**，
   * 却因为历史原因长在战斗姿态函数的末尾。v0.9.328 把它挪到 `stepCombatLayer` 里、
   * `applyCombatPose` **之后**：函数从此只写上半身与道具，职责单一。
   *
   * ## 为什么不干脆单独开一层（试过了，结论在 v0.9.336 更正）
   *
   * 放进 `2.8 step` 会差 0.5mm（骨盆高度）；新开 `2.15`（order 125，语义上就是
   * 「2.0 的尾巴」）也一样。当年把这笔账记成了「新增 `mark` 边界有未查明的副作用」，
   * **是错的**。v0.9.336 做了两组对照：
   *
   * | 做法 | 422 帧漂移 |
   * | --- | --- |
   * | 原位置多插一个 `mark()`（不搬代码） | **0** |
   * | 只把 `applyStep` 挪到 `blendCombatPose` 之后（不新增边界） | 132 帧，从第 149 帧起 |
   *
   * 真正的原因是**顺序**，不是边界：`createPelvisAccum(hipsP)` 存的就是
   * `framePose.joints[J.hips].p` **本身**（同一个对象），而 `blendCombatInto` 会按权重
   * 把 `hips.p` 混回基准 —— 于是 `applyStep` 写的位移是「先被 blend 缩放」还是
   * 「后加、不被缩放」，取决于它与 `blendCombatPose` 谁先跑。
   *
   * 所以规则是：**写骨盆位移的段必须排在 `blendCombatPose` 之前**。新增层边界本身
   * 是自由的（`commitPose` 幂等，实测零漂移）—— 这条纠正解开了「不敢拆层」的锁。
   * 复现与数据见 `docs/journal/2026-11-18-23-torso-shift.md`。
   *
   * ## 调用条件必须留着
   *
   * 原来它在 `applyCombatPose` 的末尾，而那个函数有三处 `return`（弓蓄力 / 收招完成）。
   * 所以这三个跨帧量（`stepZ/stepX/stepDip`）在那些帧**不被清零、只是冻结**。移到
   * 函数外之后如果无条件调用，清零分支会在蓄力 / 收招期间生效，下一次起手从 0
   * 而不是从残留值开始 —— 这是可测的差异，所以调用点照抄原来的守卫。
   */
  function applyStep(combat: CombatState, stepDir: number, dt: number): void {
    if (combat.phase === 'idle' || combat.charging) {
      st.stepZ = 0; st.stepX = 0; st.stepDip = 0;
      return;
    }
    const p = combat.attackProgress;
    const swing = swingCurve(p);
    const forth = Math.max(0, swing);
    // v9s.41：方向由 attackStepIndex 的奇偶给（每段 +1），不再用 comboIndex ——
    // 后者 3 连击后会回到 1，第 3 段与下一轮第 1 段同向跨步，看着像「同一个方向连跨两次」。
    // v8g：幅度外置 + 收敛（旧版硬编码 0.17 / 0.14 / 0.05 在重击时推得过远）。
    // 大剑额外乘 heavyScale：双手大抡配小跨步，脚由 IK 钉地、身体只小幅前移，
    // 不会再出现「身体离开腿」。数值缺省时回落到旧值，兼容外部构造的配置对象。
    const cfg = animCfg.stride;
    const reach = Number.isFinite(cfg.stepReach) ? cfg.stepReach : 0.17;
    const side = Number.isFinite(cfg.stepSideReach) ? cfg.stepSideReach : 0.14;
    const dip = Number.isFinite(cfg.stepDipReach) ? cfg.stepDipReach : 0.05;
    const heavy = traitsOfWeapon(combat.weapon).heavy
      ? clamp(Number.isFinite(cfg.heavyScale) ? cfg.heavyScale : 1, 0, 1) : 1;
    // v9s.41：段间连续。连击在 recovery 中途接续时 progress 归零，`swingCurve` 从
    // 0.6 直接掉到 0（|swing|≤1 的蓄势段）—— 骨盆一帧内退回 8.7cm、下沉 4cm、
    // 侧跨方向直接翻号，读起来是「人被打回原地重新起步」。
    // 段内包络不动，只把三个偏移量做指数趋近（τ≈85ms），换段变成 0.2 秒的体重转移。
    const k = 1 - Math.exp(-12 * Math.max(0, dt));
    st.stepZ += (reach * forth * heavy - st.stepZ) * k;
    st.stepX += (stepDir * side * forth * heavy - st.stepX) * k;
    st.stepDip += (dip * Math.sin(Math.PI * p) * heavy - st.stepDip) * k;
    pelvisAccum.hips.z += st.stepZ;                                    // 向前跨步（+Z = 前）
    pelvisAccum.hips.x += st.stepX;                                    // 左右交替跨步
    addPelvisY(pelvisAccum, -st.stepDip);                              // 重心下沉（记账）
  }

  // v8d：攻击姿态对腿的写入不再零散塞在各武器分支里（旧版只有大剑 / 三连击第 3 段
  // 会写 legX.root.rotation.x，默认剑盾前两段、双剑、弓、法杖完全不碰腿，
  // 且幅度只有 ±0.24 rad、仅挥出瞬间非零 —— 这是「拉满权重下半身还是不动」的第二个原因）。
  // 现在统一由 update() 的「挥击跨步层」按 attackLegWeight 叠加 attackStridePose，
  // applyCombatPose 只负责上半身与武器姿态，职责单一。

  /**
   * v9s.29 / v9s.73 · 「不打这一击时」的基准快照 —— 内容与混合公式都在
   * `anim/pose-blender.ts` 的 `captureCombatBase` / `blendCombatInto`。
   *
   * 留在这里的只有 `null` 这一格的含义：**没 capture 过就没有基准**（步态层从没
   * 跑过时 `blendCombatPose` 直接返回，不拿半张桌子去混）。
   * 腿不在快照里 —— 腿的进出由 `attackBlend` 单独负责（要跟跨步相位对齐）。
   */

  function captureBasePose(): void {
    st.combatBase ??= createCombatBlendBase();
    captureCombatBase(framePose, st.combatBase);
  }

  /**
   * v9s.73 · 攻击基准姿势 —— 剪辑作者写关键帧时的「零点」。
   *
   * 剪辑数据里的 `bodyYaw / armPitch / bladePitch…` 都是**绝对量**，作者是站在
   * 「持械站姿」上量的（见 `view.animation.stance`）。把这份站姿单独解出来当参考，
   * 躯干这一层就变成「相对站姿的偏转」：
   *
   * ```text
   * delta = 站姿⁻¹ ⊗ 攻击姿势        final = 基础姿势 ⊗ slerp(I, delta, w)
   * ```
   *
   * 收益：基础姿势里多出来的东西（体态前倾、走动带转、将来按体型缩放的骨架特征）
   * 不再被攻击层「一刀切掉」，而是**保留在下面**，攻击叠在上面。
   * 换体型 / 换武器时只要基准跟着变，剪辑数据不用逐帧重调。
   *
   * 只含站姿，**不含体态**：体态是「个性」，在 capture 之后才写进 `upper`（2.96 段），
   * 本来就叠在攻击之上。要不要在攻击时压掉它是另一个旋钮（`posture.attackKeep`），
   * 不属于这一层 —— 这一步留给「体态纳入基础」的下一轮。
   *
   * `weight` 与步态层写 stance 时用的 `stanceWeight` 同源：换武器的 0.22s 淡入期间，
   * base 里的站姿只吃到一部分，基准若按满站姿算，delta 会凭空多出剩下的那部分。
   */
  function buildAttackReference(stance: StanceViewConfig | null, weight: number): void {
    const k = clamp(weight, 0, 1);
    // **参考姿态是「没在攻击时的躯干」= 零点 + 站姿**，两笔都不能漏：
    // 漏站点会凭空多出站姿扭转（v9s.73 的老账）；漏零点则 `delta = ref⁻¹·attack`
    // 里残留个性，`q = base ⊗ delta` 把它加第二遍 —— 实测一帧 0.6 rad，正是两倍个性。
    const bx = torsoPose.base.x;
    const by = torsoPose.base.y;
    const bz = torsoPose.base.z;
    if (!stance || k <= 0) {
      st.refTorso.x = bx;
      st.refTorso.y = by;
      st.refTorso.z = bz;
      return;
    }
    st.refTorso.x = bx + (stance.torsoPitch ?? 0) * k;
    st.refTorso.y = by + (stance.torsoYaw ?? 0) * k;
    st.refTorso.z = bz;
  }

  /**
   * v9s.73 / v0.9.331 · 把「战斗姿态」按权重掺回基础姿态。
   *
   * 公式（躯干四元数增量、手臂逐轴、`turn` 最短弧）在
   * `anim/pose-blender.ts` 的 `blendCombatInto` —— 它和框架的层权重混合是**两件事**
   * （层内淡入淡出 vs 层参不参与），口径不同，别合并。
   *
   * 这里只剩两个「场景知识」：`refTorso` 是持械站姿（要读 stance 配置），
   * `swingS.lastRootTurn` 是挥击状态机要接手的值。
   */
  function blendCombatPose(w: number): void {
    if (!st.combatBase) return;
    blendCombatInto(framePose, st.combatBase, st.refTorso, w);
    // 收招淡出会把 `turn` 从 2π 拉回 0；下一击从这个值继续算（`swingS.lastRootTurn`
    // 是「上一帧转到哪」，不写就会在淡出结束后跳一下）。
    swingS.lastRootTurn = framePose.turn;
  }
  // ===== 原文 3238..3456 =====
  /**
   * 弓的释放过渡状态（跨帧）。三个量：
   *
   * - `wasCharging`：上一帧是否在蓄力 —— 用来抓「蓄力 → 释放」这个**下降沿**，
   *   过渡只在那一帧开始，重进蓄力就重置；
   * - `fade`：过渡进度 0..1，按 `bowShot.blend` 秒推进；
   * - `lastDraw`：蓄力最后一帧的姿态快照，过渡的起点。存引用不存克隆：
   *   `samplePoseClip` 每次返回新对象，没人会回头改它。
   */

  /**
   * v0.9.334 · 弓的射击姿态：**拉弓一条剪辑、撒放一条，中间用姿态混合接上**。
   *
   * ## 为什么不是一条剪辑
   *
   * 拉弓的进度是「弦拉了多少」（`combat.charge`），撒放的进度是「后摇走了多少」
   * （释放后的攻击相位）。两个量的零点不同，硬塞进一条时间轴就会出现：
   * 没续满就松手时进度从 `charge × splitT` 跳到 `splitT` —— 实测跳 0.42 个剪辑长度，
   * 画面上是手上的弦忽然补满再弹回。
   *
   * 真实动作不是这样：弦**从当前拉到哪就直接弹回**。所以数据上分两条，
   * 释放瞬间在姿态层面混过去（`bowShot.blend`，缺省 0.06s）。
   *
   * ## 「拉满自动发」不用改这里
   *
   * 自动发只是 Core 在 charge 到 1 时算释放 —— 走的还是这条下降沿。拉满与没拉满
   * 的差别只在混合起点（`lastDraw` 是 1.0 还是 0.3 的姿态），代码一条路径。
   */
  function writeBowShot(combat: CombatState, dt: number): void {
    const cfg = swingCfg.bowShot;
    const drawClip = cfg ? (swingCfg.clips?.[cfg.draw] ?? null) : null;
    const relClip = cfg ? (swingCfg.clips?.[cfg.release] ?? null) : null;
    // 没配剪辑 = 不接管（交还基础姿态）。与派生招同一条规矩：
    // 不给同一套动作留第二份实现，缺数据就明着缺。
    if (!drawClip || !relClip || drawClip.keys.length === 0 || relClip.keys.length === 0) return;

    const amp = clamp(swingCfg.weaponScale?.[combat.weapon] ?? 1, 0, 2);
    const opts = { mainSide: 'R' as const, amplitude: amp, bodyScale: swingCfg.bodyScale };

    if (combat.charging) {
      const u = clamp(combat.charge, 0, 1);
      const sample = samplePoseClip(drawClip, u);
      // 留一份给释放那一帧当混合起点（`samplePoseClip` 每次新建对象，可以直接存引用）
      st.bowShot.lastDraw = sample;
      st.bowShot.wasCharging = true;
      st.bowShot.fade = 1;
      writeBowSample(sample, drawClip, u, opts);
      // 道具只跟蓄力走：弓弦后拉、箭随弦后移。撒放不需要写「弹回」——
      // `resetWeaponProps` 每帧把三件道具归位，默认位置就是弹回后的样子。
      weaponProps.setDrawString(WEAPON_PROP_DEFAULT.drawStringZ - u * 0.22);
      weaponProps.setArrow(-u * 0.3);
      return;
    }

    // 进度用 `attackProgress` 而不是 `posePhaseU`：撒放段的关键帧是按 `swingCurve`
    // 的拐点（0.22 / 0.42 / 0.5）烘焙的，阶段曲线在这三个点上没有对应关系。
    const u = clamp(combat.attackProgress, 0, 1);
    const target = samplePoseClip(relClip, u);
    // 下降沿：蓄力 → 释放。起点是「弦拉到哪」的那个姿态，不是拉满帧。
    let justReleased = false;
    if (st.bowShot.wasCharging) {
      st.bowShot.wasCharging = false;
      st.bowShot.fade = st.bowShot.lastDraw ? 0 : 1;
      justReleased = true;
    }
    let sample = target;
    // 下降沿这一帧**不推进**：先原样输出起点姿态，下一帧才开始弹。
    // 少了这一条，第一帧就走过 48%（0.06s ≈ 3.6 帧，easeOut 前段最快），
    // 读起来仍是「顿一下再弹」—— 与它要修的那下跳帧只差一半。
    if (st.bowShot.lastDraw && st.bowShot.fade < 1 && !justReleased) {
      const blend = Math.max(0, cfg?.blend ?? 0.06);
      st.bowShot.fade = blend <= 1e-4 ? 1 : clamp(st.bowShot.fade + dt / blend, 0, 1);
      // easeOut：弦是「弹」回去的 —— 前段快、后段贴住。线性会读成「手慢慢收回来」。
      const e = 1 - (1 - st.bowShot.fade) * (1 - st.bowShot.fade);
      sample = mixSamples(st.bowShot.lastDraw, target, e);
    }
    // 通道判定按两条的并集：过渡中间可能还带着 `draw` 独有的通道
    writeBowSample(sample, [drawClip, relClip], u, opts, relClip);
  }

  /**
   * 把一条（或两条混合出来的）弓采样写进姿态。
   *
   * `sweepClip` 单独给：标记扫掠要的是一条确定的剪辑，混合出来的姿态没有「属于谁」。
   */
  function writeBowSample(
    sample: PoseSample,
    clip: PoseClip | readonly PoseClip[],
    u: number,
    opts: { mainSide: 'L' | 'R'; amplitude: number; bodyScale: number | undefined },
    sweepClip?: PoseClip,
  ): void {
    const w = writeClipArms(framePose, sample, clip, opts);
    pelvisAccum.hips.z += w.pelvisZ * pelvisScale;
    pelvisAccum.hips.x += w.pelvisX * pelvisScale;
    if (w.turn !== 0) framePose.turn = w.turn;
    const sweep = sweepClip ?? (Array.isArray(clip) ? clip[0] : (clip as PoseClip));
    enqueueMarks('combat', sweepCombat.poll(sweep, u));
  }

  function applyCombatPose(combat: CombatState, dt: number): void {
    // 每帧复位可变的武器部件，避免姿态残留（三件套的默认值只有一份）
    resetWeaponProps(weaponProps);
    // 攻击期间躯干偏航以 **0** 为基准，退出时交还基础值（持械站姿扭转 + 下盘带转）。
    //
    // 为什么要清零而不是直接叠加：剪辑 / 关键帧给的 `p.yaw` 是「躯干该转到哪」的
    // **绝对**量，写进来是 `addTorso`。不清零的话它会叠在站姿扭转上 —— 剑盾侧身
    // 站姿的 0.12 rad 会让每一次挥砍都偏 7°。
    //
    // 三步（存 / 清 / 还）仍然在，但值的归属已经换成了容器：
    // 以前 `baseUpperY` 存的是骨骼的当前值，中途谁写了 `upper` 都会污染它；
    // 现在 `torsoPose` 只有本层与 stance / hurt 等几层按名字写，读回来是确定的。
    const baseUpperY = torsoPose.y;
    setTorsoYaw(torsoPose, 0, 'attack.base');

    if (combat.charging && traitsOfWeapon(combat.weapon).archetype === 'ranged') {
      // 蓄力：只接管上半身，下盘照常走步态（「按住可移动蓄力」的前提）。
      // 拉弓剪辑的进度是 `combat.charge`，撒放剪辑的进度是释放后的攻击相位。
      writeBowShot(combat, dt);
      return;
    }

    // v9s.29：收招淡出期间（combatPoseW > 0）继续写战斗姿态，让交叉淡出有「来源」；
    // 权重归零后才清状态。否则最后一帧直接跳回待机，淡出就白做了。
    // v9s.55：权重归零就交还待机 —— 不再要求 phase 先回 idle。
    // 旧条件会在 `settle` 期间「权重已是 0、却仍写满挥出姿态」：混合函数在 w=0 时
    // 不再被调用，骨骼就停在挥出帧上，直到 settle 结束那一帧被 update 开头整体归零
    // —— 收招最后一帧硬切（实测单帧 1.4 rad，比硬切 A/B 还差）。
    if (combatS.combatPoseW <= 0.001) {
      // 收招：清空段间过渡状态，下次起手从本段起手帧开始（不继承上一轮收势）。
      // 字段清单在 `anim/swing-state.ts` 的 `SWING_RESET` —— 与 `createSwingState()`
      // 共用一张表，加字段不会再出现「初始化有、复位漏」这种半截状态。
      resetSwingState(swingS, swingCfg.segBlend);
      // 收招：握点回到默认位置（否则下一轮起手会从上一轮滑到的地方开始）
      handS.gripSlide = NaN;
      // 内收量也归位（否则最后一段停在举顶时会带着 0 内收进待机）
      if (traitsOfWeapon(combat.weapon).offHand === 'grip') {
        weaponProps.setOffHandInset(-mountProfile(combat.weapon).insetX);
      }
      // 不攻击：交还基础偏航（回 0 之后的补偿，不在这里做就没有人做了）
      setTorsoYaw(torsoPose, baseUpperY, 'attack.release');
      return;
    }

    // settle 停顿阶段：attackProgress 定格为 1，姿态保持收势末态，形成「前移 → 定住」的节奏
    const swing = swingCurve(combat.attackProgress);
    const back = Math.max(0, -swing);
    const forth = Math.max(0, swing);

    // 法杖技能（引导飞弹 / 电环）已抽离到 abilities 模块，法杖不再进入近战 AttackPhase，
    // 因此这里没有法杖施法姿态；引导姿态由 `2.05 channel` 层单独覆盖（v7c #12，
    // 算式已在 `anim/combat.ts` 的 `writeChannelPose`，道具写入走 `weaponProps`）。
    if (traitsOfWeapon(combat.weapon).archetype === 'ranged') {
      // 撒放与后摇：第二条剪辑，进度由释放后的攻击相位推（见 `bowShot`）。
      writeBowShot(combat, dt);
    } else if (traitsOfWeapon(combat.weapon).offHand === 'grip') {
      if (swingCfg.enabled) {
        // v9s.23：三段各自一条关键帧曲线（右→左 / 左→右 / 举顶下劈），
        // 躯干扭转 + 前后倾 + 骨盆重心一起给出，手臂只做小幅内收让副手够得到柄。
        writeSwingPose(solveSwingFor(combat, dt));
      } else {
        // v9s.22 姿态：双手前伸、三段共用同一条曲线（保留作 A/B 对照）
        const both = -1.6 * back + 1.25 * forth;
        const heavy = clamp(
          Number.isFinite(animCfg.stride.heavyScale) ? animCfg.stride.heavyScale : 1, 0, 1,
        );
        editJoint(shL, SHOULDER_ORDER, (e) => { e.x = both; });
        editJoint(elL, 'XYZ', (e) => { e.x = -(0.25 + back * 0.4); });
        editJoint(shR, SHOULDER_ORDER, (e) => { e.x = both + 0.06; });
        editJoint(elR, 'XYZ', (e) => { e.x = -(0.32 + back * 0.4); });
        editJoint(shR, SHOULDER_ORDER, (e) => { e.z = 0.42; });
        editJoint(shL, SHOULDER_ORDER, (e) => { e.z = 0; });
        // 读的是**语义值**：`armL.root.rotation.x` 要到 `applyPose()`（3.55）才落盘，
        // 此刻骨骼上还是步态写的旧值 —— 读骨骼会算出上一帧的 `armFwd`。
        const armFwd = -Math.sin(jointEuler(shL, SHOULDER_ORDER).x);
        editJoint(shL, SHOULDER_ORDER, (e) => { e.y = -0.72 * Math.tanh(armFwd * 4); });
        setTorsoYaw(torsoPose, -0.2 * swing * heavy, 'attack');
      }
    } else {
      if (swingCfg.enabled) {
        writeSwingPose(solveSwingFor(combat, dt));
      } else {
        // 剑类三连击（v9s.22 旧姿态）：段1 右上劈、段2 左横斩、段3 双手大力下劈
        const seg = combat.comboIndex;
        if (seg === 1) {
          editJoint(shL, SHOULDER_ORDER, (e) => { e.x = -1.7 * back + 1.1 * forth; });
          editJoint(elL, 'XYZ', (e) => { e.x = -(0.2 + back * 0.5); });
          editJoint(shR, SHOULDER_ORDER, (e) => { e.x = 0.1; });
          setTorsoYaw(torsoPose, -0.18 * swing, 'attack');
        } else if (seg === 2) {
          editJoint(shR, SHOULDER_ORDER, (e) => { e.x = -1.5 * back + 1.0 * forth; });
          editJoint(elR, 'XYZ', (e) => { e.x = -(0.2 + back * 0.5); });
          editJoint(shL, SHOULDER_ORDER, (e) => { e.x = 0.2; });
          setTorsoYaw(torsoPose, 0.45 * -swing, 'attack');
        } else {
          const both = -1.9 * back + 1.2 * forth;
          editJoint(shR, SHOULDER_ORDER, (e) => { e.x = both; });
          editJoint(shL, SHOULDER_ORDER, (e) => { e.x = both; });
          editJoint(elR, 'XYZ', (e) => { e.x = -(0.15 + back * 0.4); });
          editJoint(elL, 'XYZ', (e) => { e.x = -(0.15 + back * 0.4); });
          setTorsoYaw(torsoPose, -0.3 * swing, 'attack');
        }
      }
    }

    // v9s.23：双手武器的内收量随手臂抬高衰减。
    // `twoHandInsetX` 是为了让副手够得到柄（肩距 0.6、单臂 0.42），但它把剑柄
    // 从 x=0.30（头右侧外）拉到 x=0.15 —— 一旦举过头顶，那截 0.46m 的下段柄
    // 正好从头顶穿出来（实测段 3 起手剑柄插在头里）。举高时取消内收，剑回到
    // 头侧；副手靠握点滑动 + 臂长拉伸去够，够不到时允许短暂半松。
    if (traitsOfWeapon(combat.weapon).offHand === 'grip') {
      // 读语义值（见上面 `armFwd` 的注释：此刻骨骼还没落盘）
      const raise = clamp((-jointEuler(shL, SHOULDER_ORDER).x - 1.3) / 1.2, 0, 1);
      weaponProps.setOffHandInset(-mountProfile(combat.weapon).insetX * (1 - raise));
    }
  }
  // ===== 原文 3758..3794 =====
  /**
   * `2.0` · 战斗姿态本体：捕获基准 → 解攻击姿态 → 按权重混合回去。
   *
   * 这一层是整个 `combat` 族最重的（`applyCombatPose` + `blendCombatPose` 四百行），
   * 拆出来才能单独关掉它做 A/B：`setLayerWeight('2.0 combat', 0)` 之前是不可能的。
   */
  function stepCombatLayer(f: FrameBoard): void {
    const { combat, dt } = f;
    // v0.9.350 · 副手意图（唯一写者）。
    //
    // 「这只手要握柄」由两件事决定，都在这一层拿得到：武器档案的 `offHand`（数据）
    // 与 `CombatState.charging`（逻辑）。驱动层从此不再判 —— 它读标签。
    //
    // 别处的 `offHand === 'grip'`（内收、挂点、剪辑让位）问的不是同一个问题：
    // 「握多紧 / 挂多近 / 这一帧剪辑接不接管副手臂」。它们各自读档案是对的。
    //
    // 无条件写、每帧写：`resetPose` 帧首归 `free`，而「站住时也握」是既有行为 ——
    // 写成 `if (combatActive)` 会让待机帧丢掉意图，副手在帧与帧之间松开又握上。
    framePose.handModes[0] = traitsOfWeapon(combat.weapon).offHand === 'grip' && !combat.charging
      ? 'weapon-grip'
      : 'free';
    // v0.9.325：远程武器的「蓄力」也算战斗激活。原来的写法是 `weapon === 'bow'`，
    // 与 2.2 段已经在用的 `archetype === 'ranged'` 是同一件事的两种写法 —— 保留 id
    // 的那两处只说明它们漏改了。现在统一读档案，加第二把弓不用再找一遍。
    const combatActive = combat.phase !== 'idle'
      || (combat.charging && traitsOfWeapon(combat.weapon).archetype === 'ranged');

    if (combatS.combatPoseW > 0 || combatActive) {
      captureBasePose();
      // 基准每帧重建：站姿会随武器切换淡入（0.22s），缓存的唯一收益是省一次欧拉合成，
      // 却要再维护一条「权重变了没」的判据 —— 不值得。
      buildAttackReference(weaponS.stanceCfgNow, weaponS.stanceEffW);
    }
    applyCombatPose(combat, dt);
    // 骨盆跨步位移（`applyStep`）。它写的是 `pelvisAccum.hips`（下盘），本来是
    // `applyCombatPose` 的最后一行；v0.9.328 把它挪到函数外，让 `applyCombatPose`
    // 只写上半身与道具。**必须留在 `blendCombatPose` 之前** —— `acc.hips` 就是
    // `hips.p`（同一个对象），blend 会按权重把它混回基准，顺序反了这笔位移就逃出
    // 权重之外（v0.9.336 实测：挪到 blend 之后 132 帧漂，见 `applyStep` 文件头）。
    // 条件照抄原来那个函数的 `return` 保护，行为逐位不变。
    if (combatS.combatPoseW > 0.001
      && !(combat.charging && traitsOfWeapon(combat.weapon).archetype === 'ranged')) {
      applyStep(combat, gaitAsmS.attackStepIndex % 2 === 0 ? 1 : -1, dt);
    }
    // v9s.73：满权重也合成（base ⊗ delta），不再要求 0<w<1。
    // 旧版 w=1 直接返回、骨骼就是攻击绝对姿态 —— 那样基础里的步态摆臂 / 体态
    // 会被整层覆盖；现在攻击只贡献「相对站姿的偏转」，下面那层原样保留。
    if (combatS.combatPoseW > 0) blendCombatPose(combatS.combatPoseW);
    mark('2.0 combat');
  }

  return {
    state: st,
    stepCombatLayer,
    posePhaseU,
    swingCurve,
    writeSwingPose,
  };
}
