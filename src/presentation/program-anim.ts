import type { AttackStrideViewConfig, LandingViewConfig } from '../core';
import type { GaitPose } from './gait';

/**
 * 程序动画的纯函数层（v8c）：攻击姿态分层权重 + 跳跃 / 落地缓冲曲线。
 * 无 THREE、无本地时间、无随机、无外部状态；进度由调用方传入的 Core 时间决定，
 * 因此暂停 / 时间缩放 / 单步推进都与逻辑同步，可直接写单测、可跨语言对照重写。
 *
 * 对应 C# 形态：static class ProgramAnimMath { ... }
 */

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const TAU = Math.PI * 2;

/** 把角度差折到 (-π, π]：sin/cos 完全等价，但插值时只走最短弧，不会绕一整圈。 */
function wrapPi(a: number): number {
  return ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
}

/** 与 GaitPose 同构的全零姿态，作为跨步叠加的基线。 */
function zeroPose(): GaitPose {
  return {
    legR: { pitchX: 0, rollZ: 0, kneeX: 0 },
    legL: { pitchX: 0, rollZ: 0, kneeX: 0 },
    pelvisX: 0, pelvisY: 0, pelvisRoll: 0, sideLean: 0,
    armR: 0, armL: 0, strafe: 0, backward: 0,
  };
}

/** 步态解算器中会被攻击等效驱动替换的量（与 GaitInput 同名同义）。
 *  v9p 追加可选 stride：攻击时喂放大的等效步幅，让 solveGait 走「物理步幅」路径。 */
export type GaitDrive = {
  speed: number;
  phase: number;
  localForward: number;
  localRight: number;
  stride?: number;
};

/**
 * 步态驱动器的跨帧状态（v0.9.339 从 `voxel-rig.ts` 的闭包里提出）。
 *
 * `lastDrive` 是解算输入的回读（诊断 / 验收用），`dirDriveF/R` 是跨帧推进的驱动符号，
 * `lastLegs` 是解算结果的回读。三者构成「输入 → 符号整形 → 输出」一条链，
 * 收在一起后排查「腿镜像」这类问题只需看一个对象。
 */
export type GaitDriveState = {
  /** 本帧喂给 `solveGait` 的四个等效驱动量（诊断用） */
  lastDrive: GaitDrive;
  /**
   * v9s.43：前后 / 左右摆腿的**驱动符号**（−1..1，线性，未做形状映射）。
   * 硬符号在速度穿过 0 时会一帧取反 = 整条腿位镜像（实测单帧腿角跳 1.2 rad）；
   * 这里按 `gaitCfg.dirFlipSec` 逐帧推进，交给 `solveGait` 用 smoothstep 收放摆幅。
   * 初值取 +1：出生时站在待机姿态，第一帧即使方向相反也只是多淡 0.16s，无跳变。
   */
  dirDriveF: number;
  dirDriveR: number;
  /** v9s.149：去抖后的目标符号（±1）与「目标已偏离多久」（秒），左右各一份 */
  dirSignF: number;
  dirSignR: number;
  signHoldF: number;
  signHoldR: number;
  /** v9n：本帧实际写入双腿的姿态（诊断用） */
  lastLegs: { lp: number; lr: number; rp: number; rr: number };
};

