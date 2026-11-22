/**
 * `2.6` ~ `2.9` 六层叠加 —— 「这一帧身体长什么样」的一族。
 *
 * v0.9.344 搬前五层（`lean` / `land` / `step` / `heel-toe` / `balance`），
 * v0.9.345 补上 `shoulder` / `stretch`。
 *
 * ## 为什么一个文件
 *
 * 它们都是 v0.9.323 从 `stepUpperOverlays` 那个大函数里拆出来的，拆的理由是
 * **A/B 权重**（能单独关一层），不是分文件。拆完各自散在组合根里，读 `stepLandLayer`
 * 时看不出它和 `stepStrideLayer` 是一族的 —— 所以搬的时候照族搬。
 *
 * ## 两批为什么分两次搬
 *
 * 第一批是「不算几何、只写关节角」的五层。`shoulder` / `stretch` 当时留在原地，
 * 因为它们各自要调一个 60 行的几何函数（`applyStretchPose` / `applyShoulderPose`），
 * 那两个函数依赖 `bodyW / t / bodyH / torsoTopY / segLen / spineJointBaseY` 等
 * **构造期骨架量** —— 硬塞进本文件会把 40 多项几何依赖拖过来。
 *
 * v0.9.345 换了个方向：不是「把几何拖进层文件」，是**把几何送回骨架模块**。
 * `voxel-rig-skeleton.ts` 现在导出 `applyStretch(s)` / `applyShoulder(input)`，
 * 它们在骨架闭包里直接摸得到那些量，零 deps。于是这两层在这里只剩「算比例 /
 * 转交 / 记读数」。
 *
 * 判据仍然是那条：**谁知道骨架怎么长**。骨架模块知道；层只知道「这一帧该长什么样」。
 *
 * ## 顺序（层表的事，但改这里要知道）
 *
 * 本族整体排在 `2.5 hurt` 之后。层内顺序不可调换：
 * `2.7 land` 写 `pelvisAccum.lower.y`（下盘补偿），`2.8 step` 写 `hips.x/y`，
 * `2.88 balance` 写 `hips.x` —— 三者都落在**同一个累加器**上，且都在
 * `2.0 combat` 的 `blendCombatPose` 之后，所以每笔都是权重之外的纯叠加。
 * `2.9 stretch` 必须在最后：足部 IK 读的是**形变后**的 `footTip` 世界坐标。
 *
 * ## 状态归属
 *
 * 前五层没有任何自持状态，全部读写外层对象（`motion` / `combatS` / `gaitAsmS` /
 * `balanceS` / `pelvisAccum`），走 deps 引用。
 *
 * `2.9` 有两个跨帧量（冲击脉冲 + 本帧形变比例），收在 `OverlayState` 里 ——
 * 它们每帧**整体赋值**，捕获引用会读到上一帧那份（`startWin` 踩过的同一个坑）。
 */

import type {
  BalanceViewConfig, ProgramAnimViewConfig, SwingPoseViewConfig, WeaponId,
} from '../../core';
import type { WeaponTraits } from '../../core/weapon-traits';
import type { ShoulderInput } from '../voxel-rig-skeleton';
import type { BalanceResult } from '../balance';
import type { CombatLayerState } from '../anim/combat';
import type { FrameBoard } from '../anim/frame-board';
import type { GaitAssembleState } from '../anim/locomotion';
import type { JointPose } from '../anim/pose';
import { addJoint, editJoint } from '../anim/pose';
import type { TorsoPose } from '../anim/torso';
import { addTorso } from '../anim/torso';
import { heelToeAngle } from '../gait';
import type { StretchPose, StretchConfig } from '../limb-stretch';
import { NEUTRAL_STRETCH, decayImpact, smoothStretch, solveStretch } from '../limb-stretch';
import { attackStridePose } from '../program-anim';
import type { Leg } from '../voxel-rig-types';
import { addPelvisY } from './apply';
import type { PelvisAccum } from './apply';
import type { LowerMotion } from './lower-motion';
import { HIP_ORDER, SHOULDER_ORDER } from './orders';
import type { SinkLedger } from './sink-ledger';
import type { SwingShoulder, SwingState } from '../anim/swing-state';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * `2.88 balance` 的跨帧状态（原 `voxel-rig.ts` 里的本地 `type BalanceState`）。
 *
 * 写者有两个：平衡解算器（`1.0 lower` 帧尾算质心，写 `lastBalance` / `balanceShift`）
 * 与 `stepBalance`（消费它）。类型放在本文件是因为**读它的那一层在这里** ——
 * 类型跟着消费方走，写方 import 它，比反过来自然。
 */
