/**
 * `voxel-rig` 的契约类型（对外 API + 内部结构）。
 *
 * 从 `voxel-rig.ts` 抽出（2026-11-15）：那个文件是「装配 + 逐帧流水线」，6000+ 行里
 * 有 400 行纯声明，读代码时先撞一堵类型墙。类型不依赖运行时，单列一文件也便于
 * 外部（wardrobe / scene-view-types / fighter-rig）只引契约、不引实现。
 *
 * 改这里 = 改契约：`VoxelRig` 的方法签名被 three-scene / wardrobe / 20+ 测试直接使用。
 */

import * as THREE from 'three';
import type {
  CharacterState, CombatState, HurtState, LinkState, TurnInPlaceState, WeaponId,
} from '../core';
import type { BalanceResult } from './balance';
import type { HurtPose } from './hurt-pose';
import type { SkinMergeResult } from './skin-merge';
import type { IKDiagnostics } from './rig-ik';
import type { ProbeReport } from './anim-probe';
import type { ChainFrame } from './pose-frames';
import type { StageRecorder, StageReport } from './anim-stages';
import type { LayerKind, LayerStage } from './anim/layers';
import type { StretchPose } from './limb-stretch';
import type { ClipMark, MarkSweepDebug } from '../core';

/**
 * v0.9.333 · 一帧里跨过的剪辑标记（队列元素）。
 *
 * `track` 区分进度口径：`combat` = 连击剪辑（按 `posePhaseU`），
 * `link` = 派生招剪辑（按 `link.progress`）。两者可能同帧各出一条。
 */
export type FiredMark = ClipMark & { track: 'combat' | 'link' };