/**
 * 攻击期间的步态等效驱动（v8d，核心修复）。
 *
 * 根因：Core 在攻击阶段锁自主移速（attackMoveScale=0 → v.x=v.z=0），
 * 而 solveGait 首行 `if (speed < EPS) return idle()`，且非 active 阶段
 * 连 gaitPhase 都因无位移而冻结 —— 于是「攻击时保留移动步态」这一路
 * 无论权重拉到多少都恒为全零姿态，表现上就是下半身完全不动。
 *
 * 这里不碰 Core，只在表现层把 gaitInput 的量按 attackBlend 平滑替换成
 * 由 attackProgress 派生的「攻击跨步」驱动：
 *  - phase: 从**本段起点**单向推进半圈 π×cycles（smoothstep，两端速度为 0）
 *    = 迈一步。v9s.41 起不再往返归零 —— 往返会让每段攻击都从同一姿态出发、
 *    同一姿态收尾，连段时腿完全不换（用户反馈的「没有换腿跨步」）。
 *    段起点由调用方接上一段停下的相位，因此第 N 段永远从第 N−1 段的对面腿起步。
 *  - speed: 等效步速 strideSpeed，让 solveGait 输出可见摆幅。
 *  - 方向: 前冲为主（forwardBias）+ 每段左右交替侧跨（stepIndex 奇偶）。
 *  - stride: v9p 追加放大的等效步幅（strideScale），让跨步走物理步幅路径、步子更大。
 * 全部量都按 blend 与真实输入线性插值，进出攻击连续；全部由 Core 量派生，
 * 无本地时间、无随机，暂停 / 时间缩放下仍同步且确定。
 */
/**
 * 一段攻击跨几步（整数，按预测位移四舍五入）。
 *
 * **取整是唯一的硬要求**：相位推进量是 `π × 步数`，非整数会让段末落在「两腿之间」，
 * 下一段从那个非整半圈的相位起手，第一步既不是左也不是右（smoke 实测 d23 只有 0.21π）。
 *
 * **不强制奇数**。换腿的语义是「每段第一步与上段最后一步不同」——
 * 段 1 左在前结束（φ=π），段 2 从 π 起手，它的第一步推进到 2π（右在前）＝ 换腿；
 * 段 2 若走 2 步，中途经右、段末回到左（3π ≡ π），这是正常的连续跨步，不是 bug。
 * 强制奇数会让 0.9m 那段多迈一步（2→3），段末变成右在前，与用户给的口径不符。
 */
export function attackStepCount(
  lunge: number, cfg: Pick<AttackStrideViewConfig, 'stepSpanM' | 'cycles' | 'maxSteps'>,
): number {
  const span = Math.max(0.2, cfg.stepSpanM ?? 0.45);
  const minCycles = Math.max(1, Math.round(cfg.cycles));
  const maxCycles = Math.max(minCycles, Math.round(cfg.maxSteps ?? 3));
  const lungeM = Math.max(0, lunge);
  if (lungeM <= 1e-6) return minCycles;
  return Math.min(maxCycles, Math.max(minCycles, Math.round(lungeM / span)));
}

