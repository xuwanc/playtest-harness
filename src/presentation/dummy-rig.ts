/**
 * 普通假人的简化 rig：构建 + 逐帧驱动。
 *
 * 与 `voxel-rig.ts` 是**平行实现**，不是复制粘贴：两者调用同一批解算器
 * （gait / hurt-pose / inertia / rig-ik），差别只在骨架精度与「不需要武器 / 挥击」。
 * 注释里的「与主角同构」说的是**调用顺序一致**，不是代码拷贝。
 * 合并成一份需要给每个阶段加 `isDummy` 分支，反而更难读 —— 刻意保留两份。
 *
 * 带武器的陪练不走这里：它在 `fighter-rig.ts` 里复用主角的 `voxel-rig`（要同款挥击）。
 *
 * ## 哪些共用、哪些刻意分开（v0.9.354 量过一遍）
 *
 * | | 共用 | 分开 |
 * | --- | --- | --- |
 * | 算法 | `solveGait` / `solveHurtPose` / `solveInertiaPose` / `applyFootIK` / `applyPelvisOffset` / `applyHurtPelvis` / `pelvisDropBudget` / `materialFx` | — |
 * | 状态机 | `stepStopSettle` + `createStopSettleState`（停步收相） | 换向符号、下盘偏转（`stepTurnBlend` 带 `dirSignDebounce` 去抖，接上是行为变更） |
 * | 落盘 | — | 姿态直接写骨骼，不走 `pose-buffer` |
 *
 * 第三行不是欠账：语义槽（`framePose` + `applyPose`）买的是「多来源混合 / 撤销 /
 * 按层调权」，而本文件那 16 处 `rotation.+=` **每格只有一个来源**、无权重、无撤销，
 * 中间加一层是纯开销。反过来，状态机（跨帧的 if 链）才是真正该共用的 ——
 * 它已经漂过一次：主角的 `stopOn` 带 `!attacking`，这里没有，假人挥砍时腿会被收相。
 *
 * 判据一句话：**跨帧状态 → 共用；落到骨骼的那一步 → 各写各的。**
 */
import * as THREE from 'three';
import { wrapAngle } from '../core';
import type {
  ColorConfig, DummyMode, DummyState, DummyViewConfig, GaitViewConfig,
  HurtViewConfig, IKViewConfig, LeanViewConfig, VoxelConfig,
} from '../core';
import {
  solveGait, strafeHipYaw, backStrafeKeep,
  backHipYawTarget,
  chestYawFromHip, stopYawFade, slewDirSign, slewHipTarget, turnSpinGate,
  hipFlipWeight, hipTrackRate, slewGate,
} from './gait';
import type { GaitInput } from './gait';
import { projectGaitDrive } from './anim/locomotion';
import { createStopSettleState, stepStopSettle } from './anim/locomotion-stop';
import type { GaitDrive } from './program-anim';
import { solveHurtPose } from './hurt-pose';
import { solveInertiaPose } from './inertia';
import { moveCrouchWeight } from './anim/pelvis-drop';
import { leanAxes } from './anim/lean-axis';
import { applyFootIK, captureIKBase, EMPTY_IK_DIAGNOSTICS } from './rig-ik';
import { mergeBodySkin } from './skin-merge';
import { makeBox } from './rig-parts';
import type { SkinMergeResult } from './skin-merge';
import { pitchInModelSpace } from './rig-space';
import {
  applyHurtPelvis, applyPelvisOffset, createPelvisAccum, flushPelvis,
  pelvisDropBudget, resetPelvisAccum, rigScaleFor,
} from './rig/apply';
import { createMaterialBridge, decayFlash } from './rig/material-fx';
import type { IKDiagnostics, IKLimb } from './rig-ik';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 「点我切模式」的高亮余辉：速率 1/s 与满亮权重。
 *
 * 两个都是**视觉**常量，不带任何动作语义 —— 衰减 2.2/s ≈ 0.45s 从满到零，
 * 权重 0.5 是「比受击闪淡一半」，足以在不抢受击红闪的前提下给出点击反馈。
 * 抽成常量而不是写在调用处，是因为它们以前分别是一个裸 `2.2` 和一个裸 `0.5`，
 * 没人知道改哪个会动到观感。
 */
const MODE_FLASH_DECAY = 2.2;
const MODE_FLASH_TINT = 0.5;

/**
 * 假人**读**的 `view.voxel.style` 键（`posture.*` 按扁平名写）。
 *
 * 与 `DUMMY_STYLE_IGNORED` 一起构成一张**完整表**：`config/game.json` 里出现的
 * 每个体态键，要么在这里（假人实现了），要么在那边（假人明确不吃，附理由）。
 * 两表都不在 → 测试红。见 `tests/dummy-style-coverage.test.ts`。
 *
 * 为什么需要这张表：`hunch` / `kneeSink` 曾经**两边都不在** —— 配置里写着 0.32，
 * 主角读了、假人静默丢掉，于是老头陪练比老头主角挺拔一截，而没有任何一处会报错。
 * 白名单在这里的作用不是「允许」，是**逼新增键的人表态**。
 */
export const DUMMY_STYLE_READ: readonly string[] = [
  'posture', 'pitch', 'waist', 'headLift', 'headReach', 'neckDrop',
  'pelvisDrop', 'pelvisLift', 'pelvisBack', 'armDrop', 'armDropDummy',
  'hunch', 'kneeSink',
];

/**
 * 假人**故意不吃**的 `view.voxel.style` 键 —— 每条都得写清「为什么不是简化，是另一件事」。
 *
 * 判据：这个键换的是**网格 / 材质 / 另一套次级动画**，而假人的身体早就合批成一块蒙皮
 * （v9s.112 `mergeBodySkin`）、没有脊柱分段、没有武器。真要吃，账在 `skin-merge` 那边，
 * 比体态大一档 —— 所以它登记成「不吃」，而不是「忘了」。
 */
export const DUMMY_STYLE_IGNORED: Readonly<Record<string, string>> = {
  balding: '造型：换头顶网格 / 贴图；假人的身体已合批成一块蒙皮',
  hairColor: '造型：材质色，同上',
  headScale: '造型：主角按节点缩放头，假人的头已并进蒙皮',
  spaulder: '造型：肩甲部件，合批后没有独立节点可挂',
  sentinel: '造型：哨兵机架细节（与 spaulder 同一批）',
  frog: '造型：蛙人专属部件（脚蹼 / 鼓包）',
  beard: '次级动画：胡子胶囊 + 物理（`secondary-beard.ts`），假人没有',
  beardColor: '造型：材质色，同上',
  breath: '次级动画：待机呼吸靠脊柱分段起伏，假人没有脊柱',
  handGripOffset: '握持：假人没有武器，也没有 `hand` 节点',
  maxTotal: '预算：`posture.maxTotal` 是主角 splitSpine 的前倾预算；假人单块躯干直接吃 `pitch + waist`，没有拆分可预算',
};

export type DummyRig = {
  group: THREE.Group;
  /** 姿态完全由 Core 状态驱动，无本地时间累积（flash 除外，纯视觉衰减）。
   *  v9s.45：`coreTime` 可选（Core 的 world.time）—— 转身闸门要用**游戏时间**角速度，
   *  慢放时才能与常速一致；不传时退化为按 frameDt 计算（单测路径）。 */
  update(s: DummyState, frameDt: number, coreTime?: number): void;
  /**
   * v9s.18 · 命中点落在哪一根肢体上。
   *
   * 把命中点投到骨架的若干段（躯干 / 头 / 两臂 / 两腿）上，取最近的一段，
   * 返回**该段所属节点**与段上的最近点。箭插住时直接挂到这个节点下，
   * 于是一条插在胳膊上的箭会跟着胳膊一起动，而不是浮在身体旁边。
   */
  boneAtWorld(x: number, y: number, z: number): { node: THREE.Object3D; point: THREE.Vector3 } | null;
  /** v8g：本帧足部 IK 锚定读数（与主角同构，不进 Core / 快照）。 */
  ik(): IKDiagnostics;
  /** v9s.112：合批后的身体蒙皮（断肢要按段隐藏 / 烘残块）；没合批时为 null。 */
  skin: SkinMergeResult | null;
  dispose(): void;
};

