import type {
  GaitViewConfig, IdleStanceRelaxedViewConfig, IdleStanceViewConfig,
} from '../core';
// 只借类型：`footIntents` 返回的标签是姿态词汇，但步态解算不依赖姿态表示的运行时。
import type { FootModes } from './anim/pose';

/**
 * 程序化步态解算器（Overgrowth 式思路），纯函数：无 THREE、无本地时间、无随机。
 *
 * 参考 Overgrowth 的三点，但用「解析摆腿 + 重心」而非骨骼 IK，保持零依赖、可快照、帧率无关：
 *   1) 方向自适应：把速度投到身体局部，前进/后退走「前后轴」、侧移走「左右轴」，
 *      两轴按 |速度分量| 权重混合 —— 于是「边瞄准边侧移」时脚步沿真实移动方向摆，
 *      而不是先把整个下半身转向移动方向再原地前后比划。
 *   2) 脚落地锁定（foot plant）：支撑相把脚的偏移往身后压（sin³ 项），抵消髋部前移，
 *      观感是脚踩在地上不滑；摆动相快速回摆并抬膝。
 *   3) 侧向交叉步 + 重心转移：侧移时移动方向那条腿是「领先腿」，摆动相额外跨过中线、
 *      步幅更大；跟随腿小幅收回。骨盆朝支撑脚侧移、随步相起伏与侧倾，上半身对侧摆臂。
 *
 * 抗抽动约束（v7c 步频回归的教训）：整条曲线只由 sin/cos 构成，C∞ 连续，
 * 没有 max/clamp 折点、没有相位重缩放；相位直接取 Core 累加的 gaitPhase。
 *
 * 对应 C# 形态：static GaitPose SolveGait(in GaitInput i, in GaitConfig c)
 */
const TAU = Math.PI * 2;
const EPS = 1e-6;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export type GaitInput = {
  /** Core 累加的步态相位（连续单调，跨 2π 循环） */
  phase: number;
  /** 水平速度大小（m/s） */
  speed: number;
  /** 参考移动速度（m/s） */
  moveSpeed: number;
  /** 速度在身体前方（局部 +Z）的投影，带符号，m/s */
  localForward: number;
  /** 速度在身体右方（局部 +X）的投影，带符号，m/s */
  localRight: number;
  /** 腿长（m），用于把「脚偏移」换算成髋部弧度 */
  legLength: number;
  /**
   * v9e：当前步幅（米 / 周期），由 Core 写入。
   * 脚前伸距离 = stride × reachRatio，与相位推进速度严格配套 → 支撑脚世界位移为 0。
   * 传 0 表示拿不到物理步幅（如攻击等效驱动），退回按速度估算摆幅的旧路径。
   */
  stride: number;
  /** v9s.43：前向驱动符号 −1..1（由 `slewDirSign` 逐帧推进），省略 = 按 localForward 的正负取 ±1。
   *  见 `dirDrive`：|dirF| < 1 表示「正在换向」，前后摆幅按该值淡出，腿不会一帧镜像过去。 */
  dirF?: number;
  /**
   * v0.9.318 · 本帧的横向站距（米 / 脚），0 = 不加。
   *
   * 由调用方按需给（攻击期 = `view.gait.stanceWidth × attackBlend`，其他情形 0），
   * 不做成 cfg 是因为**走路 / 待机不吃它**：那两路的世界姿态有 golden 逐帧锁着，
   * 而用户报的「双腿并拢」只在攻击的合成跨步里看得出来（走路时腿在快速交替）。
   * 等走路确实要看得出站距时，再把调用方的权重放开即可，解算器不用改。
   */
  stanceW?: number;
  /** v9s.43：右向驱动符号 −1..1，同上（侧摆 / 交叉步 / 侧倾共用） */
  dirR?: number;
  grounded: boolean;
  /**
   * v0.9.372 · **停步站姿**：脚前后距离（米 / 单脚），>0 时覆盖 `stride` 推导。
   *
   * 给出它等于说「这一帧不是按位移走，而是按一个站姿解」：`wF` 强制为 1（前后跨步）、
   * 速度被忽略。配合 `ampScale = 0` 就得到「两脚一前一后、膝盖不抬、重心不晃、不摆臂」
   * —— 也就是待机斜跨站姿，但由**同一个解算器**产出，不再是第二套手调腿角。
   *
   * 为什么必须同源：以前待机是另一套 FK 腿角，用 `mixIdleStance` 按权重插值过来，
   * 中间那几十帧脚既不在步态解上、也不在站姿解上，会浮空 4~5cm（实测右足 45mm × 20 帧）。
   */
  reachOverride?: number;
  /**
   * v0.9.372 · 摆幅缩放 0..1，乘在算出来的 `amp` 上。
   *
   * 停步站姿取 0：膝盖抬升 / 骨盆摇摆 / 摆臂全部按 0 输出，而脚的前后位置仍由
   * `reachOverride` 决定 —— 这两件事在旧代码里被 `amp` 一个量绑死，所以只能靠
   * 「换一套腿角」来做站姿。
   */
  ampScale?: number;
};

export type LegPose = {
  /** 髋绕 X（正 = 脚向后） */
  pitchX: number;
  /** 髋绕 Z（正 = 脚向右） */
  rollZ: number;
  /** 膝弯曲（>= 0） */
  kneeX: number;
};

export type GaitPose = {
  legR: LegPose;
  legL: LegPose;
  /** 骨盆侧移（米，身体局部 +X） */
  pelvisX: number;
  /** 骨盆起伏（米，>= 0 抬起） */
  pelvisY: number;
  /** 骨盆侧倾（rad） */
  pelvisRoll: number;
  /** 上半身侧倾（rad，叠加到 bob.rotation.z） */
  sideLean: number;
  /** 左 / 右臂前后摆（rad） */
  armR: number;
  armL: number;
  /** 诊断：侧移权重 0..1 */
  strafe: number;
  /** 诊断：后退权重 0..1 */
  backward: number;
};

function idle(): GaitPose {
  return {
    legR: { pitchX: 0, rollZ: 0, kneeX: 0 },
    legL: { pitchX: 0, rollZ: 0, kneeX: 0 },
    pelvisX: 0, pelvisY: 0, pelvisRoll: 0, sideLean: 0,
    armR: 0, armL: 0, strafe: 0, backward: 0,
  };
}

/**
 * 支撑相 / 摆动相的归一化脚偏移曲线（返回 −1..+1，1 = 脚在最前）。
 *
 *   p ∈ [0, π]   支撑相：脚从 +1 **线性**移到 −1，斜率恒为 −2/π。
 *                线性是关键 —— 只要求解器把相位按 v / stride 推进、脚前伸距离取 stride/4，
 *                脚相对身体的后退速度就恒等于身体前进速度，世界坐标下完全静止（零滑步）。
 *                旧实现用 cos + sin³，中段最快、两端最慢，身体匀速前进时中段必然往前蹭。
 *   p ∈ (π, 2π] 摆动相：三次 Hermite 从 −1 回到 +1，两端斜率都是 −2（对 p 是 −2/π），
 *                与支撑相首尾斜率完全一致 → 全曲线 C¹ 连续，没有折角，不会抽动。
 *
 * 摆动相初段会有约 0.08 的「向后过冲」（脚趾离地后的跟随），这是保持 C¹ 的代价，
 * 且发生在腾空阶段，不影响落地观感。
 */
function plantOffset(p: number): number {
  if (p <= Math.PI) return 1 - (2 * p) / Math.PI;
  const t = (p - Math.PI) / Math.PI;
  return -8 * t * t * t + 12 * t * t - 2 * t - 1;
}

/**
 * 单腿在一个步相周期内「脚相对髋」的偏移（归一化到 ±1）。
 * plantLock 在「旧余弦曲线」与「零滑步曲线」之间线性插值，方便调试面板 A/B 对照。
 * 两条曲线都是 C¹，凸组合仍 C¹，所以插值不会引入抽动。
 */
function footOffset(p: number, plantLock: number): number {
  const cos = Math.cos(p);
  const k = plantLock <= 0 ? 0 : plantLock >= 1 ? 1 : plantLock;
  if (k === 0) return cos;
  const plant = plantOffset(p);
  return k === 1 ? plant : cos + (plant - cos) * k;
}

/** 抬膝权重：支撑相中 ≈0、摆动相中 ≈1，C∞（由 sin 直接映射，无折点）。 */
function liftWeight(p: number): number {
  return (1 - Math.sin(p)) / 2;
}

/**
 * v9s.13 · 侧向权重保留系数（0 = 完全按后退处理，1 = 保留侧移交错步）。
 *
 * `forwardRatio` = 速度在身体前向的投影 / 速度大小 ∈ [-1, 1]：
 *   +1 = 正前方，0 = 正侧方，-1 = 正后方。
 * 角度从 `startDeg` 到 `fullDeg` 之间用 smoothstep 把侧向权重压到 0 ——
 * 两端导数为 0，玩家摇杆在侧后方缓慢划动时不会出现步态突跳。
 */
export function backStrafeKeep(
  forwardRatio: number,
  startDeg: number,
  fullDeg: number,
): number {
  const DEG = Math.PI / 180;
  // 配置缺失 / 写坏时退回默认 100° / 132°，绝不让 NaN 漏进步态（腿会整帧归零）
  const a = clamp(Number.isFinite(startDeg) ? startDeg : 100, 0, 180);
  const b = clamp(Number.isFinite(fullDeg) ? fullDeg : 132, 0, 180);
  if (b <= a) return forwardRatio >= Math.cos(a * DEG) ? 1 : 0;
  const start = Math.cos(a * DEG);   // 100° → -0.17
  const full = Math.cos(b * DEG);    // 132° → -0.67
  if (forwardRatio >= start) return 1;
  const t = clamp((start - forwardRatio) / (start - full), 0, 1);
  return 1 - t * t * (3 - 2 * t);
}

