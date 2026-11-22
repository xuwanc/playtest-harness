import { wrapAngle } from '../core/math';
import type { TurnFeetConfig } from '../core/types';

/**
 * v9s.x · 站桩转身的「倒脚步」（turn feet）。
 *
 * 问题：身体转的时候脚是**被动跟着转**的 —— 脚掌挂在髋下，`bodyYaw` 一变，脚掌世界
 * 朝向跟着变（实测与髋差 40~175°），读作「腿被拧」。停步那套补丁治不了它：那条路上
 * `speed` 会掉到 0，而站桩转身 `speed` **恒为 0**，脚一次都不挪。
 *
 * 做法（真人原地转身的分解）：
 *
 *  1. **记账，不冻结**。记一个「落后角」`lag`：身体这一帧转了多少、脚没跟，就加多少。
 *     脚的目标朝向 = `bodyYaw + stance − lag`，`stance` 是「没有落后时」实测的站姿偏航
 *     （外八几度就是几度，不写死）。落后为 0 时目标就是脚自然待着的地方，这一帧什么都
 *     不改 —— 所以「刚接管的瞬间脚不会跳」，也不需要在一帧里读出「站姿基线」。
 *  2. 落后超过 `startDeg` 抬一次脚（倒脚步）：抬 4cm，位置与朝向一起挪到「当前朝向下
 *     的同一局部位姿」，落地。两脚轮流，落地后才允许另一只抬。抬脚期间**重心移向支撑
 *     脚**（`shiftM`）并略沉（`sinkM`）—— 真人转身是「踩实一只、另一只才离地」，没有
 *     重心转移的转身看起来像原地旋转的雕像。
 *  3. 连续触发（两次间隔 < `repeatSec`）时步长按 `speedUp` 递减，下限 `minStepSec` ——
 *     快速旋转时脚步自然变碎。
 *  4. 实在跟不上（落后 > `maxDeg`）就把 `lag` 夹住 —— 脚被「拖着」转一点，宁可轻微滑，
 *     也不让身体与脚相差 180° 摆出怪姿势。
 *  5. **小角度不抬脚**。身体停稳后若残差 < `startDeg`，按 `pivotDeg` 的角速度把 `lag`
 *     碾掉（脚掌原地碾转，位置不动）。v9s.167 是「补一小步」，实测小角度来回拖时每次
 *     停顿都抬一次脚，读作「不停调脚步」；真人对付十几度是碾脚，不是抬脚。
 *
 * 曾经的写法是「接管瞬间把两只脚的相对位姿冻结成基线」，实测踩了一个很隐蔽的坑：启动
 * 那一帧骨架还是默认姿势（实测身体 24.9°、脚 137.5°），基线被记成 112° 之后**永久**歪着
 * —— 而且之后每一帧都自洽（目标 = 基线 + 身体转角 − 落后），诊断里 `err` 恒为 0，只有量
 * 脚掌的世界朝向才看得出来（脚被硬钉在歪 130° 的地方，用户看到的「腿拧成一团」）。
 * 现在 `stance` 只在**未接管、且身体不转**时采样（那时脚是自由的，读到的就是真站姿），
 * 接管期间冻结 —— 既不会自锁（拿自己的输出当输入），也不会被启动瞬态污染。
 *
 * 全部是表现层状态：不写 World / Intents / 快照，不影响命中判定。纯函数 + 显式状态，
 * 可以脱离 THREE 单测（见 `tests/v9s167-turn-feet.test.ts`）。
 */

const DEG = Math.PI / 180;

/**
 * 站姿基线的合理上限。真人外八最多十几度，加上 IK 修正与蹲姿的串扰也不会到 40°；
 * 超过它说明「这一帧量到的不是站姿」（骨架还在默认姿势 / 身体刚被瞬移），不能拿来记账。
 */
const MAX_STANCE = 40 * DEG;
/**
 * 两脚间距的合理上限（米）。比这个还宽，说明这一帧量到的不是站姿（骨架还是默认
 * 姿势 / 脚被瞬移）。用「两脚互相的距离」而不是「脚到身体的距离」：后者要求脚和
 * 身体在同一套坐标里，测试里骨架与 World 各在各的坐标系，会误判成永远不可信。
 */
const MAX_SPAN = 1.0;
/**
 * 碾转收尾的噪声门（rad）。停稳后残差小于它就直接归零 —— 这个量级看不出来，
 * 而碾它一下会让脚尖在原地蹭（实测 15mm/帧），读作「脚还在动」。
 */
