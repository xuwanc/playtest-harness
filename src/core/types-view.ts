/**
 * 表现层配置（view.*） —— 从 `types.ts` 拆出的契约分片（2026-11-14，合并撞车治理 P1）。
 *
 * 只放纯数据契约（type / 极少量运行时常量），遵守 `types.ts` 顶部的可移植纪律：
 * 只用 number / string / boolean / 数组 / plain object，不用 class / enum / Symbol。
 * 对外仍由 `core/index.ts` 的 `export *` 暴露，也仍可从 `./types` 取到 —— 消费者无感。
 *
 * 本片覆盖：CharacterPosture / GaitViewConfig / SwingPoseViewConfig / AfterimageViewConfig / ViewConfig / LabViewConfig 等
 */

import type { BloodViewConfig, DummyViewConfig } from './dummies';
import type { GrassViewConfig } from './grass';
import type { PoseClip } from './pose-clip';
import type { BoxKind } from './types-scene';
import type {
  CameraConfig,
  CameraZoomViewConfig,
  DashViewConfig,
  JoystickConfig,
  LinkViewConfig,
  SmartCameraViewConfig,
} from './types-core-config';

/**
 * v9s.64 · 基础体态（可选）：一个「叠在所有动作之上」的静态姿势层。
 *
 * 与 `hunch` 的分工：`hunch` 是 v9s.52 为老人写死的单一通道（上半身前倾 + 头微抬），
 * 进过快照，不能再改数值。这里给的是**可组合的体态**：躯干俯仰、弓腰、头前伸 / 抬头、
 * 骨盆升降 / 前后坐 —— 每一项独立，合起来能把「三头身直立人」压成「前肢快着地的爬姿」。
 *
 * 叠加顺序（voxel-rig 里唯一正确的插入点）：
 *   步态 / 受击 / 惯性 / 持械 → **本层** → splitSpine（腰胸拆分）→ 腕部 → 剑身反解 → 足 IK
 * 所以它既不与动作抢角度，又能被脊柱拆分摊成「弓着」而不是「整根斜」。
 *
 * 全部是纯表现：不进 Core、不进快照、不改碰撞身高。
 */
export type CharacterPosture = {
  /** 躯干总前倾（弧度，正 = 头往下压）。经 splitSpine 按腰 / 胸权重拆分。 */
  pitch?: number;
  /** 额外弓腰（弧度，正 = 腰再折一道）。拆分之后只加在腰段，做出「屁股高、背塌」的弧线。 */
  waist?: number;
  /** 头反向抬起比例（0~1，按 `pitch + waist` 计）。1 = 脸完全转回水平。 */
  headLift?: number;
  /** 头前伸（米）。前倾越大越需要它，否则头会埋进胸口。 */
  headReach?: number;
  /** 颈根下沉（米）：头整体压低，读作「缩着脖子」。 */
  neckDrop?: number;
  /** 骨盆抬高（米）。**受腿长限制**：两骨 IK 的可达上限 = legLength，默认站姿已用满。 */
  pelvisLift?: number;
  /** 骨盆下沉（米）：屈膝换行程，是 `pelvisLift` 唯一合法的搭配（净高度仍降）。 */
  pelvisDrop?: number;
  /** 骨盆后坐（米，正 = 往屁股方向）。前倾时用它把重心留在脚上。 */
  pelvisBack?: number;
  /**
   * 上臂回正比例（0~1，按**整条躯干链**的实际俯仰计）。
   *
   * 躯干压平时上臂会**跟着**倒向地面（手臂挂在肩上，肩跟着胸转），手就垂到脚边、
   * 武器插进土里。这个量让上臂反向转回来，保持「肩 → 手」接近竖直。
   *
   * v0.9.311：基准从「胸段那一节的角度」改成「手臂实际继承到的整链俯仰」。
   * 旧基准漏掉腰段与中间节 —— 弓背体型世界前倾 51°，胸段只占 10°，
   * 于是 0.88 只抵消了 8.8°，用户看到的仍是「手臂和躯干平行、像忍者跑」。
   *
   * 不要给到 1：完全抵消会把胳膊转进胸腔里、手贴到肚子上。
   * 弓背（stooped）实测：0.5 时 idle 手偏竖直 4°、walk 9°（自然垂手）；
   * 0.88 时反过来后仰 19°，剑尖戳地。
   */
  armDrop?: number;
  /**
   * 假人（简版骨架）的 `armDrop` 覆盖。缺省沿用 `armDrop`。
   *
   * 两副骨架的「静止手臂角」不同：主角有待机手臂姿态 + 持械 IK，躯干压平时
   * 手臂已经先被拉回一半（实测只剩 26.8° 前倾）；假人没有这些层，手臂完全沿躯干
   * （51.6°）。同一个比例补下去，假人会比主角多贴 20° 躯干 —— 用户看到的陪练
   * 仍是「忍者跑」。弓背体型实测：主角 0.5 / 假人 0.88 视觉对齐（手偏离竖直约 5°）。
   */
  armDropDummy?: number;
  /**
   * v9s.70：髋块分担多少腰段俯仰（0~1，缺省 0.45）。当前没有体型挂髋块，旋钮保留。
   *
   * 骨盆是空节点，躯干从髋高起算 —— 腰段压 37° 时，骨盆与腰之间在**背面**会裂开
   * 一个 8.8cm 的楔形洞（俯视能看穿）。让髋块转一半，等于把这一级台阶劈成两级，
   * 每级 4~5cm，上一级的顶面就能盖住下一级的缝。
   *
   * 给 0 = 髋块不转（洞回来）；给 1 = 髋块跟腰同角（等于把洞挪到骨盆下面）。
   */
  hipShare?: number;
  /**
   * 前倾总预算（弧度，缺省 1.05 ≈ 60°）。动态层（挥砍 / 受击 / 加速）已经吃掉的角度
   * 会从这里扣，剩下的才给体态 —— 否则「65° 体态 + 30° 挥砍」= 头插进地面。
   * 调大它不会让姿势更好看，只会更早穿地；存在的意义是给验收测试一个可夹的上限。
   */
  maxTotal?: number;
};

export type CharacterStyle = {
  /** 基础驼背角（弧度，正 = 上半身前倾）。走路 / 攻击的前倾在它之上继续叠加。 */
  hunch?: number;
  /** v9s.64：可组合的基础体态（见 `CharacterPosture`）。与 `hunch` 可同时使用。 */
  posture?: CharacterPosture;
  /**
   * v0.9.288 · **骨架零点覆盖**（米 / 弧度）：键是 `BASE_POSE` 的通道名（`pelvis.py` /
   * `pelvis.rx` / `upper.px` …），值是相对标准人的偏移。
   *
   * 与 `posture` 的分工：`posture` 是「有名字的九个旋钮」（推荐，含头 / 臂 / 骨盆的联动补偿）；
   * 这个是没有名字的逃生口 —— 想试「骨盆再低 3cm 会怎样」「腰的零点歪 4° 会怎样」时用它，
   * 不必先加字段。**只对下游 `+=` 写的通道有效**，覆盖写的通道（`root.ry`、四肢旋转）
   * 写了也不会生效；通道名拼错会在构造期抛错（不是静默忽略）。
   *
   * 白名单与推导：`src/presentation/rig-base.ts` 的 `PostureBase`。
   */
  postureBase?: Readonly<Record<string, number>>;

  /** 屈膝下沉（米）：骨盆整体降低，足部 IK 把脚钉回地面 → 膝盖自然前屈。 */
  kneeSink?: number;
  /** 头部视觉缩放（1 = 原尺寸）。<1 显头小；不影响碰撞身高。 */
  headScale?: number;
  /** 地中海：头顶留空，两侧鬓角 + 后脑一圈。 */
  balding?: boolean;
  /** 头发颜色（缺省灰白） */
  hairColor?: string;
  /** 胡子长度（米），0 / 缺省 = 无。3 节链，带二阶弹簧摆动。 */
  beard?: number;
  beardColor?: string;
  /** v9s.53 肩甲：每侧一块方块盖住肩关节，补足「窄肩 + 细臂」接头的单薄。 */
  spaulder?: boolean;
  /**
   * v9s.64 哨兵机造型：方头 + 单只探照灯眼 + 天线 + 夹钳手 + 外露液压杆。
   * 只换几何 —— 骨架名一字不改，全套动作照旧。
   */
  sentinel?: boolean;
  /**
   * v9s.275 蛙人造型：宽扁大眼 + 头顶一排渐变尖刺 + 宽吻横嘴 + 长指手 / 三趾大脚，
   * 背蓝斑、侧紫带、腹白条三块贴片负责「彩虹背」。
   *
   * 与哨兵同理，只换几何 —— 骨架名一字不改，全套动作照旧。
   * 蹲伏体态**不写在代码里**：它在 `bodyTypes.frog.voxel.style.posture`，
   * 因为蹲多深与腿长 / 臂长是配套的，换配置就能调 （造型代码只认几何）。
   */
  frog?: boolean;
  /** v9s.54 静止呼吸：几乎站定时躯干厚度 ±2%，幅度再大就成「喘」。 */
  breath?: boolean;
  /**
   * v9s.101：**掌心在手骨轴上的偏移**（米，正 = 朝肘 / 近腕，负 = 朝指尖）。
   *
   * 抓握 IK 的靶点是「武器握点」，但 IK 解的是 `hand` 节点原点 —— 两者不是一回事：
   * 方块手把掌块中心放在 `hand` 上方 4.5cm，夹钳的虎口却在 `hand` 下方 5.6cm。
   * 不补这个差，手会「握在武器旁边」：掌根压着柄、指尖悬空（或反过来）。
   *
   * 缺省按体型取值：标准 +0.045 / 哨兵夹钳 −0.056。
   * 它在 IK 里沿**手臂指向**外推，所以与腕朝向无关，一阶近似就够。
   */
  handGripOffset?: number;
};

export type VoxelConfig = {
  headSize: number;
  bodyWidth: number;
  bodyHeight: number;
  limbThickness: number;
  legLength: number;
  armLength: number;
  /** v9s.52：可选体态 / 配饰（驼背、屈膝、发型、胡子）。 */
  style?: CharacterStyle;
};

/**
 * v9s.30 · 可切换的体型预设。
 *
 * 体型不是「换个模型」而是「换一套骨架尺寸」：腿长决定髋高与跨步、臂长决定握持
 * 与 IK 臂展、躯干宽决定肩距。同一套动画数据在不同尺寸下会暴露不同的适配问题
 *（握持够不到、跨步踩空、挂点角度偏），所以把它做成可切换的观测手段。
 *
 * `height` 必须等于 `legLength + bodyHeight + headSize`（三头身），切换时同步写进
 * Core 的 `characterHeight`，否则碰撞 / 眼睛高度会和视觉对不上。
 */
export type BodyTypeConfig = {
  /** 显示名（HUD / 切换提示用） */
  name: string;
  /** 总身高（米）= legLength + bodyHeight + headSize */
  height: number;
  /**
   * v9s.50：骨架种类。缺省 `human`（三头身体素人）。
   * `spider` 走 8 腿解析步态骨架 —— 腿数、关节链、步态全不同，
   * 因此是**另一套骨架**而不是同一套的缩放（见 ADR-010）。
   */
  rig?: 'human' | 'spider';
  /**
   * v9s.50：该体型的移动速度覆盖（m/s），缺省沿用 `core.moveSpeed`。
   * 体高差一倍的两套骨架不该共用同一个线速度：4.2 m/s 对 0.5m 高的蜘蛛是
   * 8.4 身高/秒（人形只有 3.5），腿无论如何都摆不过来。
   */
  moveSpeed?: number;
  /** 碰撞半径（米），缺省沿用 core.characterRadius */
  radius?: number;
  /**
   * v9s.116 · 是否出现在主角的体型切换列表里（缺省 true）。
   *
   * 蜘蛛是**另一种骨架**（8 腿、非三头身），和「换尺寸」不是同一类选项：混在 B 键
   * 循环里既容易误触，又会让「体型对比」这件事失真。设成 false 后它只是保留在配置里
   * 的实验骨架，主角切换 / `?hero=` 都不会再选中它（`setBodyType` 也拒绝）。
   */
  playable?: boolean;
  /** 骨架尺寸；缺省沿用 view.voxel。`rig: 'spider'` 时被忽略（体型写在骨架里）。 */
  voxel?: VoxelConfig;
  /** 配色覆盖（缺省沿用 view.colors），用来一眼区分体型 */
  colors?: Partial<ColorConfig>;
};

/**
 * v9s.167 · 站桩转身「倒脚步」参数（表现层，`presentation/turn-feet.ts` 消费）。
 *
 * 身体转、脚钉住；落后超过 startDeg 抬一次脚，把脚位与朝向一起挪到当前朝向的站位。
 * 连续触发按 speedUp 缩短步长，落后超过 maxDeg 就 clamp（脚被拖着转）。
 * 只影响观感，不进 Core 快照。
 */
export type TurnFeetConfig = {
  enabled: boolean;
  /** 惰性接管的门限（度）：脚与应有朝向差小于它时不接管（站桩微摆交给 FK） */
  engageDeg: number;
  /** 落后多少度触发一次倒脚步 */
  startDeg: number;
  /** 落后上限：超过就 clamp，脚被拖着转（防止身体与脚反向） */
  maxDeg: number;
  /** 单次倒脚步时长（秒） */
  stepSec: number;
  /** 连续触发时的最短步长（秒） */
  minStepSec: number;
  /** 两次起步间隔小于它算「连续」（秒） */
  repeatSec: number;
  /** 连续触发时步长乘数（<1 = 加快） */
  speedUp: number;
  /** 倒脚步抬脚高度（米） */
  liftM: number;
  /**
   * 小角度收尾的「碾转角速度」（度/秒）：身体停稳后残差不足 `startDeg` 时，不抬脚，
   * 按这个角速度把脚掌在原地碾正。0 = 关闭碾转（残差会一直留着）。
   */
  pivotDeg: number;
  /** 抬脚期间重心的横向偏移（米，压向支撑脚） */
  shiftM: number;
  /** 抬脚期间重心的下沉（米） */
  sinkM: number;
  /**
   * 重心读数的平滑时间常数（秒），0 = 不平滑。
   *
   * 为什么需要：重心是一次倒脚步一次「压过去、再回来」的包络。快速转身时两步之间只隔
   * 0.12~0.17s，包络从 −45mm 一帧翻到 +45mm —— 骨盆左右甩 9cm、约 3Hz，读作「抖」。
   * 真人在同样步频下重心只完成一部分转移，平滑就是那个物理：τ 越大快频被吃得越多，
   * 慢速单步几乎不受影响（0.18s 的步长下峰值仍保留 ~85%）。
   */
  shiftSmoothSec: number;
  /**
   * 膝盖跟着脚掌转的比例（0..1，由 `kneeMaxDeg` 封顶）。
   *
   * 脚掌被钉在世界里、身体转过去之后，若膝还朝身体正前方，整条腿看着像被拧了一圈
   * （脚朝旧方向、膝朝新方向）。真人转身时膝会跟着转一半左右 —— 这个系数就是那「一半」。
   */
  kneeShare: number;
  /** 膝盖最多比身体多转多少度（防止大幅落后时膝盖扭到侧面） */
  kneeMaxDeg: number;
};

/** 表现层程序化朝向参数：只影响观感，不进入 Core 状态。 */
/**
 * 程序化步态（v8）：把「移动方向 → 腿部姿态」的解算参数外置，供调试面板热调。
 * 纯数值、零依赖，表现层 gait.ts 消费；不进入 Core 快照。
 */
