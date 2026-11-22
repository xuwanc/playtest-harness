/**
 * `3.0 spine` 层（`3.x` + 帧尾 `5 ~ 6.5`）—— v0.9.341 从 `voxel-rig.ts` 抽出。
 *
 * 六件事，按执行顺序：
 *
 * | 段 | 函数 | 干什么 |
 * | --- | --- | --- |
 * | 3.x | `stepFacingAndSpine` | 躯干总角定稿：朝向 / 胸偏转 / 头 / 体态 → `splitSpine` → 手臂回正 |
 * | 3.4~3.57 | `stepGripAndBlade` | 腕部滞后 → 剑身仰角 → 副手握持 / 抓握覆盖 |
 * | 4.0 | `stepFootIKPrep` | 踝复位 + 骨盆落盘 + 提交（4.x 要读世界矩阵） |
 * | 4.9 | `stepHandFloor` | 手的最低点不穿地（必须在骨盆全部落盘之后量） |
 * | 5~6.5 | `stepFrameTail` | 平衡 / 呼吸 / 脊柱守卫 / 武器收纳 |
 * | 6.6 | `applySocketPose` | 挂点约束：远程武器把朝向锁到躯干 |
 *
 * ## 它为什么能单独成层
 *
 * `stepFacingAndSpine` 是「绝对写入 + 一次性拆分」：躯干总角在这里定稿，之后只改
 * 腰 / 胸分账。所以它必须等 `2.x` 的增量叠完 —— 以前靠语句先后，现在靠 `layers`
 * 的 `order`。这一条决定了它天然是一个独立阶段。
 *
 * ## 状态归属
 *
 * 共享可写量（`headYaw` / `headPitch` / `chestYaw` / `postureApplied*` / 速度体态 /
 * `intendedTorso` / `spineLeak`）收在 `rig/spine-state.ts` 的 `SpineState` 里：
 * `2.x` 写、`3.x` 定稿、帧尾读数读 —— 三个角色都不是「这一层的私产」，
 * 所以它是 deps 而不是内部字段。
 *
 * 层内私有只有一份读数：`handFloorDbg`（`handFloorDebug()` 读）。
 */

import * as THREE from 'three';
import { wrapAngle } from '../../core';
import { leanAxes } from '../anim/lean-axis';
import type { FrameBoard } from '../anim/frame-board';
import type { AnimGlobals } from '../anim/layers';
import type { AnimPose } from '../anim/pose';
import type { FootIKCtx } from './foot-stage';
import type { PelvisAccum, PelvisNodes } from './apply';
import { ARM_PRIO } from '../arm-grip';
import type { ArmTarget, ArmTargetSpec } from '../arm-grip';
import { kneeYawShare } from '../rig-ik';
import type { IKBase } from '../rig-ik';
import { quatForward, socketLocalQuat, torsoAimQuat } from './weapon-socket';
import type { IKViewConfig, TurnFeetConfig } from '../../core';
import type { SpineState } from './spine-state';
import type { LowerMotion } from './lower-motion';
import type { CombatLayerState } from '../anim/combat';
import type { PostureState } from '../anim/posture';
import type { HurtPose } from '../hurt-pose';

/** 手地约束的读数（`handFloorDebug()` 读；热路径零分配） */
export type HandFloorDbg = {
  engaged: boolean; liftR: number; liftL: number; lowestR: number; lowestL: number;
};

export type SpineStageState = {
  handFloorDbg: HandFloorDbg;
};

export type SpineStageDeps = {
  bones: {
    root: THREE.Object3D;
    lower: THREE.Object3D;
    upper: THREE.Object3D;
    chest: THREE.Object3D;
    torso: THREE.Object3D;
    armL: any;
    armR: any;
    /** 头的语义位置槽（`framePose.joints[J.head].p`，增量米） */
    hp: { x: number; y: number; z: number };
    /** 手局部包围盒的 8 个角（构造期算好，每帧乘 `matrixWorld`） */
    handLowCorners: [THREE.Vector3[], THREE.Vector3[]];
  };
  pelvis: { acc: PelvisAccum; nodes: PelvisNodes };
  /** 帧内黑板（`2.x` 的产出 + `1.x` 的输入） */
  frame: FrameBoard;
  pose: {
    framePose: AnimPose;
    /** 躯干总角容器（`framePose.torso` 的别名） */
    torsoPose: AnimPose['torso'];
    restPose: { applyPreIk: (legLen: number, legScale: number) => void };
  };
  states: {
    /** 这一层与 `2.x` 共享的可写量（见 `spine-state.ts` 文件头） */
    spineS: SpineState;
    motion: LowerMotion;
    combatS: CombatLayerState;
    weaponS: any;
    sheathS: any;
    socketS: any;
    postureS: PostureState;
    /** 武器收纳的摆动读数（写点分在 `applySheath` 与帧尾两处） */
    swayDbg: { pitch: number; roll: number; w: number };
    sheathGripWorldL: THREE.Vector3;
    sheathGripWorldR: THREE.Vector3;
    /** `2.5 hurt` 每帧整体重写，所以是 getter */
    getHurtPose: () => HurtPose;
    /** `2.9 stretch` 每帧整体重算，所以是 getter */
    getStretch: () => { leg: number };
  };
  cfg: {
    gaitCfg: any;
    ikConfig: IKViewConfig;
    leanCfg: any;
    mountCfg: any;
    sheathCfg: any;
    moveSpeed: number;
    pelvisScale: number;
    armLen: number;
    legLen: number;
    torsoBasePitch: number;
    torsoBaseWaist: number;
    postureMaxTotal: number;
    hunch: number;
    posture: any;
    breathOn: boolean;
    spineOn: boolean;
    /** 武器挂点句柄表（`applySocketPose` 按 id 取） */
    parts: Record<string, any>;
  };
  tools: {
    addTorso: (t: any, x: number, y: number, z: number, why: string) => void;
    chestYawFromHip: (hipYaw: number, scale: number, maxDeg: number) => number;
    splitSpine: () => void;
    torsoTotal: () => { yaw: number; pitch: number; lean: number };
    torsoPitchInModel: () => number;
    pitchInModelSpace: (node: THREE.Object3D, ref: THREE.Object3D, rad: number) => void;
    pullArmFromBones: (arm: any) => void;
    putHead: () => void;
    /** 落盘头部：`targetYaw` 是**相对 root** 的世界偏航（缺省只清 roll，不钉 yaw） */
    putHeadLevel: (targetYaw?: number, targetRoll?: number) => void;
    applyWrist: (frameDt: number, comboIndex: number, speedRatio: number) => void;
    applyBladeTarget: (combat: any, pitch: number, frameDt: number) => void;
    secondaryGripSpec: (w: number, dt: number, gripY: number) => ArmTargetSpec | null;
    drawGrabSpec: (arm: any, world: THREE.Vector3, w: number) => ArmTargetSpec | null;
    applySheath: (w: number, dt: number) => void;
    grabWeight: (sheathW: number) => number;
    traitsOfWeapon: (w: any) => any;
    mountProfile: (w: any) => any;
    armTargetOf: (limb: any, world: THREE.Vector3, a: number, yaw: number, out: ArmTarget) => void;
    solveArmTargets: (specs: ArmTargetSpec[]) => number;
    solveHandFloor: (low: number, floor: number, margin: number) => { engaged: boolean; lift: number };
    lowestCornerY: (corners: THREE.Vector3[], m: THREE.Matrix4) => number;
    updateBalance: (c: any, dt: number) => void;
    breathScale: (s: PostureState, dt: number, speed: number, on: boolean) => number;
    commitPose: () => void;
    flushPelvis: (nodes: PelvisNodes, acc: PelvisAccum) => void;
    mark: (id: string) => void;
  };
  /** 足 IK 流水线（`4.00~4.06`），`runSpine` 在中间调它 */
  footStage: { run: (f: FrameBoard, gameDt: number, plantPhase: number, ik: FootIKCtx) => void };
};

