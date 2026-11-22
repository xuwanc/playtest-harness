/**
 * 下盘的跨帧运动状态（`1.0 lower` 那一层自己拥有的 13 个 `let`）。
 *
 * ## 为什么要有这个文件
 *
 * 这 13 个量原来散在 `voxel-rig.ts` 的「逐帧状态」段里，各自一行注释。
 * 它们有一个共同点：**写的人只有一个**（`1.0 lower` 的几段），读的人分布在
 * 上层（惯性倾斜、诊断读数、挂点约束的目标朝向）。搬层的时候，散落的 `let`
 * 无法越过文件边界 —— 能越过去的只有对象。
 *
 * 把它们收进一个对象，等于把「这一层的状态边界」写成可执行的东西：
 * 新加一个下盘跨帧量，必须落到本文件的类型里；否则它只能待在组合根。
 *
 * ## 谁写、谁读
 *
 * | 字段 | 写 | 读 |
 * | --- | --- | --- |
 * | `prevVx/Vz/prevBodyYaw/prevInitialized` | `stepAttackLayer` 帧尾 | 同函数帧首（差分加速度 / 角速度） |
 * | `smoothAx/smoothAz` | 同上（世界空间 LPF） | 同上；诊断 `inertiaDebug()` |
 * | `leanForward/leanSide` | 同上 | `1.5 inertia` 的躯干倾角；诊断 |
 * | `sideD/sideE/sideCohesion` | 同上（按 `sideCohesionSmoothing` 低通） | `1.5 inertia` 的倾角分配；诊断 `lean()` |
 * | `crouchSmooth` | `stepLowerOffsets` | `stepArmedIdle`（**上一帧**的值，差一帧对 0.2s 过渡无感） |
 * | `hipYaw` | `stepStopYawDigest` | 步态投影基准、侧移踉跄的局部轴、脊柱层 |
 * | `lastGaitYaw` | `stepGait` | 诊断 `gaitDebug().gaitYaw` |
 * | `lastHipYawTarget` | `stepStopYawDigest` | 诊断 `gaitDebug().hipYawTarget` |
 * | `spinBlend` | `stepStopYawDigest` | 诊断 `gaitDebug().spin` |
 *
 * 两条不变量（改结构时最容易踩）：
 *
 * 1. **它们都是「本帧写、下一帧读」**，没有一个是「本帧内先写后读」——
 *    所以搬运时不能在函数之间调换顺序，也不能在帧首清零（清零 = 每帧都当首帧）。
 * 2. `crouchSmooth` 的读者比写者早一步（`stepArmedIdle` 排在 `stepLowerOffsets` 之前），
 *    这是**有意**的：那一层只拿它当「移动量」，一帧延迟在 0.2s 的过渡里看不出来，
 *    换成同帧读会让两段形成环（站姿 → 下蹲 → 站姿）。
 */