export type VoxelRig = {
  group: THREE.Group;
  /** v9s.112：合批后的身体蒙皮（持械陪练断肢要按段隐藏 / 烘残块）；`skinMerge:false` 时为 null。 */
  skin: SkinMergeResult | null;
  /** 步态、握持、朝向与受击完全由 Core 状态驱动；frameDt 仅用于表现层惯性倾斜的平滑。
   *  channeling = 法杖是否正在引导奥术飞弹（v7c #12），用于叠加举杖 / 法球发光姿态。
   *  coreTime = Core 的 world.time（可选）：落地缓冲脉冲用它计时，暂停 / 时间缩放 / 单步
   *  都与逻辑同步；不传时（单测）退化为按 frameDt 累加的本地时间。 */
  update(
    c: CharacterState, combat: CombatState, hurt: HurtState, frameDt: number,
    channeling?: boolean, coreTime?: number, link?: LinkState,
    turn?: TurnInPlaceState,
  ): void;
  /**
   * 设某一层的权重（ADR-013 §4.3）。**层没有开关，只有权重**：
   * `0` = 本层不执行（下层结果原样通过，不需要任何「补偿」），`1` = 全量。
   *
   * 调试面板「关掉一层看效果」用它 —— 以前要这么做只能改代码。
   * 未知 id 立刻抛，拼错名字不该静默无效。
   */
  setLayerWeight(id: string, w: number): void;
  /** 全部层的当前权重（调试 / 面板 / 验收）。 */
  layerWeights(): Record<string, number>;
  /**
   * v0.9.332 · 每层的**分类**（`stage` = 语义层 / 驱动层，`kind` = 移动 / 动作 / 叠加）。
   *
   * 只读元数据、不参与执行。存在的理由是「权重对驱动层没有意义」这件事需要能被程序读到：
   * 给 `2.88 balance` 拖 0.5 不是「关掉一半动作」，而是「重心修正算一半」——
   * 面板 / 脚本据此过滤，才不会把两类东西混在一起做 A/B。
   */
  layerStages(): Record<string, { stage: LayerStage; kind?: LayerKind }>;
  /**
   * v0.9.335 · 挂点约束读数（`6.6 socket`）。
   *
   * `rule` = 当前武器解析出的规则，`w` = 本帧有没有真的接管（`free` / 收纳中 /
   * 躯干退化时为 0），`devDeg` = 解完之后世界朝向与目标的夹角。
   * 验收断言 `devDeg ≈ 0` 且 `w = 1` —— 这是「弓不歪」唯一的机器可读证据。
   */
  socketDebug(): { rule: string; w: number; devDeg: number; target: boolean };
  /**
   * v0.9.333 · 取走本帧跨过的**剪辑标记**（队列，取走即清空）。
   *
   * 这是动画层与角色逻辑之间**唯一**的接触面：返回 `{ track, t, name, value }`，
   * 全是数值和字符串，没有回调、没有模块引用。消费者（技能 / 音效）按名字前缀认领，
   * 认领表在消费者自己那边 —— 所以数据里加一个没人认领的标记不会触发任何逻辑。
   *
   * 位置语义见 `core/clip-marks.ts`：`t` 是**归一化剪辑时间**，不是秒。
   */
  takeClipMarks(): FiredMark[];
  /** 两条扫掠轨迹的诊断（游标 / 投递 / 因未认领而丢弃 / 最近几条）。 */
  clipMarkDebug(): {
    combat: MarkSweepDebug;
    link: MarkSweepDebug;
    /** 队列上限溢出条数（>0 说明有标记一直没人取走） */
    overflow: number;
  };
  /**
   * v0.9.370 · 「只留朝向」调试开关（手感面板的那个按钮）。
   *
   * 打开后：动作剪辑层全部淡出（combat / hurt / land / step / shoulder…），
   * 步态驱动力归零、相位冻结在一个固定姿态（一脚前一脚后），
   * 只留 `bodyYaw` / `headYaw` / `hipYaw`（含底盘 lag）/ `lean` 惯性这几条叠加链。
   *
   * 用途是**看逻辑层本身连不连续**：没有摆腿的快频噪声掩盖，`hipYaw` 的
   * 一阶平滑、底盘 45° 夹紧后的滑动、`lean` 的速度/加速度响应都会被放大到看得见。
   * 关掉时按各层**进开关前的权重**恢复（不是一律 1），所以它不会把别的 A/B 弄乱。
   */
  setPoseOnly(on: boolean): void;
  /** 当前开关状态（面板按钮的显示用）。 */
  poseOnlyEnabled(): boolean;
  /** 表现层诊断读数（弧度），供实验台观测，不进入 Core / 快照。
   *  v9s.93：worldAx/worldAz 是世界空间平滑加速度矢量（惯性本体，与朝向解耦）。 */
  lean(): { forward: number; side: number; worldAx: number; worldAz: number };
  /** v8c：跳跃 / 落地缓冲脉冲的实时读数（纯表现，不进 Core）。 */
  landing(): {
    /** 当前脉冲强度 0..1（0 = 无缓冲） */
    pulse: number;
    /** 剩余时长（秒） */
    remaining: number;
    kind: 'none' | 'land' | 'jump';
    /** 触发落地时读到的落地前垂直速度（m/s，负 = 下落） */
    impactVy: number;
  };
  /** v9s.55：本帧待机斜跨站姿读数（权重 / 前脚 / 下沉 / 侧移）。 */
  idleStance(): { weight: number; frontLeft: boolean; sink: number; shift: number };
  /** v8c：攻击姿态混合系数 0..1（0 = 完全由步态 / 静止基准接管）。 */
  attackBlend(): number;
  /** v8d：两个下半身权重与本帧攻击等效驱动读数，供验收「权重是否真的生效」。 */
  attackWeights(): {
    gaitScale: number;
    attackLegWeight: number;
    /** 本帧喂给 solveGait 的等效速度（>0 才会解算出姿态，Core 锁速时为 0 是旧 bug） */
    driveSpeed: number;
    /** 本帧喂给 solveGait 的相位 */
    stridePhase: number;
    /** v9s.41：本段跨步的起始相位（连段时接上一段停下的相位）/ 单调步序（奇偶决定哪条腿领先） */
    strideBase: number;
    stepIndex: number;
  };
  /** v8f：本帧分层受击姿态的诊断读数（不进 Core / 快照）。 */
  hurt(): HurtPose;
  /** v8g：本帧足部 IK 锚定读数（是否生效 / 权重 / 钳制数 / 钉地残差）。 */
  ik(): IKDiagnostics;
  /** v9s.22：本帧四肢 squash & stretch 读数（1 = 原长），含命中脉冲强度。 */
  stretch(): StretchPose & { impact: number };
  /** v9s.22：副手握持读数（目标距离 / 实际采用的握点位置 / 解出的角度），调试用。 */
  gripDebug(): {
    active: boolean; dist: number; gy: number; pitch: number; joint: number;
    /** v9s.24：本帧实际生效的握持权重（1 = 握死，<1 = 够不到而虚握） */
    grip: number;
  };
  /**
   * v0.9.394：手动给腕部一个旋前角（绕前臂长轴，rad）。
   *
   * 只给调试 / 测试用 —— 正常流程恒 0（通道已开、驱动未接）。实机上拨一个角度，
   * 可以直接看「手掌转了，武器跟不跟」，这是判断 `endTwist` 能否取代 `bladeTwist`
   * 所需的观感对照。
   */
  setWristSpin(rad: number): void;
  /**
   * v0.9.395：手动给「武器相对手掌的俯仰」一个偏置（rad，绕握把局部 +X）。
   *
   * 只给调试 / 测试用 —— 正常流程恒 0。实机上拨一个角度可以直接看「刀尖往前压 /
   * 往后抬」是不是想要的东西；数据侧对应剪辑通道 `bladeTilt`（副手 `bladeTiltOff`）。
   */
  setGripTilt(rad: number): void;
  /**
   * v9s.24：武器相对手的自由度读数（腕部滞后角）。
   * 验收「剑不再焊在前臂延长线上」：快速挥击时 wristPitch 应明显非零并在收势时反向。
   */
  /** v9s.218：smearLen = 本帧刀身背风面最大拉伸量（m），验收漫画速度拖影是否真的抹开 */
  /**
   * v0.9.394：`wristSpin` = 绕**前臂长轴**的自转（旋前 / 旋后），开通道后暂恒 0。
   * 与 `wristTwist`（绕局部 Z 的横甩）不是同一个轴 —— 三轴齐全才是「7 自由度」的腕。
   */
  /** v9s.218：smearLen = 本帧刀身背风面最大拉伸量（m），验收漫画速度拖影是否真的抹开 */
  weaponDebug(): { wristPitch: number; wristTwist: number; tipLagDeg: number; smearLen: number };
  /**
   * v0.9.394：腕第 3 轴的当前值（rad）。
   *
   * 不并进 `weaponDebug`：那一支是逐帧对拍的行为读数，加字段就会让 golden 的
   * hash 变；这一轴目前恒 0，与姿态无关，属于诊断。
   */
  wristSpinDebug(): number;
  /**
   * v0.9.397：主手挂点「链俯仰」的口径对照（诊断）。
   *
   * `e` 是剪辑目标仰角；`chainOld`（躯干/肩/肘欧拉分量和）与 `chainNew`（腕世界俯仰）
   * 是两种补偿口径；`actual` 是从刃根/刃尖现量的剑身世界仰角。
   * **误差 = actual − e**，这就是「躯干欧拉分量被下游当几何量消费」的代价。
   */
  bladeSolveDebug(): {
    mode: 'euler' | 'quad';
    e: number; chainOld: number; chainNew: number; actual: number;
  };
  /** v0.9.397：切换链俯仰口径（量完再定默认值）。 */
  setBladeSolveMode(m: 'euler' | 'quad'): void;
  /**
   * v0.9.291：手的地面约束读数（`rig/hand-floor.ts`）。
   *
   * `lowest*` 是**修正前**的最低点（世界 y；减去 root 高度就是「离地多少」），
   * `lift*` 是为了不穿地抬了多少米。标准体型应当恒为 0 ——
   * 非零就说明这条约束在替某个姿态擦屁股。
   */
  handFloorDebug(): {
    engaged: boolean; liftR: number; liftL: number; lowestR: number; lowestL: number;
  };
  /**
   * v9s.23：本帧挥击姿态读数（段号 / 段类型 / 躯干三轴 / 两肩位置）。
   * 供验收「段 1 从右到左、段 2 从左到右、段 3 举顶下劈」与「肩真的在动」。
   */
  swingDebug(): {
    seg: number;
    kind: string;
    /** v9s.28：本段的主挥手（双持段 2 是左手）。验收扫角必须按这只手取刃身。 */
    lead: 'R' | 'L';
    yaw: number;
    /** v9s.26：整体带转 / 整圈旋转 / 两者之和（= root.rotation.y） */
    rootYaw: number;
    spinYaw: number;
    rootTurn: number;
    pitch: number;
    roll: number;
    strike: number;
    /**
     * v9s.55：战斗姿态权重 0..1。剑身三通道（仰角 / 外撇 / 滚转）与整体带转都按它
     * 缩放，所以「过渡帧」量出来的刃身角度是混合值 —— 测稳态幅度要先按它筛帧。
     */
    poseW: number;
    /** v9s.29：刃面滚转（主/副）与刃身外撇（主/副），验收「刃口是否迎着挥击方向」 */
    bladeTwist: number;
    bladeTwistOff: number;
    bladeYaw: number;
    bladeYawOff: number;
    shoulderR: { x: number; y: number; z: number };
    shoulderL: { x: number; y: number; z: number };
    /** v9s.129：本帧实际采样的派生招剪辑（'' = 未走剪辑路径） */
    linkKind: string;
    linkT: number;
    linkW: number;
    linkBladePitch: number | null;
    /** v9s.129：剑身仰角反解读数（wBlend / 目标仰角 e / 手臂链 chain / 挂点角） */
    blade: { wBlend: number; e: number; chain: number; mountX: number };
  };
  /**
   * v9s.93：武器收纳读数 —— `w`（0 = 在手 / 1 = 挂上）与武器原点在角色局部的实际位置。
   * 用来区分两类「看起来没动」：接敌判定没变（w 不动）还是插值写错了父链（w 动了、位置没动）。
   */
  sheathDebug(): {
    enabled: boolean;
    w: number;
    hasAnchor: boolean;
    /** v9s.94：抓握权重（0 = 手臂全 FK / 1 = 手钉在武器握点上） */
    grab: number;
    /** v9s.94：手到武器握点的世界距离（米）—— 抓握是否真的「抓住了」看这个 */
    gap: number;
    /**
     * v9s.106：挂载摆角（度，锚点局部，已乘上「收纳程度 × 速度」权重）。
     * 站定时必须精确为 0（不变式）；走动时应明显非零 —— 这是「武器有没有惯性」的唯一读数。
     */
    sway: { pitch: number; roll: number; w: number };
    local: { x: number; y: number; z: number };
  };
  /**
   * v9s.32：当前武器的持械待机姿态读数（权重 / 双臂偏移 / 躯干扭转 / 刀身仰角）。
   * 供 clip-lab 与自动化验收确认「换武器后上半身真的换了」。
   */
  stanceDebug(): {
    weapon: WeaponId;
    weight: number;
    armR: { pitch: number; yaw: number; roll: number; elbow: number };
    armL: { pitch: number; yaw: number; roll: number; elbow: number };
    torsoYaw: number;
    torsoPitch: number;
    bladePitchDeg: number;
    bladePitchOffDeg: number;
    armSwing: number;
  };
  /**
   * v9s.28：clip-lab 专用 —— 把剪辑时间轴固定到 t（0..1），绕过 `swingCurve(progress)`。
   * 传 null 恢复正常映射。正常游玩不会被调用。
   */
  setClipT(t: number | null): void;
  /** 下盘相对身体的连续偏航（v8b），供验收「引导/后退时跨朝向不跳变」。 */
  hipYaw(): number;  /** v9n：停步收相进度（-1 = 未接管）与本帧双腿姿态，供浏览器验收过渡是否平滑。
   *  v9o 追加 chestYaw / speed；v9q 追加 gaitSpeed（= velocity + 击退冲量，步态实际驱动）；
   *  v9r 追加 stopDip（骨盆惯性下沉量，验收「骨盆跟着沉、脚不跟着沉」）。 */
  /** v9s.33：动态平衡读数（COM / 捕获点 / 支撑余量 / 综合分）；未开启时为 null */
  balanceDebug(): (BalanceResult & { shift?: number; latDeficit?: number; lateralFf?: number }) | null;
  /** v9s.33：脊柱分段读数（腰 / 中间各级 / 胸 / 颈）；未开启时为 null */
  spineDebug(): {
    enabled: boolean; segments: number;
    waistYaw: number; midYaw: number; chestYaw: number; totalYaw: number;
    totalPitch: number; totalLean: number; neckPitch: number; leak: number;
    /**
     * 动画层的意图（`AnimPose.torso` 容器）。与上面三个 `total*`（各段之和的落地值）
     * 恒等是设计约束 —— 不等说明有一段没落地，或被别的代码改过。
     */
    intent: { x: number; y: number; z: number; waist: number };
    /**
     * 来源账本（`trace` 未打开时是**空数组而不是 null**：面板要能区分
     * 「这一帧没人写躯干」和「账本没开」，否则空列表会被读成前者）。
     */
    trace: { tag: string; x: number; y: number; z: number; w: number }[];
  } | null;
  /**
   * v9s.64：基础体态读数（root 局部坐标，单位 m）。
   *
   * 用来回答「这个姿势还站得住吗」——`reach` 是髋→脚的距离除以腿长，
   * 两骨 IK 的可达上限就是 1.0；超过 1 说明腿已经被拉直，脚必然离地。
   * `headY < hipY` 才是真的「头比屁股低」；`headY` 只是低了但 `headZ` 没变大，
   * 读起来会是「缩脖子」而不是「探头」。
   */
  postureDebug(): {
    enabled: boolean; pitch: number; waist: number;
    hipY: number; headY: number; headZ: number; footY: number;
    reachR: number; reachL: number; headLowY: number;
  } | null;
  /**
   * v9s.x：体态随速度读数（所有体型可读，不受 postureDebug 的「有体态才返回」限制）。
   * `pitch` 是本帧真正写进 upper.rotation.x 的速度体态角（已过 keep 与预算裁剪），
   * 带符号：前进为正（前倾）、后退为负（后仰）、侧移/静止为 0。
   * `signedRatio` 是带符号前向速度比，`dir` 是其平滑后的方向（+1/−1），
   * `backScale` 是后退幅度系数；`speedRatio` 仍保留为速度模长比，便于对照。
   * v9s.93：`worldVx/worldVz` 是世界空间平滑速度矢量（惯性本体，与朝向解耦），
   * `smooth` 是它投影到当帧身体前向后的归一化比值；用于验证「转身即时重映射」。
   */
  speedPostureDebug(): {
    enabled: boolean; speedRatio: number; signedRatio: number; smooth: number;
    dir: number; weight: number; backScale: number;
    keep: number; room: number; wanted: number; pitch: number; clipped: boolean;
    /** v0.9.383：与朝向无关的幅度、身体两轴分量、写进 `torso.z` 的侧向那一笔 */
    mag: number; alongRatio: number; latRatio: number; side: number;
    worldVx: number; worldVz: number;
  };
  /**
   * v9s.34：躯干**总角**（腰 + 胸）。
   * 脊柱分段后 `upper.rotation` 只剩腰段（42% 在 `chest`），需要总角一律走这里。
   */
  torsoTotal(): { yaw: number; pitch: number; lean: number };
  gaitDebug(): {
    stopT: number; hipYaw: number; chestYaw: number; speed: number; gaitSpeed: number;
    /**
     * v0.9.369 · 底盘落后量（rad，`−lag`：负 = 下盘还留在身体后面）与「是否冻结」。
     * `chassisOff` 就是叠在 `hipYaw` 目标上的那个偏移，`chassisHeld` = 本帧没在追
     * （静止且没触发 turn-in-place，或移动/转身都没发生过）。
     */
    chassisOff: number; chassisHeld: boolean;
    /** v9p：停步惯性脉冲的前脚前伸量（rad）/ 身体前移量（m）/ 骨盆下沉量（m），未接管时为 0 */
    stopStep: number; stopShift: number; stopDip: number;
    /** v9s：停步偏差淡出系数（1=未消化，0=已归零）/ 原地转身踏步脉冲强度 */
    stopYawFade: number; turnStep: number;
    legRPitch: number; legRRoll: number; legLPitch: number; legLRoll: number;
    /** v9s.33：腿部被真实步态接管的比例（0 = 攻击姿态，1 = 完全真实步态） */
    legTakeover: number;
    /**
     * v9s.42：本帧真正喂给 solveGait 的相位（rad，未归一化，可能超出 0..TAU）。
     * 手感面板用它画 sin 曲线 —— 读 Core 的 `gaitPhase` 不行：攻击时 Core 锁移速、
     * 相位冻住，而这一段腿其实由 `attackGaitDrive` 的等效驱动在走。
     */
    phase: number;
    /** v9s.43：本帧的换向驱动符号（−1..1）。稳态恒为 ±1；换向途中经过 0，
     *  前后摆幅按 |该值| 淡出（0.16s 走完）。验收「换向不抽腿」直接读它。 */
    dirF: number; dirR: number;
    /** v9s.44：本帧下盘偏转目标（rad，相对身体）。hipYaw 是它的指数平滑结果。 */
    hipYawTarget: number;
    /** v9s.45：转身闸门状态 0..1（1 = 身体在转、下盘目标冻结）。验收「慢放不抖」读它。 */
    spin: number;
    /** v9s.55：待机斜跨（权重 / 前脚是否左 / 下沉 / 重心侧移 / 下半身偏转） */
    idleW: number; idleFrontLeft: boolean; idleSink: number; idleShift: number;
    idleHipYaw: number;
    /** v9s.76：前掌折角（rad，正 = 脚尖下压 / 脚跟抬起）。验收 heel-toe roll 读它。 */
    ballR: number; ballL: number;
    /**
     * v9s.76：两只脚（含鞋）的世界最低点 y。折角改的是几何，穿不穿地只能看这个 ——
     * 截图里黑靴子在黑背景上根本分不出「脚尖入地 1cm」。正常值应 ≈ 0（±5mm）。
     */
    footMinYR: number; footMinYL: number;
    /** v9s.155：落脚 IK 是否接管 / 本帧锚点最大水平修正（m） */
    footPlant: boolean; footPlantShift: number;
    /**
     * v0.9.282：本帧「脚归谁」的裁决（`rig/foot-owner.ts`）。
     *
     * `footPlant` / `turnFeet` 是**各自想不想**，「脚真的归谁」只有这一个字段。
     * 两组同时为真是会发生的帧（减速到 0 的路上），`footContested` 就是那几帧 ——
     * 想查「脚为什么抖」，先看这一对，而不是分别看两个布尔再自己推。
     */
    footOwner: 'turn' | 'plant' | 'none';
    footContested: boolean;
    /** v9s.158：是否在「停步接管」（刹车 → 预测停止点 → 收敛段） */
    footStop: boolean;
    /** 本帧落脚目标混合权重 0..1（诊断交接斜坡） */
    footPlantW: number;
    /** v9s.173：逐脚落脚权重（诊断：谁被钉着、权重多少） */
    plantWR: number; plantWL: number;
    /** v9s.x：本帧被「修正上限」截断的支撑脚数 / 截断前最大偏移（m） */
    footSlip: number; footSlipMax: number;
    /** v9s.x：本帧「真实位移速度」（含攻击前冲 / 击退），见 `prevBodyX` 的注释 */
    spNow: number;
    /** v9s.155：IK 层读数（是否跑 / 权重 / 被夹取的腿数 / 钉地残差 m / 够不着被收回多少 m） */
    ikActive: boolean; ikWeight: number; ikClamped: number; ikErr: number;
    ikOverReach: number;
    /**
     * v9s.x：本帧骨盆为「脚够不着」让出的高度（m）。0 = 没让（`ik.pelvisDropM` 关，
     * 或者这只脚本来就够得着）。上升 45/s、回正 6/s，两段都是时间常数。
     */
    ikPelvisDrop: number;
    /**
     * A8：本帧的下沉额度（m）。与 `ikPelvisDrop` 并排读才完整 ——
     * `ikPelvisDrop = 0` 而 `ikDropBudget = 0` 表示「姿态层这一帧已经沉满了」
     * （落地缓冲），不是「IK 没跑」。
     */
    ikDropBudget: number;
    /** v9s.x：上一帧落脚目标的世界水平坐标 [x, z]（逐脚）—— 与 `footSlip` 一起看「目标瞬变」 */
    footTargetR: [number, number]; footTargetL: [number, number];
    /** v9s.167：倒脚步读数（是否接管 / 两只脚落后角 deg / 摆动脚 / 步数 / clamp 次数） */
    turnFeet: boolean; turnFeetErr: [number, number]; turnFeetSwing: number;
    turnFeetStep: number; turnFeetClamped: number; turnFeetDeferred: number;
    /** v9s.x：本帧重心读数（米；shift 正 = 压向身体左侧，sink = 下沉） */
    turnFeetShift: number; turnFeetSink: number;
    /** v9s.x：本帧两只膝盖相对身体多转了多少（度，正 = 朝 +yaw） */
    turnFeetKnee: [number, number];
    /**
     * 接触状态机（第一版：**影子观测**，不驱动任何姿态）。
     *
     * `contactPhase` 是由「脚相对髋的几何」反解的相位，`phase` 是 Core 按里程推的相位。
     * 两者并排，用来量「相位说的」与「脚真的在哪」差多少 —— 差值就是滑脚 / 直腿的量化来源。
     */
    contactPhase: number;
    /** 当前支撑脚：**0 = 右 / 1 = 左**（与 `ikLimbs` 同序） */
    contactStance: number;
    /** 支撑脚相对髋的前向偏移（−1..1，+1 = 脚在髋前最远） */
    contactOff: number;
    /** 已经换了几次脚（与 Core 相位推进对照：绕了几圈 = 几步） */
    contactSteps: number;
    /** 归一化基准（m）：`off = 沿运动方向的脚-髋距离 / reach`，刻错了先看它 */
    contactReach: number;
    /** 两只脚相对髋沿运动方向的**米数**（0 = 右 / 1 = 左）—— `off` 的原始量 */
    contactFwdM: [number, number];
    /** 原始世界坐标：[右髋 x, 右髋 z, 右脚 x, 右脚 z] */
    contactRaw: [number, number, number, number];
  };
  /**
   * v0.9.379 · 步态相位的**影子推进**读数（迁移第一步，纯诊断）。
   *
   * `phase` = 表现层自己按「位移 / 步幅」推出来的相位（不含起步窗口与停步重置）；
   * `core` = 同一帧 Core 的 `gaitPhase`；`devFrames` / `devMax` 是累计偏差。
   * 稳态段应当恒 0 —— 不为 0 就说明接管前还有别的输入要搬。
   *
   * 与 `footDebug()` 同理：**不进 `gaitDebug()`**，否则逐帧对拍的四份 golden 全要重录。
   */
  phaseDebug(): { phase: number; core: number; devFrames: number; devMax: number };
  /**
   * v0.9.305 · 逐脚落脚点快照（索引 0 = **右**脚、1 = **左**脚）。
   *
   * 落脚点可视化（`gait-viz` 的「落脚点」开关）与「这只脚为什么不动」的排查读它：
   * `anchor` = 支撑相钉住的世界点；`target` = 本帧喂给 IK 的点；`step` = 跨步落点。
   * 故意不并进 `gaitDebug()`：那个对象是逐帧对拍的读数哈希，加字段要重录 golden。
   */
  footDebug(): Array<{
    anchorX: number; anchorY: number; anchorZ: number;
    targetX: number; targetZ: number;
    stepX: number; stepZ: number; stepU: number;
    settleU: number; grip: boolean; armed: boolean; planted: boolean;
    stance: boolean; weight: number; back: number;
  }>;
  /**
   * v0.9.374 · 「脚离地多少」这条链上的一次性读数（踝 / 髋 / 脚底 / 锚点 / 真实腿长）。
   *
   * 只回答「这只脚此刻在哪」，不回答「为什么」—— 配合 `footDebug()` 的 `anchorY`
   * 就能把「锚点被别人抬起来」与「解算没送到」分开。纯诊断，不进 `gaitDebug()`。
   */
  legHeightDebug(): {
    tipYR: number; tipYL: number;
    hipYR: number; hipYL: number;
    footMinYR: number; footMinYL: number;
    anchorYR: number; anchorYL: number;
    fkYR: number; fkYL: number;
    ikYR: number; ikYL: number;
    settleUR: number; settleUL: number;
    targetYR: number; targetYL: number;
    legLen: number;
  };
  /**
   * v0.9.388 · 「脚目标这一帧动了多少」+ 本帧接管形态（诊断）。
   *
   * `delta` 是每只脚的目标世界水平位移（米；`-1` = 本帧无目标 / 无上一帧参照）。
   * 它回答的是 A3 的判定准不准：`turn && delta≈0`（降了权、脚其实没挪）与
   * `stopping && delta 大`（满权、目标却在跑）都是误判。
   * 纯诊断，不进 `gaitDebug()`。
   */
  footTargetDebug(): {
    delta: [number, number];
    /** IK **之后**的真实脚位（世界 x/z，踝）。与 `delta` 对照才知道「目标没动、脚却在走」 */
    footX: [number, number];
    footZ: [number, number];
    /** `footX/footZ` 本帧是否刷新过（false = 上次接管时的旧值，不能参与帧间差） */
    fresh: boolean;
    owner: 'turn' | 'plant' | 'none';
    turn: boolean;
    stopping: boolean;
    weight: number;
    weights: [number, number];
  };
  /** 本帧 gait 速度投影用的世界朝向（= bodyYaw + hipYaw，即下盘实际朝向），
   *  供验收「腿摆动方向」：投影基准必须与腿所在坐标系一致，否则非正前方时方向被歪。 */
  gaitYaw(): number;
  /**
   * v0.9.393 · 把三条链（手 / 腿 / 躯干）投影成**同一组** `(dir, reach, pole, twist)`
   * （纯诊断，不进 `gaitDebug()`，不参与渲染）。
   *
   * 存在的理由：三套语言（锁骨欧拉 / 世界脚位 / 总欧拉 + 分摊曲线）之间不可比，
   * 每加一个效果都要重答「这个量写在哪一层免不免费」。统一投影之后才能用同一把尺子量：
   *
   * - `reach` 长期贴 1.0 → 问题在**可达预算**，不在姿态数据；
   * - `pole` 分布窄 → 这个自由度现在没在用，独立出来收益小；
   * - `twist` 分布宽 → 末端朝向确实被需要，但正被 `pole` 兼职承担。
   *
   * 口径：`dir` / `pole` / `twist` 都在**链根挂载点的父骨骼空间**（`frame` 字段
   * 标明是 `chest` / `pelvis` / `model` 哪一个），三条链的同一个数字**不可直接互比**。
   */
  chainFramesDebug(): Record<'armR' | 'armL' | 'legR' | 'legL' | 'torso', ChainFrame>;
  /** 箭（局部 +Z）在世界空间的单位方向，用于验收「弓箭朝正前方」。 */
  arrowDirection(): { x: number; y: number; z: number };
  /**
   * v9s.155 · 动画逐层快照（调试）。开启后每层边界抓一份关节姿态：
   * `animStageReport()` 给出「哪一层改了哪根骨头、改了多少、这层耗时」；
   * `soloAnimStage(id)` 只跑到那一层（后面的层不执行）—— 逐层往后放，
   * 姿态第一次变歪的那一层就是元凶；`restoreAnimStage(id)` 把关节写回该层快照。
   */
  setAnimStages(v: boolean): void;
  animStageReport(): StageReport[];
  /** v9s.156：某一层**结束时**的关节姿态（只读）。用来验证「reset 之后等于基准」。 */
  animStagePoseAt(id: string): ReturnType<StageRecorder['poseAt']>;
  soloAnimStage(id: string | null): void;
  restoreAnimStage(id: string): boolean;
  /**
   * v9s.22：当前武器「刃根 / 刃尖」的世界坐标，供挥击拖尾取样。
   * 无刃武器（弓）或未装备时返回 null。
   */
  weaponBlade(): {
    base: { x: number; y: number; z: number };
    tip: { x: number; y: number; z: number };
    /**
     * v9s.29：刀身**宽面法线**（世界方向，= 刀身局部 X，因为模型「薄在 X」）。
     *
     * 用来量化「刃口在切、还是拿刀身侧面拍」：横扫时刃尖速度方向与这条法线
     * 越接近垂直（点积≈0），说明刃口正对着运动方向。
     */
    normal: { x: number; y: number; z: number };
  } | null;
  /** 双持 / 剑盾：同时给出两只手的刃身（无刃或没模型的一侧为 null），供 clip 工具标注。 */
  bladesWorld(): {
    right: BladeGeom | null;
    left: BladeGeom | null;
  };
  /**
   * v9s.131：盾面世界读数 —— 盾板法线（模型局部 +Z，盾面**正对的方向**）。
   *
   * 「盾朝哪」只靠截图读不出来：斜俯视下 35° 的上仰和 35° 的侧偏在像素上几乎一样。
   * 这里给法线的世界方向，脚本再减掉角色朝向，才能断言「盾面朝前（|yaw| 小）」。
   * 未持剑盾 / 已收鞘时返回 null。
   */
  shieldWorld(): {
    pos: { x: number; y: number; z: number };
    /** 单位法线（世界） */
    normal: { x: number; y: number; z: number };
    /** v9s.169：盾板上轴（世界）；roll 通道倾斜它 */
    up: { x: number; y: number; z: number };
    /** 法线仰角（度，+ = 朝上） */
    pitchDeg: number;
    /** 法线水平朝向（度，角色局部 yaw：0 = 正前方，+ = 朝右） */
    yawDeg: number;
    /** 反解中间量：副手挂点角 / 手臂链俯仰 / 生效权重（诊断用） */
    mountX: number;
    chain: number;
    wBlend: number;
    /** v9s.169：本帧盾面 follow / roll（0 = 旧行为） */
    follow: number;
    roll: number;
  } | null;
  /**
   * v9s.74：最近一帧的「层 × 通道」审计报告；探针未开启时为 null。
   * 见 `anim-probe.ts`、`anim-layers.ts`（声明表）。
   */
  animProbe(): ProbeReport | null;
  dispose(): void;
};