/* -------------------------------------------------------------------------- *
 * 斜向：前后轴摆幅要按「沿移动轴的行程」定，不按份额分摊
 * -------------------------------------------------------------------------- *
 * 支撑脚的行程是**沿移动方向**的物理量：根节点每走 `2·reach`，脚相对根节点就得后退
 * `2·reach`，否则那一步必然在地上蹭（滑步 = 位移差）。
 *
 * 这件事由两笔凑成（`solveGait`）：
 *
 *   · 前后轴 `wF × cosθ`（θ = 移动方向与**下盘前向**的夹角）
 *   · 左右轴 `wS × sideWeight × sinθ`（`sideWeight` 是侧移的等效跨距系数）
 *
 * 旧写法把 `af / (af + ar)` 与 `ar / (af + ar)` 当权重（和 = 1），看着像「总摆幅守恒」，
 * 但两轴摆幅是**矢量**，只有在某一轴为 0 时「和 = 1」才等于「长度 = 1」。更要命的是
 * 前后项拿到的是 `cosθ / (cosθ + sinθ)` 而不是 `cosθ` —— **角度差被平方压了一倍**：
 * θ = 15° 时余弦只该损失 3.5%，旧式给 0.784，沿移动轴只剩 0.80（实测 `v0.9.365`）。
 *
 * 这里反解：让两笔之和等于 1，即
 *
 *   `wF = (1 − wS · sideWeight · sinθ) / cosθ`
 *
 * 只动前后轴这一笔 —— 左右轴（`wS`）还喂着骨盆侧倾 / 重心侧移 / 摆臂，改了会连带
 * 半身子姿态，而它本来就不是欠账的那一笔。夹在 `[旧值, 1]`：
 *
 *  · 不减少（任何情况下都不会比旧式更小，斜向只会迈得更开）；
 *  · 不超过 1（`wF > 1` 意味着前伸超过半步预算，腿会被拉直）。
 *
 * ## 三处「不补」的门（都是量出来的，不是保险）
 *
 * | 门 | 条件 | 为什么 |
 * | --- | --- | --- |
 * | 后退 | `localForward ≤ 0` | `backKeep` 已把侧向整笔并入前后轴（`wS → 0`、`wF → 1`），不欠；掉头时 `localRight` 是暂态 |
 * | 低速 | `u < 0.75`（0.95 满） | 起步 / 刹停那几帧速度矢量在扫，补它等于在方向不稳时放大抬腿弧线 |
 * | 纯侧移 | 侧向占比 > 0.5（0.65 归零） | 那一档 `footSwing` 已满权重接管（角差 ≥ 28°），FK 补它只会在「横移起步」制造一次落点跳变 |
 *
 * 去掉任何一条都会在 `travel-trace` 上留下读数：后退段浮脚 69 → 77 帧、空中被拽
 * 2 → 4 帧（#104 / #114），或横移段新增一次 387mm 的单帧被拽（#211）。
 *
 * 直走（`ar = 0`）**逐位返回旧值** —— 它是线上最常见的路径，任何末位抖动都会推翻
 * 全部 golden。生效区间就是「IK 让位」的那一段（角差 8°~28°，`footSwing` 只把权重
 * 推到 0.36，剩下 64% 靠这一笔）。
 */
export function alongMoveForwardWeight(o: {
  /** |局部前向速度| / |局部侧向速度|（下盘坐标系，米/秒） */
  af: number; ar: number;
  /** 本帧侧移权重（已含 `backKeep`） */
  wS: number; sideWeight: number;
  /** 旧式给出的前后权重 —— 返回值不会比它小 */
  wFOld: number;
  /** 速度比 `speed / moveSpeed`（0..1，缺省 1） */
  u?: number;
  /** 是否在前进半平面（缺省 true） */
  forward?: boolean;
}): number {
  const { af, ar, wS, sideWeight, wFOld, u = 1, forward = true } = o;
  if (!forward || !(ar > EPS) || !(af + ar > EPS)) return wFOld;
  const sp = clamp((u - 0.75) / 0.2, 0, 1);
  if (sp <= 0) return wFOld;
  const len = Math.hypot(af, ar);
  const cosT = af / len;
  if (!(cosT > 0.15)) return wFOld;
  const share = ar / len;
  const want = (1 - wS * sideWeight * share) / cosT;
  const up = clamp((share - 0.08) / 0.22, 0, 1);
  const down = clamp((share - 0.5) / 0.15, 0, 1);
  const s = (up * up * (3 - 2 * up)) * (1 - down * down * (3 - 2 * down))
    * sp * sp * (3 - 2 * sp);
  return wFOld + (Math.min(1, Math.max(wFOld, want)) - wFOld) * s;
}

/* -------------------------------------------------------------------------- *
 * v9s.43 · 换向融合：前后摆的「符号」不能一帧翻过去
 * -------------------------------------------------------------------------- *
 * 现象：前进时把摇杆一拉到后，腿会抽一下（线上 ~0.65s 内转 180°，实测单帧腿角跳
 * 1.20 rad ≈ 69°，而正常跨步单帧只有 0.5 rad）。
 *
 * 根因：前后轴摆幅 = `dirF × wF × stride/4 × off(p)`，其中 dirF 是**硬符号**
 * `localForward >= 0 ? +1 : -1`。速度穿过 0 时 dirF 瞬间取反，等于把整条腿位
 * 镜像过去 —— 而这一帧 `wF` 并不小（纯前后移动时 wF ≈ 1），摆幅又是按**步幅**
 * 而不是按速度定的（stride/4 恒为 0.25m），所以换向那一帧脚直接瞬移 ~0.5m 的
 * 等效摆角。侧轴（dirR）同理：左右一换，侧摆 / 交叉步 / 侧倾整套镜像。
 *
 * 修法不是改摆幅曲线（solveGait 本来 C¹），而是让**符号本身连续**：
 * 每个方向各存一个 −1..1 的驱动量，按 `dirFlipSec` 的速率线性推进到目标符号，
 * 再用 smoothstep 形状（两端速度为 0）映射成系数乘上去。换向时分帧经过 0，
 * 摆幅跟着收成 0 再长回来 —— 等价于「两个方向的姿态交叉淡入」，观感是转身时
 * 腿先并一下再迈出去，而不是瞬移。
 *
 * 为什么不按速度淡出：摆幅按步幅定，与速度无关，换向时速度可能只有 0.4 m/s
 * 却仍是满摆幅；按速度淡出会把「慢走」也削成碎步。只有「符号确实翻了」时才需要淡。
 */

/** 每帧朝目标符号（±1）推进 step，返回 −1..1 的**线性**值。state 存这个原始值。 */
export function slewDirSign(
  current: number,
  target: number,
  dt: number,
  sec: number,
): number {
  const t = target >= 0 ? 1 : -1;
  const s = Math.max(EPS, sec);
  const step = (2 / s) * Math.max(0, dt);   // −1 → +1 恰好花 sec 秒
  const cur = clamp(current, -1, 1);
  const d = t - cur;
  if (Math.abs(d) <= step) return t;
  return cur + Math.sign(d) * step;
}

/** 线性 −1..1 → 两端速度为 0 的驱动系数（0 → 0，±1 → ±1）。 */
export function dirDrive(x: number): number {
  const v = clamp(Number.isFinite(x) ? x : 1, -1, 1);
  const a = Math.abs(v);
  return Math.sign(v) * a * a * (3 - 2 * a);
}

/* -------------------------------------------------------------------------- *
 * v9s.44 · 下盘偏转目标限速：「朝向切换」时下盘不能整体甩一下
 * -------------------------------------------------------------------------- *
 * 现象：一边跑一边让身体转向（锁定目标 / 拖拽瞄准 / 攻击锁朝向）时，下盘会整体
 * 晃一下 —— 腿先朝一侧拧过去，再拧回来。
 *
 * 根因不是角度不连续，而是**目标在几十毫秒里扫过一大段**：下盘偏转目标
 * `backHipYawTarget` 有两个「族」——
 *   · 侧移族：`strafeHipYaw` 让下盘朝移动方向带转（纯侧移 θ=90° 时 +50°）；
 *   · 后退族：θ 落进 100°..180° 时改用 `θ − 180°`（θ=132° → −48°），让下盘前后轴
 *     精确对准移动轴（v9s.14 的踩地前提）。
 * 身体转动时 θ 会连续扫过 90° → 132°，两个族在同一 θ 上相差 ~100°，目标只能
 * 「跳族」：实测 θ=99° 目标 +49°，θ=112° 已经 −24°，θ=133° −47°，再回到 0。
 * 于是整条目标曲线是一个 **+50 → −48 → 0** 的大 S，hipYaw 平滑跟不上 → 单帧
 * 12.9°（775°/s），整体摆幅 54°~75°。
 *
 * 修法：给**目标**加最大转速（不是给输出加，输出那层指数平滑是手感的「缓起」）。
 * 目标被限速后，短促的扫掠（身体转身 0.3~0.5s）来不及爬到峰值就被拉回 0 →
 * 负向那一段根本不出现；而真正持续的方向改变（横移换向、长期倒退走）只是慢一点
 * 到位，稳态完全一致。物理上也说得通：胯是被上身带过去的，不可能比身体转得还快。
 *
 * 与 `slewDirSign` 的区别：那个是「符号」在固定时长内匀速走完（±1），这个是任意
 * 角度按固定**角速度**推进。rate<=0 时不限速，精确回到旧行为（A/B 用）。
 */
export function slewAngle(
  current: number,
  target: number,
  maxRate: number,
  dt: number,
): number {
  if (!(maxRate > 0)) return target;
  const step = maxRate * Math.max(0, dt);
  const d = target - current;
  if (Math.abs(d) <= step) return target;
  return current + Math.sign(d) * step;
}

/** 身体角速度低于此值视为「没在转身」（rad/s，≈30°/s） */
export const SPIN_RATE_START = (30 * Math.PI) / 180;
/** 超过此值视为「纯转身」（rad/s，≈100°/s） */
export const SPIN_RATE_FULL = (100 * Math.PI) / 180;
/** v9s.45：闸门上升 / 下降时间（秒）。上升快（转身一起来就接管），
 *  下降慢（转身结束后下盘逐步交还控制权，不会一帧放开）。 */
export const SPIN_RISE_SEC = 0.06;
export const SPIN_FALL_SEC = 0.22;