/** `HAND_FLOOR_DEFAULTS.marginM` 的回落值（配置缺省时用） */
const HAND_FLOOR_MARGIN = 0.02;
/** 速度 / 长度比较的通用死区 */
const EPS = 1e-6;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** 挂点约束复用缓冲（只在这一层用，热路径零分配） */
const _sockHand = new THREE.Quaternion();
const _sockUpper = new THREE.Quaternion();

export function createSpineStage(d: SpineStageDeps) {
  const { root, lower, upper, torso, armL, armR, hp, handLowCorners } = d.bones;
  const { acc: pelvisAccum, nodes: pelvisOffsetNodes } = d.pelvis;
  const { torsoPose, restPose, framePose } = d.pose;
  const frame = d.frame;
  const {
    spineS, motion, combatS, weaponS, sheathS, socketS, postureS,
    swayDbg, sheathGripWorldL, sheathGripWorldR, getHurtPose, getStretch,
  } = d.states;
  const {
    gaitCfg, ikConfig, leanCfg, mountCfg, sheathCfg, moveSpeed, pelvisScale,
    legLen, torsoBasePitch, torsoBaseWaist, postureMaxTotal, hunch, posture,
    breathOn, spineOn, parts,
  } = d.cfg;
  const T = d.tools;
  const { footStage } = d;

  const st: SpineStageState = {
    handFloorDbg: { engaged: false, liftR: 0, liftL: 0, lowestR: 0, lowestL: 0 },
  };

  // 手地面约束的临时量（热路径零分配，与 `_gripProbe` 同一套做法）
  const _hfFloor = new THREE.Vector3();
  const _hfWorld = new THREE.Vector3();
  const _hfTarget: ArmTarget = { t: { x: 0, y: 0, z: 0 }, dist: 0, aim: 0 };
  /** 手臂 IK 目标表（每帧清空复用；一帧最多 grip 1 + grab 2） */
  const _armSpecs: ArmTargetSpec[] = [];
  /**
   * 手地支撑的单条目标（固定对象 + 固定闭包，与 `_hfTarget` 同一套零分配做法）。
   *
   * 它走同一张表而不是直接调 `solveArmReach`：`hand-floor.ts` 的注释写着「约束只有
   * 有没有穿地、没有修几成」，所以权重恒 1，但在表里仍然是**优先级最高**的一条 ——
   * 握持 IK 已经把左手解到柄上，这里要能压过它（见 `stepHandFloor` 的取舍说明）。
   */
  const _floorSpecObj: ArmTargetSpec = {
    limb: armR, priority: ARM_PRIO.floor, weight: 1, target: _hfTarget,
    armLen: 1, maxStretch: 1, alwaysStretch: false, yaw: 0,
    after: () => {
      const limb = _floorSpecObj.limb;
      // 手臂接了语义通道：不回写的话下一次 `commitPose()` 把这次修正盖掉。
      T.pullArmFromBones(limb);
      // 第二遍要量新姿态（`lowestCornerY` 读 `hand.matrixWorld`），世界矩阵先刷新。
      limb.root.updateWorldMatrix(true, true);
    },
  };
  const _floorSpec: ArmTargetSpec[] = [_floorSpecObj];

  /** 14/17 · 朝向与脊柱：下盘偏航 → 胸偏转 → 头（补偿旋身 / 俯仰注视 / 驼背）
   *  → 速度体态 → splitSpine → 偏航沿链分配 → 弓腰 → 手臂回正。
   *
   *  这一段是「绝对写入 + 一次性拆分」：躯干总角在这里定稿，之后再没有层改它的**总量**
   *  （只改腰 / 胸的分账）。所以腕部、剑身反解必须排在它后面 —— 它们读的是
   *  「躯干实际朝到哪」。 */
  function stepFacingAndSpine(f: FrameBoard, speedRatio: number, kc: number, postureK: number, combatSpin: number): void {
    const { c } = f;
    // 3) 朝向三段分离：root 已由 three-scene 设为 bodyYaw
    //    下盘 = 上面算出的连续 hipYaw（v8b：跟随移动方向带转，但绝不跨 ±π 跳变）；
    //    头部先于身体转向目标（补偿攻击旋身，仍用 wrapAngle 走最短弧，但其限幅很小、
    //    受 headTurnRate 平滑，不会造成可见跳变）。
    // v9s.55：站定时下半身斜对前方一点（斜跨），走路时 postureS.hipYaw 精确为 0
    lower.rotation.y = motion.hipYaw + postureS.hipYaw;
    // v9o：胸随下盘按配置比例带转（下盘转得多、胸转得少），避免「只有腿在偏、
    // 上身还正对前方」的拧巴感。hipYaw 已平滑，线性缩放不会引入跳变。
    spineS.chestYaw = T.chestYawFromHip(motion.hipYaw, gaitCfg.chestYawScale, gaitCfg.chestYawMaxDeg);
    // 胸随下盘带转属于**总角**的一部分（整条躯干多转 `chestYaw`，头在下面单独补偿）。
    // 旧版写在 splitSpine 之后 `upper.rotation.y += chestYaw` 再 `distributeYaw()` 重摊 ——
    // 因为那时它是往「腰段」上加、只能靠重摊救回来。现在它只是容器里的一笔增量。
    T.addTorso(torsoPose, 0, spineS.chestYaw, 0, 'spineS.chestYaw');
    // v9s.66：这里**不再直接写 upper**，改到 splitSpine 之后按腰 / 胸分账（见 3.01）。
    //   原因：写进 upper 会被 splitSpine 按腰 / 胸（58/42）摊掉，胸段实际只吃到
    //   `chestYaw × 0.42`（40° 下盘 → 胸只转 10°），看起来「胸的朝向根本没变」，
    //   而腿根却跟着下盘转满 40°。分账之后总角不变，胸段吃大头。
    // 只补偿主动攻击旋身，不含受击扭转（见 2.5 说明）；v9o 再补偿胸偏转，
    // 让头仍朝 Core 给的 headYaw（目标方向）而不是跟着胸一起偏走。
    // v0.9.307：**还要补偿持械站姿的躯干扭转**。`stance` 也走 `addTorso` 写进
    // 腰 / 胸，所以它同样是「躯干相对身体转了多少」的一部分；不补的话头会跟着
    // 侧身站姿偏走（实测剑盾 12°）。以前没暴露是因为默认移速下 `stanceEffW`
    // 恰好落在 0，降速之后它不再为 0。
    // 只改 yaw 这一个来源：俯仰那一笔后面还会被体态 / 受击追加。
    // 这里算的是**摊分前**的近似值（`torsoPose.y` 已经累加了 chestYaw / stance 等
    // 所有层）。真正的终值在 `splitSpine()` 之后重算 —— 见 4.9 的说明。
    spineS.headYaw = wrapAngle(c.headYaw - c.bodyYaw - combatSpin - torsoPose.y);
    T.putHead();
    // v9s.18：俯仰注视。Core 给的 headPitch 以「+ = 抬头」为正，three 的 rotation.x
    // 正值是低头（+Z 转向 -Y），所以取反。身体只吃其中一小部分（bodyPitch），
    // 叠加在上面的惯性前倾之上 —— 「整个人抬眼看」，而不是头单独在脖子上折。
    spineS.headPitch = -clamp(c.headPitch ?? 0, -0.7, 0.7);
    T.putHead();
    T.addTorso(torsoPose, -clamp(c.bodyPitch ?? 0, -0.4, 0.4), 0, 0, 'bodyPitch');
    // v9s.52：驼背是**体态的基准**，不是动作 —— 叠加在所有动态层之后、脊柱拆分之前，
    // 于是它会被 splitSpine 按腰 / 胸权重拆成两段弯折（看起来是「弓着」而不是「整根斜」）。
    // 头再反向抬起来一点：驼背 18° 时脸会朝地，老人是「弓着腰但抬眼看人」。
    if (hunch > 0) {
      T.addTorso(torsoPose, hunch, 0, 0, 'hunch');
      spineS.headPitch -= hunch * 0.55;
      T.putHead();
      // 头前伸：驼背的人脖子会往前探，不是原地低头。
      // 写的是**增量**（零 = 站姿），基准由 `posePosBase.head` 加回去 —— 所以这里没有
      // `headPivotBaseY` 的影子，动画层不需要知道脖子有多高。
      hp.z = hunch * 0.10;
    }
    T.mark('2.95 facing');

    // 2.96) v9s.64 基础体态 + v9s.x 体态随速度（同一插入点：动态层全部写完、splitSpine 之前）。
    //   基础体态是造型个性（哨兵机微前倾），速度体态是「沿移动方向前压」：
    //   v9s.92 驱动量改为带符号前向速度比 (v·forward)/moveSpeed（前进正 / 后退负 / 侧移 0）。
    //   v9s.93 更根本的修正：低通必须与**投影**解耦 —— 惯性是物理属性，属于世界空间；
    //   旧版 LPF[v(t)·f(t)] 把随时间旋转的 f 一起平滑了（LPF[R·v] ≠ R·LPF[v]），实测
    //   「世界速度矢量不变、只原地转身」会被当成一次真实减速反向滤出 ~12 帧尾巴，
    //   匀速绕圈还会出现周期性「呼吸」。现在改为世界空间平滑速度矢量 postureV，
    //   再用**当帧** f 即时投影：朝向恒定时 LPF[v]·f ≡ LPF[v·f] 逐帧等价旧行为，
    //   转身则即时重映射、只保留真实加减速的惯性滞后。
    //   两者共用 maxTotal 前倾预算与攻击期 keep：正向叠加照旧夹上限；后仰是「松开」前倾，
    //   不受前倾预算限制（负角不会让头插地）。纯表现：只读 c.velocity / c.bodyYaw / 配置，
    //   写 upper.rotation.x，不进 World、不进快照；与 moveCrouchM 分工（那个压低骨盆）。
    {
      const speedPitchMax = Math.max(0, (leanCfg.speedPitchDeg ?? 0) * (Math.PI / 180));
      const speedRef = Math.max(1e-3, leanCfg.speedPitchRef ?? 1.75);
      const dz = clamp(leanCfg.speedPitchDeadzone ?? 0.22, 0, 0.95);
      const backScale = clamp(leanCfg.speedPitchBackScale ?? 0.5, 0, 1);
      // v0.9.383 · **轴统一**：前后与左右不再是两个来源，而是同一个世界速度矢量的两个投影
      // （`anim/lean-axis.ts`）。旧版只取 `postureV · f` 写进 dz 恒 0 的 z —— 世界速度不变、
      // 只把朝向转 90°，前倾会一路掉到 0 而不改往侧面压，读作「身体被拉直」。
      // 侧向份额 `speedSideScale` 默认 1：轴统一的不变量是**模长恒定**，任何 <1 都会让
      // 倾斜矢量画椭圆（长轴永远在前向）。调到 0 = 退回「只有前后倾」的旧行为，做 A/B 用。
      const sideScale = clamp(leanCfg.speedSideScale ?? 1, 0, 1);
      // 世界空间平滑速度矢量（惯性本体，与朝向解耦）；与 crouchSmooth 同速率 kc。
      spineS.postureVX += (c.velocity.x - spineS.postureVX) * postureK;
      spineS.postureVZ += (c.velocity.z - spineS.postureVZ) * postureK;
      // v0.9.383 · **幅度与方向分开平滑**。
      //
      // 矢量低通在「方向旋转」时模长会缩：`|LPF(v)| < LPF(|v|)`，转角越大差得越多。
      // 旧版幅度取 `|postureV|`，于是「原地转身 / 绕圈」会被读成一次减速 —— 前倾塌陷，
      // 这正是 v9s.93 修掉「随朝向呼吸」之后仍在的第二个呼吸源。幅度改走标量低通，
      // 方向走矢量低通再归一化，两者各自连续，`mag` 与朝向彻底无关。
      spineS.postureSpeed += (Math.hypot(c.velocity.x, c.velocity.z) - spineS.postureSpeed) * postureK;
      const dirLen = Math.hypot(spineS.postureVX, spineS.postureVZ);
      const ux = dirLen > 1e-4 ? spineS.postureVX / dirLen : 0;
      const uz = dirLen > 1e-4 ? spineS.postureVZ / dirLen : 0;
      const axes = leanAxes(ux * spineS.postureSpeed, uz * spineS.postureSpeed, c.bodyYaw);
      const invSpeed = 1 / Math.max(moveSpeed, EPS);
      const alongR = clamp(axes.along * invSpeed, -2, 2);
      const latR = clamp(axes.lat * invSpeed, -2, 2);
      // 幅度只由**世界速度大小**决定（`hypot` 与朝向无关）。旧版用 `|alongR|`，转身时
      // 幅度会跟着 `cos(夹角)` 掉下去 —— 那是「倾斜随朝向呼吸」的第二个来源。
      const magR = Math.hypot(alongR, latR);
      const smooth = clamp(alongR / speedRef, -1, 1);
      const mag = magR / speedRef;
      const u = clamp((mag - dz) / Math.max(1e-6, 1 - dz), 0, 1);
      const w = u * u * (3 - 2 * u);          // smoothstep 幅度 0..1（起步与满速都平缓）
      // 方向单位分量：magR = 0 时 `invDir = 0`，乘积仍为 0，不会产出 NaN。
      const invDir = magR > 1e-6 ? 1 / magR : 0;
      const dF = alongR * invDir;
      const dS = latR * invDir;
      const dir = smooth >= 0 ? 1 : -1;
      const speedWeight = speedPitchMax > 0 ? w : 0;   // 关闭开关整层归零，便于精确 A/B
      const keep = 1 - clamp(combatS.attackBlend, 0, 1) * 0.5;  // 攻击期动态前倾只保留一半
      // 个性体态（pitch / waist）**不在这里加**：它是零点，`1.0 reset` 已经写进 `torsoPose.base`。
      // 这一层只剩「随速度变的那部分」，`room` 从含个性的总角里算 —— 个性吃掉的预算
      // 不会被速度再用一次；反过来，个性也不再被 `keep` 减半（攻击期保留完整个性是本轮的目标）。
      const room = Math.max(0, postureMaxTotal - torsoPose.x);
      const dirScale = dF < 0 ? backScale : 1;
      const speedWanted = speedPitchMax * speedWeight * dF * dirScale * keep;
      // 关闭开关 / 系数为 0 时 dir=−1 会把 0 乘成 −0；`+0` 的加法不改值，顺手规整。
      const appliedSpeed = speedWanted >= 0
        ? Math.min(speedWanted, room)
        : speedWanted + 0;
      T.addTorso(torsoPose, appliedSpeed, 0, 0, 'speed');
      // 侧向：`torsoPose.z` 正 = 向左倾，`lat > 0` = 世界矢量指向身体右侧 → 取负。
      // 不占 `room`（那是俯仰预算），也不再走 `backScale`（侧向没有「后仰」这一档）。
      const sideWanted = -speedPitchMax * speedWeight * dS * sideScale * keep;
      T.addTorso(torsoPose, 0, 0, sideWanted + 0, 'speed.side');
      // 剑身反解（3.55）读的是「躯干总角 + 腰折」：`torsoPitchForBlade` 那份是 2.05 抓的，
      // 已经含零点俯仰；零点的**腰折**不在 `torso.x` 里（它不参与摊分），所以单独补一笔。
      spineS.postureAppliedPitch = appliedSpeed;
      spineS.postureAppliedSide = sideWanted;
      spineS.postureAppliedWaist = torsoBaseWaist;
      if (posture) {
        // 头反向抬：pitch 60° 时脸会直接朝地，headLift=1 才把视线拉回水平。
        // 按**实际生效**的总角算（零点 + 本层增量）：零点不再被 `keep` 减半，抬头也得是满的，
        // 否则攻击时脸会比身体低 —— 那正是「个性保留、视线丢了」的观感。
        spineS.headPitch -= (torsoBasePitch + torsoBaseWaist + appliedSpeed)
          * (posture.headLift ?? 0);
        T.putHead();
        // 前倾的颈椎会把头送到胸口前方；reach 让脖子真的伸出去，而不是头留在原地转。
        hp.z = posture.headReach ?? 0;
        // 缩脖：负 y。旧写法是 `headPivotBaseY - neckDrop`（绝对），现在只写增量，
        // 基准那一半在 `applyPose` 里加 —— 数值逐位相同，但动画层不再看见 0.62 那类骨长。
        hp.y = -(posture.neckDrop ?? 0);
      }
      // 受击头部甩动：在体态写完头部之后叠加，避免被上面的绝对写入覆盖；
      // 因头部每帧都被绝对赋值，这里 += 不会跨帧累积。打头时颈部朝来向甩动最明显。
      spineS.headPitch += getHurtPose().headPitch;
      spineS.headYaw += getHurtPose().headYaw;
      T.putHead();
      spineS.lastSpeedPosture = {
        enabled: speedPitchMax > 0,
        speedRatio, signedRatio: alongR, smooth, dir,
        weight: speedWeight, backScale,
        keep, room, wanted: speedWanted, pitch: appliedSpeed, clipped: speedWanted > 0 && appliedSpeed + 1e-9 < speedWanted,
        // v0.9.383：幅度与侧向分量。`mag` 与朝向无关（转身时不变），`side` 是本层写进
        // `torso.z` 的角 —— 头的 roll 跟随要的就是这一笔。
        mag, alongRatio: alongR, latRatio: latR, side: sideWanted,
        worldVx: spineS.postureVX, worldVz: spineS.postureVZ,
      };
    }
    T.mark('2.96 posture');

    // v9s.33：躯干总角在此刻已经写完（步态 / 受击 / 惯性 / 持械 / 朝向）。
    // 拆分必须早于腕部与剑身反解 —— 它们读的是「躯干实际朝到哪」。
    T.splitSpine();
    // 4.9) v0.9.307 · 头的偏航必须用**摊分之后**的实际总偏航。
    //
    // 以前减的是 `chestYaw`（一个来源的名字）。两个问题：
    //  · 漏了持械站姿的躯干扭转（剑盾侧身站，头偏 12°）；
    //  · `solveTorso` 会把「下盘已转的角度」从躯干里扣掉再摊给 `lower` + 脊柱链，
    //    所以输入的 `torsoPose.y` **不等于**骨骼上的实际偏航 —— 差多少取决于
    //    下盘偏了多少，降移速后侧移的下盘偏转非零，这个差就显出来了（实测 11°）。
    //
    // v0.9.365 · 两笔都是「重复扣」。逐项量出来的：
    //
    // ① `lower.rotation.y` —— **下盘不传到头**。实测头部父链是
    //    `headPivot ← chest ← spine1 ← upper ← pelvis`，`lower` 是 `pelvis` 的
    //    **另一个**子节点。减它等于「下盘转多少、头就多补多少」：
    //    用户 2026-11-20 报的「面朝目标、拖左前 45° 走，腰左转 40°、头该补 −40°
    //    却看起来转了快 −90°」正是这一笔。
    // ② `combatSpin` —— 它是 `2.5 hurt` 时刻 `torsoPose.y` 的快照（`voxel-rig`
    //    `f.combatSpin = torsoPose.y`），与 `torsoTotal().yaw` 量的是同一件事
    //    （持械站姿扭转 6.88°）。两个都减 = 减两遍。
    //
    // 只减 `combatSpin`：它天然满足「受击扭转不抵消」的约定（快照取在写受击之**前**，
    // 之后的受击扭转留在 `torsoTotal` 里、不进这个被减项），也是 `T.torsoTotal()`
    // 想解决的那两个漏项（剑盾站姿 12° / 侧移 11°）所属的同一个量。
    //
    // | 场景 | 下盘 | 躯干链 | 头世界（旧） | 头世界（新） |
    // | --- | --- | --- | --- | --- |
    // | 直走 | 0° | +6.9° | −6.9° | **0.0°** |
    // | 左前 45°（锁朝向） | −29.0° | +6.9° | **+22.1°** | **0.0°** |
    // | 纯左移（锁朝向） | −50.4° | +6.9° | **+43.5°** | **0.0°** |
    spineS.headYaw = wrapAngle(
      c.headYaw - c.bodyYaw - combatSpin,
    );
    // v0.9.309：这一次落盘要让头的**世界 roll 归零**（见 `putHeadLevel` 的说明）。
    // 前面几次 `putHead()` 只是临时草稿，真正的朝向在这里定稿。
    T.putHeadLevel(c.headYaw - c.bodyYaw);
    T.mark('3.0 split');

    // 3.01) 偏航的分账已经在 `splitSpine` 里一次算完（累计曲线锚在髋上，见 `solveTorso`）。
    // 3.0) 腰额外折角同理 —— 旧版这两步都在 split 之后补写 `upper`，因此需要
    //      `distributeYaw()` 重摊一遍偏航、需要给守卫单独开豁免。两者都不需要了。

    // 3.1) v9s.65 手臂回正。躯干压平之后上臂跟着躯干一起倒向地面，
    //   手垂到脚边、武器戳进土里（实测：肩到手几乎贴在小腿上）。
    //   这里让上臂反向转回来，保持「肩 → 手」接近竖直。
    //
    //   v0.9.311 · **基准改成整条躯干链的模型空间俯仰**。
    //
    //   旧版读 `chest.rotation.x`，理由是「肩挂在胸段上，手臂只吃这一段」——
    //   这条理由是错的：`torsoRoot` 就是 `chest`，肩（锁骨）挂在它下面，
    //   天然继承 `upper`（腰）+ `spine1…` 的全部前倾。实测弓背体型
    //   腰 29.8° + 中间节 11.5° + 胸 9.95°，世界前倾 **51°**，而旧式子只抵消
    //   `9.95° × 0.88 = 8.8°` —— 用户看到的「手臂仍和躯干平行、像忍者跑」就是
    //   这 42° 的缺口。补偿量必须等于**手臂实际继承到的那一份**。
    //
    //   为什么用 `quatInModel(chest)` 的 YXZ 分解而不是各节 `rotation.x` 相加：
    //   每节都是独立的 YXZ 复合，直接相加在躯干扭转 90° 时会偏；分解取的是
    //   整条链在模型空间的实际俯仰，转多少都闭合。
    //
    //   系数仍不是 1：完全抵消会把胳膊转进胸腔（肩点不动、手臂转回来会贴到
    //   肚子上）。0.88 = 手落在体前、与竖直差 6° 左右。
    //
    //   为什么放在 splitSpine 之后：拆分之前胸段还没落盘，读不到实际俯仰。
    const armDrop = posture?.armDrop ?? 0;
    if (armDrop > 0) {
      const base = T.torsoPitchInModel();
      if (base > 1e-4) {
        const back = base * armDrop;
        // v9s.66：在模型空间里往回压。局部 X 只在「胸段没偏航」时才指向角色左右；
        // 走路带转 / 攻击旋身之后局部 X 已经歪了，`rotation.x -= back` 会变成斜着掰手臂 ——
        // 扁宽躯干上尤其明显（手会朝侧前方支出去）。
        T.pitchInModelSpace(armR.root, root, -back);
        T.pitchInModelSpace(armL.root, root, -back);
        // 这是**驱动层的物理修正**（与 IK 同构），写的是骨骼；手臂已接语义通道，
        // 不回写的话下一次 `commitPose()` 会用语义值把它盖掉 —— 表现是
        // 「大剑举顶差 12°」（实测剑身仰角 92.8° → 80.9°）。
        T.pullArmFromBones(armR);
        T.pullArmFromBones(armL);
      }
    }
    T.mark('3.1 armDrop');

  }

  /** 帧尾 · 手的地面约束（`rig/hand-floor.ts`）。
   *
   *  **排在帧尾**（`4.06` 之后）：骨盆有三次落盘（`1.2` / `3.55` / `4.03`），脚步 IK 还会
   *  为「腿够不着」再沉一次骨盆。放在 3.x 里量，量到的是落盘之前的骨架 —— 实测蛙人
   *  那一刻骨盆还差 15cm 没落，手看起来在离地 7cm，实际渲染在 −8cm，约束一次都不触发。
   *
   *  代价是**握持优先**这件事反过来了：握持 IK 在 `3.5` 已经把左手解到柄上，这里再把
   *  它往上抬 2cm 就会离开剑柄。取舍：柄在世界里的位置不由体型决定，它是更硬的约束；
   *  但这个冲突只在「双手武器 + 柄低到穿地」时出现（蛙人 + 大剑），登记在
   *  `docs/systems/hand-reach-budget.md` §4 的已知边界里，没有为它加豁免分支。 */
  function stepHandFloor(f: FrameBoard): void {
    st.handFloorDbg.engaged = false;
    st.handFloorDbg.liftR = 0; st.handFloorDbg.liftL = 0;
    const cfg = ikConfig.handFloor;
    // 空中不夹：脚下已经离开地面，`root` 的高度不再是地面高度（与落脚 IK 同一条门槛）。
    if (!cfg?.enabled || !f.c.grounded) return;
    // 参考米 → 本副骨架的米（与 `pelvisScale` 同一把尺子，见 `rig/apply.ts`）
    const margin = (cfg.marginM ?? HAND_FLOOR_MARGIN) * pelvisScale;
    root.updateWorldMatrix(true, true);
    root.getWorldPosition(_hfFloor);
    for (let i = 0; i < 2; i++) {
      const limb = i === 0 ? armR : armL;
      // 最多两遍。第一遍解完手（连同它的朝向）会改变「哪个角最低」——
      // 指节从朝前转到朝下时同一个手原点要再低 3cm，所以第二遍用**新姿态**再量一次、
      // 只补残差。已经解到位的帧第二遍量出来 `lift < 2mm` 直接退出（no-op）。
      for (let pass = 0; pass < 2; pass++) {
        const low = T.lowestCornerY(handLowCorners[i], limb.hand.matrixWorld);
        if (pass === 0) {
          if (i === 0) st.handFloorDbg.lowestR = low; else st.handFloorDbg.lowestL = low;
        }
        const r = T.solveHandFloor(low, _hfFloor.y, margin);
        if (!r.engaged) break;
        // 目标 = 手**原点**沿 +y 抬 lift：最低点是包围盒的角（跟着手的朝向转），
        // 而关节能控制的是原点，所以给原点定目标、由两骨 IK 去够。
        limb.hand.getWorldPosition(_hfWorld);
        _hfWorld.y += r.lift;
        const yaw = limb.root.rotation.y;
        T.armTargetOf(limb, _hfWorld, 0, yaw, _hfTarget);
        // `maxStretch: 1` —— 往上抬只会让手离肩更近，任何拉伸都是 bug 不是需求。
        //
        // ⚠ 骨长必须用**骨架此刻的真实链长**，不能用配置里的 `armLength`：
        // 挥击时 `2.9 stretch` 把两段骨长写到 1.27 倍（并且不一定每帧都复原），
        // 拿 0.56m 去解会让解算以为「已经到顶」而把肘掰直 ——
        // 实测蛙人下劈那一帧肘从 −0.60 变成 −0.14（更直），手反而更低 2cm。
        // 链长不从 `lastStretch` 反推（它与骨骼实测会分叉），直接读骨节点：
        // `joint.position.y = hand.position.y = −seg`，链长 = 2·seg。
        const span = Math.max(1e-3, -limb.joint.position.y * 2);
        // 权重恒 1：约束只有「有没有穿地」，没有「修几成」（见 `hand-floor.ts` 文件头）。
        _floorSpecObj.limb = limb;
        _floorSpecObj.armLen = span;
        _floorSpecObj.yaw = yaw;
        T.solveArmTargets(_floorSpec);
        st.handFloorDbg.engaged = true;
        if (i === 0) st.handFloorDbg.liftR = r.lift; else st.handFloorDbg.liftL = r.lift;
        if (r.lift < 2e-3) break;
      }
    }
    // 无条件登记：层边界必须每帧都出现一次，否则「代码里的 mark 顺序」与声明表
    // 对不上（`v9s156-anim-layer-sync` 会红）—— 这条约束本身可以一次都不触发。
    T.mark('4.9 hand floor');
  }

  /** 15/17 · 握把与剑身：腕部滞后 → 剑身仰角反解 → 拔刀抓握权重 → 副手握持 → 抓握覆盖。
   *
   *  顺序由「读什么」决定：腕读躯干、剑身读腕、握持读柄的世界坐标（所以剑身得先摆好），
   *  抓握再按权重覆盖握持 —— 两套 IK 各算各的目标，不会出现同一条手臂两帧两个姿态。 */
  function stepGripAndBlade(f: FrameBoard, torsoPitchForBlade: number): void {
    const { combat, frameDt, dt } = f;
    // 3.4) v9s.24 腕部滞后：放在朝向 / 胸偏转之后 —— 它读的就是「躯干已经转到哪」，
    //      早一步读会漏掉 chestYaw，横向甩动就只在攻击时才有、走路时没有。
    //      又在副手握持之前 —— 握持 IK 取的是柄的世界坐标，腕部一摆，柄就动了。
    // 传 frameDt 而不是 clamp 过的 dt：暂停 / 命中定格时 frameDt 为 0，
    // 腕部必须真正冻结（clamp 后的 dt 下限是 1/240，会漏出微小抖动）。
    T.applyWrist(frameDt, combat.comboIndex, f.lower.speedRatio);
    T.mark('3.4 wrist');

    // 3.55) v9s.25 剑身仰角反解：数据给的是「剑离水平面多少度」，
    //       这里按实际手臂链换算成挂点角。必须在腕部之后、副手握持之前 ——
    //       腕滞后是链上的一环，副手 IK 又取柄的世界坐标。
    // 体态是 3.0 之后才写进躯干的，这里把它加回「剑要抵消多少俯仰」——
    // 只加**实际吃进去**的量（预算夹过的），否则高前倾时剑会反过来指向天空。
    T.applyBladeTarget(
      combat, torsoPitchForBlade + spineS.postureAppliedPitch + spineS.postureAppliedWaist, frameDt,
    );
    T.mark('3.55 blade');

    // 3.56) v9s.94：拔刀 / 收刀「手去抓」—— **权重**在这里算，写入推迟到 3.5 之后。
    //   必须排在 3.55 之后：抓握只写肩 / 肘两轴，3.55 写的是腕与挂点角，不抢通道。
    //   目标是**上一帧** `applySheath` 记下的武器握点 —— 本帧武器还没摆，
    //   读上一帧是刻意的：一帧 16ms 的滞后读不出来，但省掉「先算武器再算手、
    //   手一动手又改变武器局部变换」的循环依赖。
    //
    //   v9s.101：不再「抓握期把握持整层停掉」，改成**按权重叠加**（见 3.57）。
    //   停掉的做法虽然不打架，但会留下 0.2s 的「左手凭空消失」：双手剑取出时
    //   左手既没握住柄、也没去抓武器，停在体侧。现在两套 IK 按归一权重顺序写，
    //   左臂从「握柄」平滑滑到「抓武器」，中间没有断档。
    sheathS.sheathGrabW = T.grabWeight(sheathS.sheathW);

    // 3.5) v9s.22 副手握持：必须在朝向 / 胸偏转都写完之后解算 ——
    //  上半身一转动，柄的世界位置就变了，早一步解会「握在空气里」。
    //
    // v9s.86：**待机也握**。旧条件是「非 idle 或战斗姿态淡出中」，于是站住时
    // 副手 IK 根本不跑，左手留在步态摆臂的默认位置（实测两手腕相距 0.318m、
    // 柄上没有任何一只手之外的支撑），读起来就是「单手拎着大剑、柄在手上方露一截」。
    // 现在站立 / 待机也解副手 IK；只有真的走起来（平滑速度比超过两成）才松开，
    // 保留原有的「单手拖剑行走」。
    // v0.9.350：`gripPhase` 直接读 `2.0 combat` 写下的意图标签。
    // 以前这里自己判 `traitsOfWeapon(...).offHand` 是否为 `grip`（再加 `!charging`）—— 与
    // `swing-pose` 里那句「副手臂让不让位」是同一个事实的第二次判断，改一处漏一处
    // 就会让手停在半空（剪辑不给角度、驱动层也不解 IK）。
    const gripPhase = framePose.handModes[0] === 'weapon-grip';
    // v0.9.349：两套手臂 IK 不再各解各的 —— 先各自算出目标，再按 `ARM_PRIO` 解一张表。
    // 顺序从此是**声明的**（grip 10 → grab 20），不是「谁写在上面」；加第四套时
    // 只需 push 一条并给它一个优先级，不必再判断该插在哪一行。
    const armSpecs = _armSpecs;
    armSpecs.length = 0;
    if (gripPhase) {
      root.updateWorldMatrix(true, true);
      // v9s.23：起手就给 0.65 的 IK 权重，避免「剑还没握住就挥了」。
      // v9s.29：进入战斗姿态改成 0.1s 交叉淡入后，0.65 的权重会让左手在淡入期间
      // 停在离柄轴 0.23m 的空中（旧版是硬切，第一帧姿态已经到位，所以看不出来）。
      // 双手武器从起手到收招本来就该是握死的：攻击期间权重给满，只在收招淡出时
      // 随 combatPoseW 松开 —— 松开的过程本身就是「手离开剑柄」。
      // v9s.89：**移动也握死**。旧版「平滑速度比超过两成就松手」把剑交回单手，
      // 配合剑身俯放读起来是「扛肩 / 拎着走」。双手武器的走法应该是端着走 ——
      // 摆臂幅度由 `move.armSwing` 压到 0.1，不需要靠松手来避让。
      // v0.9.348：这里原本有个 `const stillW = 1;` 参与下面的乘法（v9s.55 之前它算
      // 「站定时握多紧」，改成恒 1 后没人删）。删掉是逐位等价 —— ×1 不改变任何浮点。
      // 挥击期间握死（combatPoseW 在起手 / 命中段恒为 1）；**收招段随它一起淡出** ——
      // 收招时剑身正从攻击仰角转回待机偏转（`stanceYaw` 那一条），柄是绕着右手在扫的，
      // 副手若还按满权重去追，就会被拽到臂展末端、离柄轴 0.2m 以上（实测 0.9m 处的柄）。
      // 让它跟着松，就是「收招时手离开剑柄」，也是这一层本来该有的语义。
      const recovering = combat.phase === 'recovery' || combat.phase === 'settle';
      const gripW = combat.phase === 'idle'
        ? Math.max(combatS.combatPoseW, combatS.attackBlend, weaponS.stanceEffW)
        : recovering ? clamp(combatS.combatPoseW, 0, 1) : 1;
      // 握点：待机在下段柄（两手分得开），攻击期往护手收 —— 举顶时主手离身体最远，
      // 握在下段会直接退化成虚握（实测那一帧手离柄轴 0.32m）。收招淡出期间
      // 仍算「攻击」（phase 还是 recovery），只有真正回到 idle 才滑回待机握点。
      const gIdleRaw = mountCfg.twoHandGripY ?? -0.16;
      // v9s.89：手长的角色主手被收回身体，柄也跟着靠近中线；握点不跟着收，
      // 副手就要横跨整个躯干去够（实测哨兵 grip 0.99 → 0.66，老人 0.77）。
      const gIdle = gIdleRaw * weaponS.stanceReachK;
      const gCombat = mountCfg.twoHandGripYCombat ?? gIdleRaw;
      const gK = combat.phase === 'idle' ? clamp(combatS.combatPoseW, 0, 1) : 1;
      // v9s.101：抓握期间握持按 `1 − grabW` 让位 —— 但那个减法已经不在这里了。
      // v0.9.351：握持只说「我要握、握这么紧」，抓握只说「我是替代性的」，
      // 谁退多少由 `solveArmTargets` 折（`ArmTargetSpec.replacesLower`）。
      // 这一段从此不知道另一套 IK 存在。
      const spec = T.secondaryGripSpec(
        clamp(gripW, 0, 1), dt, gIdle + (gCombat - gIdle) * gK,
      );
      if (spec) armSpecs.push(spec);
    }

    // 3.57) v9s.101：抓握**叠加在握持之上**。
    //   顺序很关键：握持先读本帧（未被抓握改动的）武器世界位置解一遍，
    //   抓握再以四元数 slerp 覆盖 `grabW` 那一份 —— 两套 IK 各算各的目标，
    //   不会出现「同一条手臂两帧两个姿态」的抖动（旧版为此把整层停掉）。
    if (sheathS.sheathGrabW > 1e-3) {
      root.updateWorldMatrix(true, true);
      if (sheathS.sheathGripValidL) {
        const s = T.drawGrabSpec(armL, sheathGripWorldL, sheathS.sheathGrabW);
        if (s) armSpecs.push(s);
      }
      if (sheathS.sheathGripValidR) {
        const s = T.drawGrabSpec(armR, sheathGripWorldR, sheathS.sheathGrabW);
        if (s) armSpecs.push(s);
      }
    }
    // 一次解完：grip 先、grab 后（后者按权重覆盖前者）。同一条手臂上「谁让位给谁」
    // 现在由 `ARM_PRIO` 说，而不是由这两段的书写顺序说。
    if (armSpecs.length) T.solveArmTargets(armSpecs);
    T.mark('3.5 grip');

  }

  /** 16/17 · 足 IK 准备：把踝复位到本帧骨长位置、把姿态缓冲提交给真实节点，
   *  再把 IK 层要用的两个纯函数 / 参数交出去。
   *
   *  复位与提交缺一不可：不先复位，IK 会拿上一帧被抬起 6cm 的腿去按 20cm 反解；
   *  不提交，4.x 读世界矩阵读到的是上一帧。 */
  function stepFootIKPrep(ikBase: IKBase, ikCfg: IKViewConfig): FootIKCtx {
    // 4) v8g 足部 IK 锚定：放在所有姿态层之后，把「骨盆被额外推走」的差值
    //    反解进髋 / 膝角。空中不钉脚（让腿随身体收起）；enabled=false 时整层跳过，
    //    精确回到旧 FK 姿态，调试面板可直接 A/B 对照。
    // v9s.95：IK 之前把踝复位到**这一帧的骨长位置**。
    // 下一步（4.05）的 heel-toe 抬踝会改 ankle.position.y，而 IK 的 lowerLen 是常量
    // 「未抬起的骨长」—— 不复位就会拿上一帧被抬起 6cm 的腿去按 20cm 反解，
    // 残差 0.073（实测），步态越快越明显。复位不是拉伸，只是把关节放回
    // `构造长 × s.leg`（v9s.98 起骨长写在 position 上，所以这里也要乘 s.leg）。
    // v9s.156：这两行改成查表（`rig-base.ts` 的 `pre-ik` 组），语义不变 ——
    // 基准是「未抬起的骨长位置」，依赖本帧的 `s.leg`，所以只能在拉伸层之后补。
    restPose.applyPreIk(legLen, getStretch().leg);

    // 位置通道第二次落盘（差量）：从 `1.3` 到 `3.55` 的骨盆 / 下盘增量在这里交给真实节点。
    // 必须在下面的 `commit` 之前 —— 4.x 全程按世界矩阵干活（脚位 / 髋位 / 挂点），
    // 漏这一笔的表现是「接触状态机读到的髋还是基准位置」（实测重心侧移 2.9cm 丢失）。
    // 第一次在 `1.2 gait` 段末，那次是给 `captureIKBase` 用的（见 `rig/apply.ts`）。
    T.flushPelvis(pelvisOffsetNodes, pelvisAccum);

    // 3.x 的最后一件事：把姿态缓冲提交给真实节点。
    // 4.x 要读世界矩阵（脚位 / 髋位 / 挂点），而矩阵是从真实节点的
    // `position / quaternion` 算出来的 —— 缓冲里的值没落下去，读到的就是上一帧。
    T.commitPose();

    // 4.0) v9s.155 · 落脚 IK：支撑脚钉在世界里，摆动脚沿**真实移动方向**落地。
    //
    // FK 步态里支撑脚是「相对髋沿下盘前向匀速后移」，所以只要下盘朝向 ≠ 移动方向，
    // 支撑脚在世界里就是横着滑的。目标生成的全部语义与踩过的坑见 `foot-plant.ts`
    // 的模块注释（那里是唯一真相），这里只负责把世界量喂给它。
    /** v9s.x：膝盖偏转 = （脚掌世界 yaw − 身体 yaw）× 比例，按角度封顶。 */
    // 换算本身在 `rig-ik.ts`（`kneeYawShare`，纯函数，有直接用例）—— 这里只是绑定配置。
    const kneeYawOf = (cfgTf: TurnFeetConfig, footYaw: number, bodyYaw: number): number =>
      kneeYawShare(cfgTf, footYaw, bodyYaw);

    const fsc = ikConfig.footSwing;
    return { ikBase, ikCfg, kneeYawOf, fsc };
  }


  /** 5 ~ 6.5 · 帧尾四件事：平衡 / 呼吸 / 脊柱守卫 / 武器收纳（顺序不能动）。 */
  function stepFrameTail(f: FrameBoard): void {
    const { c, combat, dt, speed } = f;
    T.mark('4.06 turn feet');

    // 5) v9s.33：平衡读数放在最后 —— 质点位置要读 IK 之后的真实脚位 / 手位。
    T.updateBalance(c, dt);

    // 5.6) v9s.54：静止呼吸。只在几乎站定时叠加，幅度 2% 躯干厚度 ——
    //      再大就成「喘」。写 scale 不写旋转：不会与脊柱拆分 / 足部 IK 抢同一根骨头。
    // 族在 `anim/posture.ts`（呼吸是唯一写 scale 的一层，正交互不抢通道）。
    if (breathOn) torso.scale.z = T.breathScale(postureS, dt, speed, true);

    // 6) v9s.34：脊柱拆分一致性守卫。
    //    splitSpine() 之后任何一层再把 `upper` 当总角写（少 42%）都会被这里抓到：
    //    残差写进 spineDebug().leak，测试里断言为 0，线上调试面板也能看到。
    if (spineOn && spineS.intendedTorso) {
      const t = T.torsoTotal();
      spineS.spineLeak = Math.max(
        Math.abs(t.pitch - spineS.intendedTorso.x),
        Math.abs(t.yaw - spineS.intendedTorso.y),
        Math.abs(t.lean - spineS.intendedTorso.z),
      );
    } else {
      spineS.spineLeak = 0;
    }
    // 6.5) v9s.93：武器收纳 / 取出。**必须在所有姿态层之后** —— 它读的是
    //      「手已经摆到哪」的最终世界矩阵（背挂点也跟着躯干前倾 / 转身走），
    //      早一步算会把武器贴在上一帧的背上。
    //
    //      sheathW 用线性速率而不是指数趋近：指数永远差最后一点，收刀动画会有
    //      一条磨人的尾巴；线性到点即停，且与 Core 的 `drawSec` 严格同长 ——
    //      武器插值到位的那一帧，正好是 windup 里取出段结束、开始真正挥的那一帧。
    if (sheathCfg?.enabled) {
      // 只有**明确** armed=false 才收武器：假人 / 旧调用点传进来的 combat 可能没有这个字段，
      // 缺省必须读作「持械」（否则一升级所有 NPC 都在原地收刀）。
      const target = combat.armed === false ? 1 : 0;
      if (target !== sheathS.sheathW) {
        const dur = Math.max(
          0.02,
          target > sheathS.sheathW ? (sheathCfg.stowSec ?? 0.45) : (sheathCfg.drawSec ?? 0.34),
        );
        const stepW = dt / dur;
        sheathS.sheathW = target > sheathS.sheathW
          ? Math.min(target, sheathS.sheathW + stepW)
          : Math.max(target, sheathS.sheathW - stepW);
      }
      if (sheathS.sheathW > 1e-4) {
        T.applySheath(sheathS.sheathW, dt);
        sheathS.sheathApplied = true;
      } else if (sheathS.sheathApplied) {
        // 回到手上的那一帧把基准写回去（只做一次，之后每帧零开销、逐帧等价旧版）
        T.applySheath(0, dt);
        sheathS.sheathApplied = false;
      }
      // 武器在手上时 `applySheath` 不再被调用，摆动读数要显式归零，
      // 否则诊断里会留着上一次收纳时甩到一半的角度。
      if (sheathS.sheathW <= 1e-4) {
        swayDbg.pitch = 0; swayDbg.roll = 0; swayDbg.w = 0;
      }
    }
  }
  /**
   * `6.6` · 挂点约束 —— 把「武器该朝哪」交给规则，不再逐帧猜补偿量（v0.9.335）。
   *
   * ## 它替掉了什么
   *
   * `2.2 bow` 那一层：`rotation.x = -(shR.x + elR.x)`。那是「世界朝向 = 手臂角度之和」
   * 这个假设的展开式 —— 假设 YXZ 下手臂只绕 X 转、躯干永远竖直、腕永远不滞后。
   * 三条都不成立，于是弓「修好多轮还是歪」。这里反过来做：问手现在朝哪，
   * 再用 `hand⁻¹ ⊗ target` 解出武器在手下的局部朝向。链上有几层、各转多少都不用知道。
   *
   * ## 为什么在帧尾
   *
   * 目标要读**躯干**（3.x 定稿）、手要读**最终**世界矩阵（4.9 手部地面约束会把手臂
   * 再抬一次）。早一步解，读到的都是草稿。
   *
   * ## 为什么不是一层
   *
   * 它写的是挂点姿态，和 `3.55 blade` 的刃身反解是同一件事的两面；而旧的 `2.2 bow`
   * 从来就不是合格的层（借前一层边界、自身 `mark` 为 0、`setLayerWeight` 对它无效）。
   * 收进「挂点姿态」的职责里，层表从 16 项回到 15 项。
   *
   * ## 收纳 / 取出时让位
   *
   * `applySheath`（6.5）刚把武器摆到锚点上，再锁一次朝向会把插值掰成两段 ——
   * `sheathW > 0` 的整段时间直接跳过。回手那一帧 `T.applySheath(0)` 把基准写回来，
   * 下一帧 socket 接管，中间不会残留。
   */
  function applySocketPose(): void {
    const w = weaponS.currentWeapon;
    if (!w) return;
    const rule = T.mountProfile(w).socket;
    socketS.rule = rule;
    const sheathW = sheathCfg?.enabled ? sheathS.sheathW : 0;
    if (rule === 'free' || sheathW > 1e-4) {
      socketS.w = 0;
      socketS.target = false;
      socketS.devDeg = 0;
      return;
    }

    // 目标 = 躯干偏航 × 世界水平。躯干朝正上 / 正下时水平投影退化，`torsoAimQuat`
    // 返回 null —— 这时退回跟手（保持上一帧的 rotation），绝不猜一个方向。
    upper.updateWorldMatrix(true, false);
    _sockUpper.setFromRotationMatrix(upper.matrixWorld);
    const target = torsoAimQuat(quatForward(_sockUpper));
    if (!target) {
      socketS.w = 0;
      socketS.target = false;
      return;
    }
    socketS.target = true;
    socketS.w = 1;

    const p = parts[w];
    for (const side of ['right', 'left'] as const) {
      const obj = p[side];
      const hand = obj.parent;
      if (!hand) continue;
      // 祖先（腕 / 挂点 / 握点）本帧刚写完，这里刷新到手，不读上一帧。
      hand.updateWorldMatrix(true, false);
      _sockHand.setFromRotationMatrix(hand.matrixWorld);
      const local = socketLocalQuat(_sockHand, target);
      obj.quaternion.set(local.x, local.y, local.z, local.w);
    }

    // 读数：解完之后实际世界朝向与目标的夹角。理论上恒 0；不等于 0 说明上游
    // 有非均匀缩放（父链 scale 会扭曲四元数分解），是排查时候的第一现场。
    p.left.updateWorldMatrix(true, false);
    _sockHand.setFromRotationMatrix(p.left.matrixWorld);
    const got = quatForward(_sockHand);
    const want = quatForward(target);
    const dot = clamp(got.x * want.x + got.y * want.y + got.z * want.z, -1, 1);
    socketS.devDeg = Math.acos(dot) * (180 / Math.PI);
  }

  /**
   * `3.x` · 脊柱 / 握持 / 足 IK / 手的地面约束 —— 在 `2.x` 全部叠加完之后跑。
   *
   * 为什么单独一层：`stepFacingAndSpine` 是「绝对写入 + 一次性拆分」，躯干总角在这里
   * 定稿，之后只改腰 / 胸分账。所以它必须等 `2.6~2.9` 的增量全部叠完 —— 以前靠语句
   * 先后保证，现在靠 `layers` 的 `order` 保证。
   */
  function runSpine(g: AnimGlobals): void {
    const { gameDt } = g;
    stepFacingAndSpine(frame, frame.lower.speedRatio, frame.lower.kc, frame.lower.postureK, frame.combatSpin);
    stepGripAndBlade(frame, frame.torsoPitchForBlade);
    const footIK = stepFootIKPrep(frame.lower.ikBase, frame.lower.ikCfg);
    footStage.run(frame, gameDt, frame.plantPhase, footIK);
    // 帧尾 · 手的地面约束：**放在帧尾**。骨盆 / 脚步 / 重心在这一行之前全部落定，
    // 此刻量到的才是「这一帧真正画出去的那只手」。放在 3.x 里量到的是落盘前的姿态 ——
    // 实测蛙人的骨盆还有 15cm 没 flush，量出来的手比渲染位置高 0.15m，约束形同虚设。
    stepHandFloor(frame);
    // v0.9.309 · 头的「不歪」要**最后**算一次：骨盆在 4.03 / 4.06 还会再落一次盘
    // （`stepFootIKPrep` / `stepRealVelocity`），4.9 那一刻读到的骨盆还不是终值 ——
    // 实测淡入期（前 0.5s）头会歪 39°。这里重算、覆盖 4.9 的草稿。
    //
    // v0.9.365 · 顺带把**偏航**也按帧末定稿的躯干重算。3.0 那次 `torsoTotal()` 读到
    // 的脊柱段还没 flush（实测 13.76°，帧末是 6.88°，差 6.88° —— 正好是持械站姿那
    // 一笔），于是「头朝目标」在一整帧里带着 6.9° 的残差。这里读的是最终值。
    spineS.headYaw = wrapAngle(frame.c.headYaw - frame.c.bodyYaw - T.torsoTotal().yaw);
    T.putHeadLevel(frame.c.headYaw - frame.c.bodyYaw);

    // 6.6) v0.9.335 · 挂点约束：远程武器把朝向锁到躯干。必须**最后** —— 它读的是
    //      「这一帧真正画出去的那只手」（4.9 手部约束之后）与定稿的躯干（3.x）。
    //      收纳 / 取出由它自己让位，不在这里判。
    applySocketPose();

    // v9s.74：帧尾审计（探针关闭时 `probe` 为 null，这一步不存在）。
  }


  return { state: st, runSpine, runFrameTail: stepFrameTail };
}