export type BalanceState = {
  /** v9s.33：本帧平衡读数（null = 未开启 / 无骨架） */
  lastBalance: BalanceResult | null;
  /**
   * v9s.33：自动重心偏移（米，身体局部 X）。一帧延迟的反馈回路：
   * 本帧末尾量出质心偏向哪边，下一帧把骨盆往回收一点。
   *
   * 为什么不是「加大另一侧手臂配重」：实测手臂外展 40° 只能把质心拉回 ~2mm
   * （臂 5kg / 体重 70kg，力臂 0.42m），几乎量不出来；而骨盆带着整个上半身
   * 平移 1cm 就是实打实的 1cm 质心位移。真人被推时也是先「撤胯 / 压重心」，
   * 手臂只是跟着甩 —— 这里按物理上真正有效的那一层来做。
   */
  balanceShift: number;
  /** 本帧横向欠衡（诊断用，副手补偿量按它分配） */
  lastLatDeficit: number;
  /** 上一帧躯干世界坐标（差分出水平速度；NaN = 首帧，跳过差分） */
  balanceBodyX: number;
  balanceBodyZ: number;
};

/**
 * `2.9 stretch` 的两个跨帧量。
 *
 * 都**整体赋值**，所以必须住在一个对象里 —— deps 捕获的是引用，直接赋新对象
 * 外部读到的还是旧那份（`LowerMotion.startWin` 踩过同一个坑）。
 */
export type OverlayState = {
  /** 命中 / 砍到底的冲击脉冲 0..1，指数衰减 */
  impactPulse: number;
  /** 本帧输出的形变量（同时是诊断读数 `stretchDebug()` 的来源） */
  stretch: StretchPose;
};

export function createOverlayState(): OverlayState {
  return { impactPulse: 0, stretch: { ...NEUTRAL_STRETCH } };
}

export type OverlayStageDeps = {
  /** 关节槽：这一族只碰髋 / 膝 / 肩根 / 骨盆 / 脚掌 */
  bones: {
    hipR: JointPose;
    hipL: JointPose;
    kneeR: JointPose;
    kneeL: JointPose;
    /** `2.7 land` 收臂（肩根俯仰） */
    shoulderR: JointPose;
    shoulderL: JointPose;
    /** `2.8 step` 写骨盆侧倾（`pelvisRoll`） */
    hips: JointPose;
    /** `2.82 heel-toe` 写 `ball.rotation.x`（前掌折角，不动 IK 锚点） */
    legs: { readonly R: Leg; readonly L: Leg };
  };
  /** 躯干累加器（`framePose.torso`）：`lean` 与 `land` 往上加俯仰 / 侧倾 */
  pose: { torso: TorsoPose };
  /** 骨盆累加器 + 体型比例（下沉量按身高等比） */
  pelvis: { acc: PelvisAccum; scale: number };
  cfg: {
    /** `landing` / `stride` 两段 */
    anim: ProgramAnimViewConfig;
    /** `2.88` 整层开关（缺省 = 关） */
    balance?: BalanceViewConfig;
    /** `2.9` 的形变参数（缺省见 `limb-stretch`） */
    stretch: StretchConfig;
    /** `2.85` 的肩位移参数 */
    swing: SwingPoseViewConfig;
  };
  st: {
    /** 惯性倾角（`1.5` 写、`2.6` 读） */
    motion: LowerMotion;
    /** `attackLegWeight` / `attackBlend`（`2.0` 写） */
    combatS: CombatLayerState;
    /** `attackStepIndex`（跨步左右脚交替） */
    gaitAsmS: GaitAssembleState;
    balanceS: BalanceState;
    /** 下沉账本：`land` 记一笔（诊断用，不参与决策） */
    sink: SinkLedger;
    /** 挥击状态：`2.9` 读 `prevSwingVal`（拐点检测）、`2.85` 写 `lastShoulder` */
    swingS: SwingState;
    /** `2.9` 的两个跨帧量 */
    overlay: OverlayState;
  };
  tools: {
    /** 骨架几何（`buildSkeleton(...).applyStretch`）：给比例，摆好骨长与 mesh */
    applyStretch: (s: StretchPose) => void;
    /** 骨架几何（`buildSkeleton(...).applyShoulder`）：返回肩点读数 */
    applyShoulder: (input: ShoulderInput) => SwingShoulder;
    /** Core 的武器策略表（`2.85` 用它判「重武器才内收」） */
    traitsOfWeapon: (w: WeaponId) => WeaponTraits;
    /** `2.0 combat` 的挥击曲线（`2.9` 用它算本帧形变） */
    swingCurve: (t: number) => number;
  };
  /** 段边界打点（组合根的 `mark`：提交姿态缓冲 + 探针 + 单层停机） */
  mark: (id: string) => void;
};