/**
 * v9s.44 · 「身体自己在转」的程度：0 = 没转（速度换向），1 = 纯转身（rad/s 进，0..1 出）。
 *
 * 为什么需要这个闸门（而不是一刀切限速）：速度方向本身反转时（摇杆前推 → 后拉、
 * 身体朝敌人不动），θ 会在一瞬间翻 180°，此时下盘必须跟着全速拧过去，否则腿的
 * 摆动轴与世界速度方向错开 = 踩不住地（v9s.43 用例实测腿角跳 0.55 → 0.63 rad）。
 * 而「朝向切换」（锁定目标变了 / 攻击锁朝向 / 拖拽瞄准）时是**身体在转**、世界速度
 * 方向没变，胯是被上身带过去的，不该比身体本身转得还快 —— 这一种才该锁住。
 *
 * ⚠️ v9s.45：`turnRate` 必须是**游戏时间**里的角速度（ΔbodyYaw / Δworld.time）。
 * 用渲染帧 dt 算的话，慢放 0.25× 时身体转过同样角度要多花 4 倍真实时间，
 * 角速度只有常速的 1/4 —— 闸门从「全关」变成「半开」，下盘在转身中途被放行，
 * 单帧能蹿 18~24°，肉眼就是「慢放还是会抖一下」。
 */
export function turnSpinGate(turnRate: number): number {
  return clamp(
    (Math.abs(turnRate) - SPIN_RATE_START) / (SPIN_RATE_FULL - SPIN_RATE_START),
    0, 1,
  );
}

/**
 * v9s.45 · 闸门的「状态化」：目标值不变时，spin 也只能按固定斜率爬升 / 回落。
 *
 * 为什么不能直接拿瞬时角速度当权重：`turnSpinGate` 是连续的，但它的**输入**在
 * 转身末尾衰减得很快（指数趋近），闸门会在几帧里从 1 滑到 0；而限速率又和 spin
 * 强相关（见 `slewHipTarget`），于是「半开」的那几帧足以让目标蹿出去十几度。
 * 这里把 spin 变成一阶状态：上升 0.06s、下降 0.22s，两端都不可能出现一帧巨变。
 */
export function slewGate(
  current: number,
  target: number,
  dt: number,
  riseSec = SPIN_RISE_SEC,
  fallSec = SPIN_FALL_SEC,
): number {
  const cur = clamp(current, 0, 1);
  const t = clamp(target, 0, 1);
  const sec = t > cur ? Math.max(EPS, riseSec) : Math.max(EPS, fallSec);
  const step = (dt / sec) * 1;
  const d = t - cur;
  if (Math.abs(d) <= step) return t;
  return cur + Math.sign(d) * step;
}

export function slewHipTarget(
  current: number,
  target: number,
  maxRate: number,
  dt: number,
  spin: number,
): number {
  if (!(maxRate > 0)) return target;
  const free = 1 - clamp(spin, 0, 1);
  // v9s.45：rate 与 free **线性**挂钩（旧版 free·(maxRate + free·3400°/s) 在 free=0.5
  // 时还有 ~950°/s，等于「半开 = 几乎不限速」，正是慢放下那一下抖的来源）。
  // 现在 spin=1 精确冻结、spin=0 就是 maxRate 本身 —— 中间任何位置都不再有「放行」的捷径。
  if (free <= 1e-9) return current;
  return slewAngle(current, target, free * maxRate, dt);
}