export function attackGaitDrive(
  real: GaitDrive,
  progress: number,
  stepIndex: number,
  blend: number,
  cfg: AttackStrideViewConfig,
  phaseBase: number = real.phase,
  lunge: number = 0,
): GaitDrive {
  const b = clamp01(blend);
  if (b <= 0) return real;
  const p = clamp01(progress);
  const speed = Math.max(0, cfg.strideSpeed);
  // stepIndex = 单调步序（每段攻击 +1），不是 comboIndex：后者 3 连击后回到 1，
  // 第 3 段与下一轮第 1 段同为奇数 → 连续两刀跨同一条腿。
  const lead = stepIndex % 2 === 0 ? 1 : -1;
  const fb = clamp01(cfg.forwardBias);
  // v9p：攻击跨步走「物理步幅」路径（stride × reachRatio = 脚前伸）。
  //
  // v0.9.392：**步数与步幅改由本段预测位移（lunge）决定**。
  //
  // 旧实现的 `stride = strideScale × real.stride` 有个隐藏的错位：攻击前冲走
  // `impulse`，`frameDist` 被 lunge 撑大 → `real.stride` 涨到 1.6~1.8m；而相位只走
  // 半步（`cycles = 1`）—— 等于「告诉解算器这一步要走 1.7m，腿只有 0.4m」。解算器
  // 把 reach 顶到钳制线、腿被拽到空中，脚相对身体只前后 ±0.1~0.19m（实测），
  // 读作「跨步偏小、人滑过去」。
  //
  // 现在反过来算：先定「一步跨多远」（`stepSpanM`，腿长允许的量），再用预测位移
  // 决定迈几步。lunge 0.7 / 0.9 / 1.4m 的大剑三段 → 1.6 / 2 / 3 步，步幅恒为
  // `2 × stepSpanM`（脚前伸 = stepSpanM/2，稳稳落在腿长余量内）。
  // lunge 未知（0）时退回旧式，观感不变。
  const realStride = Math.max(0, real.stride ?? 0);
  const span = Math.max(0.2, cfg.stepSpanM ?? 0.45);
  const lungeM = Math.max(0, lunge);
  // v0.9.400：步数取整 + 偶数步由「下一段基准 +π」补换腿（见 attackStepCount /
  // assembleGaitDrive）。段内走 2 步 = 整圈、回到同侧是允许的，只要下一段从对侧起。
  const cycles = attackStepCount(lunge, cfg);
  const stride = lungeM > 1e-6
    ? 2 * span
    : Math.max(0, cfg.strideScale ?? 0) * realStride;
  // v9s.41：相位改为**单向推进半圈（π）= 迈一步**，不再往返归零。
  //
  // 旧版是 0→π×cycles→0 的往返脉冲：每段攻击从同一基准摆出去再摆回来，整段结束
  // 又回到出发姿态 → 连着打两段时，第二段与第一段的腿完全重合（用户反馈
  // 「再接跨步攻击没有换腿跨步」）。而且连段在 recovery 中途取消时，相位被硬拽
  // 回基准，实测单帧腿角跳 0.8 rad（≈47°），读起来是「脚被拽回去」。
  //
  // 现在每段只走半圈：起点 = 上一段停下的相位（voxel-rig 传进来），终点 = 起点 + π，
  // 正好是「这条腿迈出去、重心换到前脚」的一次完整跨步；下一段从对面那条腿继续，
  // 腿自然交替。smoothstep 让两端速度为 0（起手不抢步、收势不甩腿）。
  const sm = p * p * (3 - 2 * p);
  const drive: GaitDrive = {
    speed,
    phase: phaseBase + ((TAU * cycles) / 2) * sm,
    localForward: speed * fb,
    localRight: speed * (1 - fb) * lead,
    stride,
  };
  // v9p：相位插值走「最短等价弧」。旧版线性插值整个 (drive.phase - real.phase)，
  // 攻击结束时会扫过半圈到一整圈，收势腿明显抽一下（实测单帧 1.1 rad）。wrapPi 后
  // b=1 时姿态与 drive.phase 完全等价（差整数个 TAU，sin/cos 相同），b=0 精确回到
  // real.phase，中间只扫 ≤π 且连续，进出攻击都不跳。
  // 再用 smoothstep(b) 而非线性 b：端点导数为 0，淡出第一帧（b 1→0.79）相位
  // 几乎不动，配合放大的步幅也不会出现可见的单帧抽动。
  const phaseArc = wrapPi(drive.phase - real.phase);
  const phaseBlend = b * b * (3 - 2 * b);
  // v9s.8：等效步幅淡出时回到「真实步幅」而不是 0。
  // 旧版 `stride * b²` 在 b 变小时趋近 0，solveGait 于是退回「摆幅随速度估算」的
  // 旧路径，而 Core 的 gaitPhase 仍按物理 stride 推进 → 两者的步幅不一致，
  // 表现就是「攻击结束后一段时间移动脚在滑」。现在：
  //   · 玩家在移动（real.speed > 0.05）→ b=0 时精确等于 real.stride（零滑步）；
  //   · 玩家静止（攻击 / 收势全程）→ b=0 时回到 0（旧回退路径，避免起手第一帧
  //     拿真实步幅把腿一下撑开造成单帧跳变）。
  const strideTarget = real.speed > 0.05 ? realStride : 0;
  return {
    speed: real.speed + (drive.speed - real.speed) * b,
    phase: real.phase + phaseArc * phaseBlend,
    localForward: real.localForward + (drive.localForward - real.localForward) * b,
    localRight: real.localRight + (drive.localRight - real.localRight) * b,
    stride: strideTarget + (stride - strideTarget) * b * b,
  };
}

