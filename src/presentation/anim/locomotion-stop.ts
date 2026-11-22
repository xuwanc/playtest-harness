/**
 * `locomotion` 族 · 停步与接管（第二片，第一片是 `locomotion.ts`）
 *
 * ## 为什么分片
 *
 * 按**共享状态**分，不按层：这一片只装「停步那一刻锁定的东西」，步态相位与换向符号
 * 全在第一片 —— 分片不产生「一个值两个入口」（ADR-013 §1.1 反对的是按层拆）。
 * 与行数无关：项目的 300 行上限只作用于 `docs/**`（`check-docs.mjs`），源码不设行数限制。
 *
 * ## 在流水线上的位置
 *
 * `stepGait`（第一片）算出「这一帧想走多快、迈到哪」；这里决定「停不停、接管多少」：
 *
 *  · Core 的 `gaitPhase` 只在有位移时推进，松手后位移趋零 → 相位冻结，而 `solveGait`
 *    只要 `speed >= EPS` 就仍按该相位输出 —— 角色会「卡在最后一个跨步 pose」。
 *    这段在减速尾段接管：相位推进到最近的双脚并拢点、摆幅同步淡到 0。
 *  · 接管那一刻锁四样：相位区间、速度、步幅、**世界方向**（惯性按骨盆轴投影，
 *    不能每帧重取 velocity —— 尾段速度趋零、方向会漂）。
 *  · `frontLeft`（斜跨前脚）由停步相位决定，与 `solveStopInertia` 的 `leadLeft`
 *    同一判据；不一致会读成「收相结束时脚自己换了一次」。
 *  · `stepMoveTakeover` 是同一个「停步 vs 继续走」问题的反面：收招期身体还在动，
 *    要把腿淡回真实步态，否则脚被 IK 钉住、身体平移 = 下盘滑一段。
 */
import { leadFootIsRight, solveGait, stopBlendGate } from '../gait';
import type { GaitPose } from '../gait';
import { mixLowerGait } from '../program-anim';
import type { GaitDrive } from '../program-anim';
import type { AttackPoseViewConfig, CombatState, GaitViewConfig } from '../../core';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * 一次「减速停步 → 收相 → 站稳」的全过程。
 *
 * 这些量原先分三处平铺（收相进度、停步惯性脉冲、下盘偏转消化），之间只靠注释暗示
 * 「它们是同一次停步的不同阶段」。收成对象后阶段顺序看得见：
 *   1. 接管 —— `stopT` 从 -1 起走 0..1；`stopPhase0/stopPhaseEnd/stopSpeed0/stopStride0`
 *      是接管那一刻锁定的起点（相位区间、速度、步幅），之后全程按它插值；
 *   2. 定方向 —— `stopDirWX/WZ` 锁死停步瞬间的世界方向，惯性按骨盆轴投影；
 *   3. 消化 —— 收相结束后 `stopYawPhase` 走 'blend' → 'settled'，把下盘偏转系数压到 0；
 *   4. 回读 —— `lastStopStep/Shift/Dip`、`lastGaitSpeed` 是本帧输出（诊断 / 验收用）。
 * `last*` 前缀是「上一帧缓存」：停步门控要一帧延迟，否则会在段内抖动。
 *
 * 字段名保持原样：注释、smoke 验收与状态面板都按这些名字搜。
 */
export type StopSettleState = {
  /** <0 = 未接管；0..1 = 停步之后的时钟（跨 `stopBlendSec`）；=1 后保持，直到重新起跑 */
  stopT: number;
  /** 上一帧速度，用于区分「减速停步」与「低速巡航」（后者不该接管） */
  prevSpeed: number;
  /** 停步惯性的三个读数 —— v0.9.310 删除惯性后恒 0，面板与验收仍读它们 */
  lastStopStep: number;
  lastStopShift: number;
  lastStopDip: number;
  /** 本帧步态实际驱动速度（velocity + 击退冲量），供验收「被击退时下盘是否跟着动」 */
  lastGaitSpeed: number;
  // 'none'    正常移动，偏转目标系数 = 1
  // 'blend'   进入过停步，正在把系数平滑压到 0
  // 'settled' 已归零；保持 0 直到重新加速，防止 latRatio（方向比值）把偏转拉回来
  stopYawPhase: 'none' | 'blend' | 'settled';
  /** afterStop 模式：停步结束后的消化进度 */
  stopYawDrain: number;
  /** 本帧实际采用的偏转系数（诊断用） */
  lastStopYawFade: number;
  // 停步门控在本段之后才算完，淡出用上一帧的缓存状态（一帧延迟，指数平滑下无可见差）
  lastInStop: boolean;
  lastStopT: number;
  lastGateResume: boolean;
  lastSpeed: number;
  lastPrevSpeed: number;
  /**
   * 待机斜跨站姿里领先的是不是**右**腿：由当前（已冻结的）相位决定。
   * v0.9.372：原名 `frontLeft`，但 `footOffset(p) > 0` 对应的是 legR（右腿）在前。
   *
   * 注意这个字段从 v0.9.372 起**不再是站姿前脚的来源** —— `anim/posture.ts` 自己在
   * 吸附相位上解算并写 `PostureState.leadRight`。这里保留是因为 `frontLeft` 仍被
   * `StopSettleState` 的旧读法引用（诊断），删掉要连带改三处，不值当。
   */
  leadRight: boolean;
};