export function solveGait(input: GaitInput, cfg: GaitViewConfig): GaitPose {
  const legLenForW = Math.max(input.legLength, 0.2);
  /**
   * v0.9.318 · **横向站距**（米 / 脚）：每只脚相对自己那侧髋再外展多少。
   *
   * 之前 `footX` 只有在**侧移**（`wS`）时才有横向分量，直走 / 攻击（合成驱动是
   * 前冲为主）时 `footX = 0` —— 两只脚都落在各自髋的正下方，而 voxel 的髋间距只有
   * `bodyW − limbThickness`（瘦高 0.24m），方块腿直径 0.1m：正面看两腿之间只剩 2cm，
   * 前后一错开就互相挡住，读作「双腿并拢、糊成一条」（用户 2026-11-18 实机）。
   *
   * 站距按「米」给而不是按弧度：换体型（腿长 0.4 ~ 0.74）时世界宽度一致，
   * 不会瘦高角色张成劈叉、短腿角色又并在一起。
   */
  const stanceW = Math.max(0, Number.isFinite(input.stanceW) ? (input.stanceW as number) : 0);
  const stRoll = stanceW > 1e-4 ? Math.asin(clamp(stanceW / legLenForW, -0.9, 0.9)) : 0;
  // 脚外展后髋→脚变长；站姿本来就没膝余量（dip 0.975），不补会解成直棍。
  // 需要降的高度 = h − sqrt(h² − w²) ≈ w² / 2h，h 取站姿髋高（0.975 腿长）。
  const stSinkH = Math.max(0.1, legLenForW * 0.975);
  const stSink = stanceW > 1e-4
    ? stSinkH - Math.sqrt(Math.max(1e-6, stSinkH * stSinkH - stanceW * stanceW))
    : 0;

  // v0.9.372：停步站姿（`reachOverride`）要在「速度闸」之前读 —— 站姿是**速度 0 时
  // 仍要解**的，旧写法在 `speed < EPS` 处直接返回 `idle()`，于是「停稳」与「站姿」
  // 之间必然接在一条断崖上（脚会从步态解硬切到垂直腿，再混到斜跨）。
  const reachO = Math.max(0, Number.isFinite(input.reachOverride) ? (input.reachOverride as number) : 0);
  const ampScale = clamp(Number.isFinite(input.ampScale) ? (input.ampScale as number) : 1, 0, 1);
  if (!input.grounded || (input.speed < EPS && reachO <= EPS)) {
    const base = idle();
    if (stRoll > 0) {
      // 脚往各自外侧（legR 在 −X 侧、legL 在 +X 侧）
      base.legR.rollZ = -stRoll;
      base.legL.rollZ = stRoll;
      base.pelvisY = -stSink;
    }
    return base;
  }

  const u = input.speed / Math.max(input.moveSpeed, EPS);
  const legLen = Math.max(input.legLength, EPS);

  // v9e：脚前伸距离（米）。有物理步幅时取 stride × reachRatio（0.25 = 零滑步），
  // 拿不到步幅（攻击等效驱动）才退回「摆幅随速度」的旧估算，保证 v8d 的攻击下盘观感不变。
  // v0.9.372：`reachOverride` 直接接管这一项 —— 站姿的「一脚前一脚后」就是它。
  const reach = reachO > EPS
    ? reachO
    : input.stride > EPS
      ? input.stride * cfg.reachRatio
      : Math.min(cfg.maxAmp, u * cfg.strideGain) * legLen;
  /** 摆幅（rad 等效），只用于抬膝 / 重心 / 摆臂等次级动作 */
  const amp = Math.min(cfg.maxAmp, reach / legLen) * ampScale;
  /**
   * 脚可达半径（米）：髋转角的几何上限。超出即钳制（钳制段必然有滑步，只在冲刺时发生）。
   * 1.25 rad（72°）是两骨 IK 仍能完全复现 FK 脚位的上限 —— 再大时摆动末期
   * 脚位会逼近 IK 的奇异区，实测钉地残差从 0 跳到 3cm（脚会「弹」一下）。
   */
  const maxFoot = legLen * Math.sin(Math.min(cfg.maxAmp, 1.25));

  // 方向权重：用分量绝对值，符号单独交给 dirF / dirR 处理
  const af = Math.abs(input.localForward);
  const ar = Math.abs(input.localRight);
  const sum = af + ar + EPS;
  /**
   * v9s.13：侧后方不再两轴混合。
   *
   * 侧后方（前向分量 < 0 且侧向分量不小）时，旧实现把速度同时摊给前后轴与左右轴：
   * 脚走对角线、膝盖却只能绕 X 弯，两腿像被斜着拽开（真机上「假人绕后、玩家倒走」最明显）。
   * 现在按「后退占比」把侧向权重整体并入前后轴，配合 dirF = -1 就是纯后退摆腿：
   * 膝盖平面始终正对身体前向，读作正常倒着走。
   */
  const backKeep = backStrafeKeep(
    input.localForward / Math.max(input.speed, EPS),
    cfg.backStrafeStartDeg,
    cfg.backStrafeFullDeg,
  );
  const wS = reachO > EPS ? 0 : (ar / sum) * backKeep;
  const wFOld = (af / sum) + (ar / sum) * (1 - backKeep);
  // 斜向补前后轴（见 `alongMoveForwardWeight` 的模块注释：公式 + 三处不补的门）。
  // v0.9.372：站姿恒走纯前后轴（`wF = 1`）—— 静止时 `localForward/Right` 都是 0，
  // 按权重算会得到 `wF = 0`，脚就停在髋正下方，`reachOverride` 等于白给。
  const wF = reachO > EPS ? 1 : alongMoveForwardWeight({
    af, ar, wS, sideWeight: cfg.sideWeight, wFOld, u, forward: input.localForward > 0,
  });
  // v9s.43：符号用驱动量（可由骨架层按 slewDirSign 平滑），省略时退回硬符号。
  // `dirDrive` 只是形状映射：|x|=1 时与旧的 ±1 逐位相同，只有换向途中才衰减摆幅。
  const dirF = dirDrive(input.dirF ?? (input.localForward >= 0 ? 1 : -1)); // 前进 +1 / 后退 -1
  const dirR = dirDrive(input.dirR ?? (input.localRight >= 0 ? 1 : -1));   // 右移 +1 / 左移 -1

  const halfStride = reach;

  /**
   * v0.9.372 · 抬膝 / 骨盆起伏另乘一个**速度**因子（`u ≥ 1/3` 时恒为 1，正常步速逐位不变）。
   *
   * 起因：减速尾段 `stride` 是上一帧的（还很大）、`amp` 也跟着大，而速度已经趋零 ——
   * 于是「人已经站住了、脚还按大步幅抬着」，实测停步后右脚离地 42mm 达 20 帧。
   * 抬膝与骨盆起伏是「迈步的活力」，没有速度就不该有；`reach`（脚前伸）必须继续
   * 跟 stride —— 那是物理量，动了就滑步（支撑脚会在地上蹭）。
   */
  const kneeAmp = amp * Math.min(1, u * 3);

  /**
   * v0.9.373 · **支撑相基础屈膝**（rad）。0 = 旧行为（支撑腿完全伸直）。
   *
   * 起因：把 `ik.enabled` 一关，走路立刻变成「直腿摆钟」—— 同一剧本实测
   *   · ARM：`|ik.enabled=false|` 时 FK 膝角只有 0.00~0.49rad，髋照常摆 ±1.09；
   *   · 开 IK 时膝角 0.60~2.23rad，全是 `applyFootIK` 两骨反解补出来的。
   * 也就是说「腿该有多弯」被 IK **独家承包**：支撑相 `lift = 0` → `kneeX = 0`，
   * 解算器只解了「脚在哪」，没解「腿要多弯才够得着」。IK 一关，腿没有形状。
   *
   * 现在屈膝回到解算器：
   *   · 支撑相膝角 = `supportKnee`，摆动相仍由 `kneeLift × lift` 抬起（两者按 `lift` 交叉）；
   *   · 髋 / 膝角按**有效腿长** `d = legLen·cos(knee/2)` 反解 —— 膝一弯腿就短，
   *     若还用 `legLen` 当分母，脚会被抬离地面；
   *   · 骨盆同步下沉 `legLen − min(两腿的髋高)`，于是脚**仍精确落在设计位置**。
   *
   * 三条式子在 `supportKnee = 0` 时逐位退化成旧式（`d = legLen`、下沉 = 0），
   * 所以这是个可 A/B 的旋钮，不是重写。
   */
  const kneeBase = clamp(Number.isFinite(cfg.supportKnee) ? (cfg.supportKnee as number) : 0, 0, 1.6);

  /** side: -1 左腿 / +1 右腿；两腿相位差 π。 */
  function solveLeg(p: number, side: number): { pose: LegPose; hipH: number; sink: number } {
    const off = footOffset(p, cfg.plantLock);
    const lift = liftWeight(p);

    // 前后轴：脚偏移 → 髋俯仰（rotation.x 正使脚向后，故取负号）
    const footZ = dirF * wF * halfStride * off;

    // 左右轴：领先腿 = 移动方向那一侧；摆动相额外跨过中线（交叉步）
    const lead = side * dirR > 0 ? 1 : -1;
    const sideScale = 1 + lead * cfg.crossStep * 0.45;
    const crossOut = dirR * lead * cfg.crossStep * halfStride * 0.4 * lift;
    const footX = dirR * wS * halfStride * cfg.sideWeight * sideScale * off + crossOut * wS;
    const footLen = Math.sqrt(footZ * footZ + footX * footX);

    /**
     * 膝角：支撑相基础屈膝（`supportKnee`）+ 摆动相抬起，两者按 `lift` 交叉。
     * `supportKnee = 0` 时逐位等于旧式（支撑相 0、摆动相 `kneeLift × lift`）。
     *
     * v9s.43：领先量是 `0.1 × (1 + side·dirR)` —— |dirR|=1 时与旧写法（领先 0.2/跟随 0）
     * 逐位相同，但换向途中连续穿过 0.1，抬膝不会随 lead 的符号在一帧里跳一格。
     */
    const kneeSwing = cfg.kneeLift * lift * kneeAmp * (0.55 + 0.25 * wF + 0.1 * wS * (1 + side * dirR));
    /**
     * v0.9.377：支撑屈膝按 `ampScale` 加权，而不是按相位的 `lift`。
     *
     * 站姿的相位停在 `kπ`，那里 `lift = liftWeight(kπ) = 0.5` —— 用 `(1 − lift)` 的话
     * 「站姿屈膝」永远只兑现一半，调 `supportKnee` 得按两倍猜。行走时 `ampScale = 1`，
     * 这一项逐位等于旧式；站姿（`ampScale = 0`）则拿到完整的 `kneeBase`。
     */
    const kneeX = kneeBase * (1 - lift * ampScale) + kneeSwing;
    /**
     * 有效腿长（髋→踝直线）：膝弯了腿就短。`kneeBase = 0` 时**精确等于** `legLen`，
     * 于是下面的角度 / 髋高全部逐位退化成旧式。
     */
    const dLeg = kneeBase > 1e-6
      ? Math.max(legLen * 0.35, legLen * Math.cos(Math.min(kneeX, 2.4) / 2))
      : legLen;

    /**
     * 脚偏移 → 髋关节角：用 asin 反解，保证「渲染出来的脚」水平位移真的等于设计值。
     * 线性近似（foot / legLen）在 50° 以上会少算约 15%，那部分就是残余滑步。
     * 分母是**本帧有效腿长** `dLeg`，不是 `legLen` —— 膝弯了腿就短，还用全长会把脚抬离地。
     */
    const lim = Math.min(maxFoot, dLeg * 0.999);
    const angleOf = (foot: number): number => Math.asin(clamp(foot, -lim, lim) / dLeg);
    const pitchX = -angleOf(footZ);
    const rollZ = angleOf(footX);

    /**
     * 这条腿「屈膝让骨盆让出多少高度」= 同样脚位下，伸直腿与屈膝腿的髋高之差。
     *
     * 不能写成 `legLen − 髋高`：伸直腿在脚前伸 `foot` 时髋高本来就是
     * `sqrt(legLen² − foot²)`（脚伸得越远、髋越低），减掉它会把这段几何差
     * 一起算成下沉 —— 实测骨盆被多拽下去 16cm。
     */
    const hStraight = Math.sqrt(Math.max(0, legLen * legLen - footLen * footLen));
    const hipH = Math.sqrt(Math.max(0, dLeg * dLeg - footLen * footLen));
    return { pose: { pitchX, rollZ, kneeX }, hipH, sink: Math.max(0, hStraight - hipH) };
  }

  const p = ((input.phase % TAU) + TAU) % TAU;
  const solvedR = solveLeg(p, -1);
  const solvedL = solveLeg((p + Math.PI) % TAU, 1);
  const legR = solvedR.pose;
  const legL = solvedL.pose;
  /**
   * 骨盆为「支撑腿弯了」让出的高度：取两腿下沉量的**较小**者 —— 支撑腿是较直的那条，
   * 摆动腿弯得更多、需要的下沉更大，若跟着它走整个人会被拽下去。
   */
  const kneeSink = kneeBase > 1e-4
    ? Math.min(solvedR.sink, solvedL.sink)
    : 0;

  // 重心：朝支撑脚侧移（cos p）、摆动相抬起（lift）、侧移时朝反方向压（离心）
  const cosP = Math.cos(p);
  const lift = liftWeight(p);
  const pelvisX = -cfg.comSway * amp * cosP * (0.6 * wF + 0.8 * wS)
    - dirR * cfg.comSway * amp * wS * 0.45;
  // v0.9.372：同样跟速度（理由见 `kneeAmp`）—— 减速尾段骨盆还在按大步幅起伏，
  // 整条腿被吊起来。`u ≥ 0.5` 时 `kneeAmp === amp`，满速逐位不变。
  // v0.9.373：再减去 `kneeSink` —— 支撑腿屈膝后腿变短，骨盆必须跟着降，
  // 否则脚被吊在空中（`supportKnee = 0` 时该值为 0，逐位等于旧式）。
  const pelvisY = cfg.comBob * lift * kneeAmp - kneeSink;
  const pelvisRoll = dirR * cfg.hipLean * amp * wS * cosP * 0.6;
  const sideLean = dirR * cfg.hipLean * amp * wS * (0.45 + 0.25 * cosP);

  // 手臂：与腿对侧摆，前进/后退随 dirF 反号，侧移保留小幅摆臂
  const armSw = cfg.armSwing * amp * cosP * (wF * dirF + 0.3 * wS);
  const armR = armSw;
  const armL = -armSw;

  /**
   * v0.9.318 · 站距叠在步态解之上（摆动 / 支撑都保留各自相对髋的偏移，整体再外展）。
   *
   * 侧移（`wS`）时**按比例收掉**：横移本身就把脚甩到自己那一侧（`footX` 那一项能到
   * `reach × sideWeight` ≈ 0.2m），再叠满 6cm 站距腿就不够长了 —— `travel-trace`
   * 实测 standard 横移第 203 帧 `dip` 从 0.972 顶到 0.998（腿解成直棍）。
   * 侧移的横向空间是自己给的，不需要站距再去撑。
   */
  const stK = stRoll > 0 ? Math.max(0, 1 - 1.3 * clamp(wS, 0, 1)) : 0;
  if (stK > 0) {
    legR.rollZ -= stRoll * stK;
    legL.rollZ += stRoll * stK;
  }
  return {
    legR, legL, pelvisX, pelvisY: pelvisY - stSink * stK, pelvisRoll, sideLean, armR, armL,
    strafe: wS,
    backward: dirF < 0 ? wF : 0,
  };
}

/* -------------------------------------------------------------------------- *
 * v9n · 停步收相（v0.9.310 起**已无调用**，停步改为「冻结 + 起步重置」）
 * -------------------------------------------------------------------------- *
 * 下面这三个函数（`nextFeetTogetherPhase` / `solveStopGait` / `stopGaitPhase`）
 * 曾是停步的主力：把相位从冻结点扫到并拢点、摆幅同步淡出。
 *
 * v0.9.310 把整段删掉了，理由见 `movement.ts` 第 11 步：
 *  相位推进 = 脚相对身体的位移，任何「多推 / 少推」都是滑步，
 *  而停稳时 amp 本来就归零（相位是退化的），所以「推到某处」没有收益。
 * 现在停步只冻结，起步时把相位硬重置到并拢点。
 *
 * 函数保留是因为 `gait-stop.test.ts` 仍在测它们的几何性质（纯函数、零副作用），
 * 且下一版若要「停稳姿势」可能还要用；再造调用点之前不要删。
 * -------------------------------------------------------------------------- *
 * Core 的 gaitPhase 只在有位移时推进（frameDist / stride）。松手后速度指数衰减，
 * 位移趋近 0 → 相位冻结；但 solveGait 只要 speed >= EPS 就仍按这个冻结相位输出姿态，
 * 于是角色会「卡在最后一个跨步 pose」一小段时间，然后突然弹回待机。
 *
 * 修法不是立刻归零（更突兀），也不是继续用 Core 相位（不会动）：
 * 接管一小段时间，把相位从冻结值推进到**下一个双脚并拢点**，同时把步幅 / 速度
 * 一起淡到 0 —— 两脚会各走完最后半步、自然收拢，抬膝与重心同步消退。
 *
 * 并拢点：footOffset(p)=0 出现在 p=π/2 与 p=3π/2；两腿相位差 π，
 * 所以其中任意一个点都让左右脚**同时**回到髋正下方，正好是待机姿态。
 */

