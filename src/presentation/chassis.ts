/**
 * 底盘朝向的「记忆」（S1）—— 下盘在世界里朝哪，与身体差多少。
 *
 * ## 它要解决的问题
 *
 * `hipYaw` 是**速度侧向占比的纯函数**：身体一转，下盘同帧跟过去。于是「身体转了、腿没
 * 跟上」的落差全由**膝关节**吃 —— 实测停步转身 150° 时膝偏航峰 18°、脚掌在世界里落后
 * 28° 才抬一次脚。真人反过来：腰吃 30~40°，膝只吃几度。这里把那一笔从膝挪到腰。
 *
 * ## 规则（用户 2026-11-20 定稿）
 *
 * | 状态 | 行为 |
 * | --- | --- |
 * | 移动 | 以 `MOVE_RATE_DEG` 追 `bodyYaw` |
 * | 静止 + 原地转身（turn-in-place）active | **跟着同速转**（落后量不变），转身后追平 |
 * | 静止 + 无转身 + 落后 < `DRAG_LAG_DEG` | **冻结**（半步不动）。上半身自己转，脚不动 |
 * | 静止 + 落后 ≥ `DRAG_LAG_DEG` | 追（v0.9.371 补的口，见下） |
 * | 任意状态 | 落后量夹在 ±`MAX_LAG_DEG`，超出部分把底盘拖着走 |
 *
 * ## v0.9.371：静止慢转的死角
 *
 * 上面那张表原来只有「移动 / 转身 / 其余冻结」三行，漏了一种真实操作：**缓慢拖朝向**
 * （鼠标拖、摇杆小角度拨）。这时 `bodyYaw` 以 7/s 慢慢追 `facing`，两者夹角一直只有
 * 3~5°，远够不到 `turnInPlace.triggerDeg = 50` —— 转身不触发，底盘就一直冻结，
 * 落后量单调累积到 45° 卡死，腰永久拧着（实测 30°/s 拖 100°，第 190 帧仍 −45°）。
 *
 * 补法是给底盘**自己的**一个阈值：落后超过 `DRAG_LAG_DEG` 就开始追，追到
 * `SETTLE_DEG` 再停。缓慢拖于是变成「身体先转 20°、腿跟一步」，节奏和原地转身一致；
 * 移动 / 转身两条主路径完全不受影响（它们在 `DRAG_LAG_DEG` 之前就已经置闩）。
 *
 * 三句对应关系：移动时向朝向平滑 / 静止时保持当前朝向 / 转身时在一个周期里随动画转。
 *
 * 冻结是「这一帧不去拉远处的身体」，不是「什么也不做」。玩家真的转了大角度、又没触发
 * 原地转身时（拖朝向 / 锁定切换），落后会顶到 `MAX_LAG_DEG`，超出部分开始把底盘拖着
 * 走 —— `turnFeet` 看到「下盘在转、脚没动」，才抬脚去追。
 *
 * ## 为什么这一版能过慢放对拍
 *
 * 全部是**线性限速**（`rate · dt`），没有「每帧最多欠 X 度」这类 per-frame 常量，
 * 因此整帧推进与逐 1/60 子步推进等价 —— 慢放只会把同一条轨迹拉长，不会改形状。
 * 上一版（`hold` + 硬夹）撞 `v9s45` 差 2.29° 的原因就在这里：夹取的阈值是每帧常量。
 *
 * ## 为什么记「落后」而不是直接记底盘世界 yaw
 *
 * 因为**站姿偏航**（`idleStance.hipYaw = 9.2°` 的斜跨）不是落后量。它与身体朝向无关，
 * 停步时也不会消散。若把底盘 yaw 直接冻结，停稳后骨盆会永久歪着 9.2°；记落后量就不会
 * 碰到它 —— 落后只由 `bodyYaw` 的变化驱动，站姿那笔在别处叠加。
 *
 * 纯函数 + 显式状态，不依赖 THREE，可独立单测。
 */

const DEG = Math.PI / 180;