/**
 * 简化版体素假人：3 头身、髋/膝与肩/肘关节、无蒙皮、无武器。
 * 与玩家共用同一套步态相位，靠配色 + 脚下威胁半环区分。
 * v9s.9：去掉头顶精灵标签 —— 点假人本身就切行为模式，标签既有纹理上传成本，
 * 又和脚下环表达重复信息；模式仍用一次短暂高亮反馈。
 */
export function createDummyRig(
  v: VoxelConfig,
  colors: ColorConfig,
  tint: string,
  /**
   * 假人序号。位置占位（不读）：v9s.9 去掉头顶精灵标签后，骨架不再需要用它命名，
   * 区分假人改由 `tint` + 脚下威胁半环承担。保留参数是为了不动位置实参表。
   */
  _id: number,
  /**
   * 位置占位（不读）：v0.9.343 起假人**材质自持**（配色走 `tint` + `material-fx`），
   * 造型差异由调用方 `voxelFor(view, look.bodyType)` 提前算成 `voxel` 传进来。
   */
  _view: DummyViewConfig,
  referenceSpeed: number,
  gaitCfg: GaitViewConfig,
  hurtCfg: HurtViewConfig,
  /** v8g：惯性分层 / 足部 IK 配置。省略时两者都关闭（旧姿态，供单测 A/B 对照），
   *  线上由 three-scene 传入 view.lean / view.ik 开启。 */
  leanCfg?: LeanViewConfig,
  ikCfg?: IKViewConfig,
): DummyRig {
  const ikConfig: IKViewConfig = ikCfg ?? {
    enabled: false, weight: 0, attackScale: 1, maxCorrectionDeg: 70,
  };
  const root = new THREE.Group();
  // v8f：与主角同构的合理骨架 —— 共享骨盆（髋部）→ lower（腿）/ upper（上半身）。
  // 旧版腿直接挂在 bob 下，bob 一倾斜就把腿一起转，「脚底锚定」比主角还严重；
  // 现在上半身绕腰倾斜、腿绕髋带转，屁股后坐 / 下沉 / 重心由 pelvis 统一驱动。
  const pelvis = new THREE.Group();
  pelvis.name = 'pelvis';
  // 构造期基准（髋高 = 腿长）—— 与 `BASE_POSE` 的 `pelvis.py` 同一条。
  // 用 `.set` 而不是 `.position.y =`：位置通道只允许「帧首基准」与 `flushPelvis` 两种写，
  // 轴赋值就是第三种（`tests/pelvis-channel-ownership.test.ts` 按语法抓的就是这一种）。
  pelvis.position.set(0, v.legLength, 0);
  root.add(pelvis);
  const lower = new THREE.Group();
  lower.name = 'lower';
  const upper = new THREE.Group();
  upper.name = 'upper';
  pelvis.add(lower);
  pelvis.add(upper);

  const mats: THREE.MeshLambertMaterial[] = [];
  /** 与 `makeBox` 同为体素块，区别只在这里同时把材质收进 `mats`（受击闪光要遍历）。 */
  const mk = (w: number, h: number, d: number, color: string): THREE.Mesh => {
    const mesh = makeBox(w, h, d, color);
    mats.push(mesh.material as THREE.MeshLambertMaterial);
    return mesh;
  };

  // v9s.64：基础体态（与主角同一个 `CharacterPosture`，语义完全一致）。
  // 假人没有脊柱拆分，所以 waist 直接并进 pitch —— 单块躯干上两者本来就不可分。
  const posture = v.style?.posture;
  const posturePitch = (posture?.pitch ?? 0) + (posture?.waist ?? 0);
  // v0.9.293：`hunch` / `kneeSink` 是 v9s.52 的两个**通用体态**键（任何体型都能配），
  // 以前只有 `voxel-rig` 读。假人拿的是同一份 `view.voxel.style`，丢掉它们不是「简化」，
  // 是「同一个配置在两套骨架上意思不同」—— 老头陪练因此比老头主角挺拔、也不屈膝。
  const hunch = Math.max(0, v.style?.hunch ?? 0);
  const kneeSink = Math.max(0, v.style?.kneeSink ?? 0);
  const headBaseY = v.bodyHeight;

  const cc: ColorConfig = colors;

  const H = v.headSize;
  const legLen = v.legLength;
  const armLen = v.armLength;
  const t = v.limbThickness;
  const bodyH = v.bodyHeight;
  const bodyW = v.bodyWidth;

  // v9s.x：假人原本只有整块 upper（躯干 / 头 / 双臂全挂一起），受击扭转是刚性整转、
  // 腰和胸完全一致。这里补一个「胸段」枢轴：torso 留 upper 当腰段，头与双臂改挂 chest，
  // 再把受击扭转按 waistYawShare 拆成两段局部角 —— 腰转得少、胸以上转得多（螺旋拧转）。
  // 不拆 torso / 不动材质与 IK 段定义，改动只落在层级与局部 y 补偿。
  const chestPivotY = bodyH * 0.45;
  const chest = new THREE.Group();
  chest.name = 'chest';
  chest.position.y = chestPivotY;
  upper.add(chest);

  const torso = mk(bodyW, bodyH, 0.28, tint);
  torso.position.y = bodyH / 2;                 // 相对骨盆（腰段）
  upper.add(torso);

  // 头部独立枢轴：绕脖子旋转，实现「头先于身体转向目标」（与主角一致，v7b#9）
  const headPivot = new THREE.Group();
  headPivot.name = 'headPivot';                  // v9o：供测试按名查找
  headPivot.rotation.order = 'YXZ';   // v9s.18：与主角同构，先 yaw 再 pitch
  headPivot.position.y = bodyH - chestPivotY;    // 相对 chest（脖子仍在躯干顶）
  chest.add(headPivot);

  // 头也用该假人的专属色：2.5D 俯视角主要看到头顶，这样四个假人一眼可分辨
  const head = mk(H, H, H, tint);
  head.position.y = H / 2;
  headPivot.add(head);

  // 眼睛贴在 +Z 面，用来验收朝向
  for (const sx of [-1, 1]) {
    const eye = mk(0.06, 0.07, 0.02, cc.shoe);
    eye.position.set(sx * 0.09, H / 2 + 0.03, H / 2 + 0.011);
    headPivot.add(eye);
  }

  type Limb = { root: THREE.Group; joint: THREE.Group; tip?: THREE.Object3D; ankle?: THREE.Group };
  const makeLimb = (sx: number, isArm: boolean): Limb => {
    const len = isArm ? armLen : legLen;
    const jointRoot = new THREE.Group();
    jointRoot.name = isArm
      ? (sx < 0 ? 'shoulderR' : 'shoulderL')
      : (sx < 0 ? 'hipR' : 'hipL');
    // v8g：腿的 IK 要求「Rz(roll)·Rx(pitch)」共面，THREE 默认 XYZ 是反的
    if (!isArm) jointRoot.rotation.order = 'ZYX';
    jointRoot.position.set(
      sx * (isArm ? bodyW / 2 + t / 2 : bodyW / 2 - t / 2),
      isArm ? bodyH - 0.04 - chestPivotY : 0,    // 相对 chest（肩）/ pelvis（髋）
      0,
    );
    // 注意：局部 mesh 不能叫 upper / lower，否则会遮蔽骨架的 upper / lower 组（TDZ）。
    (isArm ? chest : lower).add(jointRoot);

    const upperSeg = mk(t, len / 2, t, cc.limb);
    upperSeg.position.y = -len / 4;
    jointRoot.add(upperSeg);

    const joint = new THREE.Group();
    // v9s.77：与主角骨架同名规则（膝带左右后缀），截图机位 / 验收脚手架按名取关节
    joint.name = isArm ? 'elbow' : (sx < 0 ? 'kneeR' : 'kneeL');
    joint.position.y = -len / 2;
    jointRoot.add(joint);

    const lowerSeg = mk(t, len / 2, t, cc.limb);
    lowerSeg.position.y = -len / 4;
    joint.add(lowerSeg);

    if (!isArm) {
      // v9s.66：与主角同构的踝关节 —— 足部 IK 反解髋 / 膝后把它的朝向拧回 IK 之前
      const ankle = new THREE.Group();
      ankle.name = sx < 0 ? 'ankleR' : 'ankleL';
      ankle.position.y = -len / 2;
      joint.add(ankle);

      const shoe = mk(t * 1.15, 0.07, t * 1.7, cc.shoe);
      shoe.position.set(0, 0.035, 0.045);
      ankle.add(shoe);
      // 踝点锚点（不含鞋的视觉偏移），FK / IK 精确互逆
      const tip = new THREE.Object3D();
      tip.name = sx < 0 ? 'footTipR' : 'footTipL';
      ankle.add(tip);
      return { root: jointRoot, joint, tip, ankle };
    }
    return { root: jointRoot, joint };
  };

  const legR = makeLimb(-1, false);
  const legL = makeLimb(1, false);
  const armR = makeLimb(-1, true);
  const armL = makeLimb(1, true);

  /**
   * v0.9.309 · 头的**世界 roll 归零**（与主角 `voxel-rig` 的 `putHeadLevel` 同构）。
   *
   * 用户报「弓背形态转身时头会带 roll 旋转」。根因不是头，是**父链的复合**：
   * `upper` 前弯 52° 之后，`chest` 再绕自己的 Y 转（`chestYaw` / 受击扭转），
   * 末端头的「右」轴就从水平面里被拽出来 —— 实测转身 90° 时歪 **51.6°**，
   * 看起来像在歪着头走路。
   *
   * 人的头是前庭稳住的：身体怎么弯怎么转，头保持水平。所以这里不做「少歪一点」，
   * 而是把头当前的世界朝姿取出、把 roll 分量清零、再反解回局部 —— 看向哪不变，歪没了。
   * 必须排在 `applyFootIK` 之后：IK 还会改骨盆，骨盆一改父链就变。
   */
  const _hqA = new THREE.Quaternion();
  const _hqB = new THREE.Quaternion();
  const _hqC = new THREE.Quaternion();
  const _heA = new THREE.Euler(0, 0, 0, 'YXZ');
  function levelHead(): void {
    // 父链 = 骨盆 → 腰（upper）→ 胸（chest）；每级按自己的欧拉序还原
    _hqA.setFromEuler(pelvis.rotation);
    _hqB.setFromEuler(upper.rotation);
    _hqA.multiply(_hqB);
    _hqB.setFromEuler(chest.rotation);
    _hqA.multiply(_hqB);
    _hqB.setFromEuler(headPivot.rotation);
    _hqC.copy(_hqA).multiply(_hqB);
    // 世界 YXZ 分解里 z 就是 roll：清零即「头不歪」，yaw / pitch 原样保留
    _heA.setFromQuaternion(_hqC, 'YXZ');
    _heA.z = 0;
    _hqC.setFromEuler(_heA);
    _hqB.copy(_hqA).invert().multiply(_hqC);
    headPivot.quaternion.copy(_hqB);
    // 四元数分解会在 0 附近产出 `-0`，而测试用 `Object.is` 比较姿态（`toBe(0)` 会红）。
    // `+= 0` 把 `-0` 归一成 `+0`，值不变。
    const hr = headPivot.rotation;
    hr.x += 0; hr.y += 0; hr.z += 0;
  }

  // v8g：与主角完全同构的两骨 IK 腿描述（膝向后折）
  const ikLimbs: IKLimb[] = [legR, legL].map((leg) => ({
    root: leg.root,
    joint: leg.joint,
    tip: leg.tip!,
    ankle: leg.ankle,
    upperLen: legLen / 2,
    lowerLen: legLen / 2,
    bend: 1 as const,
  }));

  // v9s.9：头顶标签已移除，模式区分交给脚下的威胁半环（见 ground-ring.ts）。
  // v9s.x：v6a 遗留的「红色攻击半环」（原 Torus 弧）已整套移除 —— 空手假人攻击时
  // 也会出现一个立着的半环、雾里穿帮写深度，且当年「轴不对 / 该水平」改来改去没修好。

  /**
   * 骨盆位移的**语义通道**（v0.9.292）—— 与主角同一条落盘路径（`rig/apply.ts`）。
   *
   * 改造前这里直接写 `pelvis.position`（14 处）与 `lower.position`：每一处都自己判
   * 「IK 开没开」、自己乘 `(1 − ikW)`、自己知道基准是 `legLen`。三件事散在十四个写点上，
   * 于是同一份策略被抄了五遍（与主角改造前完全同形）。现在：
   *
   * - 写的是**语义增量**（零 = 站姿），`hipsP` 不进 `AnimPose` —— 假人还没有姿态容器，
   *   它是这个骨架自己的那一格；
   * - 基准（髋高 = 腿长）只在帧首写一次（`BASE_POSE` 在假人这边的等价物）；
   * - `lower` 的补偿由 `applyPelvisOffset` 按 `VerticalMode` / `XZMode` 决定，
   *   落盘只在 `flushPelvis()`（IK 之前，一帧两次）。
   *
   * ⚠ 假人**只并了这个位置通道**：它的旋转仍是直写骨骼（没有 `AnimPose` / 层表 /
   * 探针），受击扭转还是「腰一段、胸一段」的手工拆分。剩下那一半等假人也接姿态容器
   * 再说 —— 但「同一把尺子量两套骨架」这件事到这一刀为止是成立的。
   */
  const hipsP = { x: 0, y: 0, z: 0 };
  const pelvisAccum = createPelvisAccum(hipsP);
  const pelvisNodes = { pelvis, lower };
  /**
   * 位移的跨体型系数（`rig/apply.ts` 的 `REF_LEG_LENGTH`）。
   *
   * 假人**不是只有 standard**：`dummy-rig-factory.ts` 的 `voxelFor(view, look.bodyType)`
   * 会按陪练自己的外观偏好取体型，瘦高 1.7 / 哨兵 1.55 / 幻影老头 1.85 都能出现。
   * 那时 `posture.pelvisDrop`、`hurt.drop`、`inertia.crouch` 这些「按标准体型调的米」
   * 一直没等比过 —— 越高的陪练蹲得越浅、被打得越轻。系数 = 1 的体型逐位不变。
   */
  const pelvisScale = rigScaleFor(legLen);

  const tintColor = new THREE.Color(tint);
  const hurtColor = new THREE.Color(hurtCfg.flashColor);
  let lastMode: DummyMode | null = null;
  /**
   * 表现通道（`rig/material-fx.ts` 的输入）—— 与主角 `pose.fx` 同一条设计：
   * 只存数，落盘只有材质桥一处。
   *
   * - `mode`：点一下假人切模式时的专属色余辉。它没有 Core 来源（是交互反馈，
   *   不是游戏事件），所以只能本地衰减 —— 这也是假人唯一「自持」的时间量。
   * - `hurt`：受击闪，由 Core 的 `hurt.timer` 驱动，每帧整体赋值。
   */
  const fx = { mode: 0, hurt: 0 };
  // v8g：惯性倾斜 / 移动下沉的平滑状态，以及本帧 IK 诊断（全部纯表现，不进 Core）
  let prevVx = 0;
  let prevVz = 0;
  let prevYaw = 0;
  let leanF = 0;
  let leanS = 0;
  let crouchSmooth = 0;
  let lastIK: IKDiagnostics = { ...EMPTY_IK_DIAGNOSTICS };
  /**
   * v0.9.343：足部 IK 的骨盆下沉状态（与主角同一条：上升快、回正慢）。
   *
   * 以前不传 = 无状态，需求多少当帧就沉多少 —— 跨过阈值那一帧骨盆瞬移（主角实测
   * 24mm/帧）。假人腿短、离镜头远，瞬移不明显，但它是同一套解算器，就该同一套时序。
   */
  const ikDropState = { v: 0 };

  // ---- v9n：停步状态（纯表现层，不进 Core / 快照）----
  /**
   * v0.9.354 · 停步收相的跨帧状态交还 `anim/locomotion-stop.ts` 的共享状态机。
   *
   * 以前这里有 9 个 `let`（`stopT` / `prevSpeed` / `stopYawPhase` / `stopYawDrain` /
   * `lastInStop` / `lastStopT` / `lastGateResume` / `lastSpeed` / `lastPrevSpeed`）
   * 和 60 行推进代码 —— 与 `lower-stage.ts` 的 4/17、7/17 两步**同构但是两份**。
   * 已经漂过：主角的 `stopOn` 带 `!attacking`，这里没有。
   *
   * 现在只持有一份实例，推进逻辑与主角共用。状态机只碰数字、不碰骨骼，
   * 所以「两副骨架精度不同」不构成障碍 —— 这正是可以共用的那部分。
   */
  const stopS = createStopSettleState();
  /** 下盘侧移偏转的平滑状态（与主角同构，避免单帧跳变） */
  let sideYaw = 0;
  /** v9s.44：下盘偏转**目标**（限速后的值），与 sideYaw 分开存 */
  let sideYawTarget = 0;
  /** v9s.44：上一帧 bodyYaw，用于算身体角速度（决定下盘目标要不要限速） */
  let prevHipBodyYaw = 0;
  /** v9s.45：转身闸门的一阶状态 / 上一帧 Core 时间（游戏时间角速度，慢放不半开） */
  let spinBlend = 0;
  let prevHipCoreTime = -1;
  /** v9s.43：前后 / 左右摆腿的驱动符号（−1..1，线性）。与主角同构：
   *  KEEP DIST 从「退」切到「进」时硬翻符号会让整条腿位镜像（会抽一下），
   *  这里按 gaitCfg.dirFlipSec 逐帧走过 0，摆幅跟着收放。
   *
   *  v0.9.354：仍是本文件的 `let` —— 接 `stepTurnBlend` 会带上 `dirSignDebounce`
   *  那层 0.1s 去抖，属行为变更，留给下一刀单独对拍（见 `NEXT.md`）。 */
  let dirDriveF = 1;
  let dirDriveR = 1;

  /**
   * v9s.95：陪练也合批。一个假人身上 20 个方块 = 20 个 drawcall，而场上同时能有十几个
   * （实测 3 个陪练 130 calls，其中 57 是他们的身体）。合并后每个身体 1 个。
   */
  /**
   * v9s.112：断肢分段。合批把身体烘成一个 SkinnedMesh 之后，原来「clone 那一段节点」
   * 的做法彻底失效（原节点的材质已经换成 invisible，clone 出来什么也看不见）。
   * 所以合批时就把「零件 → 段」的归属记下来：断肢时按段把蒙皮顶点权重清零（藏起来），
   * 再用同一张表把这一段按当前姿态烘成静态几何当残块。
   *
   * 标签是**链**（外 → 内）：一条胳膊既属于 `upper` 也属于 `shoulderL`，
   * 腰斩把 `upper` 整段藏掉时，胳膊自然跟着没。
   */
  const SEG_NAMES = ['upper', 'headPivot', 'shoulderR', 'shoulderL', 'hipR', 'hipL'];
  const segmentOf = (m: THREE.Mesh): string[] => {
    const out: string[] = [];
    for (let o: THREE.Object3D | null = m; o; o = o.parent) {
      if (o !== m && SEG_NAMES.includes(o.name)) out.unshift(o.name);
      if (o === root) break;
    }
    return out;
  };
  const bodySkin = mergeBodySkin(
    root,
    [],
    new THREE.MeshLambertMaterial({ vertexColors: true }),
    pelvis,
    4,
    'bodySkin',
    segmentOf,
  );
  if (bodySkin) mats.push(bodySkin.mesh.material as THREE.MeshLambertMaterial);

  /**
   * v0.9.343 · 材质桥 —— 与主角**同一座**（`rig/material-fx.ts`）。
   *
   * 假人比主角多一路「专属色余辉」（点一下切模式），所以这里给 `tint` 配上自己的
   * 主色；主角那座桥的 `tint` 恒为黑（等价于只有受击一路）。骨架之间的差别只剩下
   * 构造时交进来的配色，逻辑一处。
   */
  const materialFx = createMaterialBridge(mats, { hurt: hurtColor, tint: tintColor });

  return {
    group: root,
    boneAtWorld(x: number, y: number, z: number): { node: THREE.Object3D; point: THREE.Vector3 } | null {
      // 段用「节点局部坐标」描述，节点动（转身 / 摆臂 / 抬腿）段就跟着动。
      const segs: Array<{
        node: THREE.Object3D; ax: number; ay: number; az: number; bx: number; by: number; bz: number;
      }> = [
        // 躯干：骨盆 → 脖子（挂在 upper 下，跟着弯腰 / 侧倾 / 旋身）
        { node: upper, ax: 0, ay: 0.05, az: 0, bx: 0, by: bodyH, bz: 0 },
        // 头：脖子 → 头顶
        { node: headPivot, ax: 0, ay: 0, az: 0, bx: 0, by: H, bz: 0 },
        // 两臂：肩 → 肘，肘 → 腕
        { node: armR.root, ax: 0, ay: 0, az: 0, bx: 0, by: -armLen / 2, bz: 0 },
        { node: armR.joint, ax: 0, ay: 0, az: 0, bx: 0, by: -armLen / 2, bz: 0 },
        { node: armL.root, ax: 0, ay: 0, az: 0, bx: 0, by: -armLen / 2, bz: 0 },
        { node: armL.joint, ax: 0, ay: 0, az: 0, bx: 0, by: -armLen / 2, bz: 0 },
        // 两腿：髋 → 膝，膝 → 踝
        { node: legR.root, ax: 0, ay: 0, az: 0, bx: 0, by: -legLen / 2, bz: 0 },
        { node: legR.joint, ax: 0, ay: 0, az: 0, bx: 0, by: -legLen / 2, bz: 0 },
        { node: legL.root, ax: 0, ay: 0, az: 0, bx: 0, by: -legLen / 2, bz: 0 },
        { node: legL.joint, ax: 0, ay: 0, az: 0, bx: 0, by: -legLen / 2, bz: 0 },
      ];
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const p = new THREE.Vector3(x, y, z);
      const closest = new THREE.Vector3();
      let best: THREE.Object3D | null = null;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const s of segs) {
        s.node.updateWorldMatrix(true, false);
        a.set(s.ax, s.ay, s.az);
        b.set(s.bx, s.by, s.bz);
        s.node.localToWorld(a);
        s.node.localToWorld(b);
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        const abz = b.z - a.z;
        const len2 = abx * abx + aby * aby + abz * abz;
        let t = len2 > 1e-8 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const cx = a.x + abx * t;
        const cy = a.y + aby * t;
        const cz = a.z + abz * t;
        const d = (p.x - cx) ** 2 + (p.y - cy) ** 2 + (p.z - cz) ** 2;
        if (d < bestDist) {
          bestDist = d;
          best = s.node;
          closest.set(cx, cy, cz);
        }
      }
      return best ? { node: best, point: closest.clone() } : null;
    },
    update(s, frameDt, coreTime?): void {
      const gameDt = coreTime === undefined || prevHipCoreTime < 0
        ? frameDt
        : clamp(coreTime - prevHipCoreTime, 0, 0.1);
      if (coreTime !== undefined) prevHipCoreTime = coreTime;
      root.position.set(s.position.x, s.position.y, s.position.z);
      // 身体用平滑朝向（bodyYaw），头相对身体再补一个差值，实现头身分离（v7b#9）
      root.rotation.y = s.bodyYaw;
      headPivot.rotation.y = ((s.headYaw - s.bodyYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;

      // 模式变化：一次短暂高亮，给点击一个明确反馈
      if (s.mode !== lastMode) {
        lastMode = s.mode;
        fx.mode = 1;
      }
      fx.mode = decayFlash(fx.mode, frameDt, MODE_FLASH_DECAY);

      // v8f：与主角共用同一套分层受击解算器，进度由 Core 的 hurt.timer / duration 驱动
      const h = s.hurt;
      const pose = solveHurtPose(h, s.bodyYaw, hurtCfg);
      // v0.9.343：材质不再在这里写 —— 两路权重交给桥（`rig/material-fx.ts`），
      // 与主角共用同一座。旧写法 `for (const m of mats) m.emissive.copy(...)` 让
      // 「切模式的高亮」这件事焊死在假人的 update 里，将来接主角的层表也没法复用。
      fx.hurt = pose.flash;
      materialFx.apply({ tint: fx.mode * MODE_FLASH_TINT, hurt: fx.hurt });

      // 每帧把骨盆 / 上下半身的局部偏移复位到髋部基准（所有叠加都是 += / -=）
      // v8g：盆骨前后倾角由惯性层写入，必须一并归零，否则逐帧累积
      // v0.9.292：位置这三行是**基准**（`BASE_POSE` 在假人这边的等价物），
      // 之后任何位移都写 `hipsP` / 累加器，由 `flushPelvis` 落 —— 这里不再接第二笔。
      pelvis.position.set(0, legLen, 0);
      pelvis.rotation.set(0, 0, 0);
      upper.position.set(0, 0, 0);
      upper.rotation.set(0, 0, 0);
      // v9x：头部每帧复位，受击甩动再叠加，避免跨帧累积过转
      headPivot.rotation.set(0, 0, 0);
      chest.rotation.set(0, 0, 0);
      lower.position.set(0, 0, 0);
      lower.rotation.z = 0;
      // 语义量（`hipsP`）与策略累加器 / 落盘游标一起归零 —— 与主角 `1.0 reset` 同构：
      // `hipsP` 属于姿态容器，`acc.lower` / `done*` 属于驱动层，两笔都得清。
      hipsP.x = 0;
      hipsP.y = 0;
      hipsP.z = 0;
      resetPelvisAccum(pelvisAccum);
      // v9n：下盘侧移偏转在 gait 计算时写入（见下），此处先不复位以免被 IK 基准读到旧值

      // 与玩家共用同一套程序化步态解算器（v8）：怪物侧移 / 后退时也有方向自适应
      // 的腿摆、交叉步与抬膝，承接 #9「怪物也要像主角一样的动画机制」。
      const speed = Math.hypot(s.velocity.x, s.velocity.z);
      // v9q：与主角同构 —— 击退冲量（s.hurt.knockX/Z）在 Core 里直接加到 position，
      // 不进 velocity。把它按比例并入**步态驱动**，被推开时下盘才会迈出后撤步，
      // 而不是身体平移、腿钉在原地。latRatio / 停步门控 / 惯性倾斜仍只用原 speed。
      const knockScale = clamp(gaitCfg.knockGaitScale ?? 0, 0, 1);
      const knockX = s.hurt.knockX * knockScale;
      const knockZ = s.hurt.knockZ * knockScale;
      // 拉 0 时连「击退期间不收相」也一并关掉，精确回到旧行为
      const knockActive = knockScale > 0 && Math.hypot(s.hurt.knockX, s.hurt.knockZ) > 1e-3;
      const gaitVX = s.velocity.x + knockX;
      const gaitVZ = s.velocity.z + knockZ;
      const gaitSpeed = Math.hypot(gaitVX, gaitVZ);

      // ---- v9n · 侧移下盘偏转 ----
      // 「KEEP DIST / FOLLOW 时与玩家保持距离横移」是纯侧移：两腿只有左右摆、
      // 没有前后迈步，看起来像双脚平行拖着走。把下半身朝移动方向带转一点，
      // 步态投影就有了前向分量，腿自然变成斜向迈步；用平方增益保证前进/后退不受影响。
      const bodyRightX = Math.cos(s.bodyYaw);
      const bodyRightZ = -Math.sin(s.bodyYaw);
      const latRatio = speed > 1e-6
        ? clamp((s.velocity.x * bodyRightX + s.velocity.z * bodyRightZ) / speed, -1, 1)
        : 0;
      // v9s.14：侧后方走后退步时下盘朝移动反侧转（与主角同构）
      const bodyFwdRatio = speed > 1e-6
        ? clamp((s.velocity.x * Math.sin(s.bodyYaw) + s.velocity.z * Math.cos(s.bodyYaw)) / speed, -1, 1)
        : 1;
      const backKeep = backStrafeKeep(
        bodyFwdRatio, gaitCfg.backStrafeStartDeg, gaitCfg.backStrafeFullDeg,
      );
      // v9s：与主角同构的停步下盘偏差消化。latRatio 是方向比值，减速时侧移偏转不会
      // 自然归零，会一直保持到速度几乎为 0 才骤掉 —— 把偏差乘淡出系数消化进收相。
      //
      // 读的是 `stopS.last*` —— 即**上一帧**的收相缓存。主角那边同样是这个顺序
      // （`stepStopYawDigest` 在 `stepStopSettle` 之前），一帧延迟在指数平滑下无可见差。
      if (stopS.stopYawPhase === 'settled' && stopS.lastGateResume
          && stopS.lastSpeed > stopS.lastPrevSpeed * 1.02 + 1e-4) {
        stopS.stopYawPhase = 'none';
      }
      let yawFade = 1;
      if (stopS.stopYawPhase === 'blend') {
        const prog = stopS.lastInStop ? stopS.lastStopT : stopS.stopYawDrain;
        yawFade = stopYawFade(prog, gaitCfg.stopYawBlendMode, stopS.lastInStop);
        if (!stopS.lastInStop) {
          stopS.stopYawDrain = Math.min(
            1, stopS.stopYawDrain + frameDt / Math.max(0.01, gaitCfg.stopYawAfterSec),
          );
          const done = stopS.stopYawDrain >= 1
            || gaitCfg.stopYawBlendMode === 'inStop'
            || stopS.lastGateResume;
          if (done) {
            stopS.stopYawPhase = 'settled';
            yawFade = 0;
          }
        }
      } else if (stopS.stopYawPhase === 'settled') {
        // 与主角同构：静止归零，重新加速时按速度比例自然恢复侧移偏转
        yawFade = clamp(speed / Math.max(1e-6, gaitCfg.stopEnterRatio * referenceSpeed), 0, 1);
      }
      stopS.lastStopYawFade = yawFade;
      const strafeSide = strafeHipYaw(
        latRatio, gaitCfg.strafeHipScale, gaitCfg.strafeHipMaxDeg, gaitCfg.strafeHipBoost,
      );
      // v9s.44：与主角同构 —— 身体自己在转时停用「后退族」翻转，并给目标限速
      const bodyYawRate = gameDt > 1e-6
        ? wrapAngle(s.bodyYaw - prevHipBodyYaw) / gameDt
        : 0;
      prevHipBodyYaw = s.bodyYaw;
      // 一个开关管住整套对策：拉到 0 = 精确回到旧行为（A/B 用）
      const hipRate = (gaitCfg.hipYawTrackRateDeg ?? 0) * Math.PI / 180;
      const hipBackRate = (gaitCfg.hipYawBackRateDeg ?? 0) * Math.PI / 180;
      // v9s.45：与主角同构 —— 闸门用游戏时间 + 一阶状态，前 / 后相位各一档限速
      const dtw = gameDt > 1e-6 ? gameDt : frameDt;
      spinBlend = hipRate > 0 ? slewGate(spinBlend, turnSpinGate(bodyYawRate), dtw) : 0;
      const flip = hipFlipWeight(backKeep, spinBlend);
      // 与主角同构：方向比值在速度趋零时是噪声，按速度大小淡出偏转目标
      const hipSpeedFade = clamp(speed / 0.5, 0, 1);
      const rawTargetSide = backHipYawTarget(
        bodyFwdRatio, latRatio, strafeSide, flip,
      ) * yawFade * hipSpeedFade;
      const targetSide = slewHipTarget(
        sideYawTarget, rawTargetSide,
        hipTrackRate(hipRate, hipBackRate, flip), dtw, spinBlend,
      );
      sideYawTarget = targetSide;
      sideYaw += (targetSide - sideYaw) * (1 - Math.exp(-12 * Math.max(0, dtw)));
      lower.rotation.y = sideYaw;

      const gaitYaw = s.bodyYaw + sideYaw;
      const fwdX = Math.sin(gaitYaw);
      const fwdZ = Math.cos(gaitYaw);
      const rightX = Math.cos(gaitYaw);
      const rightZ = -Math.sin(gaitYaw);
      // v9q：投影用含击退冲量的等效速度（与主角同构）
      const localForward = gaitVX * fwdX + gaitVZ * fwdZ;
      const localRight = gaitVX * rightX + gaitVZ * rightZ;

      // ---- v9n · 停步收相：交给共享状态机 ----
      // 这一整段以前是本文件手抄的（`stopOn` / `gate` / `stopT` / `last*` 共 30 行），
      // 与 `lower-stage.ts` 的 7/17 同构但是第二份 —— 而且已经漂过一次：
      // 主角的 `stopOn` 带 `!attacking`，这里没有。现在只剩参数装配。
      //
      // `attacking: false` 是**刻意保持现状**，不是漏传：假人徒手挥砍时 Core 锁移速、
      // 腿停在最后一步，与主角「攻击期保持站距」不是同一件事。要统一就传
      // `s.attackPhase !== 'idle'`，但那会让挥砍时的腿并拢 —— 属行为变更，单独一刀。
      const drive: GaitDrive = projectGaitDrive(
        s.gaitPhase, s.stride, gaitSpeed, gaitVX, gaitVZ, gaitYaw,
      );

      // ---- v9s.43 · 换向融合（与主角同构）----
      // 假人在 KEEP DIST / FOLLOW 里频繁「够近了退、拉开了进」，硬符号换向时
      // 整条腿位会一帧镜像过去 —— 站在近处的陪练最容易被看到抽腿。
      //
      // 保留手写而不接 `stepTurnBlend`：后者带 `gaitCfg.dirSignDebounce`（配置 0.1s）
      // 那层去抖，接上等于让假人的换向比现在慢 0.1s —— 那是行为变更，不是复用。
      const flipSec = Math.max(0, gaitCfg.dirFlipSec ?? 0);
      if (flipSec > 0) {
        dirDriveF = slewDirSign(dirDriveF, localForward >= 0 ? 1 : -1, frameDt, flipSec);
        dirDriveR = slewDirSign(dirDriveR, localRight >= 0 ? 1 : -1, frameDt, flipSec);
      } else {
        dirDriveF = localForward >= 0 ? 1 : -1;
        dirDriveR = localRight >= 0 ? 1 : -1;
      }

      // v0.9.310：相位与真实驱动同源（Core 已经在减速期把相位推到跨步极值），
      // 表现层不再自己插值 —— 双重扫相会让脚多走半步。
      //
      // 返回值里的 `gaitPose` 就是原来那次 `solveGait(gaitInput)` —— 共享状态机内部
      // 用同一组量（`drive` + `dirF/R` + `stanceW=0`）解算，逐位等价。
      const { inStop, gaitPose: gait } = stepStopSettle(stopS, {
        dt: frameDt,
        attacking: false,
        speed,
        knockActive,
        realDrive: drive,
        drive,
        cfg: gaitCfg,
        moveSpeed: referenceSpeed,
        legLength: v.legLength,
        gaitPhase: s.gaitPhase,
        // 假人没有「Core 自己把相位扫到并拢点」那套（`gaitStandT`），恒不接管
        corePhase: s.gaitPhase,
        coreStanding: false,
        stride: s.stride,
        velX: s.velocity.x,
        velZ: s.velocity.z,
        grounded: true,
        dirF: dirDriveF,
        dirR: dirDriveR,
      });

      // v0.9.310：停步惯性整套删除（与主角同构）—— 停步只由 Core 的相位预判负责，
      // 表现层不再推身体 / 前脚 / 骨盆，避免三段运动叠在一起读作「腿晃」。
      const stopBodyX = 0;
      const stopBodyZ = 0;
      const stopBodyDip = 0;
      const stopChest = 0;

      legR.root.rotation.x = gait.legR.pitchX;
      legL.root.rotation.x = gait.legL.pitchX;
      legR.root.rotation.z = gait.legR.rollZ;
      legL.root.rotation.z = gait.legL.rollZ;
      legR.joint.rotation.x = gait.legR.kneeX;
      legL.joint.rotation.x = gait.legL.kneeX;
      // v9s.135：三个轴一起写死。原来只写 x，y / z 留给下面的「手臂回正」
      // （`pitchInModelSpace` 是 `premultiply`，分解回欧拉后会在 y / z 上留下残余），
      // 而 y / z 没有任何一层复位 → 每帧叠一点，深体态的手会慢慢歪出去、来回摆。
      armR.root.rotation.set(gait.armR, 0, 0);
      armL.root.rotation.set(gait.armL, 0, 0);
      // v8g：肘朝身前折（负号），修「反关节」
      armR.joint.rotation.x = -0.18;
      armL.joint.rotation.x = -0.18;
      // 骨盆起伏 / 重心转移 / 侧倾统一驱动上下半身；程序化身体侧倾在受击时减半。
      // v0.9.292：写**语义增量**（零 = 站姿），髋高由 `flushPelvis` 从基准带进来 ——
      // 这里再写 `legLen + …` 就是第二个基准（主角改造前正是这么写的）。
      hipsP.x = gait.pelvisX;
      hipsP.y = gait.pelvisY;
      // v9q：惯性位移不写在这里（IK 基准之前），改到下方 captureIKBase 之后叠加
      hipsP.z = 0;
      pelvis.rotation.z = gait.pelvisRoll;
      upper.rotation.z = gait.sideLean * (pose.intensity > 0 ? 0.4 : 1);

      // 步态写完立刻落一次：`captureIKBase` 要拿「含步态起伏」的骨盆当基准，
      // 而基准之后的增量（停步惯性 / 体态 / 惯性倾斜 / 受击）走第二次 `flushPelvis`。
      flushPelvis(pelvisNodes, pelvisAccum);

      // ---- v8g：IK 基准 + 惯性分层（与主角完全同构）----
      // 基准 = 步态刚写完、还没被受击 / 惯性层推走的骨盆 / 下盘；末尾 IK 把差值
      // 吸收进髋膝角，假人被打得后仰 / 后坐时脚仍踩在原地。
      const ikBase = captureIKBase(pelvis, lower);
      // v9s：与主角同构的停步惯性 IK 重做。
      //  - 停步期间把 IK 权重临时提到 1：默认 0.9 会让下沉留下约 10% 残差（脚穿地）；
      //  - lower 不再反向补偿：它随 pelvis 一起被惯性带走，上下半身同步（修「分离」），
      //    脚由 applyFootIK 用上面捕获的「未位移未下沉」锚点精确拉回；
      //  - IK 关闭时退回等量反向补偿，脚不滑也不穿地（A/B 降级路径）。
      const ikCfg = inStop && ikConfig.enabled ? { ...ikConfig, weight: 1 } : ikConfig;
      const ikWStop = ikCfg.enabled && ikCfg.weight > 0 ? clamp(ikCfg.weight, 0, 1) : 0;
      // 垂直下沉单独补偿：hip 随骨盆变低后，原脚位锚点相对 hip 超出腿的臂展，
      // IK 解会被 clamped，脚仍会穿地。lower 等量抬回 = 不跟随下沉的 IK 辅助基准。
      // v0.9.292：这三笔 + 下面三个策略块全部交给 `applyPelvisOffset` ——
      // 「用 IK 吸收还是用下盘兜底」是驱动层的决定，不再由每个写点手抄 `(1 − ikW)`。
      // `free`：这一笔可能大过腿的射程，下盘不跟随、整笔补回，剩下的水平差交给 IK。
      applyPelvisOffset(pelvisAccum, stopBodyX, -stopBodyDip, stopBodyZ, ikWStop, 'free');
      // v0.9.293：驼背体型的**常驻屈膝**（与主角 `1.5` 段同一笔）：骨盆整体下沉，
      // 足部 IK 把脚钉回地面，膝盖就被「压」出一个固定前屈角。
      // 不写膝角：IK 已经知道脚该在哪，写死角度反而会跟步态打架。
      if (kneeSink > 0) applyPelvisOffset(pelvisAccum, 0, -kneeSink * pelvisScale, 0, ikWStop);
      // v9s.64 基础体态 · 骨盆升降 / 后坐（必须在 captureIKBase 之后：
      //   锚点要取「还没被体态推走」的脚位，IK 才会把抬 / 沉反解成屈膝）。
      if (posture && ((posture.pelvisLift ?? 0) !== 0 || (posture.pelvisDrop ?? 0) !== 0
        || (posture.pelvisBack ?? 0) !== 0)) {
        // `* pelvisScale`：这三笔是 `voxel.style.posture` 的配置米（按标准体型调的）。
        // 水平走 `ride`（上下半身一起后坐），垂直走 `follow`（IK 接管时压出屈膝）。
        const lift = ((posture.pelvisLift ?? 0) - (posture.pelvisDrop ?? 0)) * pelvisScale;
        applyPelvisOffset(
          pelvisAccum, 0, lift, -(posture.pelvisBack ?? 0) * pelvisScale, ikWStop, 'follow', 'ride',
        );
      }
      if (leanCfg) {
        const dt = Math.max(1 / 240, Math.min(frameDt, 0.1));
        const fx = Math.sin(s.bodyYaw);
        const fz = Math.cos(s.bodyYaw);
        const ax = clamp((s.velocity.x - prevVx) / dt, -60, 60);
        const az = clamp((s.velocity.z - prevVz) / dt, -60, 60);
        // v0.9.383：与主角同构 —— 前后 / 左右是同一个世界加速度矢量的两个投影
        // （`anim/lean-axis.ts`）。旧版侧倾吃 `turnRate × speed` 标量，是「轴不统一」的另一半。
        const axes = leanAxes(ax, az, s.bodyYaw);
        const maxF = (leanCfg.maxForwardDeg * Math.PI) / 180;
        const maxS = (leanCfg.maxSideDeg * Math.PI) / 180;
        const k = 1 - Math.exp(-Math.max(0, leanCfg.smoothing) * dt);
        leanF += (clamp(axes.along * leanCfg.accelGain, -maxF, maxF) - leanF) * k;
        leanS += (clamp(-axes.lat * leanCfg.sideAccelGain, -maxS, maxS) - leanS) * k;
        const crouchRate = Number.isFinite(leanCfg.crouchSmoothing) ? leanCfg.crouchSmoothing : 8;
        crouchSmooth += (clamp(speed / Math.max(referenceSpeed, 1e-6), 0, 1) - crouchSmooth)
          * (1 - Math.exp(-Math.max(0, crouchRate) * dt));
        const inertia = solveInertiaPose(
          {
            leanForward: leanF, leanSide: leanS,
            // 与真骨架同一套形状：按绝对速度给（假人只做背景氛围，不参与 IK）。
            crouchW: moveCrouchWeight(crouchSmooth * Math.max(referenceSpeed, 1e-6), leanCfg),
            legLen,
          }, leanCfg,
        );
        // 上身保留完整惯性倾斜；盆骨只带小比例 + 小幅重心平移 + 移动略微下沉
        // v9p：停步惯性让上身跟着微微前倾，随脉冲两端归零
        upper.rotation.x += leanF + stopChest;
        // v0.9.381：侧倾吃 `upperRoll` 而不是 `leanS` —— 与主角同构
        // （`pelvisRoll + upperRoll = leanSide`，总倾角守恒）。假人没有低通状态，
        // `cohesion` 缺省 0，即「腰上折」那一半。
        upper.rotation.z += inertia.upperRoll;
        pelvis.rotation.x += inertia.pelvisPitch;
        pelvis.rotation.z += inertia.pelvisRoll;
        // v0.9.384：与主角同构 —— 过弯时腿整体外展（脚比髋走的圆大）。
        // 假人不跑足 IK，所以这里连「外展会抬脚」都不必补：腿是纯 FK 摆的。
        const legLeanGain = leanCfg.leanLegGain ?? 0;
        if (Math.abs(legLeanGain) > 1e-9) {
          const splay = leanS * legLeanGain;
          legR.root.rotation.z += splay;
          legL.root.rotation.z += splay;
        }
        // 只有**垂直**那一项要乘系数：`inertia.crouch` 的满额是 `lean.moveCrouchM`（配置米），
        // 而 `pelvisX/Z` 是倾斜角乘身高的几何量（倾角不变、位移自然随身体变高）。
        applyPelvisOffset(
          pelvisAccum, inertia.pelvisX, -inertia.crouch * pelvisScale, inertia.pelvisZ,
          ikWStop, 'follow', 'ride',
        );
      }
      prevVx = s.velocity.x;
      prevVz = s.velocity.z;
      prevYaw = s.bodyYaw;

      // v8f 分层受击：上半身绕腰反应（幅度大）、骨盆后坐 + 小幅重心偏离 + 下沉、
      // 两腿屈膝吸收冲击。与主角逐项一致，仅少了 hipYaw（假人不做下盘带转）。
      upper.rotation.x += pose.upperPitch;
      upper.rotation.z += pose.upperRoll;
      // v9s.x：腰段只吃 waistYaw，胸段（chest）相对再吃 chestYaw —— 累加仍等于总扭转
      // upperYaw，但腰转得少、头肩转得多，侧身重击不再整块刚性转。
      upper.rotation.y += pose.waistYaw;
      chest.rotation.y += pose.chestYaw;
      // v8g：与主角同款位移限幅，避免大剑重击（knock）把假人上半身推离骨盆 / 腿
      const us = clamp(Number.isFinite(hurtCfg.upperShiftScale) ? hurtCfg.upperShiftScale : 1, 0, 1);
      const um = Number.isFinite(hurtCfg.maxUpperShift)
        ? Math.max(0, hurtCfg.maxUpperShift) : Number.POSITIVE_INFINITY;
      upper.position.x += clamp(pose.upperShiftX * us, -um, um);
      upper.position.z += clamp(pose.upperShiftZ * us, -um, um);
      // v0.9.292：骨盆这三笔进语义通道（`* pelvisScale` —— `comShift` / `drop` 都是
      // 按标准体型调的配置米，换体型要等比）。与主角调同一个函数，别再各写一份。
      applyHurtPelvis(pelvisAccum, hipsP, pose, sideYaw, hurtCfg.lowerScale, pelvisScale);
      legR.joint.rotation.x += pose.knee;
      legL.joint.rotation.x += pose.knee;
      legR.root.rotation.x -= pose.hip;
      legL.root.rotation.x -= pose.hip;
      // 手臂左右不对称：命中侧多甩开、对侧收拢护住（base + 半幅 asym）
      armR.root.rotation.x += pose.arm + pose.armAsym * 0.5;
      armL.root.rotation.x += pose.arm * 0.8 - pose.armAsym * 0.5;

      // v9s.64 基础体态 · 躯干与头。放在受击层之后、挥砍弧之前：
      //   ・受击是「叠在体态之上」的瞬时反应（老人被打也是弓着背挨），所以后写会覆盖前值 ——
      //     这里用 += 追加，两者自然共存；
      //   ・挥砍弧读的是手臂绝对角，体态写在前才不会让它少算一个基准俯仰。
      //
      // v0.9.293：`hunch` / `kneeSink` 也在这里吃 —— 这两个键以前**只有主角认**，
      // 假人拿到同一份 `view.voxel.style` 却静默丢掉（老头陪练因此不驼背、也不屈膝，
      // 比老头主角挺拔一截）。同一份配置在两套骨架上语义不一致，属于「配置在撒谎」。
      if (posture || hunch > 0) {
        const headLift = posture?.headLift ?? 0;
        upper.rotation.x += posturePitch + hunch;
        // v9s.135：**绝对写**，不能 `-=`。`headPivot.rotation.x` 与 `upper` 不同 ——
        // 上面那段复位只清了 pelvis / upper / lower，头没有复位人。`-=` 于是每帧再减一次：
        // 深体态（pitch 0.72 + waist 0.24）× headLift 1.12 = 1.075 rad/帧，
        // 站着不动两秒头就绕 pitch 轴转了 20 圈（实测 −60 → −189 rad）。
        // 驼背那 0.55 的抬头是**独立一笔**（主角同款），不乘 `headLift`。
        headPivot.rotation.x = -posturePitch * headLift - hunch * 0.55;
        // 同理绝对写：`position.z` 不在帧首复位清单里，`+=` 会每帧叠 3cm，十秒飞出画面。
        headPivot.position.z = (posture?.headReach ?? 0) + hunch * 0.10;
        headPivot.position.y = headBaseY - chestPivotY - (posture?.neckDrop ?? 0);
        // 手臂回正（与主角同一个旋钮）：假人没有脊柱分段，`upper.rotation.x` 就是
        // 手臂实际吃到的俯仰 —— 但它是 `posturePitch + hunch` 两笔，只减 `posturePitch`
        // 会漏掉驼背那一截（v0.9.311 与主角同口径：补偿量 = 手臂实际继承的全部前倾）。
        // v0.9.311：假人没有待机手臂姿态 / 持械 IK，静止时手臂完全沿躯干
        // （实测 51.6°），同一个比例补完仍偏 26°。`armDropDummy` 让配置把两副
        // 骨架的「垂手」标到同一视觉，缺省沿用 `armDrop`。
        const armDrop = posture?.armDropDummy ?? posture?.armDrop ?? 0;
        const armBase = posturePitch + hunch;
        if (armDrop > 0 && armBase > 0) {
          const back = armBase * armDrop;
          // v9s.66：在**模型空间**里往回压。局部 X 只在「躯干没偏航」时才指向角色左右，
          // 假人的胸随下盘带转之后局部 X 已经歪了，直接 -= 会变成斜着掰手臂。
          pitchInModelSpace(armR.root, root, -back);
          pitchInModelSpace(armL.root, root, -back);
        }
      }
      // v9x：受击头部甩动（与主角同构）：headPivot 已在复位块清零，这里叠加当前帧受击量，
      // 打头时颈部朝来向甩动最明显；放在体态写完头之后，不被上面的绝对写入覆盖。
      headPivot.rotation.x += pose.headPitch;
      // yaw 留到朝向补偿之后叠加 —— 那里是绝对赋值，写在这里会被覆盖（v9x 甩头失效根因）。

      // 受击僵直时压过挥砍姿态：后仰 + 红闪优先，攻击弧隐藏
      if (s.attackPhase !== 'idle' && pose.intensity === 0) {
        const p = s.attackProgress;
        const swing = p < 0.34
          ? -1
          : p < 0.68
            ? -1 + ((p - 0.34) / 0.34) * 2
            : Math.max(0, 1 - (p - 0.68) / 0.32);
        const back = Math.max(0, -swing);
        const forth = Math.max(0, swing);
        armL.root.rotation.x = -1.7 * back + 1.25 * forth;
        armL.joint.rotation.x = -(0.25 + back * 0.45);
        upper.rotation.y = -0.28 * swing;
      }

      // v9o：胸随下盘带转（比下盘少），与主角同构；头部反向补偿，仍朝 Core 的 headYaw。
      // 放在所有 upper 姿态写入之后、IK 之前（IK 只读 pelvis / lower，不受影响）。
      const chestYaw = chestYawFromHip(
        sideYaw, gaitCfg.chestYawScale, gaitCfg.chestYawMaxDeg,
      );
      // 步态的「胸随下盘带转」仍写 upper（v9o 既有行为与测试契约，不随本次骨架调整改）；
      // 受击的胸段补偿单独写 chest.rotation.y，见上方 applyHurt 块。
      upper.rotation.y += chestYaw;
      headPivot.rotation.y = ((s.headYaw - s.bodyYaw - chestYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      // v9x：受击甩头 yaw 在所有绝对赋值之后再叠加，避免被上面的朝向补偿覆盖。
      headPivot.rotation.y += pose.headYaw;

      // 4) v8g 足部 IK 锚定：与主角同一套解算器，放在所有姿态层之后。
      //    enabled=false / 未传配置时整层跳过，精确回到旧 FK 姿态。
      //    v0.9.292：IK 之前把增量落一次 —— 它之后只剩 IK 自己的物理修正（`pelvisDrop` /
      //    关 IK 回正），那两笔只活一帧、不进语义量（`rig/apply.ts` 的口径）。
      flushPelvis(pelvisNodes, pelvisAccum);
      lastIK = applyFootIK({
        root, pelvis, lower,
        limbs: ikLimbs,
        base: ikBase,
        // v0.9.293：**静态屈膝不受单帧限幅**（与主角 v0.9.290 同一条）。
        // `maxCorrectionDeg` 是防抖的：FK 每帧从基准重来，IK 只允许改这么多。
        // 但 `kneeSink` / `posture.pelvisDrop` 是**姿态** —— 骨盆被压下去 d，
        // 腿必须弯 `2·acos(1−d/L)` 才能把脚留在地上；老头腿长 0.74、沉 9cm 时约 57°，
        // 一旦体态再深一点就超过缺省 70°，每帧差几度、脚稳定陷进地里，
        // 而且看起来「IK 明明开着」（`ikOverReach = 0`、`ikWeight = 1`）—— 蛙人就是这么撞的。
        cfg: (kneeSink > 0 || (posture?.pelvisDrop ?? 0) > 0)
          ? { ...ikCfg, maxCorrectionDeg: 180 }
          : ikCfg,
        grounded: true,
        attacking: s.attackPhase !== 'idle',
        groundY: s.position?.y,
        // v0.9.343：与主角同一套下沉预算 —— 姿态层（体态 / 驼背屈膝 / 惯性 / 受击）
        // 这一帧已经沉了多少，就从解算器的额度里先扣掉，两个来源不各沉一份。
        dtSec: frameDt,
        dropState: ikDropState,
        pelvisDropBudgetM: pelvisDropBudget(pelvisAccum, ikCfg.enabled ? (ikCfg.pelvisDropM ?? 0) : 0),
      });
      // v0.9.309：IK 会再动一次骨盆 → 父链变了，头必须在这之后重新摆平。
      levelHead();
    },
    ik(): IKDiagnostics {
      return lastIK;
    },
    skin: bodySkin,
    dispose(): void {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          const m = obj.material;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m.dispose();
        }
      });
    },
  };
}