export type GaitViewConfig = {
  /**
   * v9e：脚前伸距离 = 步幅 × reachRatio（米 / 米）。
   * 支撑相脚随身体等速后退（世界坐标静止）的条件是 reach = stride / 4，
   * 即 reachRatio = 0.25 —— 此时低速也不会滑步。改大 = 步子更大、脚会往后蹭。
   */
  reachRatio: number;
  /** 摆幅随速度增益：仅在拿不到 stride（攻击等效驱动等回退路径）时使用 */
  strideGain: number;
  /** 摆幅上限（rad），防止冲刺时腿甩过头（超出即钳制，钳制段会有轻微滑步） */
  maxAmp: number;
  /** 侧向步幅相对前后步幅的比例 */
  sideWeight: number;
  /**
   * v0.9.318 · 横向站距（米 / 脚）：每只脚相对自己那侧髋再外展多少。
   *
   * 直走 / 攻击时脚落在髋正下方，而 voxel 髋间距只有 `bodyW − limbThickness`，
   * 方块腿一前后错开就互相挡住 —— 读作「双腿并拢」。缺省 0 = 旧行为。
   * 见 `solveGait` 里 `stanceW` 的注释（含配套的骨盆下沉）。
   */
  stanceWidth?: number;
  /** 交叉步强度 0..1：侧移时领先腿跨过中线、步幅更大 */
  crossStep: number;
  /** 摆动相抬膝幅度 */
  kneeLift: number;
  /**
   * v0.9.373 · 支撑相基础屈膝（rad）。缺省 0 = 旧行为（支撑腿完全伸直）。
   *
   * 支撑腿的膝角原来恒为 0，腿的形状全靠足 IK 两骨反解 —— 关掉 IK 就只剩直腿摆钟。
   * 给非 0 值后解算器自己按有效腿长 `legLen·cos(knee/2)` 反解髋 / 膝角，
   * 骨盆同步下沉，脚仍落回原位置；IK 退化为残差修正。
   */
  supportKnee?: number;
  /**
   * 支撑相曲线形状 0..1：
   *   0 = 纯余弦（脚在中段最快，必然滑步）；
   *   1 = 线性后移 + C¹ 摆动回摆（支撑相脚的世界速度恒等于 0，理论零滑步）。
   */
  plantLock: number;
  /** 骨盆左右重心转移（米） */
  comSway: number;
  /** 骨盆上下起伏（米） */
  comBob: number;
  /** 侧移时骨盆 / 上半身侧倾（rad） */
  hipLean: number;
  /** 手臂对侧摆幅度 */
  armSwing: number;
  /** v9n：停步收相时长（秒）。0 = 关闭（旧行为：卡在最后一个步相直到速度归零） */
  stopBlendSec: number;
  /**
   * v0.9.308 · 停步接管**总闸**（默认开）。
   *
   * 关掉后表现层不进收相：`stopBlendSec` / 停步惯性 / 斜跨待机全部跳过，
   * 停步 = 直接冻结最后一步的姿态。用于隔离「腿晃动 / 脚来回拉」到底是不是
   * 停步这一段造成的 —— 停步机制里同时有相位扫掠、IK 重钉、惯性前伸三件事，
   * 只拖时长没法逐层排除。调试面板一个勾选框，与 Core 的 `gaitStandEnabled` 联动。
   */
  stopEnabled: boolean;
  /** v9n：纯侧移时下盘偏航的额外增益（0 = 关闭；1.1 ≈ 侧移时多带转一倍） */
  strafeHipBoost: number;
  /** v9n：假人下盘偏转的基准比例（玩家沿用 orientation.legYawScale） */
  strafeHipScale: number;
  /** v9n：假人下盘偏航上限（度；玩家沿用 orientation.hipYawMaxDeg） */
  strafeHipMaxDeg: number;
  /** v9o：进入停步收相的速度上限（占参考移速的比例）。只在「已降到该速度且仍在减速」时进入，
   *  避免把低速巡航误判成停步（误判会让腿静止、身体继续平移 → 滑行）。 */
  stopEnterRatio: number;
  /** v9o：退出停步收相的速度阈值（占参考移速的比例）。速度回到该值以上或任一帧重新加速，
   *  立即交还正常步态。应明显大于 stopEnterRatio 形成滞回。 */
  stopExitRatio: number;
  /** v9o：胸 / 上半身跟随下盘偏航的比例（0 = 不跟随，1 = 与下盘同角度）。
   *  移动时只有腿偏转、胸不动会显得上下身拧巴，取约 0.4~0.5 更自然。 */
  chestYawScale: number;
  /** v9o：胸偏航上限（度），防止下盘大角度带转时上半身被拧过头。 */
  chestYawMaxDeg: number;
  /* ---- v9p · 停步惯性：最后一步踩出去 + 身体跟着惯性微前移，再收回待机 ----
   * 全部为 0 时精确回到 v9o 的「只收拢相位」行为，调试面板可逐项拉 0 对照。 */
  /** 前脚（停步相位里更靠前那条腿）额外前伸（rad，正值） */
  stopStepPitch: number;
  /** 跟随腿轻微后蹬（rad，正值） */
  stopTrailPitch: number;
  /** 前脚抬膝（rad，正值） */
  stopStepKnee: number;
  /** 身体沿停步瞬间的移动方向微前移（m） */
  stopBodyShift: number;
  /** v9r：停步时骨盆跟随上半身一起轻微下沉（m）。写在 IK 基准之后，
   *  脚锚点取「未下沉」时的落点，故脚不跟着沉；IK 反解屈膝吸收，0 = 关闭。 */
  stopBodyDip: number;
  /** 上身随惯性前倾（rad） */
  stopChestPitch: number;
  /** 惯性脉冲峰值位置 0.05..0.95（两端值与导数均为 0，与收相淡出无缝衔接） */
  stopPeakRatio: number;
  /** v9q：把受击击退速度（hurt.knockX/knockZ，Core 只加到 position 不进 velocity）
   *  纳入步态驱动的比例：1 = 被推开时下盘跟着迈出后撤步（默认），0 = 旧「身体平移、腿不动」。
   *  只影响表现层的步态解算，不写 Core / 不进快照；玩家与假人共用。 */
  knockGaitScale: number;
  /* ---- v9s · 停步下盘偏差消化 ----
   * 根因：latRatio = 速度侧向分量 / 速度大小 是「方向比值」，松手减速时它保持不变，
   * 于是 hipYaw 一直维持停步前的偏转，直到速度 < 1e-6（收相结束后约 0.4s）才骤然
   * 归零 —— 观感就是「停步完成后一次明显插值到目标方向」。
   * 这里给下盘偏转目标乘一个淡出系数，把偏差消化进停步过程（或紧接收相之后）。 */
  /** 消化窗口：'inStop' = 随收相 stopT 同步过渡（默认）；'afterStop' = 保持到收相结束，
   *  之后按独立计时器消化（不依赖 turnInPlace 是否触发，避免小夹角时残留歪姿）。 */
  stopYawBlendMode: 'inStop' | 'afterStop';
  /** afterStop 模式的消化时长（秒） */
  stopYawAfterSec: number;
  /* ---- v9s · 原地转身踏步（表现层）---- */
  /** 关掉即精确回到「纯插值转身」，用于 A/B 对照 */
  turnStepEnabled: boolean;
  /** 转身踏步的领先腿前迈幅度（rad） */
  turnStepPitch: number;
  /** 转身踏步的抬膝幅度（rad） */
  turnStepKnee: number;
  /** 转身踏步时骨盆微幅下沉（m） */
  turnStepDip: number;
  /** v9s.167：站桩转身倒脚步（脚钉住 + 超角度抬脚重定位） */
  turnFeet: TurnFeetConfig;
  /* ---- v9s.13 · 侧后方改用后退步态 ----
   * 侧后方（相对身体前向 >90°）本来按「前后轴 + 左右轴」两轴混合：脚走对角线、
   * 膝盖却只能绕 X 弯，观感是两腿被斜着拽开。这里按「后退占比」把侧向权重并入
   * 前后轴，腿只做前后交替（膝盖平面始终正对前进方向），读作正常的后退走。
   * 两个角度构成过渡区：该角之前保持侧移，之后完全按后退。 */
  /** 开始并入后退步态的角度（度，相对身体前向，90 = 正侧方） */
  backStrafeStartDeg: number;
  /** 完全变成后退步态的角度（度，180 = 正后方） */
  backStrafeFullDeg: number;
  /* ---- v9s.43 · 换向融合 ----
   * 前后 / 左右的摆腿方向是一个**符号**，速度穿过 0 时它会一帧取反 = 整条腿位镜像，
   * 实测单帧腿角跳 1.20 rad（正常跨步 0.5）。这里把符号变成 −1..1 的驱动量按秒推进，
   * 换向途中经过 0，摆幅自然收放。0 = 关闭（回到旧的硬符号，便于 A/B 对照）。 */
  /** 符号从 +1 走到 −1 所需时长（秒）。0 = 关闭融合 */
  dirFlipSec: number;
  /* ---- v9s.149 · 换向符号去抖 ----
   * 目标符号翻转后要「站稳」这么久才采纳。区别两类换向：
   *  - 纯倒走 / 被注视锁定（目标稳定为 −1）→ 0.1s 后正式翻，之后是正常的倒退迈步；
   *  - 180° 转身（目标在转身途中又翻回 +1）→ 不采纳，保持原节奏，避免两次并腿。
   * 小于等于 0 = 不去抖（目标立刻生效，A/B 用）。 */
  /** 目标符号稳定多久才采纳（秒），默认 0.1 */
  dirSignDebounce: number;
  /* ---- v9s.44 · 下盘偏转目标限速 ----
   * 下盘偏转目标在「侧移族」(+50°) 与「后退族」(−48°) 之间跳族时，几十毫秒内能扫过
   * ~100°，身体转身时就是「下盘整体晃一下」。这里给目标一个最大转速：短促扫掠来不及
   * 爬到峰值就被拉回，真正的方向改变只是慢一点到位。0 = 不限速（旧行为，A/B 用）。 */
  /** 下盘偏转目标的最大角速度（度 / 秒），默认 200；0 = 关闭 */
  hipYawTrackRateDeg: number;
  /* ---- v9s.45 · 前 / 后相位各自一档 ----
   * 侧移族（前 / 侧向相位）要跟得上：横移一推，胯就得跟着带转。
   * 后退族（θ 越过 90° 之后）的 −48° 只是「把摆动轴对齐行走轴」的**稳态**解，
   * 快速扫过时不该长出来 —— 上限压低，扫掠期间就来不及把胯拖出去再拖回来。
   * 0 = 不限速（与 hipYawTrackRateDeg 一起关）。 */
  /** 后退相位（θ ∈ 90°..180°）的下盘目标角速度上限（度 / 秒），默认 150 */
  hipYawBackRateDeg: number;
  /* ---- v9s.55 · 待机斜跨站姿 ----
   * 站定后不是「双脚并排、全身归零」，而是一脚在前一脚在后、重心压在承重腿上，
   * 上身朝承重侧微倾（contrapposto）。停步时**前面那只脚 = 最后踩出去的那只**
   * （由停步相位决定，不是随机），于是「停步 → 斜跨」是一次连续的重心沉降，
   * 不会出现「先把脚收回来并拢、再重新迈开」。缺省 = 关闭，几何逐字节回到旧行为。 */
  idleStance?: IdleStanceViewConfig;
};

/**
 * v9s.55 · 待机斜跨站姿参数。
 *
 * 角度都用「脚相对髋」的髋角表达（rad）：前脚取负（脚向前）、后脚取正（脚向后）。
 * 下沉与侧移**不在步态层**写：它们由骨架层在 IK 基准之后叠加，锚点取的是「还没沉、
 * 还没偏」的脚位，所以脚不会跟着穿地 / 平移，IK 把差值反解成屈膝与髋侧摆。
 */
export type IdleStanceViewConfig = {
  /** false = 关闭，精确回到「双脚并拢、全身归零」的旧待机 */
  enabled: boolean;
  /** 前脚前伸髋角（rad，正值；内部取负号）。缺省 0.115 */
  frontPitch?: number;
  /** 后脚后蹬髋角（rad，正值）。缺省 0.105 */
  backPitch?: number;
  /** 前脚额外屈膝（rad）—— 前脚虚点地，膝稍弯。缺省 0.05 */
  frontKnee?: number;
  /** 重心向承重腿（后腿）侧移（m）。缺省 0.022 */
  shift?: number;
  /** 骨盆下沉（m）—— 承重腿微屈的来源（IK 反解，不写死膝角）。缺省 0.009 */
  sink?: number;
  /** 骨盆侧倾（rad，正值 = 承重腿侧抬高）。缺省 0.022 */
  pelvisRoll?: number;
  /** 上身朝承重腿侧的反向侧倾（rad）。缺省 0.03 */
  torsoLean?: number;
  /** 下半身朝承重腿侧的偏转（rad）—— 「斜跨」而不是「正对前方」的来源。
   *  只转腿不转上身：格斗站姿是侧身架势 + 胸口仍然朝敌。缺省 0.16 */
  hipYaw?: number;
  /** 静止微摆：重心前后 / 左右缓慢漂移的幅度倍数（0 = 站得纹丝不动）。缺省 1 */
  sway?: number;
  /** 满权重速度（m/s）：低于此速度才完全站成斜跨。缺省 0.18 */
  enterSpeed?: number;
  /** 零权重速度（m/s）：高于此速度与步态无关。缺省 0.55 */
  exitSpeed?: number;
  /** 权重平滑速率（1/s）。缺省 7 */
  smoothing?: number;
  /**
   * v9s.154 · **非接敌**（武器收在背上）时的「放松站立」档位。
   *
   * 上面那套参数是**格斗站姿**：一脚前一脚后、下盘侧身 9°、重心压后腿 —— 手里端着兵器
   * 时读起来是「随时能打」，但刀已经插回背上还这么站，就像还在演。v9s.93 的处理是
   * 把整层乘 `readyW` 退成 0，结果收刀后变成「两脚并拢、全身归零」的笔直方块人
   * （用户报「非接敌状态没有左右跨步站立了」）。
   *
   * 正确做法是**换档**而不是关掉：前后错步收小到几乎并排，但重心照样压一条腿、
   * 胯一高一低、上身反向倾回来 —— 也就是真人站着聊天时会有的姿势。下盘几乎不偏转
   * （`hipYaw` 很小），因为休闲站姿是正对前方，不是侧身架势。
   */
  relaxed?: IdleStanceRelaxedViewConfig;
};

/** v9s.154 · 非接敌放松站姿（字段含义同 `IdleStanceViewConfig`，全部可选）。 */
export type IdleStanceRelaxedViewConfig = {
  frontPitch?: number;
  backPitch?: number;
  frontKnee?: number;
  shift?: number;
  sink?: number;
  pelvisRoll?: number;
  torsoLean?: number;
  hipYaw?: number;
};

/* ---------------- 程序动画分层 / 落地缓冲（v8c，纯表现层） ---------------- */

/**
 * 攻击动画的「下半身权重」：把攻击姿态对腿的写入做成可调层，而不是直接覆盖步态。
 *   lowerBodyWeight = 0 → 攻击动画完全不碰下半身（用户本轮要看的效果：下盘稳住不动）；
 *   lowerBodyWeight = 1 → 恢复旧行为（大剑 / 三连击第 3 段直接写腿）。
 *   gaitWeight      = 0 → 攻击期间步态对下盘的贡献平滑淡出到静止基准（下盘完全不动）；
 *   gaitWeight      = 1 → 攻击期间步态继续驱动下盘（用于对比「边走边打」）。
 * blendRate 只控制进出攻击的指数平滑速率，避免权重切换瞬间产生姿态跳变。
 * 三层都不进入 Core / 快照，只影响观感。
 */
export type AttackPoseViewConfig = {
  /** 攻击「挥击跨步」姿态对下半身（腿/骨盆）的写入权重 0..1，默认 0 = 完全过滤。
   *  1 = 每段攻击按 attackProgress 前踏跨步、连击左右脚交替领先（v8d）。 */
  lowerBodyWeight: number;
  /** 攻击期间「程序化步态」对下半身的权重 0..1，默认 1 = 保留步态接管。
   *  v8d 起攻击阶段会喂给步态解算器一套由 attackProgress 派生的等效驱动
   *  （Core 锁速时 solveGait 才会输出姿态），0 = 淡出到静止基准。 */
  gaitWeight: number;
  /** 进出攻击姿态的指数平滑速率（1/s），帧率无关 */
  blendRate: number;
  /**
   * v9s.33 · 攻击期间「移动中」把下半身交还真实步态。
   *
   * 背景：Core 在攻击全程允许 30% 移速（`attackMoveScale` / `settleMoveScale`），
   * 但下半身仍停在攻击跨步姿态上 —— 脚被足部 IK 钉住、身体以 1 m/s 平移，
   * 读起来就是「收招后下盘在冰面上滑一段」。
   *
   * 这里按「实际速度」把腿部姿态淡回真实步态：`speed` 以下不接管、`full` 以上满接管，
   * 各阶段再乘一个上限（active 阶段不接管，让位给 lunge 的跨步）。
   */
  moveTakeover?: {
    /** 速度低于该值视为原地攻击，不接管 */
    speed: number;
    /** 速度达到该值视为正常移动，接管比例到 1 */
    full: number;
    /** windup 阶段接管上限（蓄势仍要保留跨步姿态，别全交出去） */
    windup: number;
    /** recovery 阶段接管上限 */
    recovery: number;
    /** settle 阶段接管上限 */
    settle: number;
  };
};

/**
 * 攻击跨步的程序动画参数（v8d）：两条下半身驱动路径共用的幅度 / 方向配置。
 * 纯表现层，只被 program-anim.ts 读取；Core 不感知。
 *
 * 背景：Core 在攻击阶段把自主移速锁为 0（attackMoveScale=0，v.x=v.z=0），
 * 而步态解算器在 speed<EPS 时直接返回静止姿态 —— 若不补足等效驱动，
 * 「攻击时保留移动步态」这一路无论权重拉到多少都恒为 0，看起来就是下半身完全不动。
 */
export type AttackStrideViewConfig = {
  /**
   * v9p：跨步步数的**下限**（>=1）。相位在起手锁定的基准上推进 `π × 步数` ——
   * 半圈 = 迈一步。
   *
   * v0.9.392：步数不再是常数，改由**本段预测位移**（`combat.timings.lunge`）除
   * `stepSpanM` 得到，`cycles` 只留作下限（无位移 / 位移极小的段）。见
   * `docs/systems/foot-ik.md` §6.11。
   */
  cycles: number;
  /**
   * v0.9.392：**一步覆盖多少米**（跨步的「步长」预算）。缺省 0.45。
   *
   * 攻击前冲的距离由 Core 的 `lunge` 决定（大剑三段 0.7 / 0.9 / 1.4m），而腿一步
   * 只能跨这么多 —— 以前的实现把「身体走了多远」当步幅喂给解算器（`strideScale ×
   * c.stride`，被 `frameDist` 撑到 1.6~1.8m），相位却只走半步，于是脚被拽到空中、
   * 相对身体几乎没有前后位移（实测 ±0.1~0.19m），读作「跨步偏小 / 滑过去」。
   *
   * 现在反过来：步数 = `lunge / stepSpanM`，每步的步幅固定 `2 × stepSpanM`（脚前伸
   * = `stepSpanM / 2`，落在腿长允许的范围内），位移越大迈的步越多。
   */
  stepSpanM: number;
  /** v0.9.392：一段攻击最多迈几步（缺省 3）。防止长距离 lunge 把相位扫过多圈。 */
  maxSteps: number;
  /** 攻击期间的等效步速（m/s）：让 solveGait 在 Core 锁速时仍有可见摆幅 */
  strideSpeed: number;
  /**
   * v9p：攻击等效步幅系数（相对 Core 当前步幅）。攻击时 Core 锁自主移速 → c.stride
   * 恒为基准步幅，乘该系数后喂给 solveGait 走「物理步幅」路径（脚前伸 = stride × reachRatio），
   * 比旧版「stride=0 → 摆幅随速度回退」大得多，步子不再碎。1 = 关闭（旧行为）。
   */
  strideScale: number;
  /** 攻击跨步方向中「前冲」占比 0..1，其余给左右交替侧跨 */
  forwardBias: number;
  /** 挥击跨步：腿前后摆幅度（rad，领先腿向前、跟随腿蹬地） */
  stepPitch: number;
  /** 挥击跨步：领先腿抬膝幅度（rad） */
  stepKnee: number;
  /** 挥击跨步：左右侧摆幅度（rad） */
  stepSide: number;
  /** 挥击跨步：重心下沉（m，正值表示下沉） */
  stepDip: number;
  /** 挥击跨步：骨盆朝领先侧侧移（m） */
  stepSway: number;
  /* ---- v8g：applyStep 的「骨盆前移 / 侧跨 / 下沉」幅度外置 ----
   * 旧版硬编码 0.17 / 0.14 / 0.05，重击时骨盆推得过远，配合受击的上半身位移
   * 会出现「身体离开腿」。收敛后由 IK 把脚钉在地面，跨步变成「脚落地 + 身体前移」。 */
  /** 挥击跨步骨盆前移（m） */
  stepReach: number;
  /** 挥击跨步骨盆左右交替侧移（m） */
  stepSideReach: number;
  /** 挥击跨步重心下沉（m） */
  stepDipReach: number;
  /** 大剑重击额外收敛系数 0..1（含旋身角），避免大幅抡剑时身体脱节 */
  heavyScale: number;
};