export type StopBlend = {
  /** 0 = 刚停步，1 = 已完全收拢到待机 */
  progress: number;
  /** 停步瞬间被冻结的步相 */
  phase0: number;
  /** 收拢目标相位（双脚同时并拢） */
  phaseEnd: number;
};

/** 求「phase 之后的第一个双脚并拢相位」；若已经并拢也走完半步，避免相位瞬切。 */
export function nextFeetTogetherPhase(phase: number): number {
  const p = ((phase % TAU) + TAU) % TAU;
  // 严格取 p 之后的第一个并拢点（floor+1），最多走半步（π）。
  // 若停步时脚本来就快并拢了，直接淡出即可 —— 不必为了「走满半步」再跨一大步。
  const k = Math.floor((p - Math.PI / 2) / Math.PI + 1e-9) + 1;
  return Math.PI / 2 + k * Math.PI;
}

/**
 * 停步过渡姿态：纯函数，输入仍是 GaitInput + 显式过渡状态，不引入本地时间 / 随机。
 * 相位用 smoothstep 推进（两端速度为 0，与待机无缝衔接）；
 * speed 与 stride 同系数淡出 → reach / amp / 抬膝 / 重心全部同步收拢。
 *
 * v0.9.306：`phaseOverride` 用来接**Core 自己扫出来的相位**（`gaitStandT`）。
 * 一旦 Core 接管，姿态与落脚 IK 必须吃同一个数 —— 本模块再插值一次就是双重扫相，
 * 脚会多走半步。传了它就不算 `stopGaitPhase`。
 */
export function solveStopGait(
  input: GaitInput,
  cfg: GaitViewConfig,
  stop: StopBlend,
  phaseOverride?: number,
): GaitPose {
  const t = clamp(stop.progress, 0, 1);
  if (t >= 1 || input.speed < EPS) return idle();
  const fade = 1 - t * t * (3 - 2 * t);
  return solveGait({
    ...input,
    phase: phaseOverride ?? stopGaitPhase(stop),
    speed: input.speed * fade,
    stride: input.stride * fade,
  }, cfg);
}

/**
 * 收相进度对应的**实际步态相位**。
 *
 * v9s.161：抽出来是因为收相那条路上有两个消费者 —— 姿态（上面这个函数）与落脚 IK
 * 的摆动进度。以前 IK 拿的是 Core 的 `gaitPhase`（身体停住即冻结），于是姿态被扫到
 * 「双脚并拢」，IK 还停在摆动第 5%：那只脚就永远留在重心后面，`hold` 再把它们钉死，
 * 读作「脚锁在重心之后」。两边必须同一个相位。
 */
export function stopGaitPhase(stop: StopBlend): number {
  const t = clamp(stop.progress, 0, 1);
  const e = t * t * (3 - 2 * t);
  return stop.phase0 + (stop.phaseEnd - stop.phase0) * e;
}

/**
 * v9n · 侧移下盘偏转：把「纯侧移」的一部分转成斜向前进，避免双腿平行滑行。
 *
 * 纯侧移时 wS≈1、wF≈0 → 两腿 pitchX≈0，只有左右摆，看起来像两脚平行拖着走
 * （真机上「假人和角色保持距离横移」最明显）。把下半身朝移动方向多带转一点，
 * 速度在腿局部坐标系里就有了前向分量，步态自然变成斜向迈步。
 *
 * 用连续侧向占比的平方做增益，前进/后退（lat≈0）完全不受影响，
 * 没有 atan2 / wrapAngle，任何朝向都不会跳变。返回值是弧度（带符号）。
 */
export function strafeHipYaw(latRatio: number, baseScale: number, maxDeg: number, boost: number): number {
  const lat = clamp(latRatio, -1, 1);
  const a = Math.abs(lat);
  const scale = Math.min(1, baseScale * (1 + Math.max(0, boost) * a * a));
  return clamp(scale * lat, -1, 1) * ((maxDeg * Math.PI) / 180);
}

/**
 * v9s.45 · 下盘偏转的「相位权重」：1 = 侧移 / 前进族，0 = 后退族。
 *
 * 旧版把 `k²` 和 `spinGate` 直接写在 `backHipYawTarget` 里；现在抽出来，是因为它
 * 还要单独喂给**限速率**（前 / 后相位各一套上限，见 `hipTrackRate`）——
 * 目标与限速必须用同一个权重，否则两者会互相打架。
 *
 * 用平方让翻转快于侧摆收缩：`backStrafeKeep` 是 smoothstep，中段（110° 附近）
 * 侧摆已经退了一半、下盘却只转了一小部分 —— 那是最难看的「半翻」状态。
 */
export function hipFlipWeight(backKeep: number, spinGate = 0): number {
  const k = clamp(backKeep, 0, 1);
  return k * k + (1 - k * k) * clamp(spinGate, 0, 1);
}

/**
 * v9s.45 · 前 / 后相位各自的下盘目标转速上限（rad/s）。
 *
 * 侧移族要跟得上（横移一推，胯就得跟着带转），保留较高的上限；
 * 后退族的 −48° 是「把摆动轴对齐到行走轴」的**稳态**解，只有真的在倒退走时才该
 * 长出来 —— 上限压低，快速扫过 θ∈100°..132° 时就来不及把胯拖出去再拖回来。
 *
 * 任一侧 <= 0 视为「关掉限速」（`hipYawTrackRateDeg = 0` 的 A/B 开关），
 * 返回 0 让 `slewAngle` 走透传。
 */
export function hipTrackRate(forwardRate: number, backRate: number, flip: number): number {
  if (!(forwardRate > 0) || !(backRate > 0)) return 0;
  const f = clamp(flip, 0, 1);
  return backRate + (forwardRate - backRate) * f;
}

/**
 * v9s.14 · 侧后方下盘该朝哪边转（修正方向翻转）。
 *
 * 支撑相要「脚掌钉地」，要求脚相对身体的位移速度正好抵消身体速度。腿只能绕 X
 * 做前后摆，所以**脚相对身体的摆动轴 = 下盘前后轴**；要让这个轴与真实移动方向
 * 平行，下盘前后轴就必须落在移动方向上。
 *
 * 侧移段（|θ| ≤ 90°）靠 `strafeHipYaw` 带转一部分、再由 footX 侧摆补掉剩下的角度，
 * 所以只转 0.35 倍就够（腿不必正对移动方向）。后退段不一样：`wS` 被 `backStrafeKeep`
 * 收到 0，全部改由前后摆承担，下盘就必须**精确**对准移动轴 —— 而它落在移动方向的
 * 反侧：
 *
 *   h_back = θ − sign(θ)·180°      // 135° 右后 → −45°（下盘朝左前）
 *
 * 这一点是「翻过来」的本质：腿在后退摆，脚往 θ 方向蹬出去，膝盖却朝 θ+180°，
 * 所以下盘角度的符号与侧移偏转相反。v9s.13 把偏转直接归零，轴就停在身体正前方，
 * 与斜向移动差 45° —— 那 45° 的横向分量没有脚补偿，正是滑步。
 *
 * 两族怎么混合交给 `flip`（见 `hipFlipWeight`）：1 = 侧移族，0 = 后退族。
 */
export function backHipYawTarget(
  localForward: number,
  localRight: number,
  strafeYaw: number,
  /** 相位权重，见 `hipFlipWeight`：1 = 停在侧移族（含「正在转身」），0 = 完全翻到后退族 */
  flip: number,
): number {
  const speed = Math.hypot(localForward, localRight);
  if (!(speed > 1e-6)) return strafeYaw;
  const deg = (Math.atan2(localRight, localForward) * 180) / Math.PI;
  const abs = Math.abs(deg);
  // 侧移 / 前进段：完全交给既有的 strafeHipYaw（0.35 限幅 + 侧摆补偿）
  if (abs <= 90) return strafeYaw;
  const backYaw = ((deg - Math.sign(deg) * 180) * Math.PI) / 180;
  const f = clamp(flip, 0, 1);
  return strafeYaw * f + backYaw * (1 - f);
}

/* -------------------------------------------------------------------------- *
 * v9o · 低速滑行修复：停步收相只在「确实在停下来」时接管
 * -------------------------------------------------------------------------- *
 * v9n 把「速度低于 50% 参考移速」直接当成停步尾段并启动 0.3s 收相。但玩家轻推
 * 摇杆做**低速巡航**（或假人 KEEP DIST 横移）时速度会稳定停在这个区间：收相照样
 * 走完并输出 idle —— 身体仍以每秒一米多匀速平移，腿却完全静止，观感就是「滑行」。
 * 这不是支撑相钉地没做好，而是整条步态被误关掉了。
 *
 * 门控只用 CharacterState 里已有的速度（表现层只读状态，不依赖输入层），靠**趋势**
 * 区分两者，而且不只是「进入时判一次」，而是**每帧都要继续成立**：
 *   - enter：速度已降到 enterRatio 以下、且相对上一帧明显衰减 → 启动收相。
 *            松手后摩擦是指数衰减（每帧约 -20%），稳定巡航几乎不变。
 *   - resume：一旦不再满足「正在往零收敛」就立即退出收相。这一步是关键 ——
 *            从高速切到轻推摇杆时，中途那段减速也会短暂满足 enter 并启动收相；
 *            若只在进入时判定，收相走完后速度稳定在低速就再也没人把它复位，
 *            腿会一直停在 idle（线上实测到的第二次滑行）。
 *    「往零收敛」= 仍在明显减速，或已小到几乎不动（settled，避免浮点末端误判）；
 *    稳定在任意非零低速、或重新加速，都算「玩家还在走」→ 交还正常步态。
 * 两个比例按各自参考移速缩放，留出滞回区间，玩家与假人共用同一套语义。
 */
export type StopGate = { enter: boolean; resume: boolean };

export function stopBlendGate(
  speed: number,
  prevSpeed: number,
  moveSpeed: number,
  enterRatio: number,
  exitRatio: number,
): StopGate {
  const ref = Math.max(moveSpeed, EPS);
  const enterAt = Math.max(0, enterRatio) * ref;
  const exitAt = Math.max(0, exitRatio) * ref;
  const decelRatio = prevSpeed > EPS ? (prevSpeed - speed) / prevSpeed : 0;
  const decelerating = decelRatio > 0.02;
  const accelerating = decelRatio < -0.015;
  // 已减速到几乎不动：即使浮点上不再下降，也要保持收相完成的待机态
  const settled = speed <= enterAt * 0.15;
  const hold = !accelerating && speed < exitAt && (decelerating || settled);
  return {
    // speed > EPS：速度精确归零时 solveGait 本就返回待机，无需收相
    enter: speed > EPS && speed <= enterAt && decelerating,
    resume: !hold,
  };
}