/**
 * 攻击挥击跨步姿态（v8d）：每段攻击一次「蓄势后蹬 → 前踏跨出 → 收势回正」，
 * 连击段奇偶决定左右脚交替领先。包络 sin²(πp) 在两端值与导数均为 0，
 * 叠加结束后不残留；纯 Core 量派生，无本地时间。
 *
 * 与 attackGaitDrive 的区别：那边是「连续走路式」步态（解算器输出、相位连续），
 * 这边是「单次跨步脉冲」（幅度更大、左右交替更硬朗）。两者分别由
 * gaitWeight / lowerBodyWeight 控制，可单独或叠加对比。
 * 返回 GaitPose 同构体，便于按权重线性叠加到腿与骨盆。
 */
export function attackStridePose(
  progress: number,
  comboIndex: number,
  cfg: AttackStrideViewConfig,
): GaitPose {
  const pose = zeroPose();
  const p = clamp01(progress);
  const env = Math.sin(Math.PI * p) ** 2;
  if (env <= 1e-12) return pose;
  // legR 在 -1 侧、legL 在 +1 侧；偶数段右腿领先、奇数段左腿领先（沿用 applyStep 的交替语义）
  const lead = comboIndex % 2 === 0 ? 1 : -1;
  const lLead = lead < 0;
  const rLead = lead > 0;
  const pitch = cfg.stepPitch * env;
  const knee = cfg.stepKnee * env;
  const side = cfg.stepSide * env;
  pose.legR.pitchX = lLead ? -pitch : pitch * 0.55;
  pose.legL.pitchX = rLead ? -pitch : pitch * 0.55;
  pose.legR.kneeX = lLead ? knee : knee * 0.4;
  pose.legL.kneeX = rLead ? knee : knee * 0.4;
  pose.legR.rollZ = -side * lead;
  pose.legL.rollZ = side * lead;
  pose.pelvisX = cfg.stepSway * env * lead;
  pose.pelvisY = -cfg.stepDip * env; // 负值 = 重心下沉
  pose.pelvisRoll = side * 0.25 * lead;
  return pose;
}

/**
 * 蓄力缓冲脉冲：p=0 落地瞬间 → 快速下压到峰值 → 缓慢回弹 → p=1 归零。
 *   p ∈ [0, r)      下压段：sin(π/2 · p/r)，0 → 1
 *   p ∈ [r, 1)      回弹段：cos(π/2 · (p-r)/(1-r))，1 → 0
 * 两段在 r 处取值都是 1、导数都是 0（C¹ 连续），收尾导数也是 0，不会出现回正抽动；
 * 两端值均为 0，脉冲结束后姿态完全由步态 / 攻击层接管，不残留。
 */
export function landingPulse(p: number, compressRatio: number): number {
  if (p <= 0 || p >= 1) return 0;
  const r = Math.min(0.9, Math.max(0.05, compressRatio));
  if (p < r) return Math.sin((Math.PI / 2) * (p / r));
  return Math.cos((Math.PI / 2) * ((p - r) / (1 - r)));
}

/** 脉冲在当前 Core 时间的取值；时间倒退（复位）或未触发时返回 0。 */
export function pulseValue(
  now: number,
  start: number,
  duration: number,
  strength: number,
  compressRatio: number,
): number {
  if (duration <= 0 || strength <= 0) return 0;
  const p = (now - start) / duration;
  if (p < 0 || p >= 1) return 0;
  return strength * landingPulse(p, compressRatio);
}

/**
 * 攻击姿态混合系数：指数平滑进出攻击，帧率无关。
 * blend=0 完全由步态 / 静止基准接管，blend=1 攻击层完全生效；
 * 中间值让起手与收势不会在单帧里切换整套下盘姿态（避免跳变）。
 */