/**
 * 跳跃 / 落地的程序化蓄力缓冲（squash & absorb）：
 * 只叠加关节与重心姿态，绝不写 character.position / velocity（跳跃驱动完全不变）。
 * 触发由表现层检测 grounded 上升/下降沿，进度用 Core 的 world.time 计时，
 * 因此暂停、时间缩放、单步推进都与逻辑同步，也不会引入本地时间累积。
 */
export type LandingViewConfig = {
  /** 总开关，关闭后完全不叠加缓冲 */
  enabled: boolean;
  /** 落地缓冲总时长（秒）：快速下压 → 缓慢回弹 → 归零 */
  duration: number;
  /** 下压段占总时长的比例 0.05..0.9（越小越「脆」，越大越「软」） */
  compressRatio: number;
  /** 重心下沉深度（米，上半身） */
  crouchDepth: number;
  /** 屈膝角（rad） */
  kneeBend: number;
  /** 髋前倾补偿（rad），让脚大致留在原地而不是被屈膝抬走 */
  hipPitch: number;
  /** 上半身前倾（rad） */
  upperPitch: number;
  /** 手臂收拢（rad） */
  armTuck: number;
  /** 下盘重心下沉相对上半身的比例 0..1 */
  lowerScale: number;
  /** 冲击速度饱和值（m/s）：|落地前 vy| 达到该值时缓冲强度为 1 */
  impactSpeed: number;
  /** 最小缓冲强度 0..1：小跳 / 走下台阶也有一点可见的蓄力 */
  minScale: number;
  /** 起跳预备下蹲强度倍率 0..1（0 = 关闭，只做落地缓冲） */
  jumpAnticipation: number;
  /** 起跳预备时长（秒） */
  anticipationDuration: number;
};

/**
 * v9s.33 · 脊柱分段（腰 / 胸 / 颈）。
 *
 * 旧骨架只有一整段 `upper`（绕腰旋转），大幅挥击时所有扭转都堆在腰上，
 * 瘦高体型读起来像一根棍在转。开启后把同一份「躯干总角」按权重分配到两段：
 * 腰段（upper）与胸段（新增 chest 节点，肩 / 头挂在它下面），世界朝向不变。
 *
 * 颈段只做**俯仰稳定**：上半身前倾 / 后仰时，颈部反向吃掉一小部分，
 * 让头保持更直立。扭转不交给颈段 —— 那属于 gaze（headYaw）的职责。
 */
export type SpineViewConfig = {
  enabled: boolean;
  /** 腰段占比 0..1（与 chest 归一化后使用） */
  waist: number;
  /** 胸段占比 0..1 */
  chest: number;
  /** 颈段俯仰补偿 0..1：头相对躯干反向旋转的比例 */
  neck: number;
  /** 胸段枢轴高度（相对躯干高度 0..1）；越大，弯折点越靠上 */
  chestPivot: number;
  /**
   * v9s.72：脊柱链**段数**（2 = 旧的「腰 + 胸」；3 = 腰 + 下胸 + 上胸，缺省 3）。
   *
   * 段数不是为了多几个盒子，而是为了让弯折从「两级台阶」变成一条曲线：
   * 每级折角 ≈ 总角 / 段数，接头的楔形缝按 `sin(折角)` 缩小。
   * 上限 4 —— 再多只是把同一块方块切得更碎，2.5D 俯视下读不出差别。
   */
  segments?: number;
  /**
   * v9s.72：各关节高度（相对躯干高度 0..1，自下而上，长度 = 段数 − 1，须递增）。
   *
   * 缺省取 `[0.42, 0.72, 0.84]` 的前 N−1 项。第一项沿用 `chestPivot` 的老位置，
   * 所以两段 → 三段时腰部折点**不会移动**，只有上半身多了一道折。
   */
  pivots?: number[];
  /**
   * v9s.70：**腰段在「髋 → 胸」这条链上吃多少**（0..1，缺省 0.58）。
   *
   * 这里说的不是「总角怎么分」，而是「中间那一节朝哪」——总角一分不改，
   * 胸的世界朝向也不变，变的只是腰段停在髋与胸之间的哪个位置。
   *
   * 为什么必须锚在**髋**上：旧版腰段是从 0 起算的（`总角 × 0.58`）。下盘一转，
   * 链上就出现「髋 40° → 腰 7° → 胸 24°」这种先减后增的折返，读起来正是
   * 「腿根转了、腰没转、胸又转了」。锚在髋上之后恒为单调：髋 40° → 腰 31° → 胸 24°。
   *
   * 缺省 0.58 = 髋未转时的旧行为（`hipYaw + (总角 - hipYaw) × 0.58` 在 hipYaw=0 时
   * 恒等于 `总角 × 0.58`），所以只有「下盘带转」时才真正生效。
   */
  chainBlend?: number;
};

export type ProgramAnimViewConfig = {
  attack: AttackPoseViewConfig;
  /** v8d：攻击跨步的等效驱动与姿态幅度（两条下半身路径共用） */
  stride: AttackStrideViewConfig;
  landing: LandingViewConfig;
  /** v9s.22：四肢 squash & stretch（纯表现，可整体关闭） */
  stretch: StretchViewConfig;
  /** v9s.22：挥击拖尾（纯表现，可整体关闭） */
  trail: TrailViewConfig;
  /** v9s.23：近战挥击的身体 / 肩部幅度（纯表现，可整体关闭） */
  swing?: SwingPoseViewConfig;
  /** v9s.32：各武器的待机 / 移动上半身姿态（纯表现，可整体关闭） */
  stance?: Record<string, StanceViewConfig>;
  /** v9s.93：非接敌时的武器收纳（背上 / 腰间）与取出、收回动画（纯表现，可整体关闭） */
  sheathe?: SheatheViewConfig;
  /**
   * v9s.95：身体合批（默认开）。把身上几十个方块烘成一个 SkinnedMesh，
   * 每个方块当一根骨 —— drawcall 从「一个部件一次」降到「一具身体一次」。
   * 关掉用于 A/B：逐帧姿态完全一致，只有 drawcall 与网格数不同。
   */
  skinMerge?: boolean;
  /** v9s.33：脊柱分段（缺省 / enabled=false 时保持单段 upper，逐帧与旧版一致） */
  spine?: SpineViewConfig;
  /**
   * v9s.74：动画层「通道所有权」探针（缺省关闭）。
   *
   * 打开后 `voxel-rig` 在每层边界采一次快照，帧尾比对「层声明写了哪些通道」与
   * 「实测写了哪些通道」，结果从 `rig.animProbe()` 读。**纯诊断**：不改姿态、
   * 不进快照、不影响确定性；关闭时每层只多一次空函数调用。
   *
   * 为什么需要它：二十多层的执行顺序只写在注释编号里，历史上反复出现
   * 「某层把别人的通道抹掉」（v9s.73 的 `upper.rotation.y` 归零吃掉持械站姿）。
   */
  probe?: {
    enabled?: boolean;
  };
};

/**
 * v9s.89 · 持械姿态的「移动变体」。
 *
 * 站住与走起来是两套读法：站住时剑端在身侧、重心压一侧；走起来手臂要参与摆臂、
 * 剑还得收住不甩到身后。只写与待机**不同**的字段，缺省沿用待机值，
 * 按平滑速度比连续插值（不是两套姿态硬切）。
 */
export type StanceMoveOverride = {
  armSwing?: number;
  armL?: StanceArmOffset;
  armR?: StanceArmOffset;
  torsoYaw?: number;
  torsoPitch?: number;
  torsoRoll?: number;
  bladePitchDeg?: number;
  bladeYawDeg?: number;
};

/**
 * v9s.32 · 一把武器的「持械待机 / 移动」上半身姿态。
 *
 * 旧版所有武器在 idle / 行走时都套用同一条程序化摆臂：剑盾、双剑、大剑、法杖、弓
 * 的手臂角度完全一样，只换手里的模型。真实的持械待机至少有三件事不同：
 *
 * 1. **持械臂的基准角**：举盾时左臂前架、双刀时两臂外张、大剑时双手收在身前；
 * 2. **摆臂幅度**：双手重武器几乎不摆臂，短剑会跟着步伐自然摆动；
 * 3. **躯干朝向**：剑盾侧身站、双刀正面对敌，躯干扭转不同。
 *
 * 这些量都写成「相对步态基准的偏移」，在攻击时由挥击剪辑整体覆盖（交叉淡入淡出），
 * 因此不会与连击姿态打架。角度单位 rad，刀刃仰角用度（与挥击数据同一口径）。
 */
export type StanceViewConfig = {
  /** 摆臂倍率（1 = 与徒手一致；双手重武器 0.4~0.6 读起来更稳） */
  armSwing?: number;
  /** 主手（右手）偏移；pitch 负 = 抬到身前，roll 负 = 向体侧外张（右手） */
  armL?: StanceArmOffset;
  /** 副手（左手）偏移；roll 正 = 向体侧外张（左手） */
  armR?: StanceArmOffset;
  /** 躯干扭转（rad，+ = 转向角色右侧 / 持剑侧） */
  torsoYaw?: number;
  /** 躯干前倾（rad，+ = 低头压肩） */
  torsoPitch?: number;
  /**
   * v9s.86：躯干侧倾（rad，+ = 倒向角色右侧 / 持剑侧）。
   *
   * 大剑「双手端在身侧」的配重：重心压到持剑那侧，剑与身体在同一侧形成一条斜线。
   * 只写 `upper.rotation.z`，骨盆不动 —— 下盘仍由步态 / 斜跨站姿决定，裙摆不会跟着歪。
   */
  torsoRoll?: number;
  /** 主手刀身世界仰角偏移（度，+ = 刀尖抬高；只影响非攻击帧） */
  bladePitchDeg?: number;
  /**
   * v9s.86：主手刀身水平偏转（度，+ = 刀尖转向角色右侧）。
   *
   * 剑身只靠 `bladePitchDeg` 只能在「竖直平面」里立起来；要把大剑「端」在身侧，
   * 必须再加一个绕竖直轴的偏转。走挂点的 yaw 通道（欧拉序改 YXZ，yaw=0 时与旧版
   * 逐帧等价），攻击期间按 `combatPoseW` 让位给挥击剪辑。
   */
  bladeYawDeg?: number;

  /** 副手刀身世界仰角偏移（度） */
  bladePitchOffDeg?: number;
  /** 切换到该姿态的过渡时长（s，缺省 0.22） */
  blend?: number;

  /** v9s.89：移动时的姿态变体（缺省 = 移动不改变姿态） */
  move?: StanceMoveOverride;
  /**
   * v9s.89：主手伸展的臂长归一化基准（米）。
   *
   * 各体型 `rig.armLength` 差得很多（默认 0.42 / 哨兵 0.56 / 老人 0.68），
   * 同一组肩角下手长的角色会把手伸到 0.58m 外 —— 读作「把剑端得老远」而不是「端在身侧」。
   * 填了它就把主手的 pitch / elbow 按 `armReachRef / armLength` 收回来；缺省不缩放。
   */
  armReachRef?: number;
};

export type StanceArmOffset = {
  pitch?: number;
  yaw?: number;
  roll?: number;
  /** 肘部俯仰偏移（负 = 向前屈肘） */
  elbow?: number;
};

/**
 * v9s.93 · 武器收纳锚点：一把武器（的某一侧）挂到哪个点上、怎么摆。
 *
 * 三个挂点各有语义：
 *  - `back`  挂在胸段背面（跟着躯干前倾 / 转身）—— 大剑、法杖、弓、盾
 *  - `hipL` / `hipR` 挂在骨盆两侧（跟着髋走，走路时不随上身摆）—— 双刀、单手剑
 *
 * 位置是相对挂点的米制偏移，`rotDeg` 是 YXZ 序的欧拉角（度）。
 * 之所以要做成数据：同一把武器挂在不同体型上，肩宽 / 躯干厚度差一倍，
 * 写死一个偏移必然穿模，必须能逐体型调。
 */
export type SheathAnchorConfig = {
  slot: 'back' | 'hipR' | 'hipL';
  pos: [number, number, number];
  rotDeg?: [number, number, number];
};

/**
 * v9s.93 · 非接敌收纳。
 *
 * `combat.armed = false` 时，武器从手上插值到对应锚点、身体回到自然站姿；
 * 接敌后反向播回来。首击的取出前摇由 Core 的 `combat.drawSec` 加进 windup，
 * 这里的 `drawSec` 必须与之同值，否则「手已经握好但还在等」「刀还没到就开始挥」。
 */
export type SheatheViewConfig = {
  /** false = 关闭整个收纳层，武器永远在手上（逐帧与旧版一致） */
  enabled: boolean;
  /** 取出时长（秒）—— 与 `core.combat.drawSec` 同值 */
  drawSec: number;
  /** 收回时长（秒）—— 比取出慢一点，收刀是个「放下」的动作 */
  stowSec: number;
  /**
   * 取出 / 收回路径的侧向外扩量（米，缺省 0.3）。
   *
   * 起终点（背后 ↔ 手上）直接连线会从躯干里穿过去 —— 实测正脸前横着一把剑。
   * 世界空间插值时给一个 `sin(π·t)` 的侧向包络，中段鼓出去、两端落准，
   * 于是武器是「从背后绕出来」而不是「穿模飞出来」。
   */
  outward?: number;
  /**
   * v9s.94 · 挂稳段占收放时长的比例（缺省 0.42）。
   *
   * 取出不是「武器从背上飞向手」，而是「手先到背后抓住、再把武器带出来」。
   * 这段时间轴靠 `w` 的重映射做出来：`w ≥ 1-grabFrac` 时武器**钉在锚点上不动**
   * （手在这段时间里伸到背后），之后才沿外扩弧线离位。收回反向同理 ——
   * 武器先落位、手再松开。0 = 旧行为（一开动就出发）。
   */
  grabFrac?: number;
  /** false = 不做「手去抓」IK（手臂全程 FK，武器自己飞出来） */
  grabIK?: boolean;
  /**
   * 抓握 IK 允许的手臂拉长上限（缺省 1.18）。
   *
   * 肩到腰侧挂点实测 0.27~0.32m、到背后弓 0.50m，而单臂只有 0.42m ——
   * 不够到就只能「手停在半空」。允许少量拉伸（沿骨长，横向按泊松比收细），
   * 0.2s 的过渡里读不出「橡皮」；给 1 则严格不可达时手停在臂展末端。
   */
  grabMaxStretch?: number;
  /**
   * v9s.106 · 挂载摆动（惯性）。
   *
   * 收纳态旧版是**刚性贴**在锚点上：锚点跟着躯干 / 骨盆走，武器一丝不差地跟着，
   * 走路时只有「整体平移」没有「相对晃动」—— 观感是武器焊在背上。
   * 这一层给挂载点加一个二阶弹簧：锚点的世界加速度驱动摆角，阻尼把它拉回来。
   * 走动 / 起步 / 转身时武器会晚半拍甩一下，站定后精确回到锚点
   * （`w = 1` 等于锚点世界矩阵这条不变式不能破，验收在用）。
   */
  sway?: SheathSwayConfig;
  /** 每把武器左右两侧各自的锚点；缺项 = 该侧不收纳（保持原样） */
  anchors: Partial<Record<string, { right?: SheathAnchorConfig; left?: SheathAnchorConfig }>>;
};

/**
 * v9s.106 · 挂载摆动的弹簧参数。
 *
 * 驱动量取**锚点世界位置的二阶差分**（加速度），投影到锚点局部轴：
 * 前后加速 → 绕局部 X 俯仰，左右摇晃 → 绕局部 Z 侧摆。不做「速度驱动」，
 * 因为匀速行走时武器本来就该垂下不动，越走越飘才是错的。
 */
export type SheathSwayConfig = {
  /** false = 精确回到 v9s.101 的刚性挂载（A/B 用） */
  enabled?: boolean;
  /** 摆角上限（度，缺省 7）。转身甩出来的峰值靠它兜底 */
  maxDeg?: number;
  /** 加速度 → 目标摆角的增益（弧度 per m/s²，缺省 0.02） */
  gain?: number;
  /** 弹簧固有频率（Hz，缺省 2.2）：越高越「硬」，越像挂在钩子上 */
  hz?: number;
  /** 阻尼比（缺省 0.35）：< 1 有过冲，1 是临界阻尼 */
  damp?: number;
  /** 速度归一参考（m/s，缺省 2.5）：到这个速度摆动满权重，站定则为 0 */
  speedRef?: number;
};

/**
 * v9s.23 · 近战挥击的「身体 / 肩部」幅度。
 *
 * 旧版近战只写手臂俯仰 + 一点 upper.rotation.y，躯干 / 骨盆 / 重心几乎不动，
 * 观感是「胳膊在原地比划」；而且 shoulder.position 是常量，手臂抬到头顶时
 * 肩点还钉在躯干侧面，像装在支架上。
 *
 * 这一层把「一段挥击」的关键帧（起手 / 命中）解成躯干扭转、前后倾、侧倾、
 * 骨盆重心偏移与肩部（上臂根部）位移，手臂轨迹由同一份数据给出。
 * 三段方向（右→左 / 左→右 / 举顶下劈）也在这里定义，见 `presentation/swing-pose.ts`。
 */
/**
 * v9s.25 · 一条连击段引用：指向一条剪辑，可覆写主挥的手与幅度。
 *
 * 用对象而不是裸字符串，是为了让「双剑第二段换成左手挥」这种差异只写在数据里，
 * 不必复制一整条剪辑。
 */
export type SwingClipRef = {
  /** 剪辑 id（`clips` 里的键） */
  clip: string;
  /** 覆写主挥手（缺省用剪辑自己的 lead / R） */
  lead?: 'R' | 'L';
  /** 覆写本段幅度倍率（缺省用 weaponScale） */
  scale?: number;
  /**
   * v9s.31 · 覆写本段的段间混合时长（秒）。
   *
   * 缺省由「两段姿态差 / 目标角速度」自动算（见 `autoSegBlend`）：姿态差小的快刀
   * 混合更短（不黏），姿态差大的重击混合更长（不硬切）。只有特殊段才需要手写。
   */
  blend?: number;
};