export function createOverlayStage(d: OverlayStageDeps) {
  const { hipR, hipL, kneeR, kneeL, shoulderR, shoulderL, hips, legs } = d.bones;
  const torsoPose = d.pose.torso;
  const acc = d.pelvis.acc;
  const pelvisScale = d.pelvis.scale;
  const animCfg = d.cfg.anim;
  const balanceCfg = d.cfg.balance;
  const { motion, combatS, gaitAsmS, balanceS, sink: sinkL, swingS, overlay: ov } = d.st;
  const stretchCfg = d.cfg.stretch;
  const swingCfg = d.cfg.swing;
  const { applyStretch, applyShoulder, traitsOfWeapon, swingCurve } = d.tools;
  const mark = d.mark;

  /**
   * 2.6 · 惯性倾斜：启动前倾 / 刹车后仰 / 绕圈侧倾（受击时减半）
   *
   * 算式逐字未动（v0.9.323 从 `stepUpperOverlays` 拆出时就没改）。
   */
  function stepLean(f: FrameBoard): void {
    const { hurt, gait, stopChest, inertia } = f;
    // 2.6) 移动惯性倾斜叠加：启动前倾 / 刹车后仰 / 绕圈侧倾。
    //      受击时减半，避免与受击后仰打架；攻击时速度差分很小，倾斜自然趋零。
    //
    //      v9s.73：这一层**写在攻击合成之后**，所以它是叠加在攻击之上的独立增量：
    //      攻击层决定「手往哪挥」，lean 决定「身体被惯性推到哪」，两者不共享权重、
    //      也不互相覆盖。顺序本身就是解耦，不需要额外的混合通道。
    //
    //      为什么仍用局部欧拉（而不是 `pitchInModelSpace`）：`upper` 的父节点是
    //      `pelvis`，它的偏航恒为 0（髋的偏航在兄弟节点 `lower` 上），只有一个
    //      几度以内的步态侧倾。父链几乎不转时模型空间与局部空间逐位等价，
    //      而欧拉写法能让 `distributeYaw` 继续把 `rotation.y` 当「纯偏航」读
    //      （复合四元数分解出的 y 会带 4.6e-4 的串扰，头部朝向断言会失守）。
    const leanScale = hurt.type === 'none' ? 1 : 0.4;
    // v9p：停步惯性让上身跟着微微前倾，随脉冲两端归零
    // （`stopChest` 不乘 leanScale —— 它是停步收势，不是受击反应）
    addTorso(torsoPose, motion.leanForward * leanScale + stopChest, 0, 0, 'inertia.lean');
    // 侧移时的程序化身体侧倾（v8）与惯性侧倾叠加；受击时同样减半
    addTorso(torsoPose, 0, 0, (inertia.upperRoll + gait.sideLean) * leanScale, 'inertia.side');
    mark('2.6 lean');
  }

  /**
   * 2.7 · 跳跃 / 落地蓄力缓冲（纯姿态叠加，不写 Core 的 position / velocity）
   */
  function stepLand(f: FrameBoard): void {
    const landPulse = f.landPulse;
    // 2.7) v8c 跳跃 / 落地蓄力缓冲：纯姿态「叠加」，绝不写 Core 的 position / velocity。
    //  屈膝 + 髋前倾让脚大致留在原地，重心下沉 + 上半身前倾形成「蓄力吸收冲击」，
    //  脉冲由 Core 时间归一化，结束后自动归零、完全交还给步态 / 攻击层。
    //  事件检测在 `stepLandPulse()`（帧首），这里只负责把强度摊到关节上。
    if (landPulse > 0) {
      const landCfg = animCfg.landing;
      addJoint(hipR, -landCfg.hipPitch * landPulse, 0, 0, HIP_ORDER);
      addJoint(hipL, -landCfg.hipPitch * landPulse, 0, 0, HIP_ORDER);
      addJoint(kneeR, landCfg.kneeBend * landPulse, 0, 0);
      addJoint(kneeL, landCfg.kneeBend * landPulse, 0, 0);
      // v8f：下沉写在共享骨盆；下盘相对骨盆反向补偿，脚只跟着下沉 lowerScale 的比例
      addPelvisY(acc, -landCfg.crouchDepth * landPulse * pelvisScale);
      acc.lower.y += landCfg.crouchDepth * (1 - landCfg.lowerScale) * landPulse * pelvisScale;
      // 账本记**实际进累加器的米**（含 `pelvisScale`）。站姿 / 停步那两笔目前没缩，
      // 记账时不替它们补 —— 差多少正是要量的东西之一。
      sinkL.add('land', landCfg.crouchDepth * landPulse * pelvisScale);
      addTorso(torsoPose, landCfg.upperPitch * landPulse, 0, 0, 'land');
      editJoint(shoulderR, SHOULDER_ORDER, (e) => { e.x -= landCfg.armTuck * landPulse; });
      editJoint(shoulderL, SHOULDER_ORDER, (e) => { e.x -= landCfg.armTuck * landPulse; });
    }
    mark('2.7 land');
  }

  /**
   * 2.8 · 挥击跨步（只写腿与骨盆，上半身跨步由 `applyStep` 负责）
   */
  function stepStride(f: FrameBoard): void {
    const { c, combat } = f;
    // 2.8) v8d 挥击跨步层（受 lowerBodyWeight 控制）：所有武器 / 所有攻击段统一叠加。
    //  由 attackProgress 派生、连击左右脚交替领先，两端自动归零不残留；
    //  只写腿与骨盆（下盘），上半身跨步仍由 applyStep 负责，避免重心重复下沉。
    if (combatS.attackLegWeight > 0 && c.grounded) {
      const stride = attackStridePose(combat.attackProgress, gaitAsmS.attackStepIndex, animCfg.stride);
      const s = combatS.attackLegWeight;
      addJoint(hipR, stride.legR.pitchX * s, 0, stride.legR.rollZ * s, HIP_ORDER);
      addJoint(hipL, stride.legL.pitchX * s, 0, stride.legL.rollZ * s, HIP_ORDER);
      addJoint(kneeR, stride.legR.kneeX * s, 0, 0);
      addJoint(kneeL, stride.legL.kneeX * s, 0, 0);
      // `stride.pelvisX/Y` 是 `stride.stepReach` 等配置米 → 等比（跨步与旋转量不缩：
      // 那两个是角度 / 比例，换体型本来就一样）
      acc.hips.x += stride.pelvisX * s * pelvisScale;
      addPelvisY(acc, stride.pelvisY * s * pelvisScale);   // 负值 = 重心下沉（记账）
      addJoint(hips, 0, 0, stride.pelvisRoll * s, 'XYZ');
    }
    mark('2.8 step');
  }

  /**
   * 2.82 · 前掌折角（heel-toe roll）：只改 `ball.rotation.x`，不动 IK 锚点
   */
  function stepHeelToe(f: FrameBoard): void {
    const { gaitSpeed, drive } = f;
    // 2.82) v9s.76 heel-toe roll：脚掌绕前掌枢轴折一下。
    //   `footTip`（IK 锚点）与 `ankle.position` 都不动 —— 只改前掌折角，
    //   所以步态的零滑步性质不受影响，脚在世界里的落点与旧版逐帧一致。
    //   权重取「速度 / 攻击跨步」两者较大者：站定时 `gaitPhase` 是冻的，
    //   不乘权重会把某一相位（比如蹬离）的折角永久留在静止姿态上。
    const htw = clamp(Math.max(combatS.attackBlend, clamp(gaitSpeed / 1.5, 0, 1)), 0, 1);
    for (let i = 0; i < 2; i++) {
      const leg = i === 0 ? legs.R : legs.L;
      if (htw <= 1e-4) {
        leg.ball.rotation.x = 0;
        continue;
      }
      const TAU2 = Math.PI * 2;
      const p = ((drive.phase + (i === 0 ? 0 : Math.PI)) % TAU2 + TAU2) % TAU2;
      leg.ball.rotation.x = heelToeAngle(p / Math.PI) * htw;
    }
    mark('2.82 heel-toe');
  }

  /**
   * 2.88 · 自动重心修正：把骨盆往质心偏的那一侧挪回几毫米
   */
  function stepBalance(_f: FrameBoard): void {
    // 2.88) v9s.33 自动重心修正：把骨盆（带着整个上半身）往质心偏的那一侧挪回几毫米。
    //   只处理侧向（前后要靠跨步）；幅度上限 4.5cm，且随 `autoCounter` 关闭。
    if (balanceCfg?.enabled && balanceCfg.autoCounter && Math.abs(balanceS.balanceShift) > 1e-4) {
      // 不乘 `pelvisScale`：这是「把重心挪回质心几毫米」的物理修正量，与身高无关 ——
      // 乘上去会让斜退时侧向修正从 4.5cm 涨到 7.6cm，摆动脚单帧被拽出 610mm（实测）。
      acc.hips.x += balanceS.balanceShift;
    }
    mark('2.88 balance');
  }

  /**
   * 2.85 · 肩部位移：必须在手臂角度全部写完之后、副手 IK 之前
   *
   * 顺序的两条理由（v9s.23）：写早了读到上一帧的俯仰，耸肩会慢一帧；
   * 写晚了副手 IK 会用旧肩点解算，握点差一个肩位移。
   */
  function stepShoulder(f: FrameBoard): void {
    const { attacking, combat } = f;
    swingS.lastShoulder = applyShoulder({
      attacking, weapon: combat.weapon, cfg: swingCfg, traits: traitsOfWeapon,
    });
    mark('2.85 shoulder');
  }

  /**
   * 2.9 · 四肢 squash & stretch：所有姿态层之后、朝向与 IK 之前
   *
   * 形变只影响骨骼长度与粗细，不写 position / rotation，所以不会和受击、跨步、
   * 落地缓冲打架；足部 IK 在下一步读 `footTip` 世界坐标，读到的是形变后的脚位。
   */
  function stepStretch(f: FrameBoard): void {
    const { c, combat, dt } = f;
    if (stretchCfg.enabled) {
      const swinging = combat.phase !== 'idle' && !combat.charging;
      const sw = swinging ? swingCurve(combat.attackProgress) : 0;
      // 「砍到底」的拐点：swing 从高位掉头向下 —— 与 Core 的 active 末段一致。
      // 用它当命中脉冲，不需要从 Core 借事件通道，也不会漏掉空挥（空挥也该有回弹）。
      if (swinging && swingS.prevSwingVal > 0.55 && sw < swingS.prevSwingVal - 1e-4) ov.impactPulse = 1;
      swingS.prevSwingVal = sw;
      ov.impactPulse = decayImpact(ov.impactPulse, dt, stretchCfg.impactDecay);
      const target = solveStretch(
        {
          swing: sw,
          charge: combat.charging ? combat.charge : 0,
          impact: ov.impactPulse,
          speedRatio: f.lower.speedRatio,
          grounded: c.grounded,
        },
        stretchCfg,
      );
      ov.stretch = smoothStretch(ov.stretch, target, dt, stretchCfg.smoothing);
    } else {
      ov.stretch = { ...NEUTRAL_STRETCH };
    }
    applyStretch(ov.stretch);
    mark('2.9 stretch');
  }

  return {
    stepLean, stepLand, stepStride, stepHeelToe, stepBalance, stepShoulder, stepStretch,
  };
}