/**
 * v9o · 胸朝向随下盘带转：移动时只有腿（lower）朝移动方向偏，胸 / 上半身仍死死
 * 正对前方，上下身像被拧开。取 hipYaw 的一个比例（默认 0.45）再限幅，符号与下盘
 * 一致。hipYaw 本身已经按 hipYawSmoothing 指数平滑，线性缩放不会引入任何跳变，
 * 因此不需要再存一份平滑状态。
 */
export function chestYawFromHip(hipYaw: number, scale: number, maxDeg: number): number {
  const max = Math.max(0, maxDeg) * (Math.PI / 180);
  return clamp(hipYaw * clamp(scale, 0, 2), -max, max);
}

/* -------------------------------------------------------------------------- *
 * v9p · 停步惯性：最后一步踩出去 + 身体跟着惯性微前移，再收回待机
 * -------------------------------------------------------------------------- *
 * v9n/v9o 的收相只是把相位推到「双脚并拢」并淡出摆幅 —— 两脚纯往回收，
 * 看着像「站定前先把腿抽回去」，没有急停时「再撑一步、上身被惯性带一下」的感觉。
 *
 * 这里叠加一个两端值 / 导数都为 0 的脉冲（0 → 1 → 0，C¹）：
 *   - 领先腿（停步相位里更靠前的那条）额外前伸并抬膝，跟随腿轻微后蹬；
 *   - 身体沿停步瞬间的移动方向微前移，上身同步前倾，骨盆跟着一起轻微下沉
 *     （v9r：急停时重心压低，不再只有上半身自己往下折）；
 *   - t→1 时脉冲归零，与 solveStopGait 的淡出一起平滑接回 idle，不残留姿态。
 * 全部是表现层增量，不改 Core 的 position / velocity，也不进快照。
 * 所有幅度由 GaitViewConfig 外置，拉 0 即精确回到 v9o 行为。
 */

export type StopInertia = {
  /** 领先腿额外前伸（rad，正值；骨架里按「脚向前」取负号叠加） */
  leadPitch: number;
  /** 跟随腿轻微后蹬（rad，正值） */
  trailPitch: number;
  /** 领先腿抬膝（rad，正值） */
  leadKnee: number;
  /** 身体沿停步方向微前移（m） */
  bodyShift: number;
  /** v9r：骨盆跟随上半身一起轻微下沉（m）。骨架里写在 IK 基准之后 —— 锚点取的是
   *  「骨盆还没沉下去」时的脚位，等于自带一根不跟随下沉的 IK 辅助基准，
   *  无需额外辅助骨骼；IK 开启时反解屈膝吸收，关闭时给下盘等量反向补偿。 */
  bodyDip: number;
  /** 上身随惯性前倾（rad） */
  chestPitch: number;
  /** 停步相位里更靠前的是不是左腿 */
  /** v0.9.372：领先的是**右**腿（此字段原叫 `leadLeft`，值与名字相反） */
  leadRight: boolean;
  /** 移动方向单位向量的前 / 右分量（**骨盆 = bodyYaw 局部轴**，见 bodyLocalDir）。
   *  fwdN → pelvis.position.z、rightN → pelvis.position.x；用错基准（gaitYaw 局部）
   *  会让侧移停步时的身体前移方向歪掉一个 hipYaw。 */
  fwdN: number;
  rightN: number;
  /** 诊断：当前脉冲强度 0..1 */
  env: number;
};

/**
 * v9q：把「世界水平方向」投影到**骨盆局部轴**（root 只转 bodyYaw）。
 *
 * pelvis 直接挂在 root 下，其局部 +Z / +X 分别是 bodyYaw 的前 / 右；而步态解算器
 * 的 localForward / localRight 用的是 lower（bodyYaw + hipYaw）局部轴。两者差一个
 * hipYaw（纯侧移时可达 30°+），把 gait 局部方向直接写进 pelvis.position 就会让
 * 「身体惯性前移」与真实速度方向不一致。所有写 pelvis 局部位移的地方都先过这里。
 */
export function bodyLocalDir(
  bodyYaw: number, worldX: number, worldZ: number,
): { forward: number; right: number } {
  const fx = Math.sin(bodyYaw), fz = Math.cos(bodyYaw);
  const rx = Math.cos(bodyYaw), rz = -Math.sin(bodyYaw);
  return {
    forward: worldX * fx + worldZ * fz,
    right: worldX * rx + worldZ * rz,
  };
}

/* -------------------------------------------------------------------------- *
 * v9s · 停步下盘偏差消化系数
 * -------------------------------------------------------------------------- *
 * 根因：latRatio = 速度侧向分量 / 速度大小 是「方向比值」，松手减速时它并不趋零，
 * 所以 targetHipYaw 一直维持停步前的偏转，直到速度 < 1e-6（按 friction=14 约在
 * 收相结束后 0.4s）才骤然归零 —— 就是「停步完成后一次明显插值到目标方向」。
 *
 * 这里不覆盖 hipYaw 的绝对值（会被常规指数平滑拉回去），而是给「偏转目标」乘一个
 * 淡出系数，让下盘在停步过程中就与身体朝向重新对齐：
 *   - inStop    : 系数随收相进度 stopT 平滑压到 0，停步结束即精确归零；
 *   - afterStop : 收相期间保持 1（保留急停侧身的顿感），收相结束后按独立计时进度
 *                 消化到 0（进度由骨架层推进，不依赖 turnInPlace 是否触发）。
 * 消化完成后骨架层把系数保持在 0，直到重新加速才交还常规平滑，避免被拉回偏转值。
 */
export type StopYawMode = 'inStop' | 'afterStop';

/** progress：inStop 模式传收相进度 stopT，afterStop 模式传收相结束后的消化进度。 */
export function stopYawFade(progress: number, mode: StopYawMode, inStop: boolean): number {
  const t = clamp(progress, 0, 1);
  const e = t * t * (3 - 2 * t);
  if (inStop) return mode === 'inStop' ? 1 - e : 1;
  return mode === 'afterStop' ? 1 - e : 0;
}

/* -------------------------------------------------------------------------- *
 * v9s · 原地转身踏步姿态
 * -------------------------------------------------------------------------- *
 * Core 的 turnInPlace.active 期间速度≈0，solveGait 直接返回 idle —— 若不补一层，
 * 身体转向时两腿完全不动，就是用户说的「平滑差值下半身完全滑过去」。
 * 这里按转身进度给两腿一次交替的抬膝 / 前迈 / 侧摆（轴脚幅度小、摆动脚幅度大），
 * 包络 sin²(πt) 两端值与导数均为 0，起止不抽动；配合骨架层临时放松足部 IK，
 * 让脚真的「挪」起来而不是被钉在原地。全部幅度由 GaitViewConfig 外置，
 * turnStepEnabled=false 精确回到纯插值转身，便于 A/B 对照。
 */
export type TurnStepPose = {
  legR: LegPose;
  legL: LegPose;
  /** 骨盆微幅下沉（m，负值） */
  pelvisY: number;
  /** 诊断：当前脉冲强度 0..1 */
  env: number;
};

export function solveTurnStep(
  progress: number, dir: number, cfg: GaitViewConfig,
): TurnStepPose {
  const zero = (): TurnStepPose => ({
    legR: { pitchX: 0, rollZ: 0, kneeX: 0 },
    legL: { pitchX: 0, rollZ: 0, kneeX: 0 },
    pelvisY: 0, env: 0,
  });
  if (!cfg.turnStepEnabled) return zero();
  const t = clamp(progress, 0, 1);
  const sin = Math.sin(Math.PI * t);
  const env = sin * sin;
  if (env <= 1e-9) return zero();
  // dir=+1 右转：右腿为轴（小幅）、左腿向外踏一步（大幅）；左转反之。
  const rightTurn = dir >= 0;
  const lAmp = rightTurn ? 1 : 0.35;
  const rAmp = rightTurn ? 0.35 : 1;
  const pitch = Math.max(0, cfg.turnStepPitch) * env;
  const knee = Math.max(0, cfg.turnStepKnee) * env;
  const side = Math.max(0, cfg.turnStepPitch) * 0.35 * env;
  const s = rightTurn ? 1 : -1;
  return {
    legR: { pitchX: -pitch * lAmp, rollZ: s * side * lAmp, kneeX: knee * lAmp },
    legL: { pitchX: -pitch * rAmp, rollZ: -s * side * rAmp, kneeX: knee * rAmp },
    pelvisY: -Math.max(0, cfg.turnStepDip) * env,
    env,
  };
}

export function solveStopInertia(
  progress: number,
  phase0: number,
  fwd: number,
  right: number,
  cfg: GaitViewConfig,
): StopInertia {
  const t = clamp(progress, 0, 1);
  const peak = clamp(cfg.stopPeakRatio, 0.05, 0.95);
  // 两段 smoothstep：t=0 / peak / 1 处值与导数都连续，端点精确为 0
  const q = t <= peak ? t / peak : (t - peak) / (1 - peak);
  const s = q * q * (3 - 2 * q);
  const env = t <= peak ? s : 1 - s;

  const dirLen = Math.hypot(fwd, right);
  const fwdN = dirLen > EPS ? fwd / dirLen : 1;   // 几乎静止时默认朝身体前方
  const rightN = dirLen > EPS ? right / dirLen : 0;
  // solveGait 里 legR 用 p、legL 用 p+π；footOffset(p) > 0 表示 legR（右腿）的脚在最前
  const leadRight = footOffset(phase0, 1) > 0;

  return {
    leadPitch: Math.max(0, cfg.stopStepPitch) * env,
    trailPitch: Math.max(0, cfg.stopTrailPitch) * env,
    leadKnee: Math.max(0, cfg.stopStepKnee) * env,
    bodyShift: Math.max(0, cfg.stopBodyShift) * env,
    bodyDip: Math.max(0, cfg.stopBodyDip) * env,
    chestPitch: Math.max(0, cfg.stopChestPitch) * env,
    leadRight, fwdN, rightN, env,
  };
}