export type SwingPoseViewConfig = {
  enabled: boolean;
  /** 躯干 / 骨盆幅度总倍率（拉 0 可 A/B 对照「只有手臂在动」） */
  bodyScale: number;
  /** 肩部抬升上限（m） */
  shoulderLift: number;
  /** 肩部前送上限（m） */
  shoulderPush: number;
  /** 双手武器攻击时两肩向中线内收（m） */
  shoulderIn: number;
  /** 段间姿态过渡时长（s）：上段收势 → 下段起手不再是单帧跳变 */
  segBlend: number;
  /**
   * v9s.31 · 段间混合的自动时长（按「两段姿态差」映射到本段预算）。
   *
   * 固定 0.1s 的问题：双剑快攻里 0.1s 占整段近一半，连击发黏；
   * 大剑重击姿态差很大，0.1s 内要跨 200°，读起来是硬切。
   * 现在 `segBlend` 退化为「第一段没有来源时的兜底」，实际时长按：
   *   k = clamp(distance / segBlendRef, 0, 1)
   *   span = segBlendMin + (段预算 − segBlendMin) · k
   * 姿态差小的快刀落在下限附近，差大的接近段预算，中间连续过渡。
   */
  segBlendRef?: number;
  /** 自动混合时长下限（s，缺省 0.03）：再快也要有 2 帧，否则就是硬切 */
  segBlendMin?: number;
  /** 自动混合时长上限（s，缺省 0.14）：再大的姿态差也不能拖过 next 的前摇 */
  segBlendMax?: number;
  /**
   * v9s.29 · 进入战斗姿态的淡入时长（s，缺省 0.1）。
   *
   * 待机 → 起手原本是同一帧整体换姿势（「啪」地跳帧）。这里用交叉淡入淡出：
   * 每帧记录「若不打这一击会是什么姿态」，再把战斗姿态按权重混合上去，
   * 起手 0.1s 淡入、收招 0.16s 淡出，两端都不会有单帧跳变。
   */
  poseIn?: number;
  /** v9s.29 · 退出战斗姿态的淡出时长（s，缺省 0.16）。 */
  poseOut?: number;
  /** 各武器幅度倍率（大剑最夸张，短剑收敛） */
  weaponScale: Record<string, number>;
  /**
   * v9s.25：技能动作数据 —— 每把武器的三段（或 N 段）剪辑 id。
   *
   * 新增技能 / 加段 / 换动作全部只改这里 + `clips`：代码只负责采样与写骨骼。
   * 段数不要求是 3，数组多长就循环多长（comboIndex 由 Core 的 comboCount 决定）。
   */
  combo?: Record<string, Array<SwingClipRef | string>>;
  /** v9s.25：剪辑库（id → 语义通道关键帧），见 `core/pose-clip.ts` */
  clips?: Record<string, PoseClip>;
  /**
   * v0.9.337 · 法杖引导姿态：剪辑 id（`clips` 里的键）。
   *
   * 以前是 `writeChannelPose` 里五个魔数（左肩 −1.05 / 左肘 −0.35 / 右肩 −0.45 /
   * 右肘 −0.2 / 躯干 −0.12）。它们不是「调出来的观感参数」，而是**一段动作**：
   * 左手抬高托、右手低引、身体侧一点。既然是一段动作，就该在数据里，且能被
   * `clips` 的通道 / 缓动 / 幅度机制统一处理（换武器、换握法都不用改代码）。
   *
   * 缺省 `'staff.channel'`（配置里那条单帧剪辑）；删掉它会退回「不覆盖手臂」。
   */
  channelClip?: string;
  /**
   * v9s.129 · 派生招的动作表：`link.kind` → 剪辑 id。
   *
   * 派生招（上挑 / 俯冲砍 / 冲锋…）不进 `combat.phase`，因此不走 combo 那条通道；
   * 这里给它们开一张独立映射，表现层 `applyLinkPose` 按 `link.progress` 直接采样，
   * 与普通连击共用 `clips` 里的同一份数据格式（含 bladePitch 反解、刃面滚转等）。
   */
  linkClips?: Record<string, string>;
  /**
   * v0.9.334 · 弓的射击动作：**拉弓一条、撒放一条，中间由姿态混合接上**。
   *
   * 为什么不是一条剪辑：拉弓的进度是「弦拉了多少」（`combat.charge`），撒放的进度是
   * 「后摇走了多少」（释放后的攻击相位）—— 两个量的零点不是同一个。硬塞进一条时间轴，
   * 没续满就松手时进度会从 `charge × splitT` 跳到 `splitT`，实测跳 0.42 个剪辑长度，
   * 就是用户看到的那一下跳帧。
   *
   * 所以数据上是两条，**释放瞬间在姿态层面混过去**（`blend` 秒，缺省 0.06）：
   * 弦从「拉到哪」直接弹回，而不是先补满再弹。这也让「拉满自动发」只要 Core 在
   * charge 到 1 时算释放 —— 动画侧两条路径完全一样。
   *
   * 两条剪辑必须写**同一组通道**（逐通道插值才能对齐）。
   */
  bowShot?: {
    /** 拉弓剪辑 id（进度 = `combat.charge`） */
    draw: string;
    /** 撒放 + 后摇剪辑 id（进度 = 释放后的攻击相位） */
    release: string;
    /** 释放过渡时长（秒，缺省 0.06；0 = 硬切，退化成旧行为） */
    blend?: number;
  };
};

/**
 * v9s.22 · 挥击拖尾（刀光）参数。
 *
 * 打击感来自**轨迹**而不是姿势：同一套攻击关键帧，有刀光和没刀光判若两作。
 * 拖尾按「刃尖速度超过阈值」才记录，静止时不会常亮；采样点按年龄淡出，
 * 所以挥得越快轨迹越长、越亮。
 */
/**
 * v9s.22 · 命中定格（hitstop）。
 *
 * 格斗游戏里最便宜、最有效的一招：命中瞬间把角色动画冻 50~90ms，Core 照常推进。
 * 冻结期间画面静止一瞬，玩家会把它读成「打实了」，冲击力成倍放大，
 * 而且完全不用改物理、判定或任何 Core 逻辑。
 */
export type HitstopViewConfig = {
  enabled: boolean;
  /** 冻结时长（秒），60fps 下 3~5 帧最自然 */
  duration: number;
};

/**
 * v9s.37 · 击地冲击的表现层配置（纯观感，不改判定）。
 *
 * 判定在 Core（`WeaponProfile.groundSlam`），这里只管「砸下去地上要有反应」：
 * 一圈贴地扩散的尘环 + 一次比普通命中更重的镜头下压。
 */
export type GroundSlamViewConfig = {
  enabled: boolean;
  /** 尘环颜色 */
  color: string;
  /** 单圈寿命（秒） */
  duration: number;
  /** 第二圈延迟（秒），错开一点才有「扩散」而不是「一起亮」 */
  delay: number;
  /** 外圈相对判定半径的倍数 */
  outerScale: number;
  /** 镜头震动强度（0~1.5） */
  shake: number;
};

export type TrailViewConfig = {
  enabled: boolean;
  /** 最多采样点数（≈ 帧数），越大轨迹越长 */
  maxSamples: number;
  /** 相邻采样点的最小世界距离（m），避免静止时堆点 */
  minStep: number;
  /** 单个采样点存活时长（秒） */
  life: number;
  /** 触发拖尾的最低刃尖速度（m/s） */
  minSpeed: number;
  /** 颜色（十六进制） */
  color: string;
  /** 亮度倍率（加色混合） */
  intensity: number;
  /** 刃尖额外提亮 0..1 */
  tipBoost: number;
  /**
   * v9s.63：曲线平滑强度 0..1。0 = 保留原始折线（旧行为，A/B 用），
   * 1 = 完全按 Catmull-Rom 切向重采样。挥刀是弧线，采样点直连会读出折角。
   */
  smooth?: number;
  /** v9s.63：相邻采样点之间的细分段数（默认 3），越大刀光越圆润 */
  subdiv?: number;
};

/**
 * v9s.63 · 攻击伤害跳数字（纯 DOM 覆盖层）。
 *
 * 数据源是 Core 的 `world.hitMarks`（按 seq 补播，掉帧不漏），伤害值直接取
 * `HitMark.damage` —— 不自己按配置反推，避免与 Core 的伤害表 / 武器倍率漂移。
 */
export type DamageNumbersViewConfig = {
  enabled: boolean;
  /** 同时存活的数字上限（DOM 对象池容量） */
  pool: number;
  /** 存活时长（秒） */
  life: number;
  /** 上浮速度（像素/秒） */
  rise: number;
  /** 初始水平随机散开幅度（像素），避免同一帧多目标数字叠在一起 */
  jitter: number;
  /** 字号（px） */
  fontSize: number;
  /** 普通命中颜色 */
  color: string;
  /** 致死一击颜色 */
  fatalColor: string;
  /** 描边色（保证浅色数字在亮场景里也读得清） */
  stroke: string;
  /** v9s.63b · 描边宽度 px（0 = 不描边）。缺省 2（旧行为） */
  strokeWidth?: number;
  /** v9s.63b · 峰值不透明度 0..1，淡出从它起算（"淡"的主旋钮）。缺省 1（旧行为） */
  opacity?: number;
  /** v9s.63b · 字重。缺省 900（旧行为） */
  fontWeight?: number;
  /** v9s.63b · 出现瞬间的放大倍率（1 = 不弹）。缺省 1.25（旧行为） */
  popScale?: number;
  /** v9s.63b · 致死一击相对普通命中的字号倍率。缺省 1.28（旧行为） */
  fatalScale?: number;
  /** v9s.63b · 文字阴影 CSS（亮背景可读性）。缺省为重阴影（旧行为） */
  shadow?: string;
  /** v9s.63b(2) · 命中数字向两侧斜上飞溅的水平距离（px）；0 = 不飞溅（旧行为）。缺省 0 */
  scatter?: number;
};

/**
 * v9s.63 · 程序化音效（Web Audio 合成，零外部素材、可逐字节移植）。
 *
 * 浏览器要求用户手势后才能出声：首次 pointerdown / keydown 自动解锁 AudioContext。
 * 全部音色由振荡器 + 噪声缓冲实时合成，不加载任何 wav/mp3，仓库体积与可移植性都不变。
 */
export type AudioViewConfig = {
  enabled: boolean;
  /** 总音量 0..1 */
  volume: number;
  /** 各事件族音量倍率（键 = 事件名，缺省 1） */
  gains?: Record<string, number>;
  /** 同名事件的最小间隔（毫秒），防止掉帧补算一帧多步时叠成爆音 */
  throttleMs: number;
};

/**
 * 角色移动残影 · 克隆 ghost 池方案（v9s.56，纯表现层）。
 *
 * 不做后处理、不动主渲染循环：移动时按节流间隔浅克隆一次 rig 顶层 group
 * （共享几何体、共享各部件原材质引用），冻结在生成时刻的世界位姿，再统一换成
 * 半透明材质、按年龄淡出后回收进对象池。作用于 `bodyTypes`（空 = 所有角色），
 * 站着不动不生成，完全贴合「移动的时候后面有前几帧残影」。
 *
 * v9s.57 增强：
 *  - `spacing` 控制相邻残影的最小世界间距，避免过密（残影「拉一点距离」）；
 *  - `fragment` / `fragmentExp` / `fragmentStart` / `fragmentSpin` 让残影随年龄
 *    沿固定随机方向散开 + 自转，读感即「随时间流逝变碎裂无序化」。
 */
export type AfterimageViewConfig = {
  enabled: boolean;
  /** 对象池容量：最多同时存在的残影数（≈ 残影条数） */
  maxGhosts: number;
  /** 生成间隔（秒）：移动时每隔这么久生成一张快照，避免每帧堆残影 */
  spawnInterval: number;
  /** 相邻残影最小世界间距（m）：距离没拉开就不生成，避免过密；0 = 只按时间 */
  spacing: number;
  /** 单张残影存活时长（秒，≈ 前几帧） */
  life: number;
  /** 触发残影的最低单帧位移（m），低于此值视为静止、不生成 */
  minMove: number;
  /** 残影起始不透明度 */
  baseOpacity: number;
  /** 衰减指数（>1 表示越老淡出越快） */
  fadeExp: number;
  /** 着色：'keep' 保留原部件颜色 / 'tint' 用 color 着色 / 'mono' 单色 */
  tint: 'keep' | 'tint' | 'mono';
  /** tint / mono 时的颜色（十六进制） */
  color: string;
  /** 作用角色：空数组 = 所有角色都生残影；否则只对这些 bodyType 生效 */
  bodyTypes: string[];
  /** 随年龄的碎裂无序化强度（m）：子部件沿固定随机方向散开的最大距离 */
  fragment: number;
  /** 碎裂增长曲线指数（>1 = 越老散得越快） */
  fragmentExp: number;
  /** 碎裂开始时机：残影年龄占 life 的比例，超过后才开始散开 */
  fragmentStart: number;
  /** 碎裂时的随机自转幅度（弧度）：子部件各自绕固定轴旋转 */
  fragmentSpin: number;
  /**
   * v9s.60：残影材质模式。
   *  - 'lit'（默认）：受光柔和半透明（MeshLambertMaterial + FrontSide + depthTest）。
   *    本体写深度把残影挡在身后 → 无颗粒、无叠加发亮、无正反面自交叉。
   *  - 'hash'：alphaHash 随机透明（v9s.59 方案，进不透明队列 + 写深度）。无交叉面干涉，
   *    但屏幕空间抖动带来颗粒 / 磨砂感、且不受光偏亮 —— 仅作 A/B 对比。
   *  - 'blend'：最初的半透明混合（MeshBasicMaterial + transparent + DoubleSide），供回退。
   */
  depthMode?: 'lit' | 'hash' | 'blend';
  /** v9s.60：残影亮度倍率（0..1，默认 0.6）。压暗残影，避免比受光的角色本体更亮 */
  brightness?: number;
  /**
   * v9s.159：残影提亮倍率（默认 1，建议 1.4~2.2）。**只抬亮度、不改色相**，
   * 让残影在深色地面 / 暗场景里读得出来。
   *
   * 为什么需要：长老本体是深蓝灰长袍 + 米色皮肤，地面也是深色 —— 残影哪怕位置正确、
   * 不透明度 0.4，叠上去也就十几个色阶差异，玩家「连一点痕迹都看不到」。
   * 提亮后残影仍是角色本色（同色相），只是像「发光的幻影」一样能看见。
   */
  glow?: number;
  /** v9s.59：生成时沿运动反方向把整张快照后推的米数（默认 0.05），避免与角色共面干涉 */
  behindBias?: number;
  /**
   * v9s.159：侧向剥离（米，默认 0）。残影随年龄沿「垂直于运动方向」的水平轴剥离，
   * 奇偶槽位左右交替。
   *
   * 为什么需要：第三人称跟随相机基本沿运动方向看过去，纯后推的残影串被透视压扁成
   * 与角色完全重合的一坨 —— 玩家「一点痕迹都看不到」（实测：把残影强制染红后，
   * 8 条残影几乎完全盖在角色身上）。给每条残影一个逐渐增大的侧向偏移后，
   * 拖尾会在屏幕上张开成一串分身，从任何相机角度都能读出来。
   */
  sideBias?: number;
  /** v9s.159：上浮（米，默认 0）。残影随年龄轻微上升，跟随视角下也能读出层次。 */
  lift?: number;
  /** v9s.159：放大倍率（默认 0）。残影随年龄放大到 (1 + grow) 倍，越过本体轮廓后更易读。 */
  grow?: number;
  /**
   * v9s.159：残影是否忽略深度测试（默认 false = 正常被场景遮挡）。
   *
   * 跟随相机基本沿运动方向看，残影串正好压在角色轮廓上；一旦残影比本体略远 / 共面，
   * 就会被本体的深度挤掉，整条拖影直接看不见（实测：把 depthTest 关掉立刻出现）。
   * 幻影本来就是「透出来」的东西，开启后残影恒可见（代价是会盖住近处的墙 / 物件）。
   */
  noDepthTest?: boolean;
  /**
   * v9s.162：残影随年龄沿「生成那一帧的运动方向」缓慢漂移的米数（默认 0 = 冻结在原位）。
   *
   * 只后推 + 侧偏的残影是「死」的：它停在生成点不动，读起来像贴纸。给一点点沿运动方向的
   * 缓慢滑动（life 内最多漂 0.3~0.5m，约 0.3m/s），残影就有「运动余势」的粘滞感 ——
   * 既不会甩开本体、也不会糊成一坨。
   */
  drift?: number;
  /**
   * v9s.162：残影是否写深度（默认 false = 旧观感）。
   *
   * 半透明 + depthWrite=false 时，一个封闭盒子的**所有面**都会被画出来（外表面、内壁、
   * 合皮拼接处的内部面），叠在一起就是「能看穿到背面、里面一堆脏面」。打开后由深度测试
   * 只保留每个像素最近的那一层，残影读起来是一层干净的薄壳；槽位之间仍按距离从远到近
   * 排序，后面的残影不会被前面的整块吃掉。
   */
  depthWrite?: boolean;
  /**
   * v9s.162：全程常驻时**静止**状态下的生成间隔（秒，默认 spawnInterval × 6）。
   *
   * 移动时按距离节流（spacing），静止时没有位移、只能按时间节流：若沿用移动的
   * 0.03s，22 个槽会在半秒内全堆在角色身上，看起来就是「角色炸成一团碎片」。
   * 静止给 0.4~0.6s 一个，配合较短的 life，残影只在周身淡入淡出 2~3 个。
   */
  idleInterval?: number;
  /** v9s.162：静止常驻时残影绕本体铺开的半径（米，默认 0.9）；移动时不使用 */
  idleSpread?: number;
  /**
   * v9s.62：全程常驻幻影。为 true 时静止也按 spawnInterval 生成残影（不依赖
   * moving / minMove / spacing），角色不动时仍有幻影在原地浮现、随年龄碎裂消散。
   * 移动时仍保留 spacing 距离节流，不会因此变密。纯表现，不碰 Core。
   */
  alwaysOn?: boolean;
  /**
   * v9s.62：克隆残影是否投射 / 接收阴影。默认 false —— 虚影不投影，避免一串半透明
   * 残影在地面 / 墙上投出硬阴影（观感脏，还多吃一遍 shadow pass）。
   */
  castShadow?: boolean;
};