const PIVOT_MIN = 5 * DEG;
/**
 * 「身体在转」的角速度门（rad/s）。低于它算「姿态收敛 / 慢速碾转」，高于它才算真转身。
 *
 * 这条门原先是 20°/s，实测太松：走停之后 Core 会以 40~60°/s 把身体慢慢对齐到朝向意图，
 * 那一段被当成转身、落后角一路累到 45° 触发抬脚 —— 脚被挪走 26cm（用户看到的「停步后
 * 脚被锁住、又被弹开」）。真转身是 200°/s 以上，两者差一个数量级，门放在中间很干净。
 */
const TURN_RATE = 90 * DEG;

/** 两端光滑的进度（0→1），端点上导数为 0。 */
function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a || 1e-6)));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

export type TurnFeetState = {
  /** 是否正在接管（站桩转身中） */
  active: boolean;
  /** 接管后的累计时间（秒），只用于「连续触发」判定 */
  time: number;
  /** 未接管时跟随身体朝向：用它判断「身体转了多少」。接管瞬间重置。 */
  baseYaw: number;
  /**
   * 站姿偏航（相对身体，rad，顺序：左、右）。**只在未接管且身体不转时**采样：
   * 那时脚是自由的，读到的是真站姿；接管期间冻结，避免拿自己的输出当输入。
   */
  stance: [number, number];
  /**
   * 最近一次「可信站姿」（跨接管周期保留）。接管那一刻脚相对身体的偏航里，除了站姿
   * 还含着一笔账 —— 身体已经开始转、脚还没跟（停步 hold 那几帧、`engageDeg` 死区）。
   * 拿它当新站姿等于把这笔账永久抹掉（脚歪 13° 看起来「本来就该歪在那儿」）。
   * 有了参照就能把差值还原成 `lag`，脚会自己补回来。
   */
  ref: [number, number];
  refValid: boolean;
  /** 落后角（rad，正 = 身体已经转过去、脚还没跟上） */
  lag: [number, number];
  /** 每只脚钉住的世界位置（接管瞬间的落点，倒脚步时按局部位姿挪） */
  plantX: [number, number];
  plantZ: [number, number];
  /** 接管瞬间的局部站姿：身体坐标系下的左右 / 前后偏移 */
  localX: [number, number];
  localZ: [number, number];
  /** 本次倒脚步的起点位置 */
  fromX: [number, number];
  fromZ: [number, number];
  /** 正在摆动的脚（-1 = 无） */
  swing: number;
  /** 本次倒脚步的进度 0..1 */
  stepT: number;
  /** 当前步长（秒，连续触发时递减） */
  stepSec: number;
  /** 上一次起步的时刻（`time`） */
  lastStepAt: number;
  /** 上一次摆动的是哪只脚（-1 = 无） */
  lastSwing: number;
  /** 累计步数 / clamp 生效帧数 / 读数不可信而延后的帧数（诊断） */
  stepped: number;
  clamped: number;
  deferred: number;
  /** 上一帧身体朝向 / 身体静止了多久（用于「碾转收尾」与交还） */
  lastBodyYaw: number;
  stillRun: number;
  /** 本帧的重心读数（诊断）：横向偏移（米，正 = 身体左侧）/ 下沉（米） */
  shift: number;
  sink: number;
  /**
   * 平滑后的重心（真正喂给骨盆的量）。
   *
   * 包络是「一次倒脚步压过去、再回来」，而快速转身两步只隔 0.12~0.17s —— 不平滑的话
   * 骨盆每 0.17s 从 −45mm 甩到 +45mm（3Hz、峰峰 9cm），读作「抖」。见 `shiftSmoothSec`。
   */
  shiftSm: number;
  sinkSm: number;
};

export function createTurnFeetState(): TurnFeetState {
  return {
    active: false, time: 0, baseYaw: 0,
    stance: [0, 0], ref: [0, 0], refValid: false, lag: [0, 0],
    plantX: [0, 0], plantZ: [0, 0], localX: [0, 0], localZ: [0, 0],
    fromX: [0, 0], fromZ: [0, 0],
    swing: -1, stepT: 0, stepSec: 0.18, lastStepAt: -99, lastSwing: -1,
    stepped: 0, clamped: 0, deferred: 0,
    lastBodyYaw: 0, stillRun: 0, shift: 0, sink: 0, shiftSm: 0, sinkSm: 0,
  };
}