export function createStopSettleState(): StopSettleState {
  return {
    stopT: -1, prevSpeed: 0,
    lastStopStep: 0, lastStopShift: 0, lastStopDip: 0, lastGaitSpeed: 0,
    stopYawPhase: 'none', stopYawDrain: 0, lastStopYawFade: 1,
    lastInStop: false, lastStopT: -1, lastGateResume: false,
    lastSpeed: 0, lastPrevSpeed: 0,
    leadRight: true,
  };
}

/** 每帧输入。热路径上预分配一份、逐帧写字段（ADR-013 §1.2：不每帧 new）。 */
/** 每帧输入（移动接管）。与 `StopSettleInput` 分开：两段的输入不重叠。 */
export type MoveTakeoverInput = {
  dt: number;
  /** Core 的攻击阶段（`CombatState['phase']`）：active 不接管，windup 只部分接管 */
  phase: CombatState['phase'];
  inStop: boolean;
  /** 真实驱动速度（不是 Core 锁速后的 `speed` 参数） */
  realSpeed: number;
  realDrive: GaitDrive;
  cfg: AttackPoseViewConfig['moveTakeover'];
  gaitCfg: GaitViewConfig;
  moveSpeed: number;
  legLength: number;
  grounded: boolean;
  dirF: number;
  dirR: number;
  gaitPose: GaitPose;
};

export type StopSettleInput = {
  dt: number;
  attacking: boolean;
  speed: number;
  knockActive: boolean;
  /** v0.9.318 · 攻击期横向站距（米 / 脚），见 `GaitInput.stanceW` */
  stanceW?: number;
  /** 真实驱动（速度 / 相位 / 方向投影 / 步幅） */
  realDrive: GaitDrive;
  /** 本帧装配出来的驱动（攻击时是等效驱动；收相时只在没接管那一路用） */
  drive: GaitDrive;
  cfg: GaitViewConfig;
  /** 角色基准移速（门控按它的比例判定「已降到很低」） */
  moveSpeed: number;
  legLength: number;
  /** Core 的步态相位（有位移才推进；松手后它就是冻结的那个） */
  gaitPhase: number;
  /** Core 的步幅（接管时锁进 `stopStride0`） */
  stride: number;
  /** 世界速度：只在接管那一帧读，用来锁惯性的世界方向 */
  velX: number;
  velZ: number;
  grounded: boolean;
  /** 换向符号（平滑后），收相时与冻住的 `stopFwd` 同向 */
  dirF: number;
  dirR: number;
  /**
   * v0.9.306 · Core 的步态相位（每帧）。
   *
   * `gaitStandPhase` 打开时 Core 会自己把相位扫到并拢点 —— 那之后它就是这个模块的
   * **唯一**相位来源。本模块不再插值，否则双重扫相，脚会多走半步。
   */
  corePhase?: number;
  /** Core 是否正在（或已经）接管停步收相（`gaitStandT >= 0`） */
  coreStanding?: boolean;
};

/**
 * 停步门控（v0.9.310 重做）。
 *
 * 旧版在这里做三件事：把相位从冻结点扫到并拢点（`solveStopGait` 的 fade）、
 * 叠一层停步惯性（前脚踩出 + 身体前移 + 骨盆下沉）、再淡入待机斜跨。
 * 第一件已经交给 Core —— 停步相位改成**减速期预判**（`movement.ts` 第 11 步），
 * 停稳那一帧相位已经落在跨步极值上，表现层再插一次就是双重扫相（脚会多走半步）；
 * 第二件在实机里和「收相」叠在一起读作「停步时腿晃」，一并删掉 —— 停步只剩
 * 「Core 把相位推到一脚前一脚后」这一件事，跨步极值处两脚各在前后极限，
 * 本来就是真人停下时的站姿。
 *
 * 现在这里只保留**门控**：`inStop` 给下盘偏转消化（`stopYawFade`）与待机斜跨用，
 * `stopT` 是「停步之后过了多久」的时钟（0..1，跨 `stopBlendSec`），
 * `frontLeft` 是斜跨的前脚 —— 相位冻结后它是个常数，每帧跟着算也不会翻。
 *
 * @returns `inStop` 是否处在停步接管里；`plantPhase` 落脚 IK 要吃的相位
 *   （= Core 的相位，姿态与 IK 必须同源）
 */