/**
 * 角色移动残影 · RT 反馈方案（v9s.57，纯表现层，测试用）。
 *
 * 与克隆 ghost 池不同，这里走「离屏 RenderTarget + 逐帧反馈」：每帧把目标角色
 * 单独渲到一张 RT，再让上一帧的累积残影乘衰减、轻微放大后叠回，最后合成到屏幕。
 * 角色移动时旧帧被不断复用 → 自然拉出跟随的拖尾 / 雾化残影，且天然「随时间消散」。
 *
 * 默认作用于机器人（`sentinel`）做对照测试；纯表现，不碰 Core、不引入命中。
 */
export type AfterimageRtViewConfig = {
  enabled: boolean;
  /** 作用角色：空数组 = 所有角色；否则只对这些 bodyType 生效 */
  bodyTypes: string[];
  /** 反馈衰减：每帧旧残影乘以该系数（<1 表示逐渐消失） */
  decay: number;
  /** 反馈时的轻微放大（>1）：让残影向外扩散、产生无序拖尾 smear */
  scale: number;
  /** 合成到屏幕的强度（0..1+） */
  intensity: number;
  /** 合成混合模式：'add' 叠加发光 / 'normal' 正常混合 */
  mode: 'add' | 'normal';
  /** 着色：'keep' 保留原色 / 'tint' 用 color 着色 / 'mono' 单色 */
  tint: 'keep' | 'tint' | 'mono';
  /** tint / mono 时的颜色（十六进制） */
  color: string;
  /**
   * v9s.59：RT 采样率（0.2~1，默认 0.5）。三张 RT 按 drawingBuffer×该值建，
   * 填充率降到 scale²；compose 线性放大顺带得到一次免费模糊。RT 最有效的性能旋钮。
   */
  resolutionScale?: number;
  /** @deprecated v9s.60 起移除模糊实现（观感糊 + 掉帧）。保留字段仅为兼容旧配置，传了也不生效。 */
  blur?: number;
  /**
   * v9s.60：时间降采样步长（1~4，默认 2）。每 N 帧才跑一次「角色重渲 + 累积反馈」，
   * 其余帧只做一次便宜的合成 → 移动时 RT 开销近似减半；1 = 关闭（每帧完整反馈）。
   */
  updateStride?: number;
  /**
   * v9s.59：相机缩放解耦（默认 true）。扩散锚定角色屏幕投影 + 历史帧按 prevDist/curDist
   * 重投影 + 扩散/模糊按相机距离归一 → 拖尾「在场景里大小不随相机缩放」。
   */
  worldScale?: boolean;
  /** v9s.59：相机参考距离（0=首帧自学习）。用于把扩散量归一化到该距离下的世界尺度 */
  refDistance?: number;
  /**
   * v9s.62：遮挡矩形逐像素裁切（默认 true）。把挡在相机→角色之间的遮挡物投影成
   * 屏幕 uv 矩形，落在其中的残影 alpha 裁 0 —— 只裁被挡住的部分，墙外残影完整保留。
   * 传了 occluders 才生效；false 则退回 v9s.61 的「整体按可见比例变淡」。
   */
  occlusionClip?: boolean;
};

/**
 * v9s.22 · 四肢伸缩 / 挤压（squash & stretch）。
 *
 * 现状的痛点是「动作幅度不够夸张」：方块人手臂只有 0.36 m（比肩宽 0.6 还短），
 * 挥击看上去就是在原地比划。业界 2D 动画靠「拉长、压扁」把力量感做出来
 * （Disney 十二原则里的 squash & stretch），3D 里就是给骨骼段做非均匀缩放。
 *
 * 这里刻意**不做**无限伸缩：骨骼变长会把体素拉成面条，且手的位置会和碰撞盒脱节。
 * 只允许「短促、峰值小、带体积补偿」的形变 —— 拉伸时自动收细、压扁时自动变粗，
 * 模拟橡皮的泊松效应，观感才不会廉价。
 */
export type StretchViewConfig = {
  /** 总开关：false = 所有 scale 恒为 1（精确回到旧姿态） */
  enabled: boolean;
  /** 挥出瞬间手臂沿骨长的峰值（1 = 不拉长；1.15 = 峰值拉长 15%） */
  swingArm: number;
  /** 蓄势 / 收招时手臂的压缩（<1 变短变粗，例如 0.94） */
  chargeArm: number;
  /** 跑动时腿部沿骨长的峰值（1 = 不拉长） */
  runLeg: number;
  /** 躯干随挥击的拉伸幅度，相对手臂的增益（0 = 躯干不参与） */
  torsoGain: number;
  /** 命中瞬间的整体挤压量（0..1，0 = 不做命中 squash） */
  impactSquash: number;
  /** 撞击脉冲的衰减速率（1/s），约 1/decay 秒回到原状 */
  impactDecay: number;
  /**
   * 体积补偿指数：along^-this 作为垂直方向缩放。
   * 0.5 ≈ 体积守恒（拉长就变细）；0 = 完全不变粗细（真正的「拉长条」）；
   * 1.5 = 反向夸张（拉长还变粗，卡通感更强）。
   */
  volumeExp: number;
  /** scale 的指数平滑速率（1/s），避免姿态跳变时手臂「啪」地弹一下 */
  smoothing: number;
};

export type OrientationViewConfig = {
  /** 下盘朝「移动方向」带转的比例（0 = 完全跟身体，1 = 完全跟移动方向）。
   *  v8b 起只是幅度系数，配合 hipYawMaxDeg 限幅，由连续侧向占比驱动、指数平滑，
   *  不再用 wrapAngle(moveYaw - bodyYaw)（±π 会翻转，引导/后退时下盘跳变）。 */
  legYawScale: number;
  /** 下盘偏航的最大角度（度），限幅避免大角度转身带来的朝向突兀 */
  hipYawMaxDeg: number;
  /** 下盘偏航的指数平滑速率（1/s，越大越快），帧率无关 */
  hipYawSmoothing: number;
  /** 头部枢轴相对身体顶部的高度 */
  headPivotHeight: number;
};

/**
 * 移动惯性带来的身体倾斜（纯表现）：启动前倾、刹车后仰、绕圈侧倾。
 * 由表现层按速度/朝向的帧差派生，不进入 Core 状态，不影响确定性与快照。
 */
export type LeanViewConfig = {
  /**
   * 前后倾斜增益（弧度 per m/s²）。v9s.93：加速度先在**世界空间**平滑成矢量，
   * 再投影到当帧身体前方；这里增益作用在投影之后。低通与旋转投影不可交换，
   * 顺序错了会把「转身」滤成一次虚假加减速。
   */
  accelGain: number;
  /**
   * v0.9.383 · 侧倾增益（弧度 per m/s² 横向加速度）。
   *
   * 旧名 `turnGain`，作用在 `turnRate × speed`（≈ 向心加速度）上；现在直接吃
   * `smoothA` 在身体右向量上的投影 —— 转弯、斜向加速、急停横移都是同一个量。
   * 绕圈时两者数值相同（`ω·v ≡ a_lat`），所以 0.05 不用改。
   */
  sideAccelGain: number;
  /** 前后 / 侧向最大倾角（度） */
  maxForwardDeg: number;
  maxSideDeg: number;
  /**
   * v0.9.364：**后仰**单独的上限（度），`maxForwardDeg` 只管前倾。
   *
   * 刹车时加速度是阶跃：`friction=14`、3.8 m/s 对应 **−53 m/s²**，
   * `accelGain=0.02` 一乘就是 −1.06 rad，早就顶在 `maxForwardDeg`(13°) 上。
   * 而跑动稳态的加速度≈0，前倾实际只有 1.6° —— 于是「跑起来微微前倾 1.6°、
   * 一松手后仰 5°」，方向与幅度都不对称，观感就是「停步时忽然往后仰一下」。
   *
   * 默认 3°：重心后坐能读出来，但不会读成「被人在背后拽了一把」。
   */
  maxBackDeg: number;

  /** 指数平滑速率（1/s），越大跟随越紧；作用在世界空间加速度矢量上。 */
  smoothing: number;
  /* ---- v8g：惯性倾斜不再只写上半身 ---- */
  /** 盆骨随惯性倾斜的比例 0..1（相对上半身，明显小于 1，避免整个人被掀翻） */
  pelvisTiltGain: number;
  /** 盆骨沿倾斜方向的小幅重心平移（m / rad） */
  pelvisShift: number;
  /**
   * v0.9.381 · **侧倾共线度的分离速率**（1/s），时间常数 τ = 1 / 它。
   *
   * ## 要分开的两件事
   *
   * | 场景 | 信号 | 该有的形状 |
   * | --- | --- | --- |
   * | 左右晃（横移换向） | `leanSide` 反复变号、均值≈0 | 腰上折，上身倾一些 |
   * | 过弯（连续一个方向转） | `leanSide` 持续同号 | 一根杆：支撑点→骨盆→上身共线 |
   *
   * 区别就是**稳态分量占比**。用一阶低通把它拆开：
   * `d = LPF(leanSide)`、`e = LPF(|leanSide − d|)`、`k = |d| / (|d| + e)`。
   *
   * 实测（横移 8 帧换向 vs 前进 + 1.5°/帧 过弯）：
   *
   * | 场景 | leanSide 均值 | 峰峰 | 符号翻转 | k(τ=0.2) | k(τ=0.35) | k(τ=0.5) |
   * | --- | --- | --- | --- | --- | --- | --- |
   * | 横移来回 | 0.10° | 9.7° | 8 次 | 0.020 | **0.026** | 0.017 |
   * | 过弯 | −10.6° | 6.1° | 0 次 | 0.862 | **0.820** | 0.761 |
   *
   * 两档差 30 倍，τ 在 0.2~0.5s 之间都不敏感，默认 2.9（τ≈0.34s）。
   *
   * ## 只作用于侧倾（roll）
   *
   * 前后方向没有「绕圈」这回事，而「加速前倾」正是靠上身折出来的 —— 压掉它等于删掉表现。
   * 这个不对称是有意的（`docs/systems/inertia-lean.md` §4）。
   *
   * 配 0 = 关掉分解，`k` 恒为 0（退回「腰上折」那一半，但**总倾角仍是 `leanSide`**）。
   */
  sideCohesionSmoothing: number;
  /**
   * v0.9.381 · **共线度上限** 0..1：`sideCohesion` 是「信号有多像过弯」，这是「敢兑现多少」。
   *
   * 两者必须分开，因为兑现的代价落在腿上：骨盆绕 Z 转 θ，一侧髋升高 `hipHalf·sinθ`，
   * 而默认站姿直腿、脚间距窄，横向没有余量。实测（standard，356 帧剧本）：
   *
   * | 上限 | 最大超伸 | 直腿帧 | 浮脚帧 |
   * | --- | --- | --- | --- |
   * | 0（不共线） | 9.6mm | 0 | 69 |
   * | 0.3 | 14.1mm | 0 | 64 |
   * | **0.5** | **17.1mm** | **0** | **64** |
   * | 1.0 | 22.1mm | 1 | 66 |
   *
   * 默认 0.5：直腿帧仍是 0、浮脚比旧值少 5 帧；拉满会多出一帧直腿，那一条不能放。
   * 想看到「一根杆」的极端档可以把面板滑条拖到 1（代价就是那一帧）。
   */
  sideCohesionMax: number;
  /**
   * v0.9.382 · 头的世界 roll 跟随身体侧倾的比例 0..1（0 = 死锁水平）。
   *
   * 为什么不是 0：躯干倒了 10° 而头端得笔直，观感是「探肩偷听」（用户 2026-11-20 报）。
   * 为什么不是 1：人的头由前庭稳住，不会跟躯干完全同步；短跑过弯实测约 60~80%。
   * 跟随目标只取「给到骨盆 + 上身的侧倾」，不含弓背 / 俯仰复合出来的 roll ——
   * 所以 v0.9.309 修的「弓背转身头歪」不受影响（那时目标 ≈ 0）。
   */
  headRollFollow: number;
  /**
   * v0.9.384 · **倾斜 → 腿外展**的增益（rad / rad）。0 = 关。
   *
   * 过弯时脚走的圆的半径比髋大，所以「脚相对髋向外」是几何事实，不是风格选择。
   * 值 = 1 表示腿相对垂直外展 `|leanSide|` 那么多。正号让脚朝**倾斜的反方向**动
   * （向右倾 → 脚往左撑）。
   */
  leanLegGain?: number;
  /**
   * v0.9.380 · **倾斜支点**：骨盆绕哪一点转，0 = 髋，1 = 脚底。
   *
   * ## 为什么需要它
   *
   * `pelvisShift` 是一个**独立参数**（m/rad），与 `pelvisTiltGain` 没有任何几何关系。
   * 反推它隐含的支点深度：`pelvisShift / pelvisTiltGain = 0.018 / 0.35 = 5.1cm` ——
   * 也就是「骨盆绕髋下方 5cm 的一点转」，**不是脚底**（40cm）。
   *
   * 后果在 pitch 方向最明显：脚在髋下方 40cm，绕 5cm 支点转 4.55°，
   * 脚被**前后甩 27.7mm**，脚又被 IK 钉死 → 腿被拉/压 27.7mm。这就是「一倾斜就拉腿」。
   *
   * 绕脚底转（`pivot = 1`）时，脚在支点上、位移为 0，骨盆整体前移 `h·sinθ`（31.7mm），
   * 腿只多伸 0.0mm。代价是骨盆的平移量从 4mm 变成 32mm —— 观感是「重心真的前移了」，
   * 而不是「身体原地转、脚被拽」。
   *
   * ## 为什么是 0..1 而不是米
   *
   * 米会绑在体型上：同一个「支点深 5cm」，对 0.4m 腿是 12.5%、对 0.68m 腿是 7.4%。
   * 归一化之后 `pivot = 1` 恒等于脚底，换体型不用改一个数 —— 与 `hips.p` 用「增量/腿长」
   * 是同一个理由（`anim/pose.ts` 的口径注释）。
   *
   * ## 与 `pelvisShift` 的关系
   *
   * **本键存在时覆盖 `pelvisShift`**：位移由 `legLen · sin(θ_p) · pivot` 算出。
   * 缺省（undefined）= 走旧的线性式，逐位兼容 —— 旧配置、旧快照、假人都不受影响。
   *
   * ## roll 方向它解决不了
   *
   * 侧倾是绕 Z 轴，脚在 x 方向 ±0.2m，产生的位移是**垂直**的（`x·θ`，与支点深度无关）。
   * 3.85° 对应 ±13.4mm，换任何支点都消不掉（`docs/systems/inertia-lean.md` §3）。
   * 那一轴只能靠减小倾角、缩窄站姿，或让骨盆不 roll（`pivot` 只管 pitch/z）。
   */
  pelvisPivot?: number;
  /**
   * v0.9.380 · **侧倾**支点，覆盖 `pelvisPivot` 的 roll 那一半。
   *
   * ## 为什么两轴要分开
   *
   * 实测（`travel-trace` 剧本，standard 体型，超伸上限 6mm）：
   *
   * | pivot | 最大超伸 | 支撑脚浮空帧 |
   * | --- | --- | --- |
   * | 0.13（旧等效） | 5.3mm | 149 |
   * | 0.4 | 9.6mm | 147 |
   * | 0.6 | 12.6mm | 146 |
   * | 1.0 | 16.0mm | 143 |
   *
   * 抬高的部分**全部记在 pitch 账上**：超伸在「斜退（反向 + 横）」段，
   * 角色转身向后走时骨盆后移 32mm，脚被锚在前方，腿够不着。
   *
   * 侧倾不一样：`roll` 的位移是**横向**的，而横移时腿本来就外展、可达余量更宽；
   * 更重要的是侧倾的位移与「重心往旋转中心移」是同一件事（运动员转弯的观感来源）。
   *
   * 所以分轴：pitch 保守（可达性优先），roll 可以给足（观感优先）。
   * 缺省时两轴都跟 `pelvisPivot`。
   *
   * v0.9.390：roll 已给到 **1.0（绕脚底）** —— 当年卡在 0.8 的「tall 直腿 0 → 2」
   * 是 `leanLegGain = 0` 时代的读数，外展 0.45 上线后不复现；代价只剩斜退 3 帧
   * 1.7mm（摆动脚）。pitch 仍是 0.4（前后那一轴的转臂还乘着 `pelvisPitch`，
   * 改它要动算式，见 `docs/systems/inertia-lean.md` §5）。
   */
  pelvisPivotRoll?: number;
  /**
   * 移动时身体略微下沉的最大深度（**米**），按 `anim/pelvis-drop.ts` 的权重取用（走路即满额）。
   *
   * 字段名带 `M` 是刻意的：这套配置的**唯一长度单位是米**（世界单位，腿长 0.62 m、
   * 冲刺 4.2 m/s 都用它），后缀只是把「这是长度、单位是米」写进名字 —— 上一版叫
   * `moveCrouch`，读到的人要先猜它是米还是厘米（现在叫 `moveCrouchM`）。
   *
   * 给人看的地方一律换算成厘米（调试面板滑杆 / 文档 / 代码评审），因为 6.5 cm
   * 比 0.065 好判断。**但配置文件里不存厘米**：中间加一层 100 倍换算，漏一处就是灾难。
   */
  moveCrouchM: number;
  /** 下沉形状的死区（m/s）：低于它的移动不沉 —— 站定微动不该让身体起伏。缺省 0.2 */
  moveCrouchDeadzone?: number;
  /** 下沉形状的满额速度（m/s）：到这个速度吃满 `moveCrouchM`。缺省 1.2（走路速度） */
  moveCrouchRefSpeed?: number;
  /** 下沉量的指数平滑速率（1/s） */
  crouchSmoothing: number;
  /**
   * 速度体态（`2.96`）自己的一根时间常数（1/s）。缺省 = 沿用 `crouchSmoothing`。
   *
   * 为什么不共用：`crouchSmoothing` 同时管「下沉 / 步态收放」与「速度前倾」，
   * 想单独让倾角跟得慢一点（停步时前倾松得更缓）就必须分开，否则会顺手改步态。
   */
  speedPostureSmoothing?: number;

  /* ---- 体态随速度（纯表现层；speedPitchDeg 缺省/为 0 时逐帧等价旧行为） ---- */
  /**
   * 速度体态：满速（带符号前向速度比到 `speedPitchRef`）时沿**移动方向**附加的躯干
   * 前倾（度）。v9s.92 起驱动量是 `(v·forward)/moveSpeed` —— 前进为正（前倾）、
   * 后退为负（后仰）、侧移为 0（不前后倾），与惯性层 leanForward 的符号约定一致；
   * 早期用 hypot(vx,vz) 模长恒正，导致「面朝敌人后退时上身仍往前趴」。
   * 与 `moveCrouchM` 分工明确：那个压低骨盆（垂直下沉），这个只转躯干（角度），
   * 共用同一份平滑输入，不重复写下沉。0 / 缺省 = 关闭。
   */
  speedPitchDeg?: number;
  /** 死区（0..0.95，相对满速比）：平滑速度比**绝对值**低于此值完全不倾斜，避免起步就点头。 */
  speedPitchDeadzone?: number;
  /** 满速参考（|v·forward| / moveSpeed），缺省 1.75 = core.sprintMultiplier；常速约 0.57。 */
  speedPitchRef?: number;
  /** 后退（负向）时的幅度系数 0..1，缺省 0.5：后撤步后仰比冲刺前倾温和。0 = 后退完全不倾。 */
  speedPitchBackScale?: number;
  /**
   * v0.9.383 · **侧向份额** 0..1（相对 `speedPitchDeg`），缺省 1。
   *
   * 前后与左右不再是两个来源，而是**同一个世界速度矢量**在当帧身体两轴上的投影
   * （`anim/lean-axis.ts`）。所以这一层天生就有侧向分量：横移、斜走、转身的过渡期
   * 都应该「往移动方向压」，而不是只有前后倾。
   *
   * 为什么是 1：轴统一的不变量是**模长恒定**（`hypot(pitch, side) ≡ |v|·k`）。
   * 任何 <1 的份额都会让倾斜矢量画椭圆 —— 长轴永远在前向，转身时头就不是同心圆了。
   * 实测 0.55 时「速度不变只转 90°」的模长从 3.83° 掉到 2.11°。
   * 0 = 退回旧行为（只有前后倾），只用于 A/B。
   */
  speedSideScale?: number;
};