/** 移动时底盘追身体的角速度（°/s）。身体 7/s 指数追手，峰值约 200°/s，这里留一倍余量。 */
export const MOVE_RATE_DEG = 360;
/**
 * 原地转身时底盘追身体的角速度（°/s）。
 *
 * `turnInPlace.turnRateDeg = 260`，这里给 180 —— 故意慢一截，转身才有「腰带着腿转」的
 * 过程，而不是整个人一起刚性转过去。差值就是 `turnFeet` 抬脚的依据。
 */
export const TURN_RATE_DEG = 180;
/**
 * 落后上限（°）。超过它，底盘被身体硬拖着走 —— 下盘相对身体的角度不再增长，
 * 剩下的差额全部变成**迈步**（`turnFeet` 的触发源）。
 *
 * 45° 是腰能承受的扭转：`chestYawScale = 0.6` 只能反转 60%，再多上半身就跟着歪。
 */
export const MAX_LAG_DEG = 45;
/** 判定「追上了」的阈值（°）：小于它就算贴合，闩复位、回到冻结。 */
export const SETTLE_DEG = 0.5;
/**
 * 静止时「落后多少才值得追」（°）。v0.9.371 补的口。
 *
 * 20° 的取法：它是 `MAX_LAG_DEG` 的 44%，也是 `turnInPlace.triggerDeg`（50°）的 40%。
 * 再小会把「站着看侧面」也变成连续跟随（失去冻结的意义）；再大则一次追的跨度太大，
 * 腿会明显「顿一下才跟上」。
 */
export const DRAG_LAG_DEG = 20;
/**
 * 「身体自己在急转」的角速度门（°/s）。
 *
 * 除了 `turnInPlace.phase === 'active'`，还有一种真实情况：Core 为了「按后退」把身体
 * 直接转过去（实测 5 步 / 180°，`orientation` 里的 `limitTurn`）。这时候底盘若不跟上，
 * 速度在腿坐标系里会先「后」再「前」，`dirF` 走 V 形（并两次腿，v9s.43 的原始 bug）。
 *
 * 慢转（看侧面 / 瞄一下，通常 < 40°/s）不受影响 —— 那正是「静止时底盘不动」要保的。
 */
export const FAST_TURN_DEG = 90;

export type ChassisLagState = {
  /** 身体转了、底盘还没跟上的角度（rad）。正 = 身体往 +Yaw 转了，底盘落后 */
  lag: number;
  /** 本帧是否处于「冻结」（诊断 / 调试面板） */
  held: boolean;
  /**
   * 是否正在「追」。进入条件：移动，或原地转身 active；
   * 退出条件：**追上**（|lag| ≤ `SETTLE_DEG`）且既没移动也没转身。
   *
   * 这个闩存的是「追上了再次静止」那半句：原地转身结束时落后往往还剩 20~30°，
   * 若当场冻结，腰就永久歪着。闩住之后继续追到 0，然后才回到静止。
   */
  following: boolean;
};