export type LowerMotion = {
  /** 移动下沉权重的平滑状态（0 = 站住，1 = 走起来）。见 `anim/pelvis-drop.ts` 的形状 */
  crouchSmooth: number;
  /** 上一帧速度 / 朝向（差分出加速度与角速度） */
  prevVx: number;
  prevVz: number;
  prevBodyYaw: number;
  /** 首帧用当前值初始化，避免 (v−0)/dt 的假脉冲 */
  prevInitialized: boolean;
  /** 世界空间平滑加速度矢量（惯性本体，与 `bodyYaw` 解耦） */
  smoothAx: number;
  smoothAz: number;
  /** 惯性倾角（rad）：前倾 / 侧倾。落点在上半身与骨盆两处 */
  leanForward: number;
  leanSide: number;
  /**
   * v0.9.381 · 侧倾的**稳态分量**（`LPF(leanSide)`，rad）。
   *
   * 与 `leanSide` 的差就是波动分量：左右晃时 `sideD≈0`、过弯时 `sideD≈leanSide`。
   * 两者再各取一次低通包络，比值就是共线度 `sideCohesion`。
   */
  sideD: number;
  /** v0.9.381 · 侧倾**波动分量**的平滑包络（`LPF(|leanSide − sideD|)`，rad，>= 0） */
  sideE: number;
  /**
   * v0.9.381 · 共线度 0..1（`|sideD| / (|sideD| + sideE)`）：0 = 左右晃（腰上折），
   * 1 = 连续一个方向转（支撑点→骨盆→上身共线）。喂给 `solveInertiaPose` 分配倾角。
   */
  sideCohesion: number;
  /** 下盘朝移动方向的连续偏航（rad，平滑后）。腿挂在它下面 */
  hipYaw: number;
  /** `bodyYaw + hipYaw`：本帧步态投影基准（诊断） */
  lastGaitYaw: number;
  /**
   * v0.9.367 · **底盘朝向**（世界量，rad）：下盘在世界里实际指向哪。
   *
   * 今天它恒等于 `bodyYaw + hipYaw` —— 也就是说下盘与身体之间**没有记忆**：
   * `hipYaw` 是「速度的侧向占比」的纯函数，身体一转，下盘同帧就跟过去。
   * 这个字段现在只是把那个隐式量叫出名字（`lastGaitYaw` 是它的诊断别名），
   * 等到 S1 让它自己积分（移动时平滑追 `bodyYaw` / 静止冻结 / 转身按步态相位分摊），
   * `hipYaw` 再反过来由 `wrapAngle(chassisYaw − bodyYaw)` 派生。
   *
   * 与 `hipYaw` 一样是**连续量、不 wrap**：`hipYaw` 的整条链路刻意没有 `atan2`，
   * 这里跟在后面，跨界由读者自己 wrap。
   */
  chassisYaw: number;
  /** v0.9.369 · 本帧底盘相对身体的落后量（rad，正 = 底盘落在身体后面）。诊断 / A/B 用 */
  chassisOff: number;
  /** v0.9.369 · 上一帧的 `bodyYaw`（落后量的差分基准） */
  lagBodyYaw: number;
  /** v0.9.369 · 本帧底盘是否处于「冻结」（静止 + 无转身） */
  chassisHeld: boolean;
  /** v0.9.369 · 落后量的差分基准已对齐（首帧不把 `bodyYaw ≠ 0` 记成一次转身） */
  chassisInit: boolean;
  /** `hipYaw` 的目标值（诊断：目标若在几十毫秒内扫过上百毫秒，观感就是「下盘晃一下」） */
  lastHipYawTarget: number;
  /** 转身闸门的一阶状态（0..1） */
  spinBlend: number;
  /** 本帧原地转身踏步脉冲强度（诊断 `gaitDebug().turnStep`） */
  lastTurnStep: number;
  /**
   * 本帧起步窗口的产出（`inStart` / `gain`）。
   *
   * 整体**重新赋值**（不是逐字段改），所以它必须住在状态对象里而不是被 deps 捕获 ——
   * 捕获的是旧对象的引用，赋值之后外部读到的还是上一帧那份。
   */
  startWin: { inStart: boolean; gain: number };
};

export function createLowerMotion(): LowerMotion {
  return {
    crouchSmooth: 0,
    prevVx: 0, prevVz: 0, prevBodyYaw: 0, prevInitialized: false,
    smoothAx: 0, smoothAz: 0,
    leanForward: 0, leanSide: 0,
    sideD: 0, sideE: 0, sideCohesion: 0,
    hipYaw: 0, lastGaitYaw: 0, chassisYaw: 0, chassisOff: 0, lagBodyYaw: 0, chassisHeld: false,
    lastHipYawTarget: 0, spinBlend: 0, chassisInit: false,
    lastTurnStep: 0, startWin: { inStart: false, gain: 1 },
  };
}

/**
 * 帧时钟：不传 `coreTime` 时（单测）用本地累加，`lastNow` 是诊断读数。
 *
 * 它不是下盘专有的（跳跃 / 落地脉冲也读），所以单列 —— 放进 `LowerMotion`
 * 会让「下盘状态」这个说法多一个不属于它的字段。
 */
export type LowerClock = {
  /** 本地时间累加器（仅在 `coreTime === undefined` 时使用） */
  localTime: number;
  /** 本帧使用的 Core 时间（诊断 `remaining` 用） */
  lastNow: number;
};

export function createLowerClock(): LowerClock {
  return { localTime: 0, lastNow: 0 };
}