/**
 * 两骨 IK 足部锚定（v8g，纯表现层）。
 * 在此之前实验台只有 FK 与解析摆腿，没有 IK；程序动画推走骨盆时脚只能跟着飘。
 * 这里把「脚的落点」作为世界锚点，用两骨 IK 反解髋/膝角，把额外骨盆位移吸收进腿里。
 * 所有参数纯数值、Core 零改动，enabled=false 可精确回到旧 FK 姿态做 A/B 对照。
 */
export type IKViewConfig = {
  /** 总开关：false = 完全不跑 IK（旧行为） */
  enabled: boolean;
  /**
   * v0.9.375 · **水平位置补偿**（缺省 / 省略 = 开）。关 = 只锁朝向 + 只做落地。
   *
   * 关掉后跳过两段：
   *  · 2.5 · 锚点向世界落点混合 —— 把脚钉在地面上，身体走开 / 被惯性推走就只能拉腿；
   *  · 3.4 · 骨盆下沉 —— 够不着时压髋，它本身就是给拉腿兜底的补丁。
   *
   * 保留：地板兜底、3.5 可达性收缩、两骨解算、脚锁。所以脚**不会陷进地板**，只是水平
   * 方向跟着步态 FK 滑 —— 也就是用户记忆里「只是滑步」的那种观感。
   *
   * 为什么不是「连解算一起关」：实测只留脚锁时脚底穿地 2~8cm（右 −74、左 −51mm），
   * 因为步态 FK 的脚高本来就不准，这一直是位置链在补的。那样不是「旧观感」，是另一
   * 个 bug —— 所以这一档的边界画在「水平」上，不画在「位置」上。
   */
  positionLock?: boolean;
  /** 足部锚定权重 0..1：1 = 脚完全钉在步态落点，0 = 完全交给 FK */
  weight: number;
  /** 攻击期间权重倍率 0..1：留一点跨步自由度，避免挥击时脚被钉死 */
  attackScale: number;
  /** 单帧最大角度修正（度），防止目标突变造成抽搐 */
  maxCorrectionDeg: number;
  /**
   * v9s.x · **骨盆为「脚够不着」让出的最大高度**（m，0 / 省略 = 关）。**默认 0.05**。
   *
   * 站姿把腿用满了（待机 髋脚距/腿长 = 0.975），水平只剩几厘米预算。世界锚点一旦
   * 超出这个预算，两骨解算只有三条出路：脚滑走（溜冰）、腿解成直棍（拉直）、
   * 或者**让髋降低**。前两条都是可见的坏，第三条是人在走路时真的会做的事。
   *
   * 有状态：需求出现 45/s（≈22ms）沉下去，消失 6/s（≈170ms）回正 —— 两段都走时间常数，
   * 跨过阈值那一帧不瞬移（无状态版实测 24mm/帧）。只看**踩在地上**的脚，按最紧的一只
   * 算一次。实测 356 帧剧本两副骨架：直腿 17→13 / 29→7，超伸 81→65 / 76→47，
   * **滑移中位不变**（2.6 / 1.5mm），最大下沉 26.9 / 22.2mm。
   *
   * 0.05 不是「预算」（即算即用，需求从没超过 27mm），而是**上限闸门**：它挡的是
   * 「锚点水平方向自己就超了、再多沉也够不着」的情况（横移那一族），别让身体无底洞地矮下去。
   * 细节与 A/B 表见 `docs/systems/leg-reach-budget.md` §1.3。
   */
  pelvisDropM?: number;
  /**
   * v9s.155 · 落脚对齐：把脚的**迈步轴**从下盘朝向拨到真实移动方向。
   *
   * 只改水平面内的方向（绕各自髋旋转锚点），步幅 / 抬腿弧线 / 膝弯原样保留。
   * 角差窗口是刻意的四段：直走不动、中等角差逐渐接管、大角差满权重、再大就关掉
   * （超过 90° 该翻转摆动符号，硬转会把左右脚转到对方那一侧）。
   */
  footSwing?: {
    enabled?: boolean;
    /** 角差小于这个值时完全不动（度）：直走 / 微斜走逐位等于旧行为 */
    lowDeg?: number;
    /** 角差到这里权重满（度） */
    fullDeg?: number;
    /** 角差超过这里开始淡出（度） */
    highDeg?: number;
    /** 角差到这里完全关闭（度） */
    maxDeg?: number;
    /** 速度下限（m/s）：低于它方向是噪声，不接管 */
    minSpeed?: number;
    /**
     * v0.9.302 · 起步跨步：锚点**沿移动方向落在髋后方**超过这么多米，就把这只脚
     * 抬起来迈到「髋 + 前向 × 半步」。0 = 关。
     *
     * 停步之后起步的那 0.2s，两只脚都还被钉在「停步时的世界点」上，而身体冲出去
     * 0.35m —— 锚点在髋后方 0.4m 外，**腿够不着**。`ikErr = 0` 看着正常，实际是
     * 解算器把脚按在可达边界、跟着身体滑（起步 60 帧贴地脚累计 2.4m）。
     *
     * 判据用方向不用距离：侧走 / 后退 / 攻击的锚点离得一样远，但那是「脚踩实了、
     * 身体走开」，不该迈步 —— 只有「落在后面」才需要迈。
     *
     * v0.9.304：白名单只认 `wasStopped`（真停稳过）。`grip` / `settleU` 是常驻痕迹，
     * 拿它们当门会让同一只脚反复跨（视觉：那条腿一直小幅度往前探）。
     */
    stepOutM?: number;
    /** 一次跨步的时长（s）；实际会被单步时间 `(stride/2)/速度 × 0.8` 夹小 */
    stepOutSec?: number;
    /** 跨步抬脚高度（m） */
    stepOutLiftM?: number;
    /**
     * 跨步落点的前伸（m）—— **固定值**，不再和 `stride × reachRatio` 取大。
     *
     * v0.9.304：后者全速时是 0.35m，两只脚先后都落到髋前 0.35m ——「两条腿同时
     * 在前面」。半步 0.2m 只到髋前一点，落地的脚被身体超过一次就变回后脚。
     */
    stepOutReachM?: number;
    /**
     * v9s.x · **IK 修正上限**（m）：支撑脚的目标离本帧真实脚位超过它就截断。
     *
     * 用户反馈「移动时有时候会被拉扯」——支撑相的目标是世界锚点，锚点离得太远时
     * IK 要么一帧把脚拽过去，要么把腿拉直、脚留在原地。两种都读作被扯。
     * 截断之后脚落在「锚点与自己之间」：钉地少一点、多一点滑，但腿不会被拽直。
     * 0 或省略 = 不截（旧行为）。
     */
    maxCorrectionM?: number;
  };
  /**
   * v0.9.291 · **手不许穿过地面**（`rig/hand-floor.ts`）。缺省 = 开。
   *
   * 这是驱动层的**修正**，不是语义目标点（`hand.p`）：动画层没说手该去哪，
   * 只是这个姿态让手钻进了地里 —— 与脚的落脚 IK 同构，但只有「往上抬」一个方向。
   *
   * 触发条件是几何而不是角色：`armLength > 肩高` 的体型（蛙人、幻影老头）站着
   * 手就已经在地面以下，攻击下劈时更深。钱账见 `docs/systems/hand-reach-budget.md`。
   */
  handFloor?: {
    /** false = 整层不存在（A/B 对照） */
    enabled?: boolean;
    /** 手最低点离地面的参考米（× `rigScaleFor(legLen)`） */
    marginM?: number;
  };
};

/**
 * v9s.171 · 武器末端点滞后（见 `WeaponMountConfig.tipLag`）。
 *
 * 只做「方向」的滞后：把武器长轴的世界方向低通，再绕握点旋转到延迟方向。
 * 因此它天然是「随运动方向」的 —— 朝哪挥就朝哪拖，不挥就不拖。
 */
export type WeaponTipLagConfig = {
  /*
   * v0.9.326：原先的 `weapons?: WeaponId[]` 名单已删 —— 「哪把武器有末端滞后」是
   * **那把武器的属性**，写在 `config/view/weapons/{id}.json` 的 `tipLag: true`，
   * 与它的挂点、其它视图数据放在一起。这里只剩「这一类效果调多大」的参数。
   */
  /** 最大滞后角（度，0 / 未配 = 关闭）。挥得再快也不会超过它，避免剑与手脱节。 */
  maxDeg?: number;
  /**
   * 末端方向的一阶跟随时间常数（秒）。约等于「末端晚到多久」：
   * 0.05 在 8 rad/s 的挥速下解出 ≈ 23°（会被 `maxDeg` 夹住），静止时自动归零。
   */
  tau?: number;
};

/**
 * v9s.218 · 刀身「背风面抹开」速度拖影（见 `WeaponMountConfig.bladeSmear`）。
 *
 * 与 `tipLag` 的区别：`tipLag` 把整把剑当刚体绕握点转，剑身硬、只是指向慢半拍；
 * 这里是**逐顶点形变** —— 挥砍瞬间沿运动反方向把刀身背风侧的顶点拉长，越靠刀尖、
 * 越靠背风边拉得越远，做出漫画速度线那种被抹开的尖楔。
 *
 * 实现上每帧只写合批后 `weaponSkin` 网格的 `position` attribute（顶点早已烘到武器
 * Group 局部，见 skin-merge），不碰骨骼 / 材质 / 快照。`enabled` 缺省或 false 时
 * 连几何都不读，正常玩法逐帧零影响。
 */
export type WeaponBladeSmearConfig = {
  /**
   * 总闸：是否启用整层。缺省 / false = 完全不碰几何（正式玩法默认关闭）。
   *
   * v0.9.326：**「哪把武器有刀身抹开」不在这里** —— 原先的 `weapons?: WeaponId[]`
   * 名单已删，改成 `config/view/weapons/{id}.json` 的 `bladeSmear: true`
   * （那把武器自己的视图数据）。这里只留「效果调多大」的参数与实验总闸。
   */
  enabled?: boolean;
  /** 背风侧刀尖顶点的最大后拉距离（m，武器局部空间） */
  maxLen?: number;
  /** 刀尖线速度达到此值（m/s）时强度饱和为 1 */
  speedRef?: number;
  /** 速度向量的一阶跟随时间常数（秒）。越大拖影越绵长、越不容易被单帧抖动带偏 */
  tau?: number;
  /** 速度掉下来后的回弹时间常数（秒）。比 `tau` 小才收得干净，不留一截尾巴 */
  releaseTau?: number;
  /** 沿刀身长度的权重指数（>1 = 越靠刀尖拉得越长） */
  alongExp?: number;
  /** 背风侧权重指数（>1 = 拉伸集中在最背风的边缘，形成尖楔） */
  backExp?: number;
  /** 刀身起点 / 终点在武器局部空间的 Y（m）；起点以下的柄与护手完全不动 */
  bladeStartY?: number;
  bladeEndY?: number;
  /** 迎风侧保留的拉伸比例（0 = 迎风面完全不动，只有背风面被抹开） */
  baseRatio?: number;
  /**
   * 渐隐强度（0~1）：按逐顶点拉伸权重压暗顶点色，做出漫画速度线「越拖越淡」。
   * 只压暗、不染别的颜色、不开 transparent —— 刀身本体色与深度关系都保持原样。
   */
  fade?: number;
};

/**
 * v0.9.335 · 挂点**约束规则** —— 「武器挂上之后朝向谁」。
 *
 * 与五个挂点角是同一件事的两半：那五个数决定「武器在手下的哪个角度」，
 * 这条决定「这个角度是不是被外力接管」。
 *
 * | 规则 | 含义 | 谁在用 |
 * | --- | --- | --- |
 * | `free` | 不约束：完全跟手（手转到哪就指到哪） | 全部近战 |
 * | `lock-torso-pitch` | 锁到「躯干偏航 × 世界水平」：俯仰 / 滚转归零，偏航跟躯干 | 远程（弓 / 弩） |
 *
 * 为什么远程要锁：拉弓是「一只手前伸、一只手抬肘后拉」，两只小臂的俯仰累计接近 90°。
 * 让弓跟着手走，弓面就会朝天或朝地。老做法是每帧减一个 `-(shR.x + elR.x)` ——
 * 那是个**近似**：YXZ 分解下 `shR.x` 会随偏航漂、腕部滞后与躯干俯仰都没进这条链。
 * 锁规则不猜补偿量，直接反解「手的世界朝向到目标朝向」的四元数，链上有几层都对。
 *
 * 左右瞄准**不在**这条规则的职责里：这里只做正前方，将来的 aim 修正层
 * （带脊柱旋转）在目标姿态之后叠加，两者不冲突。
 */
export type WeaponSocketRule = 'free' | 'lock-torso-pitch';

/**
 * v0.9.326 · 单把武器的**挂点档案** —— 「这把武器怎么挂在手上」。
 *
 * 前五个量以前由 `voxel-rig.ts` 里五个函数各自 `if (w === 'xxx')` 决定，是同一张表
 * 的五份副本（详见 `presentation/rig/weapon-mount.ts` 的文件头）。现在它们从
 * `core.combat.weapons[id].traits` 的**语义**推出来（archetype / shield / offHand / heavy），
 * 代码里一个武器 id 都不出现。
 *
 * 单把武器要例外时写 `view.weapons[id].mount`（与这把武器的其它视图数据同处），
 * 逐字段覆盖这里 —— 不是写进挂点配置的 id 表。
 */
export type WeaponMountProfile = {
  /** 主手挂点俯仰（度，从 +Y 转向 +Z 前方）。 */
  mainPitchDeg: number;
  /** 副手挂点俯仰（度）。空副手也要给值 —— 盾与空手共用这个挂点。 */
  offPitchDeg: number;
  /** 双手武器把武器本体往身体中线内收的距离（m，正 = 内收）。 */
  insetX: number;
  /** 刀身常量外撇角（度，+ = 刀尖偏向角色右侧）。 */
  cantDeg: number;
  /** 刀身默认外张（度，随仰角收缩 —— 举顶时归零，否则大剑举不到头顶）。 */
  yawDeg: number;
  /** v0.9.335：朝向由谁接管（见 `WeaponSocketRule`）。缺省 `free`。 */
  socket: WeaponSocketRule;
};

/**
 * 挂点**语义基准**：按「这把武器是什么」给缺省，不按 id。
 *
 * v0.9.326 之前这里的字段叫 `swordPitchDeg` / `greatswordPitchDeg` / `bowPitchDeg` ——
 * 名字里带着武器，本质还是「按 id 挑一个数」，只是把 `if (w === 'greatsword')`
 * 从 TS 搬到了配置的键名里。现在改成按**语义组**组织：
 *
 * ```text
 * oneHand  单手近战基准（全字段必填 —— 它是「什么都没声明」时的兜底）
 * heavy    重武器（heavy）
 * ranged   远程（archetype === 'ranged'）
 * channel  引导（archetype === 'channel'）
 * shield   平板盾（shield）
 * twoHand  双手共用（offHand === 'grip'）：内收量
 * ```
 *
 * 加一把武器：`core.combat.weapons[id].traits` 写对语义即可，**这里一行不改**。
 * 真要调某一类的基准角，改的是「所有同类武器」，改的意图也确实是这样。
 */
export type WeaponMountDefaults = {
  /** 单手近战基准。全字段必填：任何没被更具体的语义组覆盖的字段都落在这里。 */
  oneHand: WeaponMountProfile;
  /** 重武器（`traits.heavy`）。 */
  heavy?: Partial<WeaponMountProfile>;
  /** 远程武器（`traits.archetype === 'ranged'`）。 */
  ranged?: Partial<WeaponMountProfile>;
  /** 引导武器（`traits.archetype === 'channel'`）。 */
  channel?: Partial<WeaponMountProfile>;
  /** 平板盾（`traits.shield`）：只覆盖副手角。 */
  shield?: Partial<WeaponMountProfile>;
  /** 双手共握（`traits.offHand === 'grip'`）：内收量。 */
  twoHand?: Partial<WeaponMountProfile>;
};

/**
 * 单把武器的**视图侧数据**（`config/view/weapons/{id}.json`）。
 *
 * 与 `core.combat.weapons[id]` 的分工：那边是**判定 / 手感**（伤害、受击档位、连段时长、
 * 前冲距离），Core 要读它；这边是**外观 / 装配**（怎么挂在手上、以后可能加刀光 / 腕参数），
 * Core 完全不读。两边的键是同一个武器 id。
 *
 * 只写「与本类基准不同」的字段：
 *
 * ```json
 * // config/view/weapons/short-bow.json
 * { "mount": { "mainPitchDeg": -10 } }
 * ```
 */