export function stepStopSettle(
  st: StopSettleState,
  input: StopSettleInput,
): { inStop: boolean; plantPhase: number; gaitPose: GaitPose } {
  const { dt, attacking, speed, knockActive, drive, cfg, moveSpeed, legLength } = input;
  const stopSec = Math.max(0, cfg.stopBlendSec || 0);
  // 击退期间身体还在被推着走，不算停步
  // `stopEnabled = false` 是诊断总闸 —— 整套停步（含待机斜跨）一起跳过，
  // 停步直接冻结最后一步，用来对照「腿晃是不是这一段引起的」。
  const stopOn = stopSec > 0 && cfg.stopEnabled !== false
    && !attacking && !knockActive && input.grounded;
  const gate = stopBlendGate(speed, st.prevSpeed, moveSpeed, cfg.stopEnterRatio, cfg.stopExitRatio);
  if (!stopOn || gate.resume) {
    st.stopT = -1;
  } else if (st.stopT < 0 && gate.enter) {
    st.stopT = 0;
    st.stopYawDrain = 0;
  }
  const oldPrevSpeed = st.prevSpeed;
  st.prevSpeed = speed;
  const inStop = stopOn && st.stopT >= 0;
  if (inStop) {
    st.stopT = Math.min(1, st.stopT + dt / stopSec);
    // 斜跨前脚 = 停稳相位里更靠前的那只（= 最后踩出去的那只）
    st.leadRight = leadFootIsRight(input.corePhase ?? input.gaitPhase, cfg.plantLock);
  }

  if (inStop && st.stopYawPhase !== 'blend') {
    st.stopYawPhase = 'blend';
    st.stopYawDrain = 0;
  }
  // `stopT` 到 1 即视为停步结束（afterStop 模式从此处开始独立消化）
  st.lastInStop = inStop && st.stopT < 1;
  st.lastStopT = st.stopT;
  st.lastGateResume = gate.resume;
  st.lastSpeed = speed;
  st.lastPrevSpeed = oldPrevSpeed;

  // 惯性已删：停步不再推身体 / 前脚 / 骨盆，读数恒 0（诊断面板与验收仍读它们）
  st.lastStopStep = 0;
  st.lastStopShift = 0;
  st.lastStopDip = 0;

  // 姿态直接由真实驱动解算：速度趋零时 `solveGait` 的 amp / reach 自然归零，
  // 不需要第二套「收相淡出」。
  const gaitPose = solveGait({
    phase: drive.phase,
    speed: drive.speed,
    moveSpeed,
    localForward: drive.localForward,
    localRight: drive.localRight,
    dirF: input.dirF,
    dirR: input.dirR,
    legLength,
    stride: drive.stride ?? 0,
    grounded: input.grounded,
    stanceW: input.stanceW ?? 0,
  }, cfg);

  return { inStop, plantPhase: drive.phase, gaitPose };
}

/**
 * v9s.33 · 移动接管：收招期间腿要真的迈步。
 *
 * Core 在攻击全程保留 30% 自主移速，但攻击等效驱动在 `progress ≈ 1` 时相位冻结，
 * 腿停在收势姿态、脚被 IK 钉住 → 身体以 1.2 m/s 平移，读作「攻击结束后下盘滑一段」。
 * 这里按实际速度把腿部姿态淡回真实步态（相位 / 步幅都来自 Core 的真实位移）。
 * `active` 不接管（位移归 lunge），`windup` 只部分接管（保留蓄势跨步）。
 *
 * `sm` 进出不同速率（进 10/s、退 6/s、非攻击态 8/s 衰减）：进入要跟上、退出要不弹。
 *
 * @returns 新的 `sm`（调用方写回）与本帧下盘姿态（未接管时原样返回）
 */
export function stepMoveTakeover(sm: number, input: MoveTakeoverInput): { sm: number; gaitPose: GaitPose } {
  const { dt, phase, inStop } = input;
  let gaitPose = input.gaitPose;
  const takeover = input.cfg;
  let next = sm;
  if (takeover && !inStop) {
    const cap = phase === 'windup' ? takeover.windup
      : phase === 'recovery' ? takeover.recovery
        : phase === 'settle' ? takeover.settle
          : 0; // active / idle：不接管
    const span = Math.max(0.05, takeover.full - takeover.speed);
    const ramp = clamp((input.realSpeed - takeover.speed) / span, 0, 1);
    const target = clamp(cap, 0, 1) * ramp;
    const rate = target > next ? 10 : 6;
    next = clamp(next + (target - next) * (1 - Math.exp(-rate * dt)), 0, 1);
  } else if (inStop) {
    next = 0;
  } else {
    next = clamp(next * Math.exp(-8 * dt), 0, 1);
  }
  if (next > 0.001 && !inStop) {
    const realPose = solveGait({
      phase: input.realDrive.phase,
      speed: input.realDrive.speed,
      moveSpeed: input.moveSpeed,
      localForward: input.realDrive.localForward,
      localRight: input.realDrive.localRight,
      // v9s.43：与主步态共用同一组驱动符，接管混合时不会因符号不同而互相对冲
      dirF: input.dirF,
      dirR: input.dirR,
      legLength: input.legLength,
      stride: input.realDrive.stride ?? 0,
      grounded: input.grounded,
    }, input.gaitCfg);
    gaitPose = mixLowerGait(gaitPose, realPose, next);
  }
  return { sm: next, gaitPose };
}