export function attackBlendStep(prev: number, attacking: boolean, dt: number, rate: number): number {
  const target = attacking ? 1 : 0;
  const k = 1 - Math.exp(-Math.max(0, rate) * Math.max(0, dt));
  const next = prev + (target - prev) * k;
  // 端点吸附：指数趋近永远留一条尾巴，会让 gaitScale=1-b / attackLegWeight=lw×b
  // 在「攻击稳定态」残留约 0.005 的比例，两个权重都关时下盘就静不干净。
  // 吸附到精确 0/1 后权重可真正归零，且吸附量 <0.001 不会造成可见跳变。
  if (attacking && next > 0.999) return 1;
  if (!attacking && next < 0.001) return 0;
  return next;
}

/**
 * 权重合成：把「攻击下半身过滤」显式拆成两个可热调的量。
 *  - gaitScale      步态对下盘的贡献：gaitWeight=1 攻击期间保留步态接管，0 = 淡出到静止基准
 *  - attackLegWeight 挥击跨步写腿的权重：默认 lowerBodyWeight=0 → 完全过滤
 * 两个权重都乘 blend，保证进出攻击连续。v8d 起两条路径各自都能让下盘产生可见动作。
 */
export function poseWeights(
  blend: number,
  gaitWeight: number,
  lowerBodyWeight: number,
): { gaitScale: number; attackLegWeight: number } {
  const b = clamp01(blend);
  return {
    gaitScale: 1 - b * (1 - clamp01(gaitWeight)),
    attackLegWeight: clamp01(lowerBodyWeight) * b,
  };
}

/**
 * v9s.33：只混合「下盘」两套步态（腿 + 骨盆），保留 a 的摆臂 / 侧倾 / 诊断量。
 *
 * 用途：攻击期间玩家仍在移动时，把攻击跨步姿态按速度比例换成真实步态。
 * 不能直接插值相位（两套相位基准不同，会扫过整圈），但腿部**姿态**插值是安全的：
 * 两端都是同一条 C¹ 曲线上的点，凸组合仍连续。
 */
export function mixLowerGait(a: GaitPose, b: GaitPose, k: number): GaitPose {
  const t = clamp01(k);
  if (t <= 0) return a;
  if (t >= 1) return { ...a, ...b, armR: a.armR, armL: a.armL, strafe: a.strafe, backward: a.backward };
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
    sideLean: a.sideLean,
    armR: a.armR,
    armL: a.armL,
    strafe: a.strafe,
    backward: a.backward,
  };
}

/**
 * 按 gaitScale 缩放整套步态姿态（腿、骨盆、摆臂、侧倾）。
 * strafe / backward 是诊断权重而非姿态量，保持原值供 HUD / 验收读取。
 */
export function scaleGaitPose(pose: GaitPose, gaitScale: number): GaitPose {
  const k = clamp01(gaitScale);
  if (k === 1) return pose;
  return {
    legR: {
      pitchX: pose.legR.pitchX * k,
      rollZ: pose.legR.rollZ * k,
      kneeX: pose.legR.kneeX * k,
    },
    legL: {
      pitchX: pose.legL.pitchX * k,
      rollZ: pose.legL.rollZ * k,
      kneeX: pose.legL.kneeX * k,
    },
    pelvisX: pose.pelvisX * k,
    pelvisY: pose.pelvisY * k,
    pelvisRoll: pose.pelvisRoll * k,
    sideLean: pose.sideLean * k,
    armR: pose.armR * k,
    armL: pose.armL * k,
    strafe: pose.strafe,
    backward: pose.backward,
  };
}

/**
 * 落地冲击强度：用落地前一帧的垂直速度（Core 落地当帧已把 vy 置 0）做归一化，
 * 从高处落下压得更深，小跳 / 走下台阶也保留 minScale 的可见缓冲。
 */
export function landingImpactScale(prevVy: number, cfg: LandingViewConfig): number {
  const impact = Math.min(1, Math.abs(prevVy) / Math.max(cfg.impactSpeed, 1e-6));
  return clamp01(cfg.minScale + (1 - cfg.minScale) * impact);
}