export type WeaponViewEntry = {
  /** 挂点档案覆盖（逐字段）。没写的字段沿用语义基准。 */
  mount?: Partial<WeaponMountProfile>;
  /**
   * 末端点滞后：这把武器的刀尖要不要「晚到半步」（v9s.171）。
   *
   * 参数（`maxDeg` / `tau`）在 `view.weaponMount.tipLag`，是**所有启用它的武器共用**的；
   * 这里只管「这把武器有没有」。
   */
  tipLag?: boolean;
  /**
   * 刀身背风面抹开（v9s.218）：参数在 `view.weaponMount.bladeSmear`（含 `enabled` 总闸），
   * 这里管「这把武器有没有」。
   */
  bladeSmear?: boolean;
};

/** 武器挂点握持姿态（度）：让剑从「贴手臂竖直向上」改成「斜向前伸出、刀锋朝外」。 */
export type WeaponMountConfig = {
  defaults: WeaponMountDefaults;
  /**
   * v9s.171 · 武器**末端点滞后**：剑尖/刀尖按运动方向「晚到半步」，剑身被拉成指向它
   * 上一刻所在的方向。
   *
   * 与 `WeaponWristViewConfig` 的区别：腕滞后是整把剑绕腕多转一个角度，剑身仍是刚性的，
   * 剑根与剑尖滞后同量；这里要做的是**末端相对握点**的位置滞后 —— 握点不动（手还握着），
   * 离握点越远位移越大，于是尖端明显、根部几乎不动。
   *
   * 实现上不碰几何、不碰骨骼：把武器长轴的世界方向做一阶低通（时间常数 `tau`），
   * 再绕握点把武器转到那个延迟方向。所以换武器 / 断肢 / 合批都不受影响。
   * 缺省关闭（`maxDeg` 未配或为 0）。
   */
  tipLag?: WeaponTipLagConfig;
  /**
   * v9s.218 · 背风面抹开速度拖影。与 `tipLag` 互斥使用更清楚：一个改姿态、一个改几何，
   * 同时开会把「剑指向慢半拍」和「剑身被抹开」混在一起看不出各自效果。
   * 缺省关闭，实验链接 `?bladeLab=1` 单独打开。
   */
  bladeSmear?: WeaponBladeSmearConfig;

  /* ---- v9s.22：双手握持（副手 IK） ---- */
  /*
   * v0.9.326：原先这里的 `twoHandInsetX`（内收量）已并入 `defaults.twoHand.insetX` ——
   * 它和挂点角是同一件事（「武器挂在手的哪个位置」），拆在两处会让「调内收」和
   * 「调挂点」变成两个地方。剩下的四个 `twoHand*` 是**副手 IK 的调参**，不是挂点，
   * 所以留在这里。
   */
  /**
   * 副握点在武器局部 Y 轴上的位置（负 = 柄下段，向手后方）。
   * 越小（越负）离主手越远，越考验副手臂展。
   *
   * v9s.86 起这是**待机**握点（两手分开，读起来像双手握剑）；攻击期用
   * `twoHandGripYCombat`，因为举顶时主手离身体最远，握点必须往护手方向收。
   */
  twoHandGripY: number;
  /**
   * v9s.86：攻击 / 蓄力期间的副握点（缺省 = `twoHandGripY`）。
   * 待机握点为了「两手分得开」而下移，但举顶时副手本来就在臂展边缘，
   * 再握在下段会退化成虚握 —— 所以两段用不同的点，按 `combatPoseW` 过渡。
   */
  twoHandGripYCombat?: number;
  /**
   * 副手够不到时允许的臂长拉伸上限（倍）。1 = 不拉伸（手会停在臂展处指向刀柄）。
   * 超过 1.35 会明显「拉面条」，建议 1.15~1.3。
   */
  twoHandMaxStretch: number;
  /**
   * v9s.24：够不到时副手允许松到的最低握持权重（1 = 永不松手）。
   *
   * 「全程握死」是靠把臂长拉长 1.3 倍换来的，代价是举顶时那一下胳膊明显变细变长。
   * 允许在够不到的阶段松到 0.45~0.6，左手会停在柄附近「虚握」而不是被拉成面条 ——
   * 真实挥大剑时副手本来就会在过顶那一下松开一点再握回去。
   */
  twoHandMinGrip: number;
  /** 开始松手的臂展比（dist / 单臂长）。1.0 = 一伸直就松，1.3 = 拉到极限才松。 */
  twoHandGripStart: number;
  /**
   * v9s.24：副握点沿柄滑动的跟随速率（1/s）。
   *
   * 够不到时握点会往主手方向滑。旧版是帧内一次性迭代到目标值，于是手臂姿态一动，
   * 握点就在两帧之间从柄尾瞬移到护手（「左手跳了一下」）。给一个一阶跟随，
   * 读起来才是「手沿柄推下去」。0 = 瞬移（旧行为）。
   */
  twoHandSlideRate: number;
};

/**
 * v9s.24 · 腕部滞后（「武器不再焊在手上」）。
 *
 * 旧结构是 hand 直接挂 mount，武器相对手只有 mountPitch 一个角度，且是整段线性插值 ——
 * 手臂怎么动剑就怎么动，读起来像「剑长在前臂延长线上」。真实握剑时肩、肘、腕是
 * 三个串联的自由度，腕部会因为惯性**滞后**于手臂：挥出时剑落后，收势时再甩回来。
 * 这一层把那个滞后量解出来，写在 hand 与 mount 之间新插的 wrist 节点上。
 *
 * 纯表现层：只读本帧已写好的手臂 / 躯干角度做差分，不参与 Core，不进快照。
 */
export type WeaponWristViewConfig = {
  enabled: boolean;
  /** 臂部俯仰角速度 → 腕部滞后角（rad per rad/s）。0.022 ≈ 20 rad/s 时滞后 25° */
  lag: number;
  /** 腕部滞后角上限（rad），防止极快挥击时手腕折断 */
  maxAngle: number;
  /** 滞后角的一阶平滑速率（1/s）：越小越「软」，越大越跟手 */
  rate: number;
  /** 躯干扭转角速度 → 腕部横向甩动（rad per rad/s） */
  twistLag: number;
  /** 横向甩动上限（rad） */
  maxTwist: number;
  /**
   * 跑动时剑的后仰角（rad，满速时）。
   *
   * 这一项**不受攻击权重缩放** —— 它要解决的正是「非攻击状态下剑像焊在手上」：
   * 拿着重物跑动时，剑会因为惯性落在手后面一点，角度随速度增大。
   * 0.10 rad ≈ 5.7°，够读出「有重量」，又不至于看起来像手没握住。
   */
  runDrag: number;
};

/** 受击动画表现参数（弧度 / 强度），只影响观感。 */
/**
 * 一套命中部位的受击姿态参数（v8f）。
 * 全部是「每单位力度」的系数，实际幅度 = lean(type) × pulse × 该系数，
 * 因此力度与部位正交：同一拳打在腹 / 肩可以分别热调而不互相牵连。
 * 纯数值，Unity / Godot 可直接映射到骨骼关节目标值。
 */
export type HurtPoseProfile = {
  /** 上半身朝受击方向的前后倾斜倍率（绕腰） */
  upperPitch: number;
  /** 上半身侧倾倍率（绕腰，随命中侧向分量） */
  upperRoll: number;
  /** 肩部扭转倍率（绕腰 Y 轴，打肩时明显） */
  upperYaw: number;
  /** 躯干前屈（不随方向的附加量，正 = 含胸蜷缩，打腹时明显） */
  fold: number;
  /** 上半身相对骨盆朝受击方向的位移（身体反应主幅度，应明显大于 comShift） */
  shift: number;
  /** 整体下沉（骨盆下移） */
  drop: number;
  /** 屁股向后（局部 -Z，固定方向，不与受击方向挂钩） */
  back: number;
  /** 屈膝量（两腿相同，不随方向） */
  knee: number;
  /** 髋前倾（让脚大体留在原地） */
  hip: number;
  /** 手臂叠加：正 = 前抬收拢护住，负 = 被甩开向后 / 外扬 */
  arm: number;
  /** 头部 / 颈朝受击方向的俯仰甩动（正 = 后仰躲闪，打头最明显），由解算器乘方向分量 */
  headPitch: number;
  /** 头部 / 颈朝受击方向的横向甩动（正 = 向受击侧偏头，打头最明显），由解算器乘方向分量 */
  headYaw: number;
};

export type HurtViewConfig = {
  flashColor: string;
  flashStrength: number;
  /** 三种受击的力度（弧度，同时作为旧版最大后仰角与分层姿态的总幅度） */
  leanLight: number;
  leanHeavy: number;
  leanKnock: number;
  /** v8f 分层受击总开关：false = 回到「脚底锚定、整体刚性倾斜」的旧姿态，用于 A/B 对照 */
  enabled: boolean;
  /** 命中部位映射：0 = 腹部 / 低，1 = 肩部 / 高；按受击类型查表 */
  hitHeight: { light: number; heavy: number; knock: number };
  /** 强制部位（0..1）：-1 = 按类型自动。调试面板可直接对比「打肩 vs 打腹」 */
  forceHitHeight: number;
  /** 冲击→回弹分段比例：前段快速到位、后段缓慢回正，两端值与导数均为 0 */
  pulseRatio: number;
  /** 整体重心沿受击方向的偏移系数（必须明显小于 profile.shift） */
  comShift: number;
  /** 下盘跟随骨盆后坐 / 下沉的比例（1 = 完全跟随，0 = 脚完全留原地） */
  lowerScale: number;
  /* ---- v8g：上半身相对骨盆的位移限幅 ----
   * 旧版 shift=0.26/0.34 在 knock（大剑重击）时把整个上半身平移约 0.28m，
   * 躯干下沿直接离开骨盆，观感就是「身体离开腿」。诊断量 pose.upperShift 不变，
   * 只在写节点时缩放 + 限幅，保证 comShift / upperShift 的比例语义仍可断言。 */
  /** 上半身相对骨盆位移的缩放 0..1 */
  upperShiftScale: number;
  /** 上半身相对骨盆位移的单轴上限（m） */
  maxUpperShift: number;
  /** 腹部（低部位）姿态：含胸蜷缩、下沉与屈膝多、手臂收拢 */
  abdomen: HurtPoseProfile;
  /** 胸部 / 肩部（中部位）姿态：侧倾与扭转多、下沉屈膝少、手臂被甩开 */
  shoulder: HurtPoseProfile;
  /** 头部（高部位）姿态：颈部甩动大、手臂被甩开、几乎不蜷不沉 —— 让「打头」明显区别于打腹 */
  head: HurtPoseProfile;
  /** 手臂左右不对称幅度：命中侧手臂被多甩、对侧护住（0 = 两臂一致） */
  armAsymScale: number;
  /** 侧移踉跄幅度：被打侧反向横移重心（0 = 不踉跄），让侧向来拳带出闪避步 */
  stepScale: number;
  /** 抗重复次生脉冲幅度：在同一基础脉冲上叠加确定性 2 次谐波，让每次受击收尾带不同余震 */
  wobbleAmp: number;
  /** v9s.x · 受击扭转的「腰段占比」：把 upperYaw 拆成 腰(waistYaw) + 胸(chestYaw) 两段，
   *  假人 rig 无脊柱分段，靠这两段做出「腰转得少、胸以上转得多」的螺旋拧转。
   *  0 = 腰完全不转、全给胸；1 = 全给腰（回到整块刚性转）；缺省 0.35。可选仅为兼容测试字面量。 */
  waistYawShare?: number;
};

/**
 * v9s.9 · 脚下指示半环（玩家 / 假人同构，纯观感）。
 *
 * 环贴地、半透明、两端渐隐；弧心朝屏幕下方（相机侧）。假人默认半环，
 * 被锁定（选中）时弧长涨到 3/4 环、环带加厚、提亮并叠一层外发光；
 * 颜色由 Core 的威胁读数决定：中立单位冷色，敌对单位低威胁黄 → 高威胁红。
 *
 * v9s.10：尺寸不再写死米数，而是按角色体型（`view.voxel.bodyWidth`）比例推导，
 * 换体型 / 换角色时环自动跟着缩放，不会出现「环比人还宽」。
 */
export type GroundRingViewConfig = {
  /** 玩家环半径 = `bodyWidth × 0.5 × 该系数`（2.3 → 约 2.3 个半身宽） */
  playerRadiusFactor: number;
  /** 假人环半径 = `bodyWidth × 0.5 × 该系数` */
  dummyRadiusFactor: number;
  /** 环带宽度 = `bodyWidth × 该系数`（0.16 → 约 3.5cm） */
  thicknessFactor: number;
  /** 默认弧长（度），180 = 半环 */
  arcDeg: number;
  /** 选中弧长（度），270 = 3/4 环 */
  selectedArcDeg: number;
  /** 未选中透明度（低，降低常驻噪音） */
  opacity: number;
  /** 玩家环基础透明度（应高于未选中假人环：自己是稳定参照） */
  playerOpacity: number;
  /** 选中透明度（提高，靠亮度拉开差距） */
  selectedOpacity: number;
  /** 选中放大倍率（略微，主要靠加厚 / 外发光区分） */
  selectedScale: number;
  /** 选中时环带加厚倍率 */
  selectedThicknessScale: number;
  /** 两端渐变占整段弧的比例（0..0.5） */
  edgeFade: number;
  /** 玩家环颜色（中性，不随威胁变化） */
  playerColor: string;
  /** 中立单位（idle / wander）环颜色 */
  neutralColor: string;
  /** 敌对单位低威胁色 */
  lowThreatColor: string;
  /** 敌对单位高威胁色 */
  highThreatColor: string;
  /** 选中外发光半径倍率（相对假人环） */
  haloRadiusFactor: number;
  /** 选中外发光环带宽度倍率（相对基础厚度） */
  haloThicknessFactor: number;
  /** 选中外发光透明度 */
  haloOpacity: number;
  /** 外发光淡入时间常数（秒）：越小起得越快 */
  haloFadeInSec: number;
  /** 外发光淡出时间常数（秒）：刻意比淡入慢，光「收回去」才自然 */
  haloFadeOutSec: number;

  /* ---- v9s.11：环上的信息层 ---- */

  /** 进度弧半径倍率（相对玩家环，1.24 → 落在主环外侧一圈） */
  meterRadiusFactor: number;
  /** 进度弧环带厚度倍率（相对基础厚度） */
  meterThicknessFactor: number;
  /** 进度弧透明度 */
  meterOpacity: number;
  /** 蓄力（剑 / 弓）进度色 */
  meterColorCharge: string;
  /** 法杖引导进度色 */
  meterColorChannel: string;
  /** 冲刺 / 闪现冷却恢复色 */
  meterColorCooldown: string;
  /** 假人起手预警弧半径倍率（相对假人环） */
  warnRadiusFactor: number;
  /** 假人起手预警弧厚度倍率 */
  warnThicknessFactor: number;
  /** 假人起手预警弧透明度 */
  warnOpacity: number;
  /** 假人起手预警色 */
  warnColor: string;
  /** AoE 范围圈透明度（内部填充自动取 26%） */
  areaOpacity: number;
  /** AoE 范围圈从中心展开到满半径的时长（秒） */
  areaExpandSec: number;
  /** 冲锋落点圈透明度 */
  landingOpacity: number;
};

export type ColorConfig = {
  ground: string;
  step: string;
  wall: string;
  lintel: string;
  obstacle: string;
  body: string;
  head: string;
  limb: string;
  shoe: string;
  blade: string;
  bladeEdge: string;
  metal: string;
  wood: string;
  glow: string;
};

/**
 * v9s.x · 氢气球（球体 + 绳，可挂在角色手里，表现层浮力物理）。
 * 纯观感 / 纯表现层参数：不进 Core、不进快照，缺省时完全不创建气球。
 */
export type BalloonViewConfig = {
  /** 关掉后不创建气球（A/B 截图用） */
  enabled?: boolean;
  /** 待命时绳头系在哪个工位（默认 hub）；锚点 = 工位中心 + anchorOffset，不写世界坐标 */
  anchorPlotId?: string;
  anchorOffset?: { dx: number; dz: number };
  /** 地钉顶端 / 待命绳头高度（米） */
  anchorY?: number;
  /** 开局是否就挂在右手上（默认 false：气球定在地钉旁地上，等玩家自己去取） */
  heldByDefault?: boolean;
  /** 地面落位：相对地钉的水平偏移（米）—— 气球「坐」在桩子旁，不是压在桩子上 */
  groundOffset?: { dx: number; dz: number };
  /** 放下后落回地面的时间常数（秒，默认 0.5）：缓缓落回去，不瞬移 */
  landTauSec?: number;
  /** 河豚配色：背部（青灰）/ 白肚皮 / 短刺，以及绳色与半径 */
  color?: string;
  /** 白肚皮（默认 #f4f5ef）：比身体大一圈的扁盒包住下半身 */
  bellyColor?: string;
  /** 短刺（默认 #9aafb8）：比背部略浅，做点缀 */
  spikeColor?: string;
  stringColor?: string;
  radius?: number;
  /** --- 世界风场耦合（读 config.grass.wind 的方向 / 速度 / 阵风，纯表现层） --- */
  /** 对风的耦合系数 0..1（默认 0.32）：气球被风轻轻推着走，而不是整片被刮跑 */
  windCoupling?: number;
  /** 气流方向缓慢摆动幅度（度，默认 9°）：风不是一条死直线 */
  windWobbleDeg?: number;
  /** --- 姿态：弹簧-阻尼的轻微旋转摇晃 --- */
  /** 弹簧刚度（1/s²，默认 22） */
  tiltStiffness?: number;
  /** 阻尼系数（1/s，默认 4.4；ζ≈0.47 有轻微过冲 = 摇晃） */
  tiltDamping?: number;
  /** 最大倾角（度，默认 28） */
  tiltMaxDeg?: number;
  /** 绳张力对倾角的影响系数（默认 0.55）：越大越「歪向绳子」 */
  tiltFromString?: number;
  /** 偏航摆动幅度（度，默认 8.5）/ 频率（Hz，默认 0.12） */
  yawWobbleDeg?: number;
  yawHz?: number;
  /** --- 朝向（脸朝运动方向，静止慢慢左顾右盼） --- */
  /** 超过这个水平速度（m/s，默认 0.32）就用运动方向定脸朝向 */
  faceFollowSpeed?: number;
  /** 朝向平滑时间常数（秒，默认 0.3）：转身要慢，别像追着速度的箭头 */
  faceTauSec?: number;
  /** 静止巡视幅度（度，默认 55）/ 频率（Hz，默认 0.07）—— 静止时不是一张贴纸 */
  idleTurnDeg?: number;
  idleTurnHz?: number;
  /** --- 绳避让 --- */
  /** 角色躯干圆柱半径（米，默认 0.3）：绳穿过身体时会被径向推开，不穿模 */
  bodyRadius?: number;
  /** 手持时气球从体侧外推多少米（默认 0.45）：浮在手的外上方，绳不穿脸 */
  heldOut?: number;
  /** --- 软绳（分段 + 悬垂，详见 presentation/balloon-physics.ts） --- */
  /** 绳子分段数（InstancedMesh 段数，默认 12；越多越柔、代价线性） */
  stringSegments?: number;
  /** 最大下垂量（米，默认 0.16）：斜拉 / 拖后时垂出的弧 */
  stringSag?: number;
  /** 侧向软摆比例 0..1（默认 0.35）：竖直绷紧时保留一点软弯，不退化成直棍 */
  stringSway?: number;
  /** 绳头贴手平滑时间常数（秒，默认 0.05）：比物理锚点快得多，移动时不脱手 */
  stringTailTauSec?: number;
  /** 绳半径（米，默认 0.022）：俯视机位下按「可读优先」放大过 */
  stringThickness?: number;
  /** --- 物理（详见 presentation/balloon-physics.ts） --- */
  stringLength?: number;
  buoyancy?: number;
  drag?: number;
  wander?: number;
  wanderHz?: number;
  /** 角色移动带起的局部气流耦合（0..1）：越大越快跟上、拖后角越小 */
  windFollow?: number;
  /** 锚点平滑时间常数（秒）：拿起 / 放下时绳头不瞬移 */
  anchorTauSec?: number;
  maxSpeed?: number;
  minY?: number;
  pickupRise?: number;
};

