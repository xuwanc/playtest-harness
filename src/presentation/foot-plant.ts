/**
 * 落脚 IK 的目标生成器（v9s.157 从 `voxel-rig.ts` 的 `update()` 里抽出）。
 *
 * 它只回答一个问题：**这一帧两只脚的水平目标应该在哪**。不碰骨架、不碰 THREE、
 * 不读世界矩阵 —— 输入是已经算好的相位 / 速度 / 脚位 / 髋位，输出是一对 `{x,z}`。
 * 解算（两骨 IK、可达性收缩、地板兜底）在 `rig-ik.ts`，两者用 `footTargets` 对接。
 *
 * ## 语义
 *
 * FK 步态里支撑脚是「相对髋沿**下盘前向**匀速后移」（`plantOffset`）。只要下盘朝向
 * ≠ 移动方向，支撑脚在世界里就是横着滑的 —— 急转 180° 时读作「腿朝旧方向走」。
 * 所以这里给每只脚一个世界水平目标：
 *
 *  · **支撑相**（`sin φ ≥ 0`）：钉在进支撑那一刻的世界位置，彻底不滑；
 *  · **摆动相**：从上一个锚点插到 `髋 + 移动方向 × reach`，落点沿移动方向。
 *
 * 只改水平：抬腿弧线 / 膝弯 / 脚掌 roll 全留（锚点 y 仍是 FK 的）。
 *
 * ## 四个必须记住的坑（都是线上实测出来的）
 *
 * 1. **支撑相判定必须与 `plantOffset` 一致**（`sin φ ≥ 0`）。收窄成「只取 lift 很小
 *    那一段」会在两端口袋处制造不连续，实测切换帧 0.35m 的瞬移。
 * 2. **交接要接「上一帧 IK 之后」的真实脚位**（`recordActual`）。IK 会把脚拉离 FK
 *    位置（急转时差 0.3m），拿 FK 脚位当锚点，切换帧整只脚瞬移（实测 0.34m）。
 * 3. **摆动进度要相对化**（`e0`）。接管可能发生在摆动中段（急转前脚已抬起），
 *    按绝对 u 映射会让 target 一帧跳到 70% 落点（实测 0.25m）。
 * 4. **权重进出都走 0.12s 斜坡**。接管第一帧目标与 FK 位置差 0.1~0.5m，
 *    满权重会一帧把脚拽过去（实测 4.3cm/帧）。
 *
 * ## 为什么抽出成模块
 *
 * 它原来是 `update()` 里 110 行内联代码，靠「读的时候在脑子里跑一遍相位」验证。
 * 现在有了纯函数形态，「支撑相不滑」「摆动沿移动方向」「相位边界连续」可以
 * 直接喂假数据断言 —— 见 `tests/v9s157-foot-plant.test.ts`。
 */

import { createFootContact, decideFoot, slideStrength, stepFootContact } from './rig/foot-contact';
import type { FootContact, FootOwner } from './rig/foot-contact';

const TAU = Math.PI * 2;

/**
 * 「速度方向可信」的门限（m/s）。
 *
 * 低于它 `atan2(vx, vz)` 抖得比角色还快（残余速度 1cm/s 时方向可以整圈翻），
 * 所以落点方向的记忆只在这个门限以上更新。5cm/s 的取法：`minSpeed`（0.35）的 1/7，
 * 走路最慢的半推也有 1m/s 以上，够不误判；同时比 `1e-4` 高出两个数量级，
 * 停步收相末段（0.2 → 0）还能再更新一两帧才冻住。
 */
const LAND_DIR_MIN_SPEED = 0.05;
/**
 * 「这一帧在减速」的门（m/s）。
 *
 * 只用来给 `maxTargetStepM` 开闸（见那里的注释）。取 0.02：匀速巡航时逐帧速度差是
 * 浮点噪声级（<1e-6），减速时一帧掉 0.1~0.3m/s，中间隔了四个数量级。
 */