/* -------------------------------------------------------------------------- *
 * v9s.55 · 待机斜跨站姿（contrapposto）
 * -------------------------------------------------------------------------- *
 * 旧的待机是「两脚并拢、全零」：走路时一直在动看不出来，一停下来就变成一个
 * 笔直的方块人正面朝前，像刚被摆到展台上。真人站定会自然把重心交给一条腿，
 * 另一条脚往前虚点，骨盆一侧抬高、上身反向倾回去 —— 也就是斜跨站姿。
 *
 * 这里把它做成**步态层之上的一个姿态**（GaitPose 同构），好处是腿、骨盆、侧倾
 * 全部走既有通道：足部 IK、平衡读数、受击 / 惯性叠加都不用改一行。
 *
 * 两个刻意的取舍：
 *  1) **不写 pelvisY / pelvisX**。它们会导致脚跟着下沉 / 平移（FK 腿挂在下盘上），
 *     而 IK 锚点是在写腿之后才捕获的，等于「把走歪的脚位当成正确落点」——
 *     脚要么穿地、要么滑步。所以下沉 sink、侧移 shift 单独返回，由骨架层在
 *     IK 基准**之后**叠加（与驼背 kneeSink / 停步惯性同一套机制）。
 *  2) **不写膝角**。承重腿的屈膝由 sink + 足部 IK 反解出来：脚钉在原地，骨盆沉
 *     多少、膝就弯多少。写死角度会和「驼背屈膝」「落地缓冲」抢同一根骨头。
 *
 * 前脚是谁不是随机的：骨架层在停步那帧用 `leadFootIsLeft(停步相位)` 锁定，
 * 于是「最后踩出去的那只脚」留在前面，停步到站定是一次连续的重心转移。
 */
export type IdleStancePose = {
  /** 腿 / 骨盆侧倾 / 上身侧倾（不含 sink / shift） */
  pose: GaitPose;
  /** 骨盆下沉（m，正值；骨架层在 IK 基准之后 -= ） */
  sink: number;
  /** 重心向承重腿侧移（m，正值 = 角色右侧；骨架层在 IK 基准之后 += ） */
  shift: number;
  /** 下半身偏转（rad，正值 = 朝角色右侧）—— 直接叠在 lower.rotation.y 上 */
  hipYaw: number;
};

/** v9s.154：解析后的站姿参数（两档都已补齐，`relaxed` 一定有值）。 */
export type IdleStanceTuning = Required<IdleStanceViewConfig> & {
  relaxed: Required<IdleStanceRelaxedViewConfig>;
};

/**
 * v9s.154 · 非接敌（刀在背上）的放松站姿。
 *
 * 与格斗档的差别只有两处语义：
 *  ① **错步收小**（0.16 / 0.14 → 0.05 / 0.045）：站着聊天不会有人把一只脚迈出去半个脚掌；
 *  ② **下盘几乎不转**（0.16 → 0.03）：格斗站姿之所以侧身，是为了把持械侧收到身后；
 *     空手时人是正对前方的。
 * 反过来重心侧移 / 胯侧倾 / 上身反倾都要**更大**一点 —— 这是「单腿承重」的读法，
 * 原来那点 3cm 在没收武器时被甲胄挡住看不出来，收了刀只剩一个单薄的方块人。
 */
const IDLE_RELAXED: Required<IdleStanceRelaxedViewConfig> = {
  frontPitch: 0.05,
  backPitch: 0.045,
  frontKnee: 0.018,
  shift: 0.055,
  sink: 0.014,
  pelvisRoll: 0.075,
  torsoLean: 0.088,
  hipYaw: 0.03,
};

const IDLE_DEFAULTS: IdleStanceTuning = {
  enabled: true,
  frontPitch: 0.16,
  backPitch: 0.14,
  frontKnee: 0.03,
  shift: 0.03,
  sink: 0.012,
  pelvisRoll: 0.05,
  torsoLean: 0.06,
  hipYaw: 0.16,
  sway: 1,
  enterSpeed: 0.18,
  exitSpeed: 0.55,
  smoothing: 7,
  relaxed: IDLE_RELAXED,
};

/** 配置缺省 / 写坏时的安全兜底（NaN 会一路污染到腿角，必须挡在入口）。 */
export function idleStanceConfig(cfg: GaitViewConfig): IdleStanceTuning | null {
  const raw = cfg.idleStance;
  if (!raw || raw.enabled === false) return null;
  const pick = (v: number | undefined, d: number): number => (Number.isFinite(v) ? (v as number) : d);
  const rel = raw.relaxed;
  const rpick = (v: number | undefined, d: number): number => (Number.isFinite(v) ? (v as number) : d);
  return {
    enabled: true,
    frontPitch: Math.max(0, pick(raw.frontPitch, IDLE_DEFAULTS.frontPitch)),
    backPitch: Math.max(0, pick(raw.backPitch, IDLE_DEFAULTS.backPitch)),
    frontKnee: Math.max(0, pick(raw.frontKnee, IDLE_DEFAULTS.frontKnee)),
    shift: Math.max(0, pick(raw.shift, IDLE_DEFAULTS.shift)),
    sink: Math.max(0, pick(raw.sink, IDLE_DEFAULTS.sink)),
    pelvisRoll: pick(raw.pelvisRoll, IDLE_DEFAULTS.pelvisRoll),
    torsoLean: pick(raw.torsoLean, IDLE_DEFAULTS.torsoLean),
    hipYaw: pick(raw.hipYaw, IDLE_DEFAULTS.hipYaw),
    sway: clamp(pick(raw.sway, IDLE_DEFAULTS.sway), 0, 2),
    enterSpeed: Math.max(0, pick(raw.enterSpeed, IDLE_DEFAULTS.enterSpeed)),
    exitSpeed: Math.max(0, pick(raw.exitSpeed, IDLE_DEFAULTS.exitSpeed)),
    smoothing: Math.max(0.1, pick(raw.smoothing, IDLE_DEFAULTS.smoothing)),
    relaxed: {
      frontPitch: Math.max(0, rpick(rel?.frontPitch, IDLE_RELAXED.frontPitch)),
      backPitch: Math.max(0, rpick(rel?.backPitch, IDLE_RELAXED.backPitch)),
      frontKnee: Math.max(0, rpick(rel?.frontKnee, IDLE_RELAXED.frontKnee)),
      shift: Math.max(0, rpick(rel?.shift, IDLE_RELAXED.shift)),
      sink: Math.max(0, rpick(rel?.sink, IDLE_RELAXED.sink)),
      pelvisRoll: rpick(rel?.pelvisRoll, IDLE_RELAXED.pelvisRoll),
      torsoLean: rpick(rel?.torsoLean, IDLE_RELAXED.torsoLean),
      hipYaw: rpick(rel?.hipYaw, IDLE_RELAXED.hipYaw),
    },
  };
}

/**
 * v9s.154 · 按接敌权重在「格斗档」与「放松档」之间插值。
 *
 * `readyW` = 1（手持兵器 / 战斗）→ 原样返回，几何与 v9s.55 逐字节相同；
 * `readyW` = 0（收刀）→ 放松档；中间是拔刀 / 收刀那 0.34~0.45s 的连续过渡。
 * **权重不再乘到站姿权重上** —— 那等于「收刀就没有站姿」，是这次修的问题本身。
 */
export function blendIdleStance(cfg: IdleStanceTuning, readyW: number): IdleStanceTuning {
  const t = clamp(readyW, 0, 1);
  if (t >= 0.999) return cfg;
  const r = cfg.relaxed;
  const m = (a: number, b: number): number => b + (a - b) * t;
  return {
    ...cfg,
    frontPitch: m(cfg.frontPitch, r.frontPitch),
    backPitch: m(cfg.backPitch, r.backPitch),
    frontKnee: m(cfg.frontKnee, r.frontKnee),
    shift: m(cfg.shift, r.shift),
    sink: m(cfg.sink, r.sink),
    pelvisRoll: m(cfg.pelvisRoll, r.pelvisRoll),
    torsoLean: m(cfg.torsoLean, r.torsoLean),
    hipYaw: m(cfg.hipYaw, r.hipYaw),
  };
}


/**
 * v0.9.372 · 待机站姿的「脚前后距离」（米 / 单脚）。
 *
 * 以前站姿是 `solveIdleStance` 手调的 `frontPitch` / `backPitch` 两个弧度，直接写进
 * 腿角；现在同一个数被换算成步态解的 `reachOverride`，站姿于是由**步态解算器**产出
 * （见 `GaitInput.reachOverride`）。两种算法在几何上等价：`pitchX = ±asin(reach/legLen)`，
 * 反解回来就是 `reach = legLen × sin(pitch)`。
 *
 * 取前后两个角的平均：`solveGait` 的两腿相位差 π，`plantOffset` 在 0 与 π 处对称
 * （+1 / −1），前后必然等幅 —— 旧站姿前后差 0.02 rad（1.1°），肉眼看不出，取平均即可。
 */
export function idleStanceReach(cfg: IdleStanceTuning, legLength: number): number {
  const pitch = (Math.max(0, cfg.frontPitch) + Math.max(0, cfg.backPitch)) / 2;
  return Math.max(0, legLength) * Math.sin(clamp(pitch, 0, 1.2));
}

/**
 * v0.9.372 · 停步时要落在哪个步态相位：最近的**最大跨步点**（π 的整数倍）。
 *
 * 为什么是 π 的整数倍而不是用户提的 π/4：`footOffset` 在 `kπ` 处取 ±1（脚在前后极限），
 * 在 `π/2 + kπ` 处取 0（两脚都落到髋正下方 = 并拢）。跨步站立要的是前者。
 * `π/4` 落在中间 —— 一只脚在 0.5、另一只在 −0.875，是个**不对称**的跨步，而且
 * `liftWeight(π/4) = 0.146`，那一路还带着抬膝，不是站姿。
 *
 * 返回值保留圈数（`round(φ/π)×π`），所以从 6.1 会吸到 2π 而不是 0 —— 插值是连续的，
 * 不会让脚倒转一整圈。
 */
export function settleStepPhase(phase: number): number {
  if (!Number.isFinite(phase)) return 0;
  return Math.round(phase / Math.PI) * Math.PI;
}