/**
 * v9s.x · 量子破碎（闪现落点的空间涟漪，**场景里没有球**）。
 * 纯表现层：不进 Core / 快照 / 事件，缺省时完全不创建；涟漪本身**非实体**（不碰撞、不投影）。
 * 顶点扭曲参数由 presentation/quantum-ripple.ts 消费。
 */
export type QuantumRippleViewConfig = {
  enabled?: boolean;
  /** 同时活跃的波峰数（1..3，默认 3）：连续闪现时新波覆盖最老的一波 */
  pool?: number;
  /** 出生半径（米，默认 0.12） */
  startRadius?: number;
  /** 波前扩散速度的等效上限（米，默认 7；实际半径按 easeOut 收敛到 maxRadius） */
  speed?: number;
  /** 最大半径（米，默认 4.2）：到这个尺度强度已接近 0 */
  maxRadius?: number;
  /** 生命周期（秒，默认 0.85） */
  life?: number;
  /** 波峰厚度（米，默认 0.5）：越薄越像一道锐利波前，越厚越像一团鼓包 */
  peakWidth?: number;
  /** 波峰对顶点的位移强度（米，默认 0.16） */
  amplitude?: number;
  /** 混乱度 0..1（默认 0.7）：0 = 纯径向推开，1 = 完全打乱的顶点抖动 */
  chaos?: number;
  /** 力度预设：subtle 克制 / bold 明显。整组参数一次切，显式字段仍可覆盖单项 */
  preset?: 'subtle' | 'bold';
  /** 地面折射环的色（默认 #bfe6ff）与峰值不透明度（默认 0.11） */
  color?: string;
  ringOpacity?: number;
  /** 波心相对角色脚底的离地高度（米，默认 0.95）：落在身体中部而不是脚底 */
  centerY?: number;
  /** 强度衰减指数（默认 1.5）：越大越早失去力量 */
  falloff?: number;
};

/**
 * 苍翼式出招区手势的配置（view.combatGesture，2026-11-21）。
 * 与 src/adapters/combat-gesture.ts 的 CombatGestureConfig 一一对应；
 * 放这里是为了让 view 配置分片可校验、可被调试面板读取。纯数据、可选。
 */
export type CombatGestureViewConfig = {
  /** 是否启用（默认 false，双轨并存、验证稳了再默认开） */
  enabled: boolean;
  /** 出招区左边界占屏宽比例：clientX >= width * splitX 视为出招区 */
  splitX: number;
  /** 划动确认阈值（px），超过才算「给了朝向」 */
  aimSlopPx: number;
  /** 双击判定窗口（ms） */
  doubleTapMs: number;
  /** 长按判定（ms） */
  longPressMs: number;
  /** 抬手后 aim 余辉（ms）：让「划完立刻双击」仍读到方向 */
  aimHoldMs: number;
};

export type ViewConfig = {
  /** v9s.x · 氢气球：缺省 / enabled:false 时不创建 */
  balloon?: BalloonViewConfig;
  /** v9s.x · 量子破碎：闪现落点的空间涟漪（非实体，无球体）+ 波峰扫过的顶点错位 + 极淡的地面折射环 */
  quantumRipple?: QuantumRippleViewConfig;
  camera: CameraConfig;
  smartCamera: SmartCameraViewConfig;
  /** v8e：双指捏合 / 滚轮 / 快捷键缩放相机（纯表现层） */
  zoom: CameraZoomViewConfig;
  joystick: JoystickConfig;
  /**
   * 苍翼式「出招区」手势（右手点按 / 双击 / 长按 / 划动出招，2026-11-21）。
   * 可选且默认关闭：开启后右半屏变成出招区，手势翻译成现有 Intents，
   * 混合朝向复用 Core 的「拖拽 aim > 移动 > 面朝」优先级，Core 零改。
   */
  combatGesture?: CombatGestureViewConfig;
  showGrid: boolean;
  showColliders: boolean;
  voxel: VoxelConfig;
  /** v9s.30：可切换的体型预设（键 = id，顺序即切换顺序）；缺省只用 voxel */
  bodyTypes?: Record<string, BodyTypeConfig>;
  orientation: OrientationViewConfig;
  gait: GaitViewConfig;
  /** v8c：攻击动画下半身权重过滤 + 跳跃 / 落地程序化蓄力缓冲 */
  animation: ProgramAnimViewConfig;
  weaponMount: WeaponMountConfig;
  /**
   * v0.9.326 · 每把武器的**视图侧**数据（`config/view/weapons/{id}.json`，一个 id 一片）。
   *
   * 与 `core.combat.weapons[id]` 同键不同域：那边是判定 / 手感（Core 读），这边是外观 /
   * 装配（只有表现层读）。目前承载挂点覆盖（`WeaponViewEntry.mount`）。
   *
   * 空对象是正常状态 —— 五把现有武器都等于语义基准，不需要例外。
   */
  weapons: Record<string, WeaponViewEntry>;
  /** v9s.24：腕部滞后（武器相对手的自由度） */
  weaponWrist: WeaponWristViewConfig;
  lean: LeanViewConfig;
  /** v8g：两骨 IK 足部锚定（玩家 / 假人同构） */
  ik: IKViewConfig;
  /** v9a：派生招特效与举盾前撞姿态参数 */
  links: LinkViewConfig;
  dash: DashViewConfig;
  hurt: HurtViewConfig;
  /** v9s.9：脚下指示半环（玩家 / 假人） */
  groundRing: GroundRingViewConfig;
  /** v9s.15：测试工位地面标识 / 浮动标牌（纯表现层，可整体关闭看画面） */
  lab: LabViewConfig;
  /** v9s.16：箭矢 / 奥术飞弹 / 斩击弧的实体尺寸与发光参数（纯观感） */
  projectiles: ProjectileViewConfig;
  /** v9s.22：挥击拖尾（刀光） */
  weaponTrail: TrailViewConfig;
  /** v9s.56：角色移动残影 · 克隆 ghost 池（纯表现） */
  afterimage: AfterimageViewConfig;
  /** v9s.57：角色移动残影 · RT 反馈（纯表现，机器人对照测试） */
  rtAfterimage: AfterimageRtViewConfig;
  /** v9s.22：命中定格（纯表现，只冻角色姿态，不冻 Core） */
  hitstop: HitstopViewConfig;
  /** v9s.63 · 攻击伤害跳数字（纯 DOM 覆盖层，缺省关闭） */
  damageNumbers?: DamageNumbersViewConfig;
  /** v9s.63 · 程序化音效（Web Audio 合成，缺省关闭） */
  audio?: AudioViewConfig;
  /** v9s.37 · 击地冲击（大剑第三击）的尘环 / 震动 */
  groundSlam: GroundSlamViewConfig;
  /** v9s.56 · 命中飙血（血珠 / 血雾 / 地面血迹） */
  blood?: BloodViewConfig;
  /**
   * v9s.57 · 陪练头顶血条（纯 DOM 覆盖层）。
   *
   * 只对 `health.maxHp > 0` 的单位显示 —— 打不死的测试桩不挂血条，否则「这个能打 /
   * 这个打不死」读不出来。`enabled: false` 时完全不建 DOM（截图 A/B 用）。
   */
  healthBar?: { enabled?: boolean; /** 条相对头顶再抬高的米数 */ lift?: number };
  /** v9s.39 · 体素草块的观感参数（颜色 / 尺寸 / 实例上限 / 碎片） */
  grass: GrassViewConfig;
  /** v9s.33：动态平衡量化 / 自动配重（纯表现，只读骨架，不写 Core） */
  balance?: BalanceViewConfig;
  /**
   * v9s.34：定步长渲染插值（纯表现层驱动策略）。
   *
   * Core 固定 60Hz 步进、渲染按刷新率跑，120Hz 屏幕与慢放下会出现「同一姿态连续渲染多帧」的抖动；
   * 开启后在两个模拟步之间按 `alpha` 插值姿态输入。关掉即精确回到旧行为（A/B 用）。
   *
   * v9s.35：`yawSmoothMs` = 渲染根节点朝向的指数低通时间常数（毫秒，0 = 关闭）。
   * 插值只让位置一阶连续，朝向的角速度仍是阶梯 —— 慢放时肩 / 手 / 武器在 0.4~0.8m
   * 半径上会把速度突跳放大成「一顿一顿」。默认 35ms ≈ 半帧，代价是朝向晚约半帧到位。
   *
   * v9s.233：`stepSmoothMs` = 渲染根节点**高度**的指数低通时间常数（毫秒，0 = 关闭）。
   * Core 的自动爬台阶是一帧到位（0.25m/帧 ≈ 15 m/s），视觉上是「角色猛地弹上一格」。
   * 只对贴地的小高度差生效（>`stepHeight × 1.5` 或离地时直接对齐），
   * 跳跃 / 掉落 / 闪现 / 传送不受影响。只在渲染侧平滑，不回写 Core。
   */
  renderInterp?: { yawSmoothMs?: number; stepSmoothMs?: number };
  /**
   * v9s.62 · 渲染质量档。
   *
   * 微信（X5）/ iOS WKWebView 会在 GPU 内存吃紧时**周期性丢弃 WebGL 上下文**，
   * 恢复要重传全部几何 / 纹理 —— 表现为「隔一段时间卡几秒」。移动端默认降一档
   * （关 MSAA、dpr ≤ 1.5、阴影 1024），并把「丢过上下文就再降一档」记在本地。
   */
  render?: RenderViewConfig;
  colors: ColorConfig;
  dummies: DummyViewConfig;
};

/** v9s.62 · 渲染质量档（`view.render`）。 */
export type RenderViewConfig = {
  antialias: boolean;
  /** devicePixelRatio 上限（超采样比分辨率更吃填充率）。 */
  dprMax: number;
  shadow: boolean;
  /** 平行光阴影贴图边长（正方形）。 */
  shadowMapSize: number;
  /** 移动端 webview 覆盖上面四项；缺省 = 同桌面。 */
  mobile?: { antialias: boolean; dprMax: number; shadow: boolean; shadowMapSize: number };
  /**
   * 同一个会话里第二次丢上下文就自动降档（关阴影 + dpr ≤ 1.25），
   * 并把标记写进 localStorage —— 下次进页面直接按降档起，避免反复丢。
   */
  degradeOnContextLoss: boolean;
  /** v9s.266：实时 AO / 后处理管线（缺省 = 关，见 `ao-config.AO_DEFAULTS`）。 */
  ao?: AoViewConfig;
  /**
   * v9s.266 · 按地块覆盖几何配色（白盒试验场用）。
   *
   * key = `config/plots/<id>.json` 的 id；有值时该地块足迹内的台阶 / 墙 / 障碍
   * 改用这里的颜色，其他地块一字节不动。存在的理由：AO 在深色低明度材质上
   * 只能把「本来就很暗」的底色再压暗，肉眼读不出接触阴影；换到浅色面上
   * 才看得出 AO 到底做对没有 —— 这是验收装置，不是美术风格。
   */
  plotPalettes?: Record<string, Partial<Record<BoxKind, string>>>;
};

/**
 * v9s.266 · 实时 AO（GTAO）与后处理管线的表现参数。
 *
 * 全部是纯表现层：不进 Core、不进快照、不影响判定。真源在
 * `config/view/misc.json` → `view.render.ao`；`ao-config.ts` 负责归一化与环境降级决策。
 *
 * 单位约定：`radius` 是**世界米**（不是屏幕像素），体素场景 1 格 = 1m、
 * 角色高 1.8m，0.55 大约覆盖半个身位，正好读出墙角 / 脚底 / 方块接缝的遮蔽。
 * `denoiseRadius` 才是像素（泊松降噪的采样半径）。
 */
export type AoViewConfig = {
  enabled: boolean;
  /** AO 采样半径（世界米），0.05~4 */
  radius: number;
  /** 距离衰减指数 */
  distanceExponent: number;
  /** 遮蔽体厚度 */
  thickness: number;
  /** 距离衰减 */
  distanceFallOff: number;
  /** AO 强度总缩放（shader 内） */
  scale: number;
  /** 半球采样数 4~32，越大越细腻越吃填充率 */
  samples: number;
  /** 叠回画面的混合强度 0~2（GTAOPass.blendIntensity） */
  intensity: number;
  /** 泊松降噪采样半径（像素） */
  denoiseRadius: number;
  /** 泊松降噪采样数 */
  denoiseSamples: number;
  /** 色调映射；'none' 保持与旧直出画面一致 */
  toneMapping: 'none' | 'aces' | 'neutral' | 'reinhard';
  /** 曝光（配合 toneMapping） */
  exposure: number;
  /** 是否在输出前跑一次 FXAA（主渲染进 RT 后硬件 MSAA 不再生效） */
  fxaa: boolean;
  /** 移动端 webview 自动关闭 */
  disableOnMobile: boolean;
  /** 上下文丢失降级后自动关闭 */
  disableOnDegrade: boolean;
  /**
   * v9s.267：帧时间自适应降档。
   *
   * AO 成本与**像素数**几乎线性（实测采样数影响很小），所以掉帧时先降
   * AO 分辨率再谈别的。开着时按帧间隔 EMA 自动在 0.5 / 0.4 / 0.33 三档
   * 之间升降；关掉则锁死在满档，供验收脚本可重复测量。
   */
  adaptive: boolean;
};

/**
 * v9s.33 · 动态平衡量化。
 *
 * 把角色当质点组算 COM / 捕获点（XCoM），再投影到两脚支撑矩形上打分。
 * `autoCounter` 打开时，出界方向那一侧的手臂会按闭式解外展「配重」，
 * 幅度受 `maxCounterDeg` 限制 —— 只是补几度，不改动画数据。
 */
export type BalanceViewConfig = {
  enabled: boolean;
  /** 反应时间（秒）：越大，XCoM 把身体动量外推得越远（越保守） */
  reactionTime: number;
  /** 重力加速度，默认 9.81 */
  gravity: number;
  /** 质心偏出时是否自动修正（挪骨盆 / 重心） */
  autoCounter: boolean;
  /** 重心修正上限（米，身体局部 X）；越小越保守 */
  maxShift: number;
  /** 修正的平滑速率（1/s） */
  counterRate: number;
  /**
   * v9s.34：前馈预测时长（秒）。用「侧向速度 × 该时长」把偏移外推，
   * 抵消闭环（读脚位 → 挪骨盆 → 下帧脚位变）的相位滞后。
   * 0 = 精确回到 v9s.33 的纯反馈行为（A/B 用）。
   */
  predLead?: number;
  /** v9s.34：负载加权的速率倍率上限 —— 偏得越多、修正越急，避免「慢慢挪」追不上 */
  counterBoost?: number;
};

/**
 * v9s.16：投射物与斩击特效的表现参数。
 *
 * 反馈是「箭 / 飞弹经常看不见，只在某条地上的线上看到一点光过去」——根因是原来的箭
 * 只有 3.5cm 粗的一根盒子，正对镜头飞行时投影成 1px 的线；飞弹则是一个没有光晕的
 * 二十面体，远看只是一个点。这里把「实体尺寸」与「镜头朝向光晕 / 拖尾」都外置成参数，
 * 观感靠 `glowSize`（Sprite 恒面向镜头）保证任意角度都有可见面积，靠拖尾读出速度方向。
 * 全部纯表现层：不进 Core，不影响命中判定（命中仍是 `abilities.projectiles` 的圆形相交）。
 */
export type ProjectileViewConfig = {
  /** 箭杆颜色 / 箭头与尾羽颜色 / 拖尾颜色 */
  arrowColor: string;
  arrowHeadColor: string;
  arrowTrailColor: string;
  /** 箭杆长度与粗细（米）。长度 0.72 ≈ 一个身位，远看能读出「一支箭」而不是一个点 */
  arrowLength: number;
  arrowWidth: number;
  /** 箭头长度（米） */
  arrowHeadSize: number;
  /** 恒面向镜头的柔光直径（米）：这是「任何角度都看得见」的兜底 */
  arrowGlowSize: number;
  /** 拖尾长度（米）与不透明度 */
  trailLength: number;
  trailOpacity: number;
  /** 飞弹颜色 / 光晕颜色 */
  boltColor: string;
  boltGlowColor: string;
  /** 菱形飞弹的三轴比例（沿飞行方向为 Z）：横向要窄、纵向要长，才读得出「梭形」 */
  boltShapeX: number;
  boltShapeY: number;
  boltShapeZ: number;
  /** 飞弹光晕直径 = 光晕倍数 × 飞弹半径 */
  boltGlowScale: number;
  /** 飞弹拖尾长度 = 倍数 × 飞弹半径 */
  boltTrailScale: number;
};

export type LabViewConfig = {
  enabled: boolean;
  showLabels: boolean;
  padOpacity: number;
  /** 地面工位铭牌的字高（米） */
  labelTextHeight: number;
};