export type Limb = {
  root: THREE.Group;
  joint: THREE.Group;
  hand: THREE.Group;
  /**
   * v9s.24：腕关节（hand 与武器挂点之间的一层）。
   *
   * 之前 hand 直接挂 mount，武器相对手只有 mount 俯仰一个量 → 「剑 = 前臂延长线」。
   * 插这一层之后，肩 / 肘 / 腕三个串联自由度齐了，武器可以**滞后**于手。
   * 腿没有腕，直接复用 hand（永远 identity，零开销）。
   */
  wrist: THREE.Group;
  /** v9s.22：两段骨头的 mesh，供 squash & stretch 缩放 */
  upperMesh: THREE.Mesh;
  lowerMesh: THREE.Mesh;
  /**
   * v9s.95：**骨长节点**。骨长（拉伸）只允许用 `scale.y` 表达，绝不再写关节 position。
   *
   * 旧版是「改子关节 position.y + 缩 mesh」两条腿走路（`applyStretchPose`），
   * 等价性靠人工同步，漏一处骨骼就当场断开；而且位移不参与 IK 的骨长假设，
   * 想让手 / 脚钉住某个点时，位移与 IK 会各写一半、互相打架。
   *
   * 现在结构固定成「关节只旋转 → 骨节点只缩放 → 子关节挂骨节点下」：
   *   shoulder(rot) → boneU(scale.y) → mesh + elbow(rot) → boneL(scale.y) → mesh + hand(rot)
   * 父级 `scale.y` 会自动把子关节带到 `-segLen × s` 的位置，构造时的 position 永不改写。
   * 横向 `girth` 留在 mesh 上（不挂在骨上），否则会沿链累乘，下段变成 girth²。
   */
  boneU: THREE.Group;
  boneL: THREE.Group;
  /**
   * v9s.95：锁骨节点（胸骨端为原点，`shoulder` 在它末端）。
   * 肩的「耸起 / 前送 / 内收」全部由它的旋转与 `scale.x` 表达，
   * 不再改写 `shoulder.position` —— 位置是常量，这才是骨骼该有的样子。
   */
  clav: THREE.Group;
  /** 单段骨长（m），缩放后 root/joint 的 position 由它推导 */
  segLen: number;
};
/** 腿额外带一个末端标记，供 IK 取世界锚点（小腿末端，不含鞋的视觉偏移）。 */
export type Leg = Limb & {
  tip: THREE.Object3D;
  ankle: THREE.Group;
  /**
   * v9s.76：前掌关节（ball）。脚掌拆成「后掌挂踝 / 前掌挂 ball」两段，
   * ball.rx 一拧，前掌就绕脚掌中部转 —— 这就是 heel-toe roll 的枢轴。
   * 蹼足 / 机械脚整只挂在踝上，ball 是空节点（读作「这一体型没有脚掌分段」）。
   */
  ball: THREE.Group;
  /** 前掌长度（m，ball 枢轴 → 脚尖）。0 = 该体型没有分段，抬踝补偿也一并关掉。 */
  toeLen: number;
};

/** v9s.29：一条刃身的几何读数（供拖尾 / clip 工具 / 验收）。 */
export type BladeGeom = {
  base: { x: number; y: number; z: number };
  tip: { x: number; y: number; z: number };
  /** 宽面法线（世界） */
  normal: { x: number; y: number; z: number };
};

export type WeaponParts = {
  right: THREE.Object3D;
  left: THREE.Object3D;
  orb?: THREE.Mesh;
  arrow?: THREE.Group;
  drawString?: THREE.Mesh;
};