/**
 * 停步相位里更靠前的是不是**右**腿（v0.9.372 改名，此前叫 `leadFootIsLeft`）。
 *
 * 判据 `footOffset(p) > 0`，对应 `solveGait` 里 `legR` 吃 `p`、`legL` 吃 `p + π`
 * —— 所以它回答的是「legR（右腿）的脚是不是在最前」。实测 `p = 0` →
 * `legR.pitchX = −0.848`（负 = 脚在前）、`legL = +0.848`，即**右腿在前**。
 *
 * 旧名字「左腿在前」是错的，但**判据本身一直是对的**：`solveIdleStance` 里
 * `legR: leadRight ? front : back` 正是按「右腿在前」写的。名字骗人比逻辑错更危险 ——
 * 一度照字面把判据翻过来，站姿的重心就压到了后腿上，胸段世界 roll 从 2° 涨到 5.5°
 * （`tests/head-roll-level.test.ts`）。
 */
export function leadFootIsRight(phase: number, plantLock = 1): boolean {
  const p = ((phase % TAU) + TAU) % TAU;
  return footOffset(p, plantLock) > 0;
}

/** 该速度下斜跨站姿的权重 0..1（速度越低越像站定）。 */
export function idleStanceTarget(speed: number, cfg: Required<IdleStanceViewConfig>): number {
  const span = cfg.exitSpeed - cfg.enterSpeed;
  if (span <= EPS) return speed <= cfg.enterSpeed ? 1 : 0;
  return clamp((cfg.exitSpeed - speed) / span, 0, 1);
}

/* -------------------------------------------------------------------------- *
 * v9s.76 · heel-toe roll：脚掌折角
 * -------------------------------------------------------------------------- *
 * 脚以前是刚性一块板：落地「拍」、蹬地「抬」，读不出重量。真实步态里支撑期
 * 脚是**滚**过去的 —— 脚跟着地时脚尖上翘，中段全掌贴地，蹬离时脚掌折起、
 * 前掌当支点。这里只解折角，踝高与 IK 锚点都不动（零滑步是硬约束）。
 */

/**
 * heel-toe 折角参数（度 / 归一化相位）。
 * 暂不进 `config/game.json` —— 手感要在 clip-lab 里看几轮，定下来再迁进配置，
 * 否则每调 1° 都要改 schema 与夹具。
 */
export const HEEL_TOE = {
  /** 落点：脚尖上翘的最大角（脚跟着地） */
  strikeDeg: 14,
  /** 蹬离：脚尖下压的最大角（前掌为支点、脚跟抬起） */
  pushDeg: 26,
  /** 支撑进度 s 上「脚掌完全贴地」的起止点 */
  strikeU: 0.18,
  pushU: 0.55,
} as const;

/**
 * 支撑进度 → 前掌折角（rad，正 = 脚尖下压 / 脚跟抬起）。
 *
 * `s ∈ [0, 1]` 是支撑期进度（0 = 脚跟着地，1 = 蹬离离地）；摆动期（s > 1）返回 0。
 * 两段都用 `u²` 收到 0，所以「上翘 → 贴地 → 下压」整条曲线连续、没有折角；
 * 端点 s=0 / s=1 留给着地与离地那两个冲击帧，那里本来就不该平滑。
 */
export function heelToeAngle(s: number, cfg = HEEL_TOE): number {
  if (!Number.isFinite(s) || s < 0 || s > 1) return 0;
  const strike = (cfg.strikeDeg * Math.PI) / 180;
  const push = (cfg.pushDeg * Math.PI) / 180;
  if (s < cfg.strikeU) {
    const u = 1 - s / cfg.strikeU;
    return -strike * u * u;
  }
  if (s > cfg.pushU) {
    const u = (s - cfg.pushU) / (1 - cfg.pushU);
    return push * u * u;
  }
  return 0;
}

/**
 * 解出斜跨站姿。返回的是**满权重**姿态（各量都是「站定后应有的值」），
 * 权重由调用方通过 `mixIdleStance` / 直接相乘来施加 —— 这样同一份姿态既能整体淡入，
 * 也能单独给 sink / shift 乘权重，不必在两个地方各乘一遍（漏乘就是半截姿态）。
 *
 * @param frontLeft 前脚是不是左腿（停步时锁定，之后保持不变）
 * @param weight    权重 0..1，仅用于「0 时精确短路成零姿态」
 * @param sway      −1..1 的缓慢微摆（由骨架层的本地计时器给，暂停时保持不动）
 */
export function solveIdleStance(
  frontLeft: boolean,
  weight: number,
  sway: number,
  cfg: Required<IdleStanceViewConfig>,
): IdleStancePose {
  const w = clamp(weight, 0, 1);
  const zero = (): GaitPose => ({
    legR: { pitchX: 0, rollZ: 0, kneeX: 0 },
    legL: { pitchX: 0, rollZ: 0, kneeX: 0 },
    pelvisX: 0, pelvisY: 0, pelvisRoll: 0, sideLean: 0,
    armR: 0, armL: 0, strafe: 0, backward: 0,
  });
  if (w <= 1e-6 || !cfg.enabled) return { pose: zero(), sink: 0, shift: 0, hipYaw: 0 };

  // 承重腿 = 后腿：frontLeft 时右腿在后（角色右侧 = +X）
  const loadSide = frontLeft ? 1 : -1;
  const s = clamp(sway, -1, 1) * cfg.sway;
  // 微摆：重心在承重腿附近画一个很小的椭圆（前后 ±4mm、左右 ±3mm），
  // 周期由骨架层给（约 5s）—— 站着不动的方块人只要有一点点起伏就不僵。
  const micro = 0.008 * s;

  const front = { pitchX: -cfg.frontPitch, rollZ: 0, kneeX: cfg.frontKnee };
  const back = { pitchX: cfg.backPitch, rollZ: 0, kneeX: 0 };

  return {
    pose: {
      legR: frontLeft ? front : back,
      legL: frontLeft ? back : front,
      pelvisX: 0,
      pelvisY: 0,
      pelvisRoll: loadSide * cfg.pelvisRoll + s * 0.006,
      // upper.rotation.z 正 = 上身向角色左侧倒；重心在右侧时上身向右侧（负）压回去
      sideLean: -loadSide * cfg.torsoLean + s * 0.007,
      armR: 0, armL: 0, strafe: 0, backward: 0,
    },
    sink: cfg.sink + micro * 0.6,
    shift: loadSide * cfg.shift + micro,
    // 承重腿侧的胯略往前送，整个人斜对前方一点 —— 正面才看得出来是「斜跨」而不是
    // 「两脚前后站」。只转下半身：胸口仍朝目标，这是格斗站姿而非休闲站姿。
    hipYaw: loadSide * cfg.hipYaw + s * 0.012,
  };
}

/**
 * 把斜跨站姿按权重叠进当前步态姿态（全字段混合，含侧倾）。
 *
 * 为什么不用 `mixLowerGait`：那个函数刻意保留 a 的 sideLean（它服务于「攻击时只接管
 * 下盘」的语义）。站姿的侧倾是整体体态，必须一起混进来，否则「腿站过去了、上身还正
 * 着」，看起来像两次独立的位移拼在一起。
 */
export function mixIdleStance(a: GaitPose, b: GaitPose, k: number): GaitPose {
  const t = clamp(k, 0, 1);
  if (t <= 0) return a;
  const mix = (x: number, y: number): number => x + (y - x) * t;
  return {
    legR: {
      pitchX: mix(a.legR.pitchX, b.legR.pitchX),
      rollZ: mix(a.legR.rollZ, b.legR.rollZ),
      kneeX: mix(a.legR.kneeX, b.legR.kneeX),
    },
    legL: {
      pitchX: mix(a.legL.pitchX, b.legL.pitchX),
      rollZ: mix(a.legL.rollZ, b.legL.rollZ),
      kneeX: mix(a.legL.kneeX, b.legL.kneeX),
    },
    pelvisX: mix(a.pelvisX, b.pelvisX),
    pelvisY: mix(a.pelvisY, b.pelvisY),
    pelvisRoll: mix(a.pelvisRoll, b.pelvisRoll),
    sideLean: mix(a.sideLean, b.sideLean),
    armR: a.armR,
    armL: a.armL,
    strafe: a.strafe,
    backward: a.backward,
  };
}

/**
 * 「这只脚算站住了」的速度门限（m/s）。**只服务 `footIntents` 的判定**，不改任何姿态。
 *
 * 为什么要它：`gaitPhase` 只在有位移时推进，松手后相位**冻在任意位置**。若只按相位
 * 判定定地 / 非定地，一只明明踩在地上的脚会因为「相位冻在摆动相」被标成 `swing`。
 * 0.08 m/s ≈ 每帧 1.3mm，肉眼与对拍都读作静止。
 */
export const FOOT_STILL_SPEED = 0.08;

/**
 * 这一帧两只脚「该不该定地」—— 动画层对 IK 的**唯一**表态（`FootMode`）。
 *
 * 判据就是相位本身：`solveGait` 的约定是右腿用 `p`、左腿用 `p + π`，而 `plantOffset`
 * 把支撑相定义成 `p ∈ [0, π]`（脚从髋前最远扫到髋后最远）。两条前置条件比相位更强：
 *
 *  · **腾空**：两只脚都不在地上 → `free`，谁都别钉；
 *  · **基本站定**（速度 < `FOOT_STILL_SPEED`）→ 双脚定地（理由见上面那个常量）。
 *
 * 注意这只是**意图**：它说「该定地」，不说「定住了」。真把脚按住的是
 * `foot-plant` / `turn-feet`，它们解不出来时脚照样滑 —— 那是另一层的账。
 *
 * 纯函数（无跨帧状态、无 THREE）：所以它能在 `gait.ts` 里单独测，不必造一副骨架。
 * 索引 0 = 右 / 1 = 左，与 `FootModes` 同序。
 */
export function footIntents(
  grounded: boolean, gaitSpeed: number, phase: number,
): FootModes {
  if (!grounded) return ['free', 'free'];
  if (gaitSpeed < FOOT_STILL_SPEED) return ['plant', 'plant'];
  const pR = ((phase % TAU) + TAU) % TAU;
  const pL = (pR + Math.PI) % TAU;
  return [pR <= Math.PI ? 'plant' : 'swing', pL <= Math.PI ? 'plant' : 'swing'];
}