export type TurnFeetFoot = {
  x: number;
  z: number;
  yaw: number;
  /**
   * 输入侧 = 「这只脚现在多高」（世界绝对，可选）；输出侧 = **抬脚偏移**（m）。
   *
   * 两边语义不同是刻意的：输入是读数（脚现在在哪），输出是意图（要抬多高）。
   * `rig/foot-stage` 把输出换算成绝对高度（`footFk.y + 偏移`）再交给 `rig-ik` ——
   * IK 的锚点是**基准**变换下的 FK，与本函数拿到的真实脚位差 120mm 量级，
   * 换算必须发生在能同时看到两边的地方。
   */
  y?: number;
};

export type TurnFeetInput = {
  dt: number;
  /** 身体朝向（世界 yaw，rad） */
  bodyYaw: number;
  /** 身体世界位置（用来算「这只脚应该站在哪」） */
  bodyX: number;
  bodyZ: number;
  /**
   * 每只脚**自然**的世界位姿（顺序：左、右）—— 即「不接管时它会待在哪」。
   * 必须是当帧 FK / IK 之后、本模块写朝向之前的读数：写完之后再量就永远等于自己的
   * 输出，落后角会恒为 0（这正是上一版的坑）。
   */
  feet: [TurnFeetFoot, TurnFeetFoot];
  /** 是否允许接管：站桩、落地、非攻击 / 受击 / 冲刺 / 收步，由调用方判定 */
  canTake: boolean;
};

export type TurnFeetOutput = {
  active: boolean;
  /** 每只脚的世界目标（`y` = 世界绝对高度；缺省 = 不接管高度） */
  targets: [TurnFeetFoot, TurnFeetFoot];
  /** 每只脚的目标世界 yaw */
  yaws: [number, number];
  /** 重心：横向偏移（米，正 = 身体左侧）/ 下沉（米）。非摆动帧为 0。 */
  shift: number;
  sink: number;
  /** 诊断：落后角（rad）/ 正在摆动的脚 / 累计步数 / clamp 次数 / 延后接管帧数 */
  err: [number, number];
  swing: number;
  stepped: number;
  clamped: number;
  deferred: number;
};

/** 身体局部偏移 → 世界 XZ（`sx` 为身体左方，`sz` 为身体前方）。 */
function localToWorld(
  bodyX: number, bodyZ: number, bodyYaw: number, sx: number, sz: number,
): { x: number; z: number } {
  const s = Math.sin(bodyYaw);
  const c = Math.cos(bodyYaw);
  return { x: bodyX + s * sz + c * sx, z: bodyZ + c * sz - s * sx };
}

/** 世界 XZ → 身体局部（`sx` 为身体左方，`sz` 为身体前方）。 */
function worldToLocal(
  bodyX: number, bodyZ: number, bodyYaw: number, x: number, z: number,
): { sx: number; sz: number } {
  const s = Math.sin(bodyYaw);
  const c = Math.cos(bodyYaw);
  const dx = x - bodyX;
  const dz = z - bodyZ;
  return { sx: dx * c - dz * s, sz: dx * s + dz * c };
}

/**
 * 单帧推进。调用方每帧喂「身体 yaw / 两只脚的自然位姿」，拿到两只脚的目标。
 *
 * `canTake=false` 时不接管（返回 `active=false` 且脚都交还），落后清零 —— 走起来 /
 * 攻击 / 腾空时脚立刻交还给步态与落脚 IK。
 */