export function createChassisLag(): ChassisLagState {
  return { lag: 0, held: false, following: false };
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export type ChassisLagInput = {
  /** 本帧身体转了多少（rad，已 wrap 到 ±π） */
  bodyDelta: number;
  /** 本帧是否在移动（由调用方按速度判定，口径与步态一致） */
  moving: boolean;
  /** 本帧原地转身是否 active */
  turning: boolean;
  dt: number;
  /** 缺省 `MOVE_RATE_DEG` / `TURN_RATE_DEG` / `MAX_LAG_DEG` / `FAST_TURN_DEG` / `DRAG_LAG_DEG`（A/B 用） */
  moveRateDeg?: number;
  turnRateDeg?: number;
  maxLagDeg?: number;
  fastTurnDeg?: number;
  /** v0.9.371：静止时落后多少就开始追（°）。0 = 关掉这个口，精确回到旧的三行规则 */
  dragLagDeg?: number;
};

/**
 * 推进一帧落后量。返回**本帧底盘应当相对身体偏转多少**（rad，负 = 往回拧）。
 *
 * 调用方把它叠到 `hipYaw` 的**目标**上，再夹到 `hipYawMaxDeg` —— 叠目标而不是叠状态，
 * 是因为 `hipYaw` 本身就是带平滑的状态量，两处各平滑一次会变成二阶（起步迟钝）。
 */
export function stepChassisLag(st: ChassisLagState, inp: ChassisLagInput): number {
  const dt = Math.max(0, inp.dt);
  // 低帧 / 慢放：一帧跨好几步。**必须切成 1/60 子步**，否则「每帧最多追 rate·dt」
  // 与「欠账被一次清零」的浪费量随帧长变 —— 实测整帧推进与常速轨迹差 13.1°。
  //
  // 残余差异是原理性的：帧内 `bodyYaw` 的真实路径表现层看不见，只能假设匀速。
  // 需要与下游（`hipYaw` 平滑）逐位一致时用 `stepChassisOnce` 自己切（见 lower-stage）。
  const n = Math.max(1, Math.round(dt / (1 / 60)));
  for (let i = 0; i < n; i++) {
    stepChassisOnce(st, { ...inp, bodyDelta: inp.bodyDelta / n, dt: dt / n });
  }
  return -st.lag;
}

/**
 * 单步子版本：`bodyDelta` / `dt` 都已是这一子步的量。
 *
 * 单独导出是因为下游还有一层一阶平滑（`hipYaw`）：只切这里、不切那里，低帧率下
 * 两层的时间常数各自离散化，误差照样放大（实测 13° 里大部分来自**平滑那一层**，
 * 不在本函数）。调用方要把两支放进同一个子步循环。
 */
export function stepChassisOnce(st: ChassisLagState, inp: ChassisLagInput): void {
  const dt = Math.max(0, inp.dt);
  // 身体转了、底盘没跟 —— 落后先记账
  st.lag = wrap(st.lag + inp.bodyDelta);

  const moveRate = inp.moveRateDeg ?? MOVE_RATE_DEG;
  const turnRate = inp.turnRateDeg ?? TURN_RATE_DEG;
  // 「在转身」= 状态机 active，**或**身体自己在急转（Core 为换向直接甩 180°）
  const bodyRateDeg = dt > 1e-9 ? Math.abs(inp.bodyDelta) / dt / DEG : 0;
  const turning = inp.turning || bodyRateDeg > (inp.fastTurnDeg ?? FAST_TURN_DEG);
  // 进入「追」的三条路：移动 / 转身 / **落后量自己够大了**（v0.9.371）。
  // 第三条只服务于「静止 + 缓慢拖」：那种情形下前两条永远不成立（夹角到不了
  // `triggerDeg`，角速度到不了 `FAST_TURN_DEG`），没有它落后就会一路长到 45° 卡死。
  const dragLag = Math.max(0, inp.dragLagDeg ?? DRAG_LAG_DEG) * DEG;
  if (inp.moving || turning || (dragLag > 0 && Math.abs(st.lag) >= dragLag)) st.following = true;

  if (st.following && dt > 0) {
    // 追速取 `max(档位, 身体自己的角速度)` —— 底盘**绝不因为身体转得快而额外落后**。
    //
    // 只给固定档位（移动 360 / 转身 180）时，Core 换向那一下会甩到 500~600°/s，
    // 落后一路顶到 45°；腿的方向与速度脱节，`dirF` 先「后」再「前」走一个 V
    // （实测 +1 → −1 → +1，穿 0 两次 = 并两次腿，v9s.43 的原始 bug）。
    // 取 max 之后落后只由**历史**留下（转身前就欠着的），不会在转的当下继续拉大。
    const baseRate = inp.moving ? moveRate : turnRate;
    const rateDeg = Math.max(baseRate, bodyRateDeg);
    const step = rateDeg * DEG * dt;
    // 限速收敛：一步最多追 `rate·dt`，不越过目标（`clamp` 自带不过冲）。
    st.lag -= clamp(st.lag, -step, step);
    if (!inp.moving && !turning && Math.abs(st.lag) <= SETTLE_DEG * DEG) {
      st.lag = 0;
      st.following = false;
    }
  }

  // 超过上限：**钳住，允许滑动** —— 底盘被身体拖着走，差额转成迈步。
  const maxLag = Math.max(0, inp.maxLagDeg ?? MAX_LAG_DEG) * DEG;
  st.lag = clamp(st.lag, -maxLag, maxLag);
  st.held = !st.following;
}