const BRAKE_EPS = 0.02;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** 平滑阶跃：`x ≤ a` → 0，`x ≥ b` → 1，中间 smoothstep。 */
const ss = (a: number, b: number, x: number): number => {
  if (b <= a) return x >= b ? 1 : 0;
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** `config/game.json` 的 `view.ik.footSwing`。 */
export type FootSwingConfig = {
  enabled?: boolean;
  /** 角差低于它完全不接管（直线 / 微斜走逐位等于旧行为） */
  lowDeg?: number;
  /** 角差高于它吃满 */
  fullDeg?: number;
  /** 保留项，当前实现未使用 */
  highDeg?: number;
  /** 保留项，当前实现未使用 */
  maxDeg?: number;
  /** 速度下限（m/s），低于它认为在挪步而不是走 */
  minSpeed?: number;
  /**
   * 减速速率（1/s），只用于**预测停在哪**。
   *
   * 角色速度是指数趋近（`movement.ts` 第 3 步：`v += (目标 − v)·(1 − e^{−rate·dt})`），
   * 所以从 v 滑到 0 的总位移是 `v / rate`，不是匀减速的 `v² / 2a`。
   * 指数模型有个好性质：**`pos + v/rate` 在整段刹车里是不变量** —— 每帧现算即可，
   * 不需要锁存「刹车起点」，也就不会因为某一帧抖动把落点定歪。
   */
  decel?: number;
  /** 支撑脚目标的修正上限（m）：离本帧真实脚位超过它就截断，让脚滑。0 / 省略 = 不截 */
  maxCorrectionM?: number;
  /**
   * 目标**每帧**最多移动多少米（限速）。0 / 省略 = 不限。
   *
   * 它只治一种病：**落点瞬变** —— 落点从「髋+半步」切成「预测停止点」的那一帧、
   * 收相把摆动按剩余时间硬推完的那一帧。瞬变会读作「脚闪了一下 / 腿被拉平」。
   *
   * v0.9.391：闸门从「贴地 / 支撑」改成「支撑 / 收相 / **这一帧在减速**且脚还贴地」。
   * 旧闸门把起步抬脚那几帧也算进来（脚刚离地时 y 只有 1~4cm），而目标那一刻正按
   * 弧线全速前摆（4.2m/s 时 0.12m/帧）—— 每帧记一笔欠账，等脚抬过 5cm 一帧还清，
   * 就是「腿阶段性跳到最大跨步」。机制与四种试过的写法见
   * `docs/systems/foot-ik.md` §6.10。
   */
  maxTargetStepM?: number;
  /**
   * v0.9.320 · 攻击期的「转身带脚」与「横向偏移上限」已删除。
   *
   * 两者都是 v9s.228 为「脚钉在世界锚点、身体转过去」那个模型写的补丁：
   * `attackCarry` 每帧把锚点绕髋转回来，`attackSlipM` 截掉转身留下的横向残差。
   * v0.9.317 起攻击期改滑行（target = 本帧 FK，锚点跟着脚走），方位差恒 0、
   * 没有残差可截 —— 两段成了死分支，v0.9.320 清掉。
   *
   * 想复现旧行为看 `docs/journal/2026-11-15-06` 与 `v9s228-attack-turn-carry.test.ts`。
   */
  /**
   * v0.9.302 · 起步跨步：髋到「被钉住的脚」水平超过这么多米就抬脚迈过去。0 = 关。
   *
   * ## 它解决的是哪一个读数
   *
   * 停稳后重新起步的那 0.2s，两只脚都被满权重钉在世界上（`grip` / `settleU`），
   * 而身体在 0.2s 里从 0 冲到 4.2 m/s、走出去 0.35m。锚点不肯放，`plantReach`
   * 一路涨到 1.20 / 1.54 腿长，`maxCorrectionM` 又把目标截到 0.18m —— 于是脚
   * 被「拖着走」：起步 60 帧贴地脚累计位移 **1987 / 2435mm**（≈33mm/帧，全程在滑）。
   *
   * 相位最终会把这只脚切进摆动，但那是 12 帧之后 —— 低速时相位推进极慢
   * （`phase += frameDist / stride`，起步第一帧 `frameDist` 只有几毫米）。
   *
   * ## 为什么是「迈一步」而不是「早点松手」
   *
   * v0.9.297/298 两次失败都是「松开但没有新落点」：权重一降，IK 按比例把脚还回
   * FK，锚点差量全变成位移。跨步是**带着新落点松开** —— 脚抬起来、落到
   * `髋 + 前向 × 半步`，落地时目标与脚位重合，交还没有台阶。
   *
   * ## 白名单
   *
   * 只在 `wasStopped`（真停稳过）的脚上触发 —— 直走 / 侧走 / 后退恒假，现有行为一位不动。
   * **不能**用 `grip` / `settleU`：两者都是常驻痕迹（`grip` 置位后整段行走不清，
   * `settleU` 每步落地回到 1），拿它们当门，跨完一步条件仍成立 —— 同一只脚反复跨
   * （实测右脚 25 帧 = 两次），视觉上是「那条腿一直在小幅度往前探」。
   *
   * ## 跨在摆动相，不是支撑相（v0.9.304）
   *
   * 相位差严格 π：一只脚支撑时另一只必然摆动。在 `stance` 里跨步 = 把支撑脚抬起来，
   * 两只脚同时离地、同时到髋前（用户：「两条腿同时在前面」）。`!stance` 时跨步正好
   * 替换掉本来就要发生的那一拍摆动，另一只脚始终在地上。
   */
  stepOutM?: number;
  /**
   * 一次跨步的时长（s）。实际会被单步时间 `(stride/2)/速度 × 0.8` **夹小**：
   * 全速时单步只有 0.17s，固定 0.22s 会跨到另一只脚已进摆动，又变成双脚离地。
   */
  stepOutSec?: number;
  /** 跨步抬脚高度（m）。 */
  stepOutLiftM?: number;
  /** 跨步落点的最小前伸（m）—— 低速时 `stride × reachRatio` 趋近 0，拿它兜底。 */
  stepOutReachM?: number;
};

/** 只读三元组，避免依赖 THREE。 */
export type Vec3Like = { x: number; y: number; z: number };

export type FootPlantInput = {
  dt: number;
  /** 步态相位（`driveS.lastDrive.phase`，0..2π） */
  phase: number;
  /** 本帧步幅（m），决定落点前伸多少 */
  stride: number;
  vx: number;
  vz: number;
  grounded: boolean;
  /** 下盘朝向（`lastGaitYaw`），算「移动方向与下盘差多少度」用 */
  gaitYaw: number;
  /**
   * v9s.228：下盘在**世界**里的真实朝向（含挥击带转 `rootYaw` / `spinYaw`）。
   *
   * 与 `gaitYaw` 不是一回事：`gaitYaw` = `bodyYaw + hipYaw`，**不含**挥击剪辑写在
   * `root.rotation.y` 上的整体带转。大剑横扫那几段 rootYaw 从 −0.75 摆到 +0.75，
   * 身体实实在在地转了 86°，`gaitYaw` 却一动不动 —— 拿它当「转了多少」，攻击期的
   * 转身就永远看不见。省略时退回 `gaitYaw`（纯步态 / 单测）。
   */
  bodyYaw?: number;
  /** 战斗姿态权重 0..1 —— 那一段的「迈步」是合成跨步，没有落脚语义，不接管 */
  combatPoseW: number;
  /**
   * 攻击混合权重 0..1（`attackBlend`）。**与 `combatPoseW` 不是一回事**：
   * `combatPoseW` 在「持械待机」时就是 1，拿它当「在攻击」会把直走也拖进来；
   * 这个只在真的挥击（含淡出）时大于 0。
   *
   * 攻击期间身体被 `impulse` 推着走（前冲 / 击退），而 FK 的「零滑步」前提是
   * 「支撑脚相对髋后移速度 = 身体前进速度」。攻击段的相位是按 `progress` 的
   * smoothstep 推的、位移是按 ease-out 包络推的，两条速度曲线对不上 —— 前冲最快
   * 的那半段，脚还在地上慢慢挪，读作「腿被拖着走」。实测大剑 150mm/帧、剑盾 200mm/帧。
   */
  attackW?: number;
  /** 半步比例：`reach = stride × reachRatio` */
  reachRatio: number;
  /**
   * 停步收相进度（`stopS.lastStopT`）。**-1 = 没有在收相**，0..1 = 进行中。
   *
   * 这是「该不该接管」最准的信号 —— 比自己差分速度可靠得多：正常走路的
   * 速度波动也会让「在减速」成立（实测直走就被误判成刹车，落点被拉走，反而更滑）。
   * 收相是 `solveStopGait` 主动把相位扫到「双脚并拢」的那一段，只有它会让
   * 支撑脚相对髋后移得比身体前进快。
   */
  stopProgress: number;
  /**
   * 腿长（m）。攻击期「够不着就迈步」的判据要用它：支撑脚的水平预算
   * = 腿长 − 髋高，站姿下只剩 8~9cm，且跟体型强相关（0.4 ~ 0.74）。
   * 省略时按 0.4（标准体型）。
   */
  legLength?: number;
  /**
   * v9s.x：本帧「站桩转身」要接管，请把 `hold` 让出来。
   *
   * `hold` 的语义是「走停之后把脚钉在原地，别让 FK 搓脚」，释放条件是「重新走起来
   * （速度 > 0.3）」。于是站桩时它**永远不释放** —— 而站桩转身正需要脚能重新落位，
   * 结果就是倒脚步被挡在门外：脚被 hold 锁死、朝向被 FK 带着转（用户报的「停步后脚
   * 被锁住」）。这里由调用方在「速度≈0 且身体在转」时置真，让位一帧。
   */
  yieldTurn?: boolean;
  cfg?: FootSwingConfig;
};

export type FootTarget = {
  x: number;
  z: number;
  /**
   * 踝的**世界高度**（m）。与 `x` / `z` 同一个口径：三个分量都是世界坐标。
   *
   * ## 为什么必须是绝对高度（v0.9.389）
   *
   * 旧版这里写的是「相对本帧真实 FK 脚位的抬脚偏移」。问题是这个对象**只有 y 是偏移**，
   * x / z 早就是世界位置 —— 同一个目标点，两个分量两个口径。
   *
   * 而消费端 `rig-ik` 的锚点是**基准变换**下的 FK 脚位（它先把 `pelvis/lower` 恢复成
   * `captureIKBase` 那一刻的值再取样，见 `rig-ik.ts` 步骤 1~2），生产端这里量的却是
   * **真实变换**下的脚位（IK 之后、惯性 / 中心转移都推过）。停步时两者差 120mm 量级，
   * 于是「偏移」必然加错基准：实测停稳后 `targetY` 要求 −47mm（穿地），可达性收缩再
   * 把脚提回来，两只脚最后靠**误差互相抵消**贴地 —— 不是设计出来的，是碰巧。
   *
   * 改成绝对高度之后，生产端只需回答「这只脚这一帧该在世界的哪个高度」，不必知道
   * 消费端用的是哪个基准；消费端也不必知道生产端量的哪个时刻。中间那层换算消失。
   *
   * 缺省（`undefined`）= 不接管高度，脚留在 FK 给的位置（绝大多数帧都是这样）。
   */
  y?: number;
};

export type FootPlantResult = {
  /**
   * 本帧的落点方向（世界单位向量）。只读：诊断面板与单测用。
   *
   * `(0, 0)` = 这一帧没有算落点（不接管）。非攻击期它来自世界记忆方向，
   * 与 `gaitYaw`（下盘朝向）无关 —— 这条不变量由 `tests/foot-plant-land-dir` 钉住。
   */
  landDirX: number;
  landDirZ: number;
  /** 本帧是否真的接管（IK 参数要在这时放开限幅） */
  active: boolean;
  /** 是否处于「停步接管」（含停稳后的收敛段）。诊断用。 */
  stopping: boolean;
  /** v9s.x：本帧被「修正上限」截断的支撑脚数（诊断；见 `FootSwingConfig.maxCorrectionM`） */
  slipCount: number;
  /** 被截断前的最大水平偏移（m），0 = 没有脚超限 */
  slipMax: number;
  /** 混合权重，已乘淡入（= `weights` 的最大值，兼容旧调用方） */
  weight: number;
  /**
   * 逐脚混合权重。与 `weight` 的区别只在一处：**被钉住的支撑脚永远是 1**。
   *
   * 停稳后重新起步时，全局权重按 0.12s 淡出，而支撑脚还在支撑相 —— 权重一降，
   * IK 对它的修正就按比例还回去，FK 把它往后拖，实测每帧滑 6~28mm。支撑脚离地
   * 之前必须一直满权重；摆动脚在空中，淡出看不见。
   */
  weights: [number, number];
  /** 世界水平目标，索引 0 = 左、1 = 右（与 `ikLimbs` 同序） */
  targets: [FootTarget, FootTarget];
  /** 本帧这只脚正在「起步跨步」里（诊断；见 `FootSwingConfig.stepOutM`） */
  stepOut: [boolean, boolean];
  /**
   * v0.9.305 · 逐脚诊断快照（零分配，复用）。
   *
   * 落脚点可视化与「这只脚为什么不动」的排查都靠它：
   * `anchor` = 支撑相钉住的世界点；`target` = 本帧真的喂给 IK 的点（可能被
   * `maxCorrectionM` / 可达性改过）；`stepTo` = 起步跨步的落点（跨步期间有效）。
   * `back` = 锚点沿移动方向落在髋后多远（跨步判据就是它 > `stepOutM`）。
   *
   * 索引 0 = **右**脚、1 = **左**脚（与 `feet` / `hips` 入参同序；`targets` 的注释
   * 写反了，实际也是这个顺序 —— 以 `gaitDebug().plantReachR/L` 的映射为准）。
   */
  dbg: Array<{
    anchorX: number; anchorZ: number;
    /**
     * v0.9.374 · 锚点的**高度**（世界 y，m）。诊断「停步后脚为什么浮着」用：
     * 水平坐标一直有（`anchorX/Z`），y 没有 —— 而 IK 的目标 y 就是这个值，
     * 脚底最后离地多少，先看它有没有被抬起来。
     */
    anchorY: number;
    targetX: number; targetY: number; targetZ: number;
    stepX: number; stepZ: number; stepU: number;
    settleU: number; grip: boolean; armed: boolean; planted: boolean;
    stance: boolean; weight: number; back: number;
    /**
     * v0.9.319 · 本帧这只脚的**归属者**与**几何身份**（`rig/foot-contact.ts`）。
     *
     * `owner` 是「谁最后写了 target」—— 排查「这只脚为什么不动 / 为什么在滑」时
     * 先看它，再去看对应的那一段算式，不用在六个标志之间推。
     */
    owner: FootOwner; contact: FootContact;
    /**
     * v0.9.321 · 本帧的攻击期滑行强度 0..1（`slideStrength` 的输出，含回落平滑）。
     * 0 = 钉在世界锚点上（「踩实了」），1 = 完全跟本帧 FK。非攻击期恒 0。
     */
    holdW: number;
    /** v0.9.321 · 钉住需要的腿长比 `|髋−锚点| / 腿长`（诊断「为什么开始滑」） */
    holdDip: number;
    /** v0.9.321 · 锚点与本帧 FK 脚位的水平偏差（m，诊断） */
    holdDev: number;
  }>;
};

export type FootDbg = FootPlantResult['dbg'][number];

export type FootPlant = {
  /**
   * 推进一步。`feet` 是本帧 **FK** 脚位（世界），`hips` 是左右髋世界位置。
   * 返回的是内部复用对象 —— 调用方拷贝或立刻用掉，不要留存。
   */
  update(inp: FootPlantInput, feet: readonly Vec3Like[], hips: readonly Vec3Like[]): FootPlantResult;
  /**
   * 记录本帧 **IK 之后**的真实脚位。下一次锚点交接从这里接。
   * 只在 `active` 时调；不接管时内部自动作废，不会拿几秒前的旧锚点把脚拽回去。
   */
  recordActual(feet: readonly Vec3Like[]): void;
  /** 复用结果对象，零分配。 */
  readonly result: FootPlantResult;
  reset(): void;
};

export function createFootPlant(): FootPlant {
  /** 支撑脚进支撑那一刻的世界位置；到摆动相才清掉。 */
  const anchor: Vec3Like[] = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
  ];
  const planted = [false, false];
  /** 上一帧的 target 是否有效（做「摆动 → 支撑」的连续交接） */
  const valid = [false, false];
  /** 本次摆动开始时的相位进度；接管发生在中段时按它相对化 */
  const e0 = [0, 0];
  /**
   * 摆动落点相对**本帧髋**的偏移（不是世界位置）。
   *
   * v9s.161：以前存的是世界坐标再做指数追踪，满速时滞后 `v·dt·(1−k)/k` ≈ 0.3m ——
   * 落点永远追不上「髋 + 半步」，每一步都比设计的短一点，短多少取决于速度和摆动剩
   * 多少，读作「跨步忽大忽小」。控制量本来就是「髋往前走多少后落脚」，存偏移就没有
   * 稳态滞后：正常走时它恒等于 `dir × reach`，掉头/刹车时才在零点几秒里滑到新值。
   */
  const offX = [0, 0];
  const offZ = [0, 0];
  const offValid = [false, false];
  /**
   * 落点方向的**世界记忆**（单位向量）：最后一次「速度可信」时的移动方向。
   *
   * ## 为什么需要记忆
   *
   * 落点方向决定脚往哪迈。以前方向是 `travelYaw = sp > 1e-4 ? atan2(vx,vz) : gaitYaw`
   * —— 速度读数一归零就退回 `gaitYaw`（**下盘朝向**）。于是「站着 + 下盘在转」的那几帧，
   * 落点方向跟着下盘走，脚在地上画弧。这个分支在旧代码里几乎跑不到（速度归零时这一层
   * 本来就只被 `stopping` / 攻击接管），但它是**唯一一处字面上的「落点跟下盘转」**，
   * 将来 `chassisYaw` 真的滞后于 `bodyYaw` 就会变成一个真 bug。
   *
   * 记忆之后，方向只在「真的在动」时更新；静止期冻结在最后一次运动方向，
   * `hasLandYaw = false`（从未移动过）才退回 `gaitYaw` —— 那时没有更好的答案。
   *
   * 存向量不存角度：`atan2` 在 ±π 处有分支，向量没有。
   */
  let landDirWorldX = 0;
  let landDirWorldZ = 0;
  let hasLandDir = false;
  /**
   * 收相收尾进度 0..1（每条腿独立）。按**收相剩余时间**推进，与相位无关。
   *
   * 为什么需要：收相把姿态相位扫到「双脚并拢点」，而那个点正好是一只脚的摆动中点
   * （FK 在那里脚在髋正下方）。落脚 IK 的插值是「锚点 → 落点」，同一相位只走到 50%，
   * 剩下那半段没人推 —— 于是身体停了，脚还留在重心后面，`hold` 又把它钉死。
   * 这里按收相剩下的时间把它推完，收相结束时脚正好落在「预测停止点」（≈ 髋下方）。
   */
  const stopEase = [0, 0];
  /** 收相把这条腿的摆动推完了（latch 到下次离地，避免结束后 e 又掉回 50%）。 */
  const swingSettled = [false, false];
  /** 上一帧的收相进度（算「剩余时间」用） */
  let stopPPrev = -1;
  /**
   * 本条腿这次摆动用哪套落点（0 = 正常半步，1 = 刹车预测停止点）。
   *
   * 在**离地那一刻**定下来；刹车若在摆动中段才开始，允许改判一次（脚还在空中）。
   * 每帧重判会让落点在两套值之间跳，跨步长度跟着抖 —— 这才是「跨步不稳定」的另一半。
   */
  const swingBrake = [false, false];
  /**
   * 这只脚这一帧必须满权重（被钉住的支撑脚）。
   *
   * 置位：停步接管期间进入支撑相；清除：该脚离地（进摆动相）或接管淡出结束。
   * 只在「停步 → 起步」这个交接窗口里起作用，直走时永不置位 —— 直走必须逐位等于
   * 旧行为（`v9s157` 有断言）。
   */
  const grip = [false, false];
  /**
   * 接管「武装」：停步接管结束（`hold` 释放）之后，每只脚再被接管到**下一次落地**。
   *
   * 为什么不能按速度直接放手：停稳时脚被钉在收步位置（重心后 0.14m），而起步后
   * FK 的摆动已经在前面 —— 两者差 0.5m，权重一淡出脚就弹回 FK（实测单帧 511mm）。
   * 接管到落地，脚正好落在「髋 + 半步」（与 FK 的落点同一个地方），再交回就没有差。
   */
  const armed = [false, false];
  /** 武装后「从离地位置滑到 FK 脚位」的过渡进度（0→1，0.12s） */
  const armedBlend = [0, 0];
  let stopPrev = false;
  /**
   * v0.9.306 · 起步跨步窗口（秒，停步结束后递减）。
   *
   * 以前用 `wasStopped` 当白名单，但它会被 `!result.active` 每帧清 —— 而停步
   * 接管一结束（`fade` 归零、`grip` 清空）`active` 就是 false。结果窗口只剩
   * 「收相接管的最后几帧」：先迈的那只脚赶上了，后迈的那只脚永远没资格。
   * 相位归位之后起步顺序反转（后脚先抬），这一点立刻暴露成 `plantReach` 1.99。
   *
   * 改成一个明确的**时间窗口**：停步结束的 0.5s 内允许跨步。0.5s 够两只脚
   * 各跨一次（0.18s + 0.18s），又短到不会在正常行走里误触发。
   */
  let stepWin = 0;
  /**
   * v0.9.306 · 这一段是不是**真的站定过**（`hold` 且速度 < 0.08）。
   *
   * 只用来给 `stepWin` 开窗。不能拿 `stopping`（= `inStop || hold`）当依据：
   * `inStop` 在换向 / 轻推穿过低速区时也会闪一下，于是「前进轻推 → 后退」这种
   * 正常走动也会被当成停过，后退头几帧就给了跨步资格 —— `travel-trace` 实测
   * tall 单帧左脚挪 299mm（读作「空中被拽」）。
   *
   * 与 `wasStopped` 的分工：那个是逐脚白名单（会被跨步消耗掉），这个是整段的
   * 一次性开关。两者都置位，但只有这个决定「开不开窗」。
   */
  let stoodStill = false;
  /**
   * 停稳收步（v9s.162）。
   *
   * 收相把两条腿都扫到「脚在髋正下方」，所以停稳后两脚是**并排**的（实测前后只差
   * 3.7cm，左右 35cm，鞋长 24cm —— 读起来就是「两只脚踩在一起」）。而待机斜跨站姿
   * （`solveIdleStance`）本来会把重心交给一条腿、另一条脚往前虚点，但那条姿态只写
   * 腿角，脚被落脚 IK 钉死，于是腿被拧着、脚还在并排 —— 用户读作「锁得有点怪」。
   *
   * 修法不是把脚在地上拖过去（那是蹭），而是**抬起来换位置**：停稳后每只脚最多做
   * 一次 0.22s 的小收步，落到「重心前 / 后 ±0.14m」。抬起来的那一下让 IK 也能控
   * 脚的 y（`FootTarget.y`），这是 known-limits 里一直记着的下一步。
   */
  const settleU = [0, 0];
  const settleFromX = [0, 0];
  const settleFromZ = [0, 0];
  /**
   * v0.9.389 · 收步起点的高度（**锁存**，不跟帧重取）。
   *
   * 目标高度改成世界绝对值之后，「起点」不能每帧读 `foot.y` —— 那个值正是 IK 上一帧
   * 写到骨骼上的结果，拿它当起点会正反馈：抬 6cm → 下一帧起点高 6cm → 再抬 6cm。
   * 实测 4 帧就从 20cm 冲到 469mm。锁存一次，弧线只在「当时的脚高 → 地面」之间走。
   */
  const settleFromY = [0, 0];
  const settleToX = [0, 0];
  const settleToZ = [0, 0];
  /** 这只脚是前脚（+1）还是后脚（−1） */
  const settleSgn = [1, 1];
  /** 收步目标位取哪条方向（停稳那一刻锁存，之后不再变） */
  let settleDirX = 0;
  let settleDirZ = 0;
  /**
   * 起步跨步（v0.9.302）。见 `FootSwingConfig.stepOutM`。
   *
   * 与 `settleU` 的区别：收步的方向**锁存**（停稳那一刻的朝向），跨步的落点**跟随髋**
   * —— 跨步发生在身体正在前进的时候，锁存的落点会立刻过时（这正是「被拖着走」的成因）。
   */
  /**
   * 这只脚「停过步、还没跨过步」。
   *
   * 白名单不能直接用 `grip` / `settleU`：停步收相把相位扫到并拢点时，其中一只脚
   * 全程在**摆动相**（`grip` 只在支撑相设），而 `settleU` 会在 `armed` 起来那一帧
   * 被清掉 —— 实测左脚两条都不成立，起步时一次都没跨过步，滑了一整秒。
   */
  const wasStopped = [false, false];
  /**
   * v0.9.316 · 每只脚的接触状态（`rig/foot-contact.ts`）。
   *
   * 攻击期由它决定「这只脚这一帧的身份」：踩住 / 摆动 / 换位 / 让位。
   * 在此之前这些身份是 `grip / armed / settleU / stepOut` 几个标志叠出来的，
   * 谁覆盖谁取决于 if 的先后 —— 见模块头。非攻击期它只镜像相位，权重恒 1。
   */
  const contact = [createFootContact('plant'), createFootContact('plant')];
  const stepOut = [false, false];
  const stepU = [0, 0];
  const stepFromX = [0, 0];
  const stepFromZ = [0, 0];
  /** v0.9.389 · 跨步起点高度（锁存；理由与 `settleFromY` 同） */
  const stepFromY = [0, 0];
  const stepToX = [0, 0];
  const stepToZ = [0, 0];
  /** 跨步落点相对髋的**侧向**站位（锁存，左右脚分居髋两侧，不落到同一点） */
  const stepSide = [0, 0];
  /** 上一帧 IK 之后的真实脚位 */
  const lastFoot: Vec3Like[] = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
  ];
  let lastValid = false;
  /** 上一帧的目标世界位置（目标限速用；见 `maxTargetStepM`） */
  const lastTx = [0, 0];
  const lastTz = [0, 0];
  const lastTValid = [false, false];
  /** 上一帧的水平速度（判「在减速」；见 `maxTargetStepM`） */
  let prevSp = 0;
  /**
   * v0.9.321 · 攻击期滑行强度的**时间平滑**（每只脚一个）。
   *
   * 上升即时（够不着是硬约束，慢一帧就是拉腿一帧）、回落按 `1 − e^{−14dt}` 慢慢收（约 5 帧）
   * （防止「滑开一秒又钉住」的每帧来回蹭）。非攻击期归零。
   */
  const slideK = [0, 0];
  /** 接管淡入 0..1（0.12s） */
  let fade = 0;
  /** 上一帧的 `level`（淡出期间沿用；避免权重在 level 归零那一帧跳回 fade） */
  let lvlHold = 0;

  /** v9s.158 · 停步预测：上一帧速度（判「在减速」） */
  let spPrev = 0;
  /** 正在刹车：摆动脚落点改成「预测停止点」而不是「髋前半步」 */
  let braking = false;
  /** 连续「在减速」的帧数（收相门限之前的预判，见 update 里的说明） */
  let decelRun = 0;
  /** 上一帧的速度方向（判「换向」—— 换向时速度也在降，但那不是刹车） */
  let dirPrevX = 0;
  let dirPrevZ = 0;
  /** `stopProgress >= 0` 连续了多少帧 */
  let stopRun = 0;
  /**
   * 停稳后继续接管（"hold"）。停步真正结束后**不要**把目标拉回 FK 再淡出 ——
   * 那一步是纯贴地平移（实测 13cm），读起来就是「停下来之后脚又蹭了一下」。
   * 站定后脚就该一动不动；等角色重新走起来（速度 > 0.3）时脚本来就抬起，
   * 那时的交接看不见。
   */
  let hold = false;
  /** v9s.x：上一帧是被「站桩转身」让位掉的 —— 转身一结束就把 hold 握回来 */
  let yielded = false;

  const result: FootPlantResult = {
    active: false,
    stopping: false,
    landDirX: 0,
    landDirZ: 0,
    slipCount: 0,
    slipMax: 0,
    weight: 0,
    weights: [0, 0],
    targets: [
      { x: 0, z: 0 },
      { x: 0, z: 0 },
    ],
    stepOut: [false, false],
    dbg: [
      {
        anchorX: 0, anchorY: 0, anchorZ: 0, targetX: 0, targetY: 0, targetZ: 0, stepX: 0, stepZ: 0, stepU: 0,
        settleU: 0, grip: false, armed: false, planted: false, stance: false, weight: 0, back: 0,
        owner: 'plant', contact: 'plant', holdW: 0, holdDip: 0, holdDev: 0,
      },
      {
        anchorX: 0, anchorY: 0, anchorZ: 0, targetX: 0, targetY: 0, targetZ: 0, stepX: 0, stepZ: 0, stepU: 0,
        settleU: 0, grip: false, armed: false, planted: false, stance: false, weight: 0, back: 0,
        owner: 'plant', contact: 'plant', holdW: 0, holdDip: 0, holdDev: 0,
      },
    ],
  };

  const reset = (): void => {
    planted[0] = false;
    planted[1] = false;
    valid[0] = false;
    valid[1] = false;
    lastValid = false;
    offValid[0] = false;
    offValid[1] = false;
    swingBrake[0] = false;
    swingBrake[1] = false;
    stopEase[0] = 0;
    stopEase[1] = 0;
    swingSettled[0] = false;
    swingSettled[1] = false;
    stopPPrev = -1;
    fade = 0;
    lvlHold = 0;
    lastTValid[0] = false;
    lastTValid[1] = false;
    spPrev = 0;
    braking = false;
    decelRun = 0;
    stopRun = 0;
    dirPrevX = 0;
    dirPrevZ = 0;
    landDirWorldX = 0;
    landDirWorldZ = 0;
    hasLandDir = false;
    hold = false;
    result.active = false;
    result.stopping = false;
    result.weight = 0;
    result.weights[0] = 0;
    result.weights[1] = 0;
    grip[0] = false;
    grip[1] = false;
    armed[0] = false;
    armed[1] = false;
    armedBlend[0] = 0;
    armedBlend[1] = 0;
    stopPrev = false;
    stoodStill = false;
    stepWin = 0;
    settleU[0] = 0;
    settleU[1] = 0;
    settleDirX = 0;
    settleDirZ = 0;
    stepOut[0] = false;
    stepOut[1] = false;
    contact[0] = createFootContact('plant');
    contact[1] = createFootContact('plant');
    wasStopped[0] = false;
    wasStopped[1] = false;
    stepU[0] = 0;
    stepU[1] = 0;
    stepSide[0] = 0;
    stepSide[1] = 0;
  };

  return {
    result,
    reset,
    update(inp, feet, hips) {
      const { dt, phase, stride, vx, vz, grounded, gaitYaw, combatPoseW, reachRatio, cfg } = inp;
      const sp = Math.hypot(vx, vz);
      const minSpeed = Math.max(0.05, cfg?.minSpeed ?? 0.35);
      // 「这一帧在减速」—— 落点瞬变只在刹车时发生（见下方 `maxTargetStepM` 的注释）。
      // 门限 0.02m/s：匀速巡航时这一项恒假；减速时一帧掉 0.1~0.3m/s，够得着。
      const brakingFrame = sp < prevSp - BRAKE_EPS;
      prevSp = sp;
      const decel = Math.max(1, cfg?.decel ?? 12);
      // 收步：单脚 0.22s、最高抬 6cm，落点 = 重心前 / 后 0.14m
      const SETTLE_SEC = 0.22;
      const SETTLE_LIFT = 0.06;
      const STANCE_OFF = 0.14;
      // 起步跨步（v0.9.302，见 `FootSwingConfig.stepOutM`）
      const stepTrigM = Math.max(0, cfg?.stepOutM ?? 0.3);
      const stepSec = Math.max(0.08, cfg?.stepOutSec ?? 0.22);
      const stepLift = Math.max(0, cfg?.stepOutLiftM ?? 0.07);
      const stepReachMin = Math.max(0.05, cfg?.stepOutReachM ?? 0.2);
      result.active = false;
      result.weight = 0;
      result.slipCount = 0;
      result.slipMax = 0;
      result.landDirX = 0;
      result.landDirZ = 0;
      result.weights[0] = 0;
      result.weights[1] = 0;
      result.stepOut[0] = false;
      result.stepOut[1] = false;

      // ---- 停步预测（v9s.158）----
      //
      // 直走时本层按设计让位（`lowDeg` 之后权重是 0），于是**松手收相**那段没人管：
      // 相位被 `solveStopGait` 从 200° 扫到 266°，FK 支撑脚相对髋后移的速度大于身体
      // 前移速度，脚就在地上往后退 —— 实测累计 19cm、单帧最大 29mm，就是「搓脚」。
      //
      // 两件事分开做，别混：
      //  · **落点预测**（`braking`，只改「脚往哪落」，不动权重）——
      //    速度是指数衰减（`v += (目标 − v)·(1 − e^{−rate·dt})`），从 v 滑到 0 的
      //    位移是 `v / rate`，所以 `pos + v/rate` 在整段刹车里**恒等于最终停止点**。
      //    每帧现算，不需要锁存刹车起点，也不会因一帧抖动把落点定歪。
      //    刹车的头几帧就能用上（比收相门限早 0.1s，正是脚落地那一下）。
      //  · **钉脚**（`stopping`，改权重）—— 只有真收相（`stopProgress ≥ 0` 且持续
      //    3 帧）才做。早先让它也由「在减速」触发，结果掉头时速度穿过低速区被误判，
      //    「钉一帧再松」把脚甩出单帧 167mm。
      // 收相进度的帧增量：用来把「摆动剩下那半段」按剩余时间推完（见 stopEase）。
      const stopP = inp.stopProgress;
      const stopDP = stopP >= 0 && stopPPrev >= 0 ? Math.max(0, stopP - stopPPrev) : 0;
      stopPPrev = stopP;

      const rawStop = grounded && inp.stopProgress >= 0;
      stopRun = rawStop ? stopRun + 1 : 0;
      // 换向也会让 `stopBlendGate` 闪一两帧（速度穿过低速区），但真停步的收相要
      // 0.2~0.4s（十几帧）。少于 3 帧不接。
      const inStop = stopRun >= 3;

      // 刹车预判：连续 2 帧、每帧降 3%。满速巡航的速度波动在 1% 内，碰不到。
      // 换向不是刹车（前端 +3 → −3 也穿过低速区，但脚是在转身迈步），方向点积 < 0 跳过。
      const flip = sp > 0.2 && spPrev > 0.2
        && (inp.vx * dirPrevX + inp.vz * dirPrevZ) < 0;
      if (!flip && sp < spPrev * 0.97 - 0.005) decelRun++;
      else decelRun = 0;
      const preBrake = decelRun >= 2 && sp > 0.12;
      braking = inStop || preBrake;

      // 收相走完且已停稳 → 继续接管（hold），脚钉在原地。
      // 重新走起来（速度 > 0.3）就交回 FK —— 那几帧脚在迈步，交接不显眼。
      if (inStop) {
        hold = true;
      }
      // v9s.x：站桩转身接管时让出 hold（速度仍然是 0，但脚得重新落位）。
      // 只让位、不重建状态；转身结束（速度仍 ≈ 0）后重新握回 —— 那正是站桩该有的样子。
      if (inp.yieldTurn) {
        hold = false;
        yielded = true;
      } else if (yielded && sp < 0.08) {
        hold = true;
        yielded = false;
        // 转身刚结束：收步的方向重定到**现在的朝向**。`settleDir` 只在第一次用到时锁存，
        // 而它可能来自转身之前的移动方向（甚至上一段路）—— 拿旧方向摆站姿，两脚会沿着
        // 一个早就不对的方向前后分开，看起来正是「站歪了」。
        settleDirX = Math.sin(gaitYaw);
        settleDirZ = Math.cos(gaitYaw);
      }
      if (sp > 0.3) {
        hold = false;
        // 下一次停稳要按**那时的**面向重新锁存站姿方向（否则一直沿用第一次停步的方向）
        settleDirX = 0;
        settleDirZ = 0;
      }
      const stopping = inStop || hold;
      // hold 释放的那一刻给两只脚「武装」：接管到各自下一次落地
      if (stopPrev && !stopping) {
        armed[0] = true;
        armed[1] = true;
        // 只有「真的站定过」才开起步跨步的窗；见 `stoodStill` 的注释。
        if (stoodStill) {
          stepWin = 0.5;
          stoodStill = false;
        }
        armedBlend[0] = 0;
        armedBlend[1] = 0;
      }
      stepWin = Math.max(0, stepWin - dt);
      stopPrev = stopping;
      result.stopping = stopping;

      // ---- 停稳收步 ----
      if (hold && sp < 0.08) {
        stoodStill = true;
        // 起步跨步的白名单：**真的停稳了**才置位（不是 `inStop` 刚成立）。
        // `inStop` 在换向 / 轻推穿过低速区时也会闪，那时脚并没有停过，
        // 让它在后退段跨步就是「为了迈步而迈步」—— 实测 tall 的浮脚帧 52 → 58。
        wasStopped[0] = true;
        wasStopped[1] = true;
        if (settleDirX === 0 && settleDirZ === 0) {
          // v9s.x：站姿朝**面向**，不是朝「上一次移动方向」。
          //
          // 轻推反向再松手时，身体已经转到 180°，脚若还按旧移动方向摆成前后，两脚就落在
          // 身体的左右两侧 —— 侧视看是「剪刀脚 / 腿叉出去」，用户读作「腿被拉在不自然的
          // 位置」。停稳后的站姿本来就该朝现在面向的方向。
          settleDirX = Math.sin(gaitYaw);
          settleDirZ = Math.cos(gaitYaw);
        }
        if (lastValid) {
          // 前脚 / 后脚按「当前沿停步方向谁更靠前」定，一次定死。
          const p0 = (lastFoot[0].x - hips[0].x) * settleDirX + (lastFoot[0].z - hips[0].z) * settleDirZ;
          const p1 = (lastFoot[1].x - hips[1].x) * settleDirX + (lastFoot[1].z - hips[1].z) * settleDirZ;
          const front = p0 >= p1 ? 0 : 1;
          /**
           * v0.9.360 · **抬脚高度按前后脚分配**（旧版两脚同时抬 6cm，双支撑全丢）。
           *
           * 逐帧实测（`tests/stop-feet-support.test.ts`）：停稳后第 91~94 帧右脚 6.6cm /
           * 左脚 5.9cm —— **两只脚同时离地、角色整体悬空 67ms**。真人收步永远有一只脚
           * 承重，双脚同时离地只有跳跃才会出现。
           *
           * 试过「串行收步」（后脚等前脚落地再动），物理上更对，但它牵动三处：
           * 支撑腿单承重 0.44s 被拉成直棍（`v9s-stop-leg-clamp` 0.013rad）、
           * 收步起点读到过期锚点（`turn-feet-rig` 46 → 62mm）。所以改成不改结构的
           * 版本：**两脚照旧同步收，但只有前脚抬满 6cm，后脚只抬 1.5cm**
           * （`SETTLE_LIFT × 0.25`，低于脚掌厚度，肉眼仍是踩在地上）。
           *
           * 前脚先抬满也符合读法：重心交给后脚、前脚迈出去，后脚只是蹭一下挪位。
           */
          for (let i = 0; i < 2; i++) {
            if (settleU[i] > 0) continue;   // 已经在收步
            const sgn = i === front ? 1 : -1;
            const tx2 = hips[i].x + settleDirX * STANCE_OFF * sgn;
            const tz2 = hips[i].z + settleDirZ * STANCE_OFF * sgn;
            // 已经站到位就不动它（避免为了 1cm 抬一次脚）。**不 latch**：
            // 万一这一帧 `lastFoot` 还没刷新，下一帧会再判一次。
            if (Math.hypot(tx2 - lastFoot[i].x, tz2 - lastFoot[i].z) < 0.05) continue;
            settleU[i] = 1e-4;
            settleSgn[i] = sgn;
            settleFromX[i] = lastFoot[i].x;
            settleFromY[i] = lastFoot[i].y;
            settleFromZ[i] = lastFoot[i].z;
            settleToX[i] = tx2;
            settleToZ[i] = tz2;
          }
        }
      }
      // 释不释放 `settleU` 不在这里判：脚离地之前必须一直钉在收步位置（见摆动分支）。
      // 早先在这里清空，起步第一帧脚就从收步位置被甩回 FK —— 实测单帧 511mm。

      let plantW = 0;

      // 攻击期间的接管不看速度：卡肉（hitstop）里 `position` 几乎不动、速度读数是 0，
      // 但跨步姿态还在按进度摆腿 —— 那正是脚在地上被扫的帧。只要在挥就接管。
      const atkW = clamp(inp.attackW ?? 0, 0, 1);
      // v0.9.321：非攻击期把滑行强度归零，下一次起手从「钉住」开始
      if (atkW <= 0.01) { slideK[0] = 0; slideK[1] = 0; }
      if (cfg?.enabled !== false && grounded && (sp > minSpeed || stopping || atkW > 0.01)) {
        const travelYaw = sp > 1e-4 ? Math.atan2(vx, vz) : gaitYaw;
        const dAng = Math.atan2(Math.sin(travelYaw - gaitYaw), Math.cos(travelYaw - gaitYaw));
        const deg = (Math.abs(dAng) * 180) / Math.PI;
        // 落点方向的世界记忆：只在速度方向可信时更新（见 `landDirWorldX` 的声明）。
        if (sp > LAND_DIR_MIN_SPEED) {
          landDirWorldX = vx / sp;
          landDirWorldZ = vz / sp;
          hasLandDir = true;
        }
        // 停步接管不看角差：收相不是为了改方向，是为了**别在地上蹭**。
        // 战斗姿态权重只压「按角差接管」那一路（攻击的迈步是合成跨步，没有落脚语义）。
        // 停步接管 / 收步不能吃这一项：持械待机时 `combatPoseW` 就是 1，一乘就等于
        // 「停步完全不管」，脚跟着 FK 被拖 —— 实测权重恒为 0。
        // 攻击接管：只认 `attackW`（真的在挥），**不看角差、也不看速度** ——
        // 攻击沿身体正前冲（角差恒 0），卡肉时 `position` 几乎不动（速度恒 0），
        // 两种门控都会把最该接管的那几帧挡在外面。超出腿长的部分由 `maxCorrectionM` 兜。
        const attackGate = atkW;
        // v9s.x · 速度项只管「能不能开始」，不管「保持」。
        //
        // 旧写法把它当乘子：减速时 1.00 → 0.19 → 0.05，`plantW` 跟着塌到 0.23，
        // 而锚点还在脚后 0.15m —— 权重一降，IK 就按比例把脚还回 FK；下一帧 `stopping`
        // 起来（收相要 3 帧才认），权重又跳回 1.00，脚被一帧拽回锚点。实测停步那一刻
        // 80/96/163mm 三连跳，用户读作「停下来的一瞬间闪现、腿被拉平」。
        // 轻推换向松手也一样（1.00→0.10→1.00，150mm/帧）。
        //
        // 语义上本来就该这样：脚已经钉住时，速度变慢只会让「更该钉住」成立，不会
        // 让「钉住的力度」变小。真正该退出的是「方向转直了」（角差项 → 0，仍然
        // 由 `lvlHold` + `fade` 平滑收）和「停步结束」（`hold` / `settle`）。
        //
        // 但「速度真的归零、又不在收相」必须能退出（站着不动时不该一直占着 IK）。
        // 所以保持只在「还在走（`sp > minSpeed × 0.6`）或真在收相」时成立。
        const speedTerm = fade > 1e-3 && (sp > minSpeed * 0.6 || stopping)
          ? 1
          : ss(minSpeed, minSpeed * 2.5, sp);
        const level = Math.max(
          ss(cfg?.lowDeg ?? 8, cfg?.fullDeg ?? 28, deg) * speedTerm
            * (1 - clamp(combatPoseW, 0, 1)),
          attackGate,
          stopping ? 1 : 0,
        );
        // v9s.173：**权重的淡出沿用上一帧的 `level`，不要退回 1**。
        //
        // 旧写法是 `fade * (level > 1e-3 ? level : 1)`：`level` 从 0.28 一路衰减到 0
        // 的那一帧，乘子突然从 0.28 变成 1 —— 权重一帧从 0.22 涨到 0.72（`fade` 吃到 1
        // 时更极端：0.01 → 0.86），而锚点还在 0.34m 外，脚就被一帧拽过去（走 / 退 / 侧移
        // 都能撞出 286~383mm 的单帧位移，用户读作「拉扯」）。
        // 角差本来就是连续衰减的，权重却因为那个三分支断成了台阶。
        //
        // `lvlHold` 保留了「淡出被 fade 兜住」的原意（v9s.158 那条 167mm 回归），
        // 只是不再往上跳：`level` 归零后权重按 `fade` 回落，不会一帧交还。
        const fadeStep = dt / 0.12;
        fade = clamp(fade + (level > 1e-3 ? fadeStep : -fadeStep), 0, 1);
        if (level > 1e-3) lvlHold = level;
        plantW = fade * lvlHold;

        // 用 `fade` 而不是 `plantW` 当闸门：淡出那几帧权重已经很小，但**目标还得
        // 继续算**，而且 `active` 也要保持 —— 否则 voxel-rig 会在这一帧把 IK 参数
        // 从「weight 1 / 不限幅」切回「weight 0.9 / 70°」，限幅本身就是一次大拽
        // （实测掉头退出时单帧 167mm）。
        // `grip` 也要当闸门：淡出结束后，只要还有脚被钉在支撑相，就得继续出目标 ——
        // 否则那一帧直接交回 FK，脚被拖走（这正是「起步时脚又跳变」的机制）。
        if (fade > 1e-3 || grip[0] || grip[1]) {
          const reach = Math.max(0.02, Math.abs(stride) * Math.max(0.05, reachRatio));
          // 两只脚里较低的那只 = 支撑脚的高度（停步收尾时用它当「地面」基准）
          const refY = Math.min(feet[0].y, feet[1].y);
          /**
           * 落点方向（世界单位向量）—— 本层唯一一处「脚该往哪迈」。
           *
           * 攻击期沿用旧式（`travelYaw`，沿冲击方向 / 身体朝向）：攻击跨步是合成姿态，
           * 没有「沿运动方向迈步」的语义，换向会改变跨步方向。
           *
           * 非攻击期用**世界记忆方向**（`landDirWorld`）：下盘怎么转、受击把骨盆推多远，
           * 都不进落点。这把「落点跟下盘转」这条耦合从代码里彻底拿掉 ——
           * 之前 `travelYaw` 在速度归零时退回 `gaitYaw`，那是唯一一处。
           * `!hasLandDir` 只在「从未移动过」时成立，那时 `gaitYaw` 是唯一答案。
           */
          const useTravel = atkW > 0.01 || !hasLandDir;
          const tx = useTravel ? Math.sin(travelYaw) : landDirWorldX;
          const tz = useTravel ? Math.cos(travelYaw) : landDirWorldZ;
          result.landDirX = tx;
          result.landDirZ = tz;
          for (let i = 0; i < 2; i++) {
            const p = (((phase + (i === 0 ? 0 : Math.PI)) % TAU) + TAU) % TAU;
            // 支撑相 = sin φ ≥ 0，与 `plantOffset` 的支撑段 [0, π] 完全一致。
            const stance = Math.sin(p) >= 0;
            // 脚位优先取「上一帧 IK 之后」的真实值，没有才退回本帧 FK
            const foot = lastValid ? lastFoot[i] : feet[i];
            const fx = foot.x;
            const fz = foot.z;
            const target = result.targets[i];
            target.y = undefined;
            /** v0.9.321：本帧滑行强度（诊断；-1 = 非攻击期） */
            let holdK = -1;
            let holdDipV = 0;
            let holdDevV = 0;
            // ---- 起步跨步的触发（v0.9.302 / v0.9.304）----
            //
            // 白名单只有一个：`wasStopped`（真的停稳过）。**不能**把 `grip` / `settleU`
            // 也算进来 —— 那两个是常驻痕迹：`grip` 一旦置位整段行走都不清，`settleU`
            // 会在每步落地后回到 1。拿它们当门，跨完一步还会再满足，同一只脚反复跨
            // （实测右脚 25 帧 = 跨两次），视觉上就是「那条腿一直在小幅度往前探」。
            //
            // 判据是**锚点沿移动方向落在髋后方**超过 `stepOutM`。方向对才算「这只脚被
            // 落在后面」—— 侧走 / 后退 / 攻击的锚点在髋侧后方，距离同样大，但那是
            // 「脚踩实了、身体走开」，不该迈步。
            //
            // v0.9.306：门限在停步相位归位之后要跟着降。Core 现在把相位扫到**并拢点**，
            // 停稳后两脚都在髋下（不再是「一脚前 0.14 / 一脚后 0.14」那个差半个周期的
            // 站姿），起步时 `back` 从 0 开始涨：0.3 的阈值等到相位切进摆动都够不着，
            // 跨步一次也不触发，`plantReach` 直接冲到 1.99。取 `min(stepOutM, 0.15)` ——
            // 脚真的是「被落在后面」才跨，但不要求它先被拖到极限。
            const trigM = Math.min(stepTrigM, 0.15);
            if (stepTrigM > 0 && !stepOut[i] && !stepOut[1 - i] && atkW < 0.01
              && sp > Math.max(0.3, minSpeed) && stepWin > 0
              && !stance && !inp.yieldTurn) {
              const ax = planted[i] ? anchor[i].x : fx;
              const az = planted[i] ? anchor[i].z : fz;
              const back = -(ax - hips[i].x) * tx - (az - hips[i].z) * tz;
              // 第二个触发条件：**步幅不够半步**。跨步本来就是为了补这一口 ——
              // 低速起步时 `stride` 还没涨起来（甚至被收相淡出压到 0），
              // `reach = stride × reachRatio` 只有几厘米，落点就在髋下；靠 `back`
              // 判据等不到（脚本来就没被落在后面），结果支撑相拖着身体走 0.7m。
              // 步幅不足时，一进摆动就跨到固定半步。
              if (back > trigM || reach < stepReachMin) {
                stepOut[i] = true;
                stepU[i] = 1e-4;
                stepFromX[i] = fx;
                stepFromZ[i] = fz;
                // 起点高度同样锁存（理由见 `settleFromY`）：跨步的语义是「从脚现在的位置
                // 抬起来落到新落点」，而「现在的高度」一旦每帧重读就是正反馈。
                stepFromY[i] = foot.y;
                // 侧向站位锁存：左右脚各留自己那一侧，落点才不会叠在一起
                const nx = tz;
                const nz = -tx;
                stepSide[i] = clamp((fx - hips[i].x) * nx + (fz - hips[i].z) * nz, -0.16, 0.16);
                settleU[i] = 0;
              }
            }
            if (stance && !stepOut[i]) {
              if (!planted[i]) {
                // 交接：锚点接**上一帧的目标**（= 摆动末端的落点），不是当前 FK 脚位。
                // 拿 FK 脚位会让 target 从「落点」一帧跳回「FK 位置」—— 实测 0.41m。
                // 有 `valid` 才接 target，否则（接管第一帧）就地取当前脚位。
                if (valid[i]) {
                  anchor[i].x = target.x;
                  anchor[i].z = target.z;
                } else {
                  anchor[i].x = fx;
                  anchor[i].z = fz;
                }
                anchor[i].y = foot.y;
                planted[i] = true;
                // 落地 = 完成一次摆动 → 解除武装，交回 FK（脚此刻就在落点上，差值小）
                armed[i] = false;
              }
              /**
               * v0.9.317 · 接触状态（`rig/foot-contact.ts`）在支撑相交接之后推进。
               *
               * 它只回答一个问题：这只脚这一帧**还钉不钉在地上**。攻击期一律
               * `slide`（脚随身体走），位移由下面的弯膝预算执行 —— 这一层只裁决。
               */
              stepFootContact(contact[i], { atkW, stance, stepping: stepOut[i] });
              target.x = anchor[i].x;
              target.z = anchor[i].z;
              offValid[i] = false;
              // 停步接管期间被钉住的支撑脚：离地之前不能松手（见 `grip` 的注释）。
              if (stopping) grip[i] = true;
            } else if (!stepOut[i]) {
              const u = clamp((p - Math.PI) / Math.PI, 0, 1);
              if (planted[i]) {
                // 刚离地：锚点接**实际脚位**（不是上一帧 target）—— 支撑末期若目标
                // 被可达性收缩拉着走，两者会差几厘米，接 target 会留下一个台阶。
                anchor[i].x = fx;
                anchor[i].y = foot.y;
                anchor[i].z = fz;
                e0[i] = u;
                planted[i] = false;
                grip[i] = armed[i];
                settleU[i] = 0;
                stopEase[i] = 0;
                swingSettled[i] = false;
                // 这一步的落点来源就在此刻定下 —— 上一摆的刹车标记必须清掉，
                // 否则停过一次之后每一步都会落在「停止点」上（步幅变零）。
                swingBrake[i] = braking;
              } else if (!valid[i]) {
                // 反向情况：接管第一帧脚已经在摆动中段，锚点就地取当前脚位
                anchor[i].x = fx;
                anchor[i].y = foot.y;
                anchor[i].z = fz;
                e0[i] = u;
                swingBrake[i] = braking;
                stopEase[i] = 0;
                swingSettled[i] = false;
              } else if (!swingBrake[i] && braking && u < 0.7) {
                // 摆动中段才开始刹车：脚还在空中，改判一次没关系；再晚就认了 ——
                // 末段换点只会让落地那一帧滑一下。
                swingBrake[i] = true;
              }
              // 收相收尾：按收相剩余时间把这一段摆动推完。与相位进度取较大者，
              // 所以既不会倒退，也不会在收相结束后掉回去。
              if (stopping && !swingSettled[i]) {
                if (stopDP > 0) {
                  stopEase[i] = clamp(stopEase[i] + stopDP / Math.max(0.02, 1 - stopP), 0, 1);
                }
                if (stopEase[i] >= 1) swingSettled[i] = true;
              }
              const e0c = clamp(e0[i], 0, 0.95);
              const eu = clamp((u - e0c) / (1 - e0c), 0, 1);
              const ePhase = eu * eu * (3 - 2 * eu);
              const e = swingSettled[i] ? 1 : Math.max(ePhase, ss(0, 1, stopEase[i]));
              // 落点有两个来源：
              //  · 正常步态 = 「髋 + 半步」（沿移动方向）；
              //  · 刹车 = 「预测停止点」`hip + v/rate`（指数速度模型下这是刹车不变量，
              //    每帧现算即恒等于最终停止点）。身体会停在那，脚落在正下方就一次到位，
              //    落地后不用再挪 —— 这就是「停步前先算好脚放哪」。
              //    两脚不会撞在一起：另一只脚在收相里已经落地并被 `hold` 钉住，位置由
              //    它自己的落点决定，不跟着这个预测走（实测站定间距 0.38m）。
              // 两者相差十几厘米，所以偏移本身走平滑追踪（见 `offX/offZ` 的声明）。
              //  · 正常步态 = 「髋 + 半步」（沿移动方向）；
              //  · 刹车 = 「预测停止点」`hip + v/rate`（指数速度模型下这是刹车不变量，
              //    每帧现算即恒等于最终停止点）。身体会停在那，脚落在正下方就一次到位。
              // 停稳之后由「收步」统一把两脚摆成一前一后（见 `settleU`），这里不再
              // 额外加「半步」—— 收相里加过一版，两条腿都会经过摆动相，于是两脚
              // 一起前移到重心下（前后只差 3.7cm，读作「踩在一起」）。
              const wantOffX = swingBrake[i] ? vx / decel : tx * reach;
              const wantOffZ = swingBrake[i] ? vz / decel : tz * reach;
              if (!offValid[i]) {
                offX[i] = wantOffX;
                offZ[i] = wantOffZ;
                offValid[i] = true;
              } else {
                const k = 1 - Math.exp(-16 * dt);
                offX[i] += (wantOffX - offX[i]) * k;
                offZ[i] += (wantOffZ - offZ[i]) * k;
              }
              const landX = hips[i].x + offX[i];
              const landZ = hips[i].z + offZ[i];
              target.x = anchor[i].x + (landX - anchor[i].x) * e;
              target.z = anchor[i].z + (landZ - anchor[i].z) * e;
            }
            // 停稳收步覆盖上面的目标：抬脚 → 换位 → 落下。落点写回锚点，否则
            // 下一帧的支撑相又会把脚拉回旧位置。
            //
            // v0.9.316 · **攻击起手打断收步**。
            //
            // 收步是停步后的「把两脚摆成一前一后」，时长 `SETTLE_SEC`（0.3s）。
            // 玩家走两步、松手、马上砍 —— 收步刚走到 76% 就被攻击第一帧撞上，
            // 于是这一帧既在收步（往并拢点挪）、又在起手，target 按 `ss(0, 0.8, u)`
            // 的导数一次走 **150 / 131mm**，两只脚同时在地上平移。
            // 用户读作「一按攻击，两只脚被拽了一下」。
            //
            // 收步不是必须走完的动作：脚已经踩在地上，剩下的位移是「站姿微调」。
            // 攻击要接管时直接作废，脚停在原地 —— 比让它和攻击抢一帧好。
            // v0.9.315 只关掉了 `armed` 那一支，剩下的这一截就是这里。
            if (settleU[i] > 0 && atkW > 0.01) {
              settleU[i] = 0;
              // 锚点就地接**真实脚位**（不是收步途中的 target）：不接的话，
              // 收步作废后锚点还停在半路，下一帧 IK 会把脚拉回去 —— 实测 118mm。
              anchor[i].x = fx;
              anchor[i].z = fz;
              anchor[i].y = foot.y;
              target.x = fx;
              target.z = fz;
            }
            /**
             * v0.9.319 · **本帧这只脚归谁**由 `rig/foot-contact.ts` 裁决，这里只执行。
             *
             * 以前是六个标志 + 四条 if 的先后顺序说了算，`target` 被覆盖了四次，
             * 读代码要一路追到循环末尾才知道最终是谁写的。现在 `decideFoot` 一次
             * 给出 `owner`（谁赢）与 `run`（哪几条 overlay 执行），下面的分支条件
             * 全部改成 `dn.run.*` —— 算式与顺序**一字未动**，只是判断搬了家。
             *
             * 放在 settle 作废**之后**：攻击接管会清 `settleU`，决策必须看到清完之后
             * 的真实值，否则 `owner` 会报 `settle` 而实际根本不执行。
             */
            const dn = decideFoot({
              atkW,
              stance,
              stepping: stepOut[i],
              settling: settleU[i] > 0,
              armed: armed[i],
              stopped: stopping,
            });
            if (dn.run.settle) {
              // 目标位在收步过程中跟着髋重算（停稳后骨盆还会回位几厘米，锁存的目标
              // 会把脚留在重心前面）；走完就冻结 —— 髋之后还会漂，再跟随就是
              // 「脚被骨盆拖着在地上蹭」，实测 3mm/帧。
              if (settleU[i] < 1) {
                settleToX[i] = hips[i].x + settleDirX * STANCE_OFF * settleSgn[i];
                settleToZ[i] = hips[i].z + settleDirZ * STANCE_OFF * settleSgn[i];
                settleU[i] = Math.min(1, settleU[i] + dt / SETTLE_SEC);
              }
              const u = settleU[i];
              // 水平在 u = 0.8 之前就走完，最后 20% 只落脚下落 —— 否则落地那一两帧
              // 还带着水平速度，读作「脚在地上蹭了一下」。
              const es = ss(0, 0.8, u);
              target.x = settleFromX[i] + (settleToX[i] - settleFromX[i]) * es;
              target.z = settleFromZ[i] + (settleToZ[i] - settleFromZ[i]) * es;
              // 抬脚曲线前段更快（`u^0.7`）：收步刚启动那两三帧水平已经在动，
              // 若脚还贴着地（< 2cm）就会被读成「在地上蹭」。抬起来再走。
              //
              // v9s.x：**减去「FK 把脚停在空中」的那一截**（`air`）。停步收相把相位
              // 扫到双脚并拢点时，脚正好在抬腿最高处（实测离地 20cm）—— 抬脚弧线是加在
              // 双脚里**较低那只**（`refY`）上的，u=1 时落回 `refY`。
              //
              // v0.9.389：绝对高度 `锁存起点 → refY`（见 `settleFromY`）。u=1 时精确
              // 落回 `refY`（双脚里较低那只 = 地面），u=0 时等于起手脚高，不跳。
              //
              // 旧式（只写偏移）把「抬脚 − airS·ss」加到 IK 的**基准**锚点上，而 `airS`
              // 用的是**真实**脚高 —— 停稳后 u=1 时目标读到 −47mm（要求穿地），可达性
              // 收缩再把它提回来。两只脚能贴地是靠这两项误差互相抵消，换个体型就翻。
              //
              // 高度轨线写成「离地量」`h(u)`，而不是「起点 + 弧线」：
              //
              //     h(u) = A · (1 − ss(0,1,u)) + liftEff · sin(π·u^0.7)
              //
              // - `A = 起手脚高 − refY`：收步启动时脚可能已经在空中（停步收相把相位扫到
              //   并拢点，实测右脚离地 79mm）。这一截必须**从 u=0 就开始退**，否则脚会
              //   挂在空中不动 —— 旧式等 u>0.8 才落，实测停步段多出 10 帧 8~9cm 浮脚。
              // - `liftEff = max(0, lift − A)`：已经抬起来就不必再抬，否则「本来就高、
              //   还要往上抬一下」，又是 10 帧浮脚。
              // - u=0 时 h = A（= 起手脚高，不跳），u=1 时 h = 0（落在 `refY` = 地面）。
              const A = settleFromY[i] - refY;
              // 抬脚量按前后脚分配（v0.9.360）：只有前脚抬满 6cm，后脚 1.5cm
              // （低于脚掌厚度）—— 两脚同时抬 6cm 等于双支撑全丢，角色整体悬空。
              const lift = settleSgn[i] > 0 ? SETTLE_LIFT : SETTLE_LIFT * 0.25;
              // 起点余量按 `(1−u)²` 退：起点高就先落下来，抬脚弧线仍然全额。
              // 试过「按 A 扣掉抬脚量」（`lift − A`），结果是抬脚被压平、脚提前
              // 贴地，落地那帧水平还没走完 —— `v9s158-stop-scuff` 的 90 分位
              // 从 7.8mm 涨到 10.2mm。抬脚量与起点余量是两件事，不该互相抵扣。
              target.y = refY + A * (1 - u) * (1 - u)
                + Math.sin(Math.PI * Math.pow(u, 0.7)) * lift;
              anchor[i].x = target.x;
              anchor[i].z = target.z;
              // 走完**不归零**：保持 u = 1 每帧把锚点写在落点上。归零的话下一帧
              // 支撑相又会用旧锚点（收步途中被相位切换重设过）把脚拉回去。
              if (u >= 1) settleU[i] = 1;
            }
            // 武装期间（停步接管结束后、这只脚还没落地）目标是**本帧 FK 脚位**：
            // 这样 IK 解恰好等于 FK（修正量 0），既不会把刚起步的摆动拽回去，也不会
            // 在放手那一帧从「收步位置」弹到 FK。落地后解除武装，权重再回落。
            // v0.9.315 · 攻击期**不走武装交还**。
            //
            // `armed` 的语义是「停步接管结束后、这只脚还没落地」——它把 target 从锚点
            // 渐变到**本帧 FK 脚位**（`armedBlend` 0→1，每帧 +1/7）。走路时没问题：
            // FK 就在脚下。但攻击的腿是**合成跨步姿态**，FK 在快速前摆 —— 于是支撑脚
            // 一帧被拖 0.39m（实测「走→停→砍」单帧 387mm，用户读作「带位移的攻击拉腿」）。
            // 攻击期本来就该让支撑脚钉在锚点上（`attackGate` 已经把 IK 权重拉到 1）。
            if (dn.run.armed) {
              settleU[i] = 0;   // 脚已经离地，收步的「保持」结束
              armedBlend[i] = Math.min(1, armedBlend[i] + dt / 0.12);
              const b = ss(0, 1, armedBlend[i]);
              target.x = anchor[i].x + (feet[i].x - anchor[i].x) * b;
              target.z = anchor[i].z + (feet[i].z - anchor[i].z) * b;
            }
            // ---- 起步跨步的推进（v0.9.302 / v0.9.304）----
            //
            // 覆盖在 `settleU` / `armed` 之后：跨步期间这只脚归跨步管。落点**每帧跟着髋
            // 重算** —— 跨步发生在身体正在前进的时候，锁存的落点 0.2s 就过时了，那正是
            // 「被拖着走」的成因（收步可以锁存，因为停稳后髋不再动）。
            //
            // 落点是**固定的半步**（`stepOutReachM`），不是 `reach`（= stride × reachRatio）。
            // 全速时后者是 0.35m：脚落到那么前面，另一只脚还在原地 —— 两条腿都跑到
            // 髋前面去了（用户 2026-11-17：「起步会有两条腿同时在前面的问题」）。
            // 半步 0.2m 落在「髋前一点」，走起来之后身体超过它、它自然变成后脚。
            if (dn.run.step) {
              // 落点 = 半步（`stride × reachRatio`）；低速时步幅本来就小，用配置值兜底。
              const sReach = Math.max(stepReachMin, reach);
              const nx = tz;
              const nz = -tx;
              // 跨步时长跟着**步频**走：一个单步 = (stride/2) / 速度。固定 0.22s 在
              // 全速时比单步（0.17s）还长 —— 跨到一半，另一只脚已经被相位切进摆动，
              // 两脚同时在空中、同时到了髋前（用户看到的正是这一帧）。
              // 取单步的 0.8 倍，保证一次跨步收在双支撑窗口里。
              const stepSecEff = Math.min(
                stepSec,
                Math.max(0.10, ((stride * 0.5) / Math.max(0.3, sp)) * 0.8),
              );
              if (stepU[i] < 1) {
                stepToX[i] = hips[i].x + tx * sReach + nx * stepSide[i];
                stepToZ[i] = hips[i].z + tz * sReach + nz * stepSide[i];
                stepU[i] = Math.min(1, stepU[i] + dt / stepSecEff);
              }
              const us = stepU[i];
              const es = ss(0, 0.8, us);
              target.x = stepFromX[i] + (stepToX[i] - stepFromX[i]) * es;
              target.z = stepFromZ[i] + (stepToZ[i] - stepFromZ[i]) * es;
              // v0.9.389：与 `settle` 同一把绝对高度的尺子，但**不压抬脚量**。
              //
              // 跨步的语义就是「抬起来迈过去」，压掉抬脚就成了拖。起点余量 `A2` 用
              // `(1−u)^3` 退：前 1/3 就基本归零，抬脚弧线立刻接管 —— 起点不跳、
              // 抬脚不缺（压到 44% 的帧离地不足 2cm）、也不会挂在高处不下来。
              const A2 = stepFromY[i] - refY;
              const decay2 = (1 - us) * (1 - us) * (1 - us);
              target.y = refY + A2 * decay2
                + Math.sin(Math.PI * Math.pow(us, 0.7)) * stepLift;
              if (us >= 1) {
                // 落地。这里**故意不设 `planted = true`**：让下一帧走正常的「进支撑相」
                // 分支去重新锚定 —— 那条分支顺手清 `armed`（落地 = 解除武装）。
                // 设成 true 的话「落地」判定被跳过，`armed / grip` 再也清不掉，
                // 本层就一直接管下去：实测起步后满速直走每只脚还在滑 1.4m/秒
                // （`armed` 期间支撑相钉的是锚点，而锚点早被身体甩在后面）。
                anchor[i].x = stepToX[i];
                anchor[i].z = stepToZ[i];
                planted[i] = false;
                valid[i] = true;
                stepOut[i] = false;
                wasStopped[i] = false;
                // `grip` 一并清：它本来只是「停步时进过支撑相」的痕迹，从这里往后
                // 这只脚已经归 FK，留着只会让别的白名单条件（以及本层）继续盯着它。
                grip[i] = false;
              }
            }
            // v9s.x · 修正上限（用户：「超过就随他滑」）。
            //
            // 支撑脚的目标是**世界锚点**，而脚实际能到哪由腿长决定。锚点比本帧脚位
            // 远出太多时（起步 / 掉头 / 急停 / 冲刺被钳速之后），IK 会把脚一帧拽过去，
            // 或被可达性收成「腿拉直、脚还在原地」。两种都读作「被拉扯」。
            //
            // 这里只做一件事：目标离**本帧真实脚位**超过 `maxCorrectionM` 就截到上限，
            // 方向不变。脚于是落在「锚点与自己之间」——钉地少一点、滑一点，但腿不会被
            // 拽直。跳过的三种情况都是有意的位移，不能截：
            //  · 收步（`settleU > 0`）：脚抬起来换位置，本来就要走 0.3m；
            //  · 武装过渡（`armed`）：从收步位置滑回 FK，是设计好的过渡；
            //  · 脚在空中（`foot.y > 0.05`）：摆动相要快，截了步幅会变短。
            const cap = Math.max(0, cfg?.maxCorrectionM ?? 0);
            if (cap > 0 && stance && settleU[i] <= 0 && !armed[i] && !stepOut[i] && foot.y < 0.05) {
              const ox = target.x - fx;
              const oz = target.z - fz;
              const d = Math.hypot(ox, oz);
              if (d > cap) {
                const k = cap / d;
                target.x = fx + ox * k;
                target.z = fz + oz * k;
                result.slipCount += 1;
                result.slipMax = Math.max(result.slipMax, d);
              }
            }
            // 目标限速（见 `maxTargetStepM`）：削平「落点瞬变」造成的一帧大位移。
            //
            // ## 闸门为什么不是「贴地」
            //
            // 旧闸门是 `stance || foot.y < 0.05`（支撑 / 离地不足 5cm）。它把**起步抬脚
            // 那几帧**也算进来了：摆动脚刚从地面抬起时 y 只有 1~4cm，而目标这一刻正按
            // 弧线全速前摆（4.2m/s 时 ~0.12m/帧），被 0.04 削住就每帧记一笔欠账；
            // 等脚抬过 5cm、闸门一开，欠账在一帧里还清 —— 实测单帧 0.36~0.61m 的跨步，
            // 每个步态周期两次，用户读作「腿阶段性跳到最大跨步」（接敌横移时最显眼，
            // 因为身体锁着朝向、腿在侧向做这件事）。
            //
            // 欠账只在一种情况下真的需要削：**落点本身在跳**。那只有刹车时会发生
            // （`swingBrake` 从「髋+半步」切到「预测停止点」、`stopEase` 按剩余时间硬推），
            // 也就是模块注释里点名的那两个源。匀速巡航时落点沿弧线连续移动，削它没有收益、
            // 只有欠账。所以闸门改成「支撑 / 收相 / **这一帧在减速**且脚还贴地」。
            //
            // 空中的摆动脚本更不能削：全速时峰值 185mm/帧，按 40mm 削会把步幅削短、
            // 落地偏后（瘦高角色直腿帧 29 → 45，见 `leg-reach-budget.md` §1.5）。
            //
            // 为什么不按「离地高度」连续放开：试过 `cap × (1 + k·y)`，它在停步落地那几帧
            // （脚 8cm → 1.5cm，目标正被 `stopEase` 推到停止点）已经把上限放到 0.1m 以上，
            // `v9s-stop-snap` 的「贴地脚单帧 < 45mm」立刻红（实测 110mm）。上下两个诉求
            // 在「脚的高度」这一个维度上分不开，减速这个维度才分得开。
            const stepCap = Math.max(0, cfg?.maxTargetStepM ?? 0);
            if (stepCap > 0 && lastTValid[i] && !armed[i] && settleU[i] <= 0 && !stepOut[i]
              && (stance || stopping || (foot.y < 0.05 && brakingFrame))) {
              const dx = target.x - lastTx[i];
              const dz = target.z - lastTz[i];
              const d = Math.hypot(dx, dz);
              if (d > stepCap) {
                const k = stepCap / d;
                target.x = lastTx[i] + dx * k;
                target.z = lastTz[i] + dz * k;
              }
            }
            // 被钉住的支撑脚满权重；其余跟全局淡入（摆动脚在空中，淡出看不见）。
            // 收步中的脚也要满权重 —— 停稳后「相位上是摆动相」的那只脚其实踩在地上
            // （速度为 0，FK 不抬腿），不给权重它就收不动。
            let w = settleU[i] > 0 || grip[i] || armed[i] || stepOut[i] ? 1 : plantW;
            /**
             * v0.9.316 · 攻击期脚真的离地时，把权重降下去（交还 FK）。
             *
             * 相位说支撑，脚却在空中 —— 攻击的腿是合成姿态，与相位无关。这时继续
             * 满权重钉锚点，IK 会把空中的脚往 0.3m 外拉，够不着就收成直腿
             * （`ikOverReach` 130mm、`髋→脚` 打满腿长）。用户读作「腿被拽长」。
             *
             * 走路不会有这种帧：支撑相的脚永远贴地（实测 < 1cm），这里恒不触发。
             * 跨步中的脚不归这条管（`stepOut` 自己会抬脚），权重保持 1。
             */
            /**
             * v0.9.317 · 攻击期改「保持跨步姿态滑行」。
             *
             * 用户实机口径（长腿 `tall` / `elder` 尤其明显）：
             * > 保持跨步，滑动要比拉腿好太多了。
             *
             * 上一版是「够不着就迈步 / 让位」，判据再多也只能把拉腿压到 50~120mm ——
             * 因为攻击的腿是**合成跨步姿态**，它按进度摆腿，与身体位移没有因果关系。
             * 任何「把脚钉在世界某一点」的目标，在身体冲出去的帧上都只能靠拉直膝盖去够。
             *
             * 所以这一版直接放弃攻击期的水平锚定：目标跟着脚走（`k` 按攻击权重渐变），
             * 权重按 `1 - k` 交还 FK。脚于是**跟着身体在地上滑**，腿始终保持动画的
             * 跨步形态 —— 膝盖不锁死、`ikOverReach` 归零。
             *
             * `anchor` 一起跟：攻击结束（`atkW → 0`）时锚点已经在脚位，权重回 1 不跳。
             * 走路 / 待机 `atkW = 0`，`k = 0`，这一支完全不执行。
             */
            if (dn.run.slide) {
              /**
               * v0.9.321 · **能保就不滑，保不住才滑**。
               *
               * v0.9.317 全钉（拉直腿）、v0.9.318 全滑（脚完全跟动画），两端都被用户
               * 否了：
               *
               * > 完全定地也不行，主旨就是能保不滑就保，保不住也不能让姿势难堪。
               *
               * 于是强度由 `slideStrength` 按几何给（见 `rig/foot-contact.ts`）：
               * 钉住需要的腿长比超预算 → 滑（不拉腿）；锚点与 FK 偏太多 → 也滑（不变形）。
               * 两者都小就 `k = 0`，脚真的钉在世界锚点上 —— 那是「踩实了」。
               *
               * **上升即时、回落缓慢**：够不着是硬约束，慢一帧就是拉腿一帧；而回落慢
               * 是防抖 —— 滑出去以后锚点已经贴近 FK，`dev` 会掉到 0，此时若立刻钉住，
               * 下一帧身体一动又超限，脚就会在「钉住 / 滑开」之间每帧来回蹭。
               */
              const legL = Math.max(0.2, inp.legLength ?? 0.4);
              anchor[i].y = feet[i].y;
              const holdDip = Math.hypot(
                anchor[i].x - hips[i].x,
                hips[i].y - anchor[i].y,
                anchor[i].z - hips[i].z,
              ) / legL;
              const devM = Math.hypot(anchor[i].x - feet[i].x, anchor[i].z - feet[i].z);
              /** 本帧动画自己的腿长比 —— 滑行判据的基准（见 `slideStrength`） */
              const fkDip = Math.hypot(
                feet[i].x - hips[i].x,
                hips[i].y - feet[i].y,
                feet[i].z - hips[i].z,
              ) / legL;
              /**
               * 方位角差：转身时脚钉在世界上、FK 绕髋转过去，髋→脚方向就对不上了 ——
               * 那是「腿被拧」，与「脚在地上滑」是两回事，`devM` 量不出来（毫米数可能
               * 相同，方向相差 40°）。半径很小时角度噪声大，按 `oh/0.12` 衰减。
               */
              const angA = Math.atan2(anchor[i].x - hips[i].x, anchor[i].z - hips[i].z);
              const angF = Math.atan2(feet[i].x - hips[i].x, feet[i].z - hips[i].z);
              const dAngRaw = Math.abs(Math.atan2(Math.sin(angA - angF), Math.cos(angA - angF)));
              // 噪声门限按**偏差量**（不是半径）：起手蓄力时脚只挪 30~60mm，却因为
              // 半径小、角度大（20°+）而误判成「被拧」；转身时偏差 150mm 且角度大，
              // 才是真的拧。偏差 140mm 以上才全权重。
              const dAng = dAngRaw * Math.min(1, devM / 0.14);
              const need = slideStrength(holdDip, fkDip, devM, dAng);
              const prevK = slideK[i];
              /**
               * 上升也要平滑，**但由下面的弯膝预算兜底**。
               *
               * 一开始写的是「上升即时」—— 结果突刺那一帧（Core 一帧冲 222mm）从
               * `holdW 0.09` 直跳 1.0，脚一帧追 223mm，测试立刻红（单帧上限 180mm）。
               * 观感上那是「脚闪了一下」，比滑更糟。
               *
               * 现在**上升快、回落慢**：上升按 `1 − e^{−45dt}`（约 2 帧到 85%），
               * 回落按 `1 − e^{−14dt}`（约 5 帧）。突刺那两帧必须尽快跟上，否则
               * 锚点落在身后、身体冲出去 → `dip` 顶到 1.2，那就是「腿被拉直」；
               * 回落到 0 慢一点则不影响观感，只是多滑十几毫秒。
               */
              const k = prevK + (need - prevK) * (1 - Math.exp(-(need > prevK ? 45 : 14) * dt));
              slideK[i] = k;
              if (k > 1e-4) {
                anchor[i].x += (feet[i].x - anchor[i].x) * k;
                anchor[i].z += (feet[i].z - anchor[i].z) * k;
              }
              /**
               * 兜底硬约束：**目标绝不超出弯膝预算**。
               *
               * `k` 走不到 1 的那几帧（起手爬升、回落途中），或者身体一帧冲 222mm 把
               * `holdDip` 直接顶过 1.0 时，锚点仍可能落在够不着的地方。这里沿水平把
               * 它收回到 `0.985·L` 的可达半径内 —— 宁可脚在地上多滑一截，也不让膝盖
               * 解成直棍。0.985 而不是 0.94：站姿本身的 3D 腿长比就 0.98，收太紧会把
               * 腿一直按成弯的（v0.9.317 的 0.94 就是这个毛病）。
               */
              const dyB = Math.abs(hips[i].y - anchor[i].y);
              const limB = legL * Math.max(0.985, fkDip + 0.02);
              const oxB = anchor[i].x - hips[i].x;
              const ozB = anchor[i].z - hips[i].z;
              const ohB = Math.hypot(oxB, ozB);
              // 垂直分量本身已经顶满时（攻击抬髋、脚在地上），水平收多小都救不了，
              // 收只会把脚拽到髋正下方 —— 那种帧只能交给动画（`slideStrength` 已经
              // 判为全滑，锚点就在 FK 上，这里通常也进不来）。
              if (limB > dyB && ohB > 0) {
                const hMax = Math.sqrt(limB * limB - dyB * dyB);
                if (ohB > hMax) {
                  const sB = hMax / ohB;
                  anchor[i].x = hips[i].x + oxB * sB;
                  anchor[i].z = hips[i].z + ozB * sB;
                }
              }
              planted[i] = true;
              target.x = anchor[i].x;
              target.z = anchor[i].z;
              holdK = k;
              holdDipV = holdDip;
              holdDevV = devM;
            } else if (atkW > 0.01) {
              // 攻击但不需要滑（`slideStrength` 判为 0）：脚原地钉住，只有高度跟动画。
              anchor[i].y = feet[i].y;
              planted[i] = true;
              target.x = anchor[i].x;
              target.z = anchor[i].z;
              holdK = 0;
            }
            // v0.9.318：`lastTarget` 记在**最终**目标之后。攻击分支会覆盖 target，
            // 早一步记的话下一帧的限速参照是「攻击分支之前的那个值」，形同虚设。
            lastTx[i] = target.x;
            lastTz[i] = target.z;
            lastTValid[i] = true;
            result.weights[i] = w;
            result.stepOut[i] = stepOut[i];
            // 诊断快照（v0.9.305）：这只脚此刻钉在哪、目标在哪、被什么状态撑着。
            const d = result.dbg[i];
            d.anchorX = anchor[i].x;
            d.anchorY = anchor[i].y;
            d.anchorZ = anchor[i].z;
            d.targetX = target.x;
            d.targetY = target.y ?? 0;
            d.targetZ = target.z;
            d.stepX = stepToX[i];
            d.stepZ = stepToZ[i];
            d.stepU = stepU[i];
            d.settleU = settleU[i];
            d.grip = grip[i];
            d.armed = armed[i];
            d.planted = planted[i];
            d.stance = stance;
            d.weight = result.weights[i];
            d.owner = dn.owner;
            d.contact = dn.phase;
            d.holdW = holdK < 0 ? 0 : holdK;
            d.holdDip = holdDipV;
            d.holdDev = holdDevV;
            d.back = -(anchor[i].x - hips[i].x) * tx - (anchor[i].z - hips[i].z) * tz;
          }
          valid[0] = true;
          valid[1] = true;
          result.active = true;
          result.weight = Math.max(result.weights[0], result.weights[1]);
        }
      }

      if (!result.active) {
        planted[0] = false;
        planted[1] = false;
        valid[0] = false;
        valid[1] = false;
        grip[0] = false;
        grip[1] = false;
        // v9s.x：**收步锁存也要清**。`settleU` 走完停在 1（见下方「走完不归零」），
        // 而目标每帧都按 `settleTo` 重写 —— 本层一旦被让位（站桩转身整段都不接管），
        // 交还那一帧就会把脚拉回**让位之前**的落点：实测单帧 30~36cm，两脚间距从
        // 0.40m 塌到 0.25m。清掉之后交还帧锚点=真实脚位，需要重摆时走一次正常的收步。
        settleU[0] = 0;
        settleU[1] = 0;
        stepOut[0] = false;
        stepOut[1] = false;
        wasStopped[0] = false;
        wasStopped[1] = false;
        lastTValid[0] = false;
        lastTValid[1] = false;
      }
      spPrev = sp;
      if (sp > 0.05) {
        dirPrevX = inp.vx / sp;
        dirPrevZ = inp.vz / sp;
      }
      return result;
    },
    recordActual(feet) {
      // v9s.x：**不管本层是否接管都要记**。
      //
      // 原先只在 `result.active` 时记，其余帧把 `lastValid` 置假 —— 于是「本层重新接管」
      // 的那一帧没有真实脚位可接，只能退回 `feet`（本帧 FK）。站桩转身正好踩在这里：
      // 倒脚步把脚摆到新站姿后交还，本层拿 FK 当锚点，一帧内把两只脚拽回去 ——
      // 实测 180° 转身后横向位移 25cm、两脚间距从 0.39m 塌到 0.25m，用户读作
      // 「停下来被锁在错误的位置」。脚位是「脚现在到底在哪」，与本层接管与否无关。
      for (let i = 0; i < 2; i++) {
        lastFoot[i].x = feet[i].x;
        lastFoot[i].y = feet[i].y;
        lastFoot[i].z = feet[i].z;
      }
      lastValid = true;
    },
  };
}