export function updateTurnFeet(
  st: TurnFeetState, cfg: TurnFeetConfig, input: TurnFeetInput,
): TurnFeetOutput {
  const idle = (): TurnFeetOutput => ({
    active: false,
    targets: [
      { x: input.feet[0].x, z: input.feet[0].z, yaw: input.feet[0].yaw },
      { x: input.feet[1].x, z: input.feet[1].z, yaw: input.feet[1].yaw },
    ],
    yaws: [input.feet[0].yaw, input.feet[1].yaw],
    shift: 0,
    sink: 0,
    err: [st.lag[0], st.lag[1]],
    swing: st.swing,
    stepped: st.stepped,
    clamped: st.clamped,
    deferred: st.deferred,
  });

  if (!cfg.enabled || !input.canTake) {
    st.active = false;
    st.swing = -1;
    st.stepT = 0;
    st.lastSwing = -1;
    st.lastStepAt = -99;
    st.lag[0] = 0;
    st.lag[1] = 0;
    st.shift = 0;
    st.sink = 0;
    st.shiftSm = 0;
    st.sinkSm = 0;
    st.lastBodyYaw = input.bodyYaw;
    st.baseYaw = input.bodyYaw;
    return idle();
  }

  const dt = Math.max(0, input.dt);
  st.time += dt;
  // 用**角速度**判「身体还在转吗」，不用每帧差值：待机时身体会朝视线慢慢对齐
  // （10~20°/s），按帧差判会让「已经停住」永远不成立 —— 收尾永远不触发，
  // 脚就吊在歪 30° 的地方不动。20°/s 以下一律算停。
  const bodyDelta = wrapAngle(input.bodyYaw - st.lastBodyYaw);
  const bodyRate = Math.abs(bodyDelta) / Math.max(dt, 1e-4);
  const bodyMoved = bodyRate > TURN_RATE;
  st.stillRun = bodyMoved ? 0 : st.stillRun + dt;
  st.lastBodyYaw = input.bodyYaw;

  if (!st.active) {
    // 站姿只在这里采：未接管 = 脚是自由的，且要求身体不转 —— 此时「脚相对身体」
    // 就是站姿本身（外八几度）。接管期间不再采样，否则读到的会是自己的输出。
    if (!bodyMoved) {
      for (let i = 0; i < 2; i++) {
        const s = wrapAngle(input.feet[i].yaw - input.bodyYaw);
        if (Math.abs(s) <= MAX_STANCE) {
          st.stance[i] = s;
          st.ref[i] = s;
          st.refValid = true;
        }
      }
    }
    const turned = Math.abs(wrapAngle(input.bodyYaw - st.baseYaw));
    // 死区是「**累计**转角」，不是「每帧转角」：站着不动时归零，转起来就只累计不重置。
    // 按帧差判会变成帧率相关的门 —— 同一段 60°/s 的拖拽，30fps 每帧 2°、60fps 每帧 1°，
    // 快机器上反而不触发接管（实测就是这么漏的）。
    if (!bodyMoved) st.baseYaw = input.bodyYaw;
    if (turned < Math.max(0, cfg.engageDeg) * DEG) return idle();
    // 接管：落后从 0 起算。身体已经转掉的那几度（< engageDeg 的死区）算作「脚跟着走
    // 过去了」—— 目标仍是脚现在待着的地方，所以这一帧不会把脚拽回去。
    //
    // 读数不可信就别收：启动那一帧骨架可能还是默认姿势（实测相对偏航 112°、脚离身体
    // 1.5m）。等一帧就过去了，`baseYaw` 不动，下一帧继续判。
    const stanceNow = [
      wrapAngle(input.feet[0].yaw - input.bodyYaw),
      wrapAngle(input.feet[1].yaw - input.bodyYaw),
    ];
    const span = Math.hypot(input.feet[0].x - input.feet[1].x,
      input.feet[0].z - input.feet[1].z);
    if (Math.max(Math.abs(stanceNow[0]), Math.abs(stanceNow[1])) > MAX_STANCE
      || span > MAX_SPAN) {
      st.deferred += 1;
      return idle();
    }
    st.active = true;
    st.stepT = 0;
    st.swing = -1;
    st.time = 0;
    st.lastStepAt = -99;
    for (let i = 0; i < 2; i++) {
      // 接管这一刻的实测里含着一笔「身体已转、脚没跟」的账（停步 hold 那几帧 +
      // `engageDeg` 死区）。有可信参照就把它还原成落后角；没有（第一次接管）就
      // 把实测当站姿、落后从 0 起算 —— 否则脚会在接管瞬间被拽一下。
      // 正 = 身体转在脚前面（与 `lag += bodyDelta` 同一符号）：脚没跟上的那一截是
      // 「参照站姿 − 实测站姿」。
      const d0 = st.refValid ? wrapAngle(st.ref[i] - stanceNow[i]) : 0;
      st.lag[i] = Math.abs(d0) < MAX_STANCE ? d0 : 0;
      st.stance[i] = st.refValid ? st.ref[i] : stanceNow[i];
      st.plantX[i] = input.feet[i].x;
      st.plantZ[i] = input.feet[i].z;
      const l = worldToLocal(input.bodyX, input.bodyZ, input.bodyYaw,
        input.feet[i].x, input.feet[i].z);
      st.localX[i] = l.sx;
      st.localZ[i] = l.sz;
    }
  } else {
    // 身体转了多少，脚就落后多少（正 = 身体转在脚前面）。
    st.lag[0] += bodyDelta;
    st.lag[1] += bodyDelta;
  }

  const startRad = Math.max(0, cfg.startDeg) * DEG;
  const maxRad = Math.max(startRad, Math.max(0, cfg.maxDeg) * DEG);

  // 1) clamp：落后超过上限就让脚被拖着转（宁可轻微滑，不许身体与脚反向）。
  for (let i = 0; i < 2; i++) {
    if (Math.abs(st.lag[i]) > maxRad) {
      st.lag[i] = Math.sign(st.lag[i]) * maxRad;
      st.clamped += 1;
    }
  }

  // 2) 碾转收尾：身体已经停住（连续 0.10s 没转）或者只是慢速对齐（< 90°/s），
  //    但还差一点没对齐 —— 不抬脚，
  //    按 `pivotDeg` 的角速度把落后角吃掉，脚掌在原地碾转。真人对付十几度就是这样：
  //    重心压在脚上拧一下，而不是抬起来重放。
  //    v9s.167 这里做的是「补一小步」，小角度来回拖时每次停顿都抬一次脚，用户读作
  //    「不停调脚步」。碾转没有离地，也就没有那种碎步感。
  //    噪声门 `PIVOT_MIN`：4~5° 的残差多半来自视线对齐时身体的微抖，碾它一下反而
  //    让脚尖在原地蹭（实测 15mm/帧）。那个量级看不出来，直接归零更干净。
  if (st.stillRun >= 0.10 && st.swing < 0) {
    const step = Math.max(0, cfg.pivotDeg) * DEG * dt;
    const dead = Math.max(PIVOT_MIN, step);
    for (let i = 0; i < 2; i++) {
      if (Math.abs(st.lag[i]) <= dead) st.lag[i] = 0;
      else st.lag[i] -= Math.sign(st.lag[i]) * step;
    }
  }

  // 3) 抬脚：落后超过 startDeg 才走。刚接管的一小段（`engageDeg` 死区）与碾转能
  //    覆盖的范围都不抬，避免「轻轻一拖就迈步」。
  if (st.swing < 0) {
    const order: number[] = Math.abs(st.lag[0]) >= Math.abs(st.lag[1]) ? [0, 1] : [1, 0];
    for (const i of order) {
      if (Math.abs(st.lag[i]) < startRad) continue;
      // 刚摆过的那只让一下：除非另一只也落后到该抬了（两脚轮流，别一条腿连迈两次）
      if (i === st.lastSwing && Math.abs(st.lag[1 - i]) >= startRad) continue;
      const recent = st.time - st.lastStepAt < Math.max(0, cfg.repeatSec);
      st.stepSec = recent
        ? Math.max(Math.max(0.02, cfg.minStepSec), st.stepSec * Math.max(0.1, cfg.speedUp))
        : Math.max(0.02, cfg.stepSec);
      st.swing = i;
      st.stepT = 0;
      st.lastStepAt = st.time;
      st.lastSwing = i;
      st.stepped += 1;
      st.fromX[i] = st.plantX[i];
      st.fromZ[i] = st.plantZ[i];
      break;
    }
  }

  // 4) 推进本次倒脚步：位置与朝向在 80% 处走完，最后 20% 只落不滑。
  const lift: [number, number] = [0, 0];
  let swingU = 0;
  if (st.swing >= 0) {
    const i = st.swing;
    const u0 = st.stepT;
    st.stepT = Math.min(1, st.stepT + dt / Math.max(1e-3, st.stepSec));
    const u = st.stepT;
    swingU = u;
    // 落后量按**剩余比例**消费：脚在空中，可以随手把它转到「身体现在朝的方向」，不需要
    // 只还「起步那一刻欠的账」。按差额消费的话，一步 0.18s 里身体又转掉 45°，脚落地时
    // 仍然差一整步 —— 实测左脚长期吊在 40°，永远差一点点够不到触发线，再也不抬了。
    const k0 = smooth(0, 0.8, u0);
    const k = smooth(0, 0.8, u);
    st.lag[i] = k >= 1 ? 0 : st.lag[i] * (1 - k) / Math.max(1e-6, 1 - k0);
    const want = localToWorld(input.bodyX, input.bodyZ, input.bodyYaw, st.localX[i], st.localZ[i]);
    st.plantX[i] = lerp(st.fromX[i], want.x, k);
    st.plantZ[i] = lerp(st.fromZ[i], want.z, k);
    // 抬脚包络：0→20% 抬起、75% 前保持、最后 25% 落下（与停步收步同一形状）。
    lift[i] = smooth(0, 0.2, u) * (1 - smooth(0.75, 1, u)) * Math.max(0, cfg.liftM);
    if (u >= 1) {
      st.lag[i] = 0;
      st.plantX[i] = want.x;
      st.plantZ[i] = want.z;
      lift[i] = 0;
      st.swing = -1;
      st.stepT = 0;
    }
  }

  // 5) 重心：抬脚期间压向支撑脚。没有它，转身就是「一个雕像在原地旋转」——
  //    真人会先把重心踩到支撑脚上，另一只才敢离地；落地后重心再回来。
  //    包络与抬脚同形（起抬即转移、落下前回中），幅度取半宽的 1/4 左右。
  let shift = 0;
  let sink = 0;
  if (st.swing >= 0) {
    const w = smooth(0, 0.2, swingU) * (1 - smooth(0.75, 1, swingU));
    // 摆动左脚（i=0）→ 重心压到右脚 → 身体局部 x 往右（负）
    const dir = st.swing === 0 ? -1 : 1;
    shift = dir * w * Math.max(0, cfg.shiftM);
    sink = w * Math.max(0, cfg.sinkM);
  }
  // 5.1) 平滑：快速转身时两步只隔 0.12~0.17s，包络会在两帧内从 −45mm 翻到 +45mm ——
  //      骨盆左右甩 9cm、约 3Hz，就是用户说的「抖得厉害」。低通之后快频只完成一部分
  //      转移（物理上也如此：那么短的时间重心根本来不及压过去），慢速单步几乎无损。
  const tau = Math.max(0, cfg.shiftSmoothSec ?? 0);
  if (tau > 1e-4) {
    const k = 1 - Math.exp(-dt / tau);
    st.shiftSm += (shift - st.shiftSm) * k;
    st.sinkSm += (sink - st.sinkSm) * k;
  } else {
    st.shiftSm = shift;
    st.sinkSm = sink;
  }
  shift = st.shiftSm;
  sink = st.sinkSm;

  // 6) 交还：脚已经正了、身体也停了、重心也回中了，就别再占着（占着会一直给 IK 满
  //    权重、压住落脚层）。目标本来就是「不动」，所以交还时画面不变。
  //    重心必须一起等：`shiftSm` 还在 30mm 时交还，骨盆一帧回中 —— 又是一次「抖」。
  if (Math.abs(st.lag[0]) < 0.5 * DEG && Math.abs(st.lag[1]) < 0.5 * DEG
    && st.stillRun > 0.15 && st.swing < 0
    && Math.abs(shift) < 0.004 && Math.abs(sink) < 0.002) {
    st.active = false;
    st.baseYaw = input.bodyYaw;
    st.shift = 0;
    st.sink = 0;
    st.shiftSm = 0;
    st.sinkSm = 0;
    return idle();
  }

  const yaws: [number, number] = [
    wrapAngle(input.bodyYaw + st.stance[0] - st.lag[0]),
    wrapAngle(input.bodyYaw + st.stance[1] - st.lag[1]),
  ];
  st.shift = shift;
  st.sink = sink;
  return {
    active: true,
    targets: [
      // `y` 是**相对本帧真实 FK 脚位的抬脚偏移**（0 = 不抬）。这个对象只在本函数与
      // `rig/foot-stage` 之间流转 —— 交给 `rig-ik` 之前会换算成绝对高度
      // （`footFk.y + 偏移`），因为 IK 的锚点口径与本函数拿到的脚位不是同一把尺子。
      //
      // 试过在这里直接给绝对高度：起点要么每帧重读 `footLast`（IK 后的值，正反馈，
      // 实测脚被顶到 84mm），要么锁存（起点锁在上一轮倒步的残高上，同样偏高）。
      // 换算放在 foot-stage 就没这个问题 —— 那里拿得到**IK 之前**的 FK 脚位。
      { x: st.plantX[0], z: st.plantZ[0], yaw: yaws[0], y: lift[0] },
      { x: st.plantX[1], z: st.plantZ[1], yaw: yaws[1], y: lift[1] },
    ],
    yaws,
    shift,
    sink,
    err: [st.lag[0], st.lag[1]],
    swing: st.swing,
    stepped: st.stepped,
    clamped: st.clamped,
    deferred: st.deferred,
  };
}
