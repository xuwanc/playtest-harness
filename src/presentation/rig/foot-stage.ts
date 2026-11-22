/**
 * 足 IK 流水线（`4.00 ~ 4.06`）—— v0.9.340 从 `voxel-rig.ts` 抽出。
 *
 * 这一段是「脚钉在世界里」的全部实现：测真实速度 → 决定脚归谁（转身 / 落脚）
 * → 重心转移 → 解 IK → 记录 IK 之后的位置 → 下盘所有权影子 → 抬踝 → 锁脚掌朝向。
 * 每段一个 `step*` 函数（v0.9.338 拆的），顺序由 `run` 里的调用表表达。
 *
 * ## 为什么搬得出来
 *
 * 它看起来在读写一整个骨架，但**跨帧状态**只有两类：
 *  - 脚位缓冲（`footFk` / `footAfterIk` / `footLast` …）—— 同一帧内写、下一帧读；
 *  - 二十来个诊断标量（`lastPlant*` / `lastIK` …）—— 只被 `gaitDebug()` 读。
 *
 * 两类都是「这一条流水线的私有状态」，收进 `FootStageState` 之后就不必再藏在
 * 组合根的闭包里。外部依赖随之显式化：deps 的四个分组就是它的依赖清单。
 *
 * ## 谁不在这里
 *
 * `stepFootIKPrep`（4.0 之前的踝复位 / 落盘）留在组合根 —— 它写的是**骨骼基准表**
 * 与姿态缓冲的一致性，属于「3.x 收尾」而不是脚的世界锚定。`stepFrameTail`
 * （平衡 / 呼吸 / 脊柱守卫 / 武器收纳）也不在这里：它横跨脊柱与武器两条线，
 * 由 `callFrameTail` 回调注入，位置不变。
 */

import * as THREE from 'three';
import { wrapAngle } from '../../core';
import type { FrameBoard } from '../anim/frame-board';
import type { FootDbg, FootPlant, FootPlantResult } from '../foot-plant';
import { arbitrateFoot } from './foot-owner';
import type { FootOwner } from './foot-owner';
import { stepLowerOwner } from './lower-owner';
import type { LowerOwnerState } from './lower-owner';
import { updateTurnFeet } from '../turn-feet';
import type { TurnFeetOutput, TurnFeetState } from '../turn-feet';
import { updateContact } from '../contact';
import type { ContactConfig, ContactState } from '../contact';
import { applyFootIK } from '../rig-ik';
import type { IKBase, IKDiagnostics, IKLimb } from '../rig-ik';
import { EMPTY_IK_DIAGNOSTICS } from '../rig-ik';
import type { GaitDriveState } from '../program-anim';
import type { StopSettleState } from '../anim/locomotion-stop';
import type { CombatLayerState } from '../anim/combat';
import type { LowerMotion } from './lower-motion';
import type { PostureBase } from '../rig-base';
import type { GaitViewConfig, IKViewConfig, TurnFeetConfig } from '../../core';
import { addPelvisY, pelvisDropBudget } from './apply';
import type { PelvisAccum, PelvisNodes } from './apply';

/** 足 IK 层要用的「上一段的产出 + 两个纯函数」。
 *  打包成一个对象，是为了让 18 段不再出现 14 个位置参数（同名相邻参数极易传反）。 */
export interface FootIKCtx {
  ikBase: IKBase; ikCfg: IKViewConfig;
  kneeYawOf: (cfgTf: TurnFeetConfig, footYaw: number, bodyYaw: number) => number;
  fsc: IKViewConfig['footSwing'];
}

/**
 * 这一条流水线的跨帧状态。
 *
 * 字段名沿用搬出前的局部名（`lastPlantW` 而不是 `plantWeight`）：诊断读数的键名
 * 已经在调试面板 / 测试里用了几十个版本，改名只会制造一次无声的错位。
 */
export type FootStageState = {
  // ---- 4.00 真实速度 ----
  prevBodyX: number;
  prevBodyZ: number;
  prevBodyInit: boolean;
  /** 本帧真实速度（m/s），`gaitDebug().spNow` 读它 */
  lastSpNow: number;

  // ---- 4.01 站桩转身 ----
  /** 下一帧起锚用的「IK 之后」脚位是否有效 */
  footLastValid: boolean;
  /** 上一帧本层是否在锁脚掌朝向（交还帧要撤销那一笔） */
  tfWasActive: boolean;
  lastTurnFeet: TurnFeetOutput | null;

  // ---- 落脚裁决读数 ----
  lastPlantActive: boolean;
  lastFootOwner: FootOwner;
  lastFootContested: boolean;
  lastPlantStopping: boolean;
  lastPlantW: number;
  lastPlantWR: number;
  lastPlantWL: number;
  lastPlantSlip: number;
  lastPlantSlipMax: number;
  lastPlantPhase: number;
  lastPlantStride: number;
  lastPlantTarget: Array<[number, number]>;
  lastPlantReach: [number, number];
  lastPlantStepOut: [boolean, boolean];
  lastFootDbg: FootDbg[];

  // ---- IK 读数 ----
  lastIK: IKDiagnostics;
  lastKneeYaw: [number, number];
  /**
   * v0.9.388 · 「脚目标这一帧动了多少」（米，世界水平；`-1` = 本帧无目标 / 无参照）。
   *
   * 这是 A3（`ikCfg` 三变体）与「接触状态机接管相位」两条债**共缺的那个量**：
   * 前者替求解器判断「脚在不在挪」，后者要判「这只脚该不该被钉住」，而全仓没有
   * 一处算过「目标相对上一帧走了多远」。先只读、不进任何分支，用来量现判定误判多少帧。
   *
   * 口径：水平位移。`FootTarget.y` 是「相对本帧真实 FK 脚位的抬脚偏移」，plant 在
   * 非抬脚帧还会把它置 `undefined`，与 turn 的 `y` 混在一起算 3D 距离会串口径。
   */
  ikTargetDelta: [number, number];
  /** 上一帧目标（`x, z` 展开，避免热路径分配） */
  ikTargetPrev: [number, number, number, number];
  /** 该脚上一帧是否有目标（首帧没有参照，delta 记 −1） */
  ikTargetPrevValid: [boolean, boolean];
  /** 本帧转身是否接管（A3 的 `turnActive` 那一支，诊断用） */
  lastTfActive: boolean;
  /**
   * `footAfterIk` 本帧是否刷新过。
   *
   * 那个缓冲只在「本层接管 or 转身配置开着」时更新，其余帧留在上一次的值 ——
   * 读它的人（脚位诊断、`legHeightDebug().ikY`）分不清「脚就在这里」与「这是一秒前
   * 的脚」。角色走过 1m 之后，陈旧值会读成一个 1m 的瞬移。
   */
  footAfterIkFresh: boolean;

  // ---- 每帧复用的取值缓冲 ----
  footFk: THREE.Vector3[];
  hipWorld: THREE.Vector3[];
  footAfterIk: THREE.Vector3[];
  footLast: THREE.Vector3[];
  footYawLast: number[];
  ankleNeutral: THREE.Quaternion[];
  turnQ: THREE.Quaternion;
  turnV: THREE.Vector3;
  turnP: THREE.Quaternion;
  turnD: THREE.Quaternion;
};

export type FootStageDeps = {
  bones: {
    root: THREE.Object3D;
    legR: any;
    legL: any;
    /** 真实节点（`poseOf(...).real`）：脚下盘 IK / 落点按世界矩阵算 */
    pelvisReal: THREE.Group;
    lowerReal: THREE.Group;
    /** 构造期腿长（米） */
    legLength: number;
  };
  pelvis: {
    /** 语义累加器（`createPelvisAccum(hipsP)`）：写骨盆位移必须排在混合之前 */
    acc: PelvisAccum;
    nodes: PelvisNodes;
  };
  states: {
    footPlant: FootPlant;
    turnFeet: TurnFeetState;
    pelvisDropState: { v: number };
    contactS: ContactState;
    contactCfg: ContactConfig;
    lowerOwnerS: LowerOwnerState;
    driveS: GaitDriveState;
    stopS: StopSettleState;
    combatS: CombatLayerState;
    motion: LowerMotion;
  };
  cfg: {
    gaitCfg: GaitViewConfig;
    moveSpeed: number;
    kneeSink: number;
    posture: PostureBase | undefined;
  };
  io: {
    commitPose: () => void;
    flushPelvis: (nodes: PelvisNodes, acc: PelvisAccum) => void;
    /** 层边界：提交 + 打点（solo 时抛 `SOLO_STOP`） */
    mark: (id: string) => void;
    /** IK 之后把腿的修正回读进语义槽 */
    pullLegsFromBones: () => void;
    fitLowerLeg: (leg: any, legScale: number, lift: number) => void;
    /** 姿态缓冲（`pose.syncFromReal()` 把真实节点回读进缓冲） */
    pose: { syncFromReal: () => void };
    /** 本帧的拉伸量（`2.9 stretch` 每帧整体重算，所以要 getter 而不是快照） */
    getStretch: () => { leg: number };
    /** 5 ~ 6.5 段（平衡 / 呼吸 / 脊柱守卫 / 武器收纳），仍在组合根 */
    callFrameTail: (f: FrameBoard) => void;
  };
};

/** `Y` 轴常量（绕世界 Y 加偏航增量用） */
const Y_AXIS = new THREE.Vector3(0, 1, 0);

export function createFootStage(d: FootStageDeps) {
  const { root, legR, legL, pelvisReal, lowerReal, legLength } = d.bones;
  const { acc: pelvisAccum, nodes: pelvisOffsetNodes } = d.pelvis;
  const {
    footPlant, turnFeet, pelvisDropState, contactS, contactCfg,
    lowerOwnerS, driveS, stopS, combatS, motion,
  } = d.states;
  const { gaitCfg, moveSpeed, kneeSink, posture } = d.cfg;
  const { commitPose, flushPelvis, mark, pullLegsFromBones, fitLowerLeg, pose, getStretch, callFrameTail } = d.io;

  const st: FootStageState = {
    prevBodyX: 0, prevBodyZ: 0, prevBodyInit: false, lastSpNow: 0,

    footLastValid: false, tfWasActive: false, lastTurnFeet: null,

    lastPlantActive: false, lastFootOwner: 'none', lastFootContested: false,
    lastPlantStopping: false, lastPlantW: 0, lastPlantWR: 0, lastPlantWL: 0,
    lastPlantSlip: 0, lastPlantSlipMax: 0, lastPlantPhase: 0, lastPlantStride: 0,
    lastPlantTarget: [[0, 0], [0, 0]],
    lastPlantReach: [0, 0],
    lastPlantStepOut: [false, false],
    lastFootDbg: [0, 1].map(() => ({
      anchorX: 0, anchorY: 0, anchorZ: 0, targetX: 0, targetY: 0, targetZ: 0, stepX: 0, stepZ: 0, stepU: 0,
      settleU: 0, grip: false, armed: false, planted: false, stance: false, weight: 0, back: 0,
      owner: 'plant', contact: 'plant', holdW: 0, holdDip: 0, holdDev: 0,
    })),

    lastIK: { ...EMPTY_IK_DIAGNOSTICS },
    lastKneeYaw: [0, 0],
    ikTargetDelta: [-1, -1],
    ikTargetPrev: [0, 0, 0, 0],
    ikTargetPrevValid: [false, false],
    lastTfActive: false,
    footAfterIkFresh: false,

    footFk: [new THREE.Vector3(), new THREE.Vector3()],
    hipWorld: [new THREE.Vector3(), new THREE.Vector3()],
    footAfterIk: [new THREE.Vector3(), new THREE.Vector3()],
    footLast: [new THREE.Vector3(), new THREE.Vector3()],
    footYawLast: [0, 0],
    ankleNeutral: [new THREE.Quaternion(), new THREE.Quaternion()],
    turnQ: new THREE.Quaternion(),
    turnV: new THREE.Vector3(),
    turnP: new THREE.Quaternion(),
    turnD: new THREE.Quaternion(),
  };

  /**
   * v9s.167 · 脚掌在世界里的朝向。取「脚掌局部 +Z 的投影」，语义就是「脚尖朝哪」——
   * 不用四元数反解欧拉：站姿脚上带 4~5° 的侧倾，那种公式对带 roll 的朝向会串扰。
   */
  const footYawOf = (ankle: THREE.Object3D): number => {
    ankle.getWorldQuaternion(st.turnQ);
    st.turnV.set(0, 0, 1).applyQuaternion(st.turnQ);
    return Math.atan2(st.turnV.x, st.turnV.z);
  };

  const ikLimbs: IKLimb[] = [legR, legL].map((leg: any) => ({
    root: leg.root,
    joint: leg.joint,
    tip: leg.tip,
    ankle: leg.ankle,
    // 构造长：只作「本帧还没同步过」的兜底，实际每帧由 `syncLegSpan` 覆盖。
    upperLen: legLength / 2,
    lowerLen: legLength / 2,
    bend: 1 as const,
  }));
  const ikLegs: any[] = [legR, legL];

  /**
   * v0.9.355 · 骨长读骨骼，不读配置。
   *
   * `2.9 stretch` 每帧把腿段长写成 `segLen × s.leg`（命中挤压时 ×0.88，体型覆盖
   * `runLeg` 还能更长），而 `ikLimbs` 里存的是**构造常量**。于是求解器拿「腿有多长」
   * 这个前提去解一条长度不同的腿：
   *  · `REACH_BUDGET` 的球面收缩按错的半径算 —— 本来够得着的帧被误收，本来够不着的
   *    帧又不报 `overReach`（残差不进诊断，看起来「IK 正常」）；
   *  · `solveTwoBoneIK` 的膝角按错的三角形解，脚到不了锚点，差多少没人知道。
   *
   * 判据不是新的：`3.5g hand floor` 早就写明「链长必须用骨架此刻的真实链长，不能从
   * `lastStretch` 反推（它与骨骼实测会分叉）」—— 手臂从 `-joint.position.y * 2` 读，
   * 腿一直没跟上。这里照抄同一条。
   *
   * 读两段而不是「一段 × 2」：等长是个**体型假设**，分开读就不依赖它。
   *
   * 时序：必须在 `applyPreIk` 之后（踝复位到本帧骨长）、`applyFootIK` 之前。
   * 4.05 的 heel-toe 会给 `ankle.position.y` 加 lift，那之后再读就不是骨长了。
   */
  function syncLegSpan(): void {
    for (let i = 0; i < ikLimbs.length; i++) {
      const leg = ikLegs[i];
      ikLimbs[i].upperLen = Math.max(1e-3, -leg.joint.position.y);
      ikLimbs[i].lowerLen = Math.max(1e-3, -leg.ankle.position.y);
    }
  }

  /** 17/17 · v9s.x：真实位移速度（含攻击前冲 / 击退） */
  function stepRealVelocity(
    f: FrameBoard, gameDt: number, plantPhase: number, ik: FootIKCtx,
  ): void {
    // v0.9.338：482 行降成「十段流水线」，每段一个具名子函数。
    //
    // 拆的边界**就是原本的段号**（4.00 / 4.01 / 落脚裁决 / 4.03 / 4 ik / 4.02 /
    // 4.04 / 4.05 / 4.06 / 5~6.5），不是新拍的分法；每段的 `mark()` 留在原位、
    // 顺序一字不改，所以 422 帧逐位一致（见 journal/2026-11-19-02）。
    //
    // 为什么值得拆：这段的注释密度是全场最高的（每行都在解释「为什么不能挪」），
    // 而它们全挤在同一个函数里 —— 想改「抬踝」得先在三万字符里找到它，还得确认
    // 前后两段有没有共享的局部量。拆完之后每段的**入参就是它的依赖**，越权读写
    // 会变成编译错误（此前只能靠注释约束）。
    //
    // 唯一保留的隐式依赖是「顺序」：后一段读前一段写在闭包里的量
    // （`footFk` / `hipWorld` / `footAfterIk`）。顺序由这里的调用次序表达，
    // 也由每段的 `mark()` 在诊断表里留下痕迹。
    const vel = measureRealVelocity(f, gameDt);
    const tf = stepTurnFeetPhase(f, vel.spNow, ik.fsc);
    const fp = decideFootOwnership(f, vel, tf, ik.fsc, plantPhase);
    stepWeightShift(tf);
    stepFootIk(f, tf, fp, ik);
    recordFootAfterIk(f, fp);
    stepLowerOwnerShadow(f, fp);
    stepHeelToeLift();
    stepFootYawLock(tf);
    callFrameTail(f);
  }

  /** 4.00 · 真实速度（自主速度 / 位置差分取模长更大的那一个）。 */
  function measureRealVelocity(
    f: FrameBoard, gameDt: number,
  ): { svx: number; svz: number; spNow: number } {
    const { c, frameDt } = f;
    //
    // `velocity` 只记自主移动；`impulse`（攻击 lunge / 击退 / 卡肉后的推进）是直接
    // 加在 `position` 上的，速度读数里看不见。用位置差分补上：取「速度模长更大」的
    // 那一组，普通走路时差分略小于 velocity（一帧滞后）不会被采纳，攻击时才切换。
    // 传送 / 回滚的跳变用 12 m/s 封顶挡掉（比冲刺 4.2 m/s 高得多，正常碰不到）。
    const bodyX = c.position?.x ?? 0;
    const bodyZ = c.position?.z ?? 0;
    let dvx = 0;
    let dvz = 0;
    if (st.prevBodyInit) {
      const idt = gameDt > 1e-6 ? gameDt : frameDt;
      const dx = (bodyX - st.prevBodyX) / idt;
      const dz = (bodyZ - st.prevBodyZ) / idt;
      if (Math.hypot(dx, dz) <= 12) { dvx = dx; dvz = dz; }
    }
    st.prevBodyX = bodyX;
    st.prevBodyZ = bodyZ;
    st.prevBodyInit = true;
    const svx0 = c.velocity?.x ?? 0;
    const svz0 = c.velocity?.z ?? 0;
    const useDelta = Math.hypot(dvx, dvz) > Math.hypot(svx0, svz0) + 0.05;
    const svx = useDelta ? dvx : svx0;
    const svz = useDelta ? dvz : svz0;
    const spNow = Math.hypot(svx, svz);
    st.lastSpNow = spNow;
    return { svx, svz, spNow };
  }

  /** 4.01 · 站桩转身：脚钉在世界里、身体自己转（语义在 `turn-feet.ts`）。 */
  function stepTurnFeetPhase(
    f: FrameBoard, spNow: number, fsc: FootIKCtx['fsc'],
  ): { tfOut: TurnFeetOutput | null; tfActive: boolean; tfCan: boolean } {
    const { c, dt, attacking, channeling, hurt } = f;
    // 4.01) v9s.167 · 站桩转身：脚钉在世界里，身体自己转。
    //
    // 为什么不在落脚 IK 里做：那条路（`foot-plant`）只在**有速度**时接管，站桩转身
    // `speed` 恒为 0，脚一次都不挪 —— 于是身体一转，脚就跟着转，读作「腿被拧」。
    // 这里单独接管：支撑脚的位置与朝向冻结，落后超过 `startDeg` 抬一次脚重定位，
    // 落后超过 `maxDeg` 就 clamp（脚被拖着转）。语义全在 `turn-feet.ts`。
    //
    // v9s.x：**排在 `foot-plant` 之前**。它只用「上一帧 IK 之后」的脚位，不依赖本帧
    // 的落脚结果，所以可以先算；而先算才能把「这一帧到底有没有人接管」告诉落脚 IK
    // （`yieldTurn`）。顺序反过来会出现一个致命窗口：落脚 IK 让了位、倒脚步却没接管，
    // 脚就从锚点掉回 FK —— 实测单帧 26~45cm 的瞬移（用户看到的「停步后脚被弹开」）。
    let tfOut: TurnFeetOutput | null = null;
    let tfActive = false;
    const tfCfg = gaitCfg.turnFeet;
    const tfSpeedCap = Math.max(0.05, (fsc?.minSpeed ?? 0.35) * 0.6);
    // 提到块外：裁决要把「为什么不接管」当理由报出去（`foot-owner` 的申报字段）。
    let tfCan = false;
    if (tfCfg) {
      tfCan = !!tfCfg.enabled
        && c.grounded && !attacking && !channeling && hurt.type === 'none'
        && spNow <= tfSpeedCap;
      if (tfCan && !st.footLastValid) {
        root.updateWorldMatrix(true, true);
        for (let i = 0; i < 2; i++) {
          const leg = i === 0 ? legR : legL;
          leg.tip.getWorldPosition(st.footLast[i]);
          st.footYawLast[i] = footYawOf(leg.ankle);
        }
        st.footLastValid = true;
      }
      tfOut = updateTurnFeet(turnFeet, tfCfg, {
        dt, bodyYaw: c.bodyYaw,
        bodyX: c.position?.x ?? 0, bodyZ: c.position?.z ?? 0,
        // v0.9.389：`y` 一起传 —— 倒脚步的抬脚目标是**绝对高度**（起手脚高 + 抬脚量），
        // 不传就等于「从地面起跳」，脚会被顶高一个「基准与真实之差」（实测 16mm）。
        feet: [
          { x: st.footLast[0].x, z: st.footLast[0].z, yaw: st.footYawLast[0], y: st.footLast[0].y },
          { x: st.footLast[1].x, z: st.footLast[1].z, yaw: st.footYawLast[1], y: st.footLast[1].y },
        ],
        canTake: tfCan,
      });
      tfActive = tfOut.active;
      st.lastTurnFeet = tfActive ? tfOut : null;
    }
    // 层边界：4.01 只算不写（落笔在 4.06、重心在 4.03），但必须登记 —— 否则这一段
    // 的读写会被算进上一层的账上（`3.5 grip`），探针就点不出「谁动了脚」。
    mark('4.01 turn feet');
    return { tfOut, tfActive, tfCan };
  }

  /** 落脚裁决 · 本帧脚归谁（转身 / 落脚 / 谁都不），见 `rig/foot-owner.ts`。 */
  function decideFootOwnership(
    f: FrameBoard,
    vel: { svx: number; svz: number; spNow: number },
    tf: { tfOut: TurnFeetOutput | null; tfActive: boolean; tfCan: boolean },
    fsc: FootIKCtx['fsc'], plantPhase: number,
  ): {
    plant: FootPlantResult; plantActive: boolean; wantPlant: boolean;
    footOwner: FootOwner; footTargets: FootPlantResult['targets'] | null;
    legYawNow: number; legYawValid: boolean;
  } {
    const { c, combat, dt } = f;
    const { svx, svz } = vel;
    const { tfActive, tfCan } = tf;
    const tfCfg = gaitCfg.turnFeet;

    // 廉价预判，只为省掉不必要的世界矩阵刷新。
    // v9s.158：停步接管从「低速」一直延续到停稳后的收敛段，那一段速度可能已经
    // 低于 minSpeed，所以上一帧接管过就必须继续刷新 —— 否则喂给模块的是旧脚位，
    // 收敛段会把脚往几帧前的位置拉。
    const wantPlant = fsc?.enabled !== false && c.grounded
      && (Math.hypot(svx, svz) > Math.max(0.05, (fsc?.minSpeed ?? 0.35) * 0.6) || st.lastPlantActive);
    let footTargets: FootPlantResult['targets'] | null = null;
    /**
     * v9s.228：下盘在**世界**里的真实朝向（含挥击的 `rootYaw` / `spinYaw`）。
     *
     * `gaitYaw`（= bodyYaw + motion.hipYaw）不含 `framePose.turn` —— 挥击剪辑的整体带转
     * 写在那里（`root` 的四元数由它合出来）。大剑横扫那几段 rootYaw 从 -0.75 摆到 +0.75（≈86°），身体是转了，
     * 但 `gaitYaw` 一动不动；落脚 IK 若拿它当「身体转了多少」，就永远看不到这次转身，
     * 脚被钉在原地、腿被拧着 —— 用户报的「大剑攻击转向后方，腿仍然被拉扯」。
     * 这里直接读下盘节点的世界 +Z，谁转的都算进去。
     */
    let legYawNow = 0;
    let legYawValid = false;
    let plantActive = false;
    if (wantPlant) {
      root.updateWorldMatrix(true, true);
      legR.tip.getWorldPosition(st.footFk[0]);
      legL.tip.getWorldPosition(st.footFk[1]);
      legR.root.getWorldPosition(st.hipWorld[0]);
      legL.root.getWorldPosition(st.hipWorld[1]);
      legYawNow = footYawOf(lowerReal);
      legYawValid = true;
    }
    st.lastPlantPhase = plantPhase;
    st.lastPlantStride = driveS.lastDrive.stride ?? 0;
    const plant = footPlant.update(
      {
        dt, phase: plantPhase, stride: driveS.lastDrive.stride ?? 0,
        vx: svx, vz: svz, grounded: c.grounded, gaitYaw: motion.lastGaitYaw,
        combatPoseW: combatS.combatPoseW,
        // v9s.x：只有「真的在挥」的三段（windup / active / recovery）才让落脚 IK 接管。
        // `settle`（收势）与 `idle`（`attackBlend` 的淡出尾巴）必须交还 —— 那一段的
        // 语义是「腿交回真实步态、迈出下一步」（v9s33 `v9s.33 攻击结束移动时的下盘滑步`），
        // 钉住脚等于把这一步吃掉（实测迈步量 0.074 → 0.017）。
        // 交还本身由 `foot-plant` 内部的 0.12s fade 兜住，不是一帧切换。
        attackW: combat.phase === 'settle' || combat.phase === 'idle' ? 0 : combatS.attackBlend,
        reachRatio: gaitCfg.reachRatio ?? 0.25,
        // 收相进度由步态层给出（`lastInStop` 是「进行中」而非「已进入待机」）
        stopProgress: stopS.lastInStop ? stopS.lastStopT : -1,
        // v0.9.316：攻击期「够不着就迈步」的水平预算要按体型腿长算
        legLength,
        yieldTurn: tfActive,
        bodyYaw: legYawValid ? legYawNow : undefined,
        cfg: fsc,
      },
      st.footFk, st.hipWorld,
    );
    if (plant.active) {
      footTargets = plant.targets;
      plantActive = true;
    }
    /**
     * 本帧「脚归谁」—— **一处裁决，下游全读 `footOwner`**（见 `rig/foot-owner.ts`）。
     *
     * 两组同时「想」接管是真实存在的帧：减速到 0 的路上，转身刚够到速度上限、
     * 落脚还挂着上一帧的接管。以前这件事靠 `tfActive ? … : …` 的三元顺序隐式表达，
     * 散在 IK 调用里三处（参数 / 落点 / 权重），谁也说不清这一帧到底谁在写脚。
     *
     * 唯一的先后约束：`turnOwns`（=`tfActive`）必须在 `foot-plant` 的 `update` **之前**
     * 给它 —— 那是它自己的跨帧状态机（`hold`），裁决碰不到，见 foot-owner 文件头。
     */
    const footArb = arbitrateFoot([
      {
        by: 'turn',
        wants: tfActive,
        reason: tfActive ? '转身接管：脚要离开旧锚点重新落位'
          : (tfCfg ? (tfCan ? '没超过角度阈值' : '速度过高 / 状态不允许') : '未配置'),
      },
      {
        by: 'plant',
        wants: plantActive,
        reason: plantActive
          ? (plant.stopping ? '停步接管：脚钉住' : '落脚接管：按锚点摆脚')
          : (wantPlant ? '在接管条件下但没起效' : '速度过低 / 未落地 / 收势'),
      },
    ]);
    const footOwner: FootOwner = footArb.owner;
    st.lastFootOwner = footOwner;
    st.lastFootContested = footArb.contested;
    st.lastPlantActive = plantActive;
    st.lastPlantStopping = plant.stopping;
    st.lastPlantW = plant.weight;
    st.lastPlantWR = plant.weights[0];
    st.lastPlantWL = plant.weights[1];
    st.lastPlantSlip = plant.slipCount;
    st.lastPlantSlipMax = plant.slipMax;
    for (let i = 0; i < 2; i++) {
      const d = plant.dbg[i];
      const o = st.lastFootDbg[i];
      o.anchorX = d.anchorX; o.anchorY = d.anchorY; o.anchorZ = d.anchorZ;
      o.targetX = d.targetX; o.targetY = d.targetY; o.targetZ = d.targetZ;
      o.stepX = d.stepX; o.stepZ = d.stepZ; o.stepU = d.stepU;
      o.settleU = d.settleU; o.grip = d.grip; o.armed = d.armed; o.planted = d.planted;
      o.stance = d.stance; o.weight = d.weight; o.back = d.back;
      // v0.9.321：`owner` / `contact` / `holdW` / `holdDip` 是排查「这只脚为什么不动 /
      // 为什么在滑」的第一手读数 —— v0.9.319 只把它们加进了 `FootDbg` 的类型，忘了在
      // 这里拷，`footDebug()` 于是永远返回初始值（owner 恒 'plant'、holdW 恒 0），
      // 看着像「滑行分支从未执行」。
      o.owner = d.owner; o.contact = d.contact;
      o.holdW = d.holdW; o.holdDip = d.holdDip; o.holdDev = d.holdDev;
    }
    for (let i = 0; i < 2; i++) {
      const t = plant.targets[i];
      st.lastPlantTarget[i] = t ? [t.x, t.z] : [0, 0];
      /**
       * v0.9.297 · 锚点离髋多远（以腿长为单位）—— 「声明钉住」与「真的钉住」之间的差。
       *
       * 攻击段实测：`plantW = 1.00`、`owner = plant`、锚点在髋水平 **0.81m 外**
       * （`standard` 腿长 0.4 → 2.03 倍），脚离锚点 **496mm**。也就是说这一层的
       * `weights` 在说「我钉住了」，而脚早就飘走了 —— 它钉不住，只是没人发现。
       *
       * 为什么 `ikErr` 看不出来：那个读数量的是「解算器把末端送到目标没有」，
       * 目标够不着时它会沉髋 / 夹取，末端到**夹取后**目标的距离仍然是 0。
       * 换句话说 `ikErr = 0` 只证明解算收敛，不证明目标可达。
       *
       * 分母用腿长而不是 `l1 + l2`：两骨链的自然极限是 1.0 倍腿长（髋到踝），
       * 而 0.85 是「支撑相该结束」的量级（真人抬脚前，髋–脚水平距离不会超过
       * 腿长的九成）。下一刀按这个数判「提前结束」，现在只观测。
       */
      st.lastPlantReach[i] = t && plantActive
        ? Math.hypot(t.x - st.hipWorld[i].x, t.z - st.hipWorld[i].z) / Math.max(legLength, 1e-6)
        : 0;
      st.lastPlantStepOut[i] = t ? plant.stepOut[i] : false;
    }
    return { plant, plantActive, wantPlant, footOwner, footTargets, legYawNow, legYawValid };
  }

  /** 4.03 · 转身的重心转移（写 `hipsP`，落在 IK 之前才有效果）。 */
  function stepWeightShift(
    tf: { tfOut: TurnFeetOutput | null; tfActive: boolean },
  ): void {
    const { tfOut, tfActive } = tf;

    // 4.03) v9s.x · 转身的重心转移。
    //
    // 抬脚那一侧的地面不承重了，重心得压到支撑脚上 —— 没有它，转身就是「一尊雕像
    // 在原地旋转」：两只脚交替离地、身体却纹丝不动，看着轻飘飘。真人会先把重心
    // 沉到支撑脚，另一只才敢离地，落地后重心再回来。
    //
    // 写语义通道（`hipsP`）：`resetPose` 每帧归零，所以这里的 `+=` 不会跨帧累积。
    // 放在 IK **之前**才有效果 —— 腿根跟着重心走、脚被 IK 钉在目标上，膝与踝自然
    // 弯出承重感；直接平移整个人是错的（脚会跟着滑）。
    if (tfActive && tfOut && (tfOut.shift !== 0 || tfOut.sink !== 0)) {
      pelvisAccum.hips.x += tfOut.shift;
      addPelvisY(pelvisAccum, -tfOut.sink);
    }
    // 4.035) 位置通道第三次、也是最后一次落盘：只剩 `4.03` 那一笔重心转移。
    // 落盘是差量的（`flushPelvis`），所以「几次、在哪」只影响谁先看到，
    // 不影响最终值 —— 但**必须有这一笔**：IK 的 `current` 读的是真实节点。
    flushPelvis(pelvisOffsetNodes, pelvisAccum);
    commitPose();
    if (tfActive && tfOut && (tfOut.shift !== 0 || tfOut.sink !== 0)) {
      root.updateWorldMatrix(true, true);
    }
    mark('4.03 weight shift');
  }

  /** 4 · 落脚 IK：把脚送到目标（转身 / 落脚两套目标共用一次解算）。 */
  function stepFootIk(
    f: FrameBoard,
    tf: { tfOut: TurnFeetOutput | null; tfActive: boolean; tfCan: boolean },
    fp: {
      plant: FootPlantResult; plantActive: boolean;
      footOwner: FootOwner; footTargets: FootPlantResult['targets'] | null;
    },
    ik: FootIKCtx,
  ): void {
    const { c, dt, attacking } = f;
    const { ikBase, ikCfg, kneeYawOf } = ik;
    const { tfOut, tfActive } = tf;
    const { plant, footOwner, footTargets } = fp;
    const tfCfg = gaitCfg.turnFeet;

    // v9s.x：膝盖跟着脚掌转一半（见 `kneeYawOf`）。先算好，voxel-rig 自己也要读来诊断。
    const kneeYawPair: [number, number] = tfActive && tfOut && tfCfg
      ? [kneeYawOf(tfCfg, tfOut.yaws[0], c.bodyYaw), kneeYawOf(tfCfg, tfOut.yaws[1], c.bodyYaw)]
      : [0, 0];
    st.lastKneeYaw[0] = kneeYawPair[0];
    st.lastKneeYaw[1] = kneeYawPair[1];

    /**
     * v0.9.388 · 量「脚目标这一帧动了多少」。
     *
     * 只读：不参与 `cfg` / `targetWeight` / 落点的任何一支。目的有两个 ——
     * ① 量 A3 的三变体现在误判多少帧（转身降权时目标其实没动、停步满权时目标在大幅
     *    移动，两边都是「替求解器猜」猜错的样子）；② 给「接触状态机接管相位」备一个
     *    不依赖接触检测的廉价代理（摆动脚的目标每帧走几厘米，支撑脚的目标基本不动）。
     *
     * 取的是**真正喂给 IK 的那一对目标**：转身接管时是 `tfOut.targets`，否则是
     * `plant.targets`（`null` = 本帧脚交还 FK）。口径必须与 `applyFootIK` 的入参同源，
     * 否则量到的是另一只脚。
     */
    const tgtR = footOwner === 'turn' && tfOut ? tfOut.targets[0] : (footTargets ? footTargets[0] : null);
    const tgtL = footOwner === 'turn' && tfOut ? tfOut.targets[1] : (footTargets ? footTargets[1] : null);
    const tgt: Array<{ x: number; z: number } | null> = [tgtR, tgtL];
    for (let i = 0; i < 2; i++) {
      const t = tgt[i];
      if (!t || !Number.isFinite(t.x) || !Number.isFinite(t.z)) {
        st.ikTargetDelta[i] = -1;
        st.ikTargetPrevValid[i] = false;
        continue;
      }
      st.ikTargetDelta[i] = st.ikTargetPrevValid[i]
        ? Math.hypot(t.x - st.ikTargetPrev[i * 2], t.z - st.ikTargetPrev[i * 2 + 1])
        : -1;
      st.ikTargetPrev[i * 2] = t.x;
      st.ikTargetPrev[i * 2 + 1] = t.z;
      st.ikTargetPrevValid[i] = true;
    }
    st.lastTfActive = tfActive;

    // 骨长先同步：`applyFootIK` 拿 `upperLen + lowerLen` 当「腿有多长」用（可达球面、
    // 两骨解算），而拉伸层每帧都在改它。必须在 `applyPreIk` 之后、这里之前。
    syncLegSpan();
    st.lastIK = applyFootIK({
      root, pelvis: pelvisReal, lower: lowerReal,
      limbs: ikLimbs,
      base: ikBase,
      // 接管期间给满权重：默认 0.9 会留下约 10% 水平残差（0.5m 的修正量 → 5cm），
      // 支撑脚就变成「每秒滑 5cm」，正是这一层要消掉的东西。
      // 接管期间不限单帧修正角：`maxCorrectionDeg` 是「从 FK 角出发最多拧多少」，
      // 而这一步 FK 每帧都在变（下盘跟着躯干转），限幅会让脚只修正一部分、
      // 剩下的跟着 FK 漂 —— 实测残留 1cm/帧的滑移。接管时 IK 是权威，放开。
      //
      // v0.9.301 试过「起步 0.5s 把权重压到 0」，**实测是反向的**，已回退：
      // 同一段剧本里伸直度峰值 0.95 → **1.00**、直腿帧 0 → **13**、
      // 支撑脚位移 53mm → **376mm**、脚底一度落到 −1mm。也就是说起步段 IK 干的
      // 恰恰是「别让腿被拉直」这件事 —— `plantReach` 2.30 是**目标**够不着，
      // 不是腿真的伸到那儿（IK 会把脚收在可达范围内弯膝）。
      cfg: footOwner !== 'none'
        ? { ...ikCfg, weight: 1, maxCorrectionDeg: 180, attackScale: 1 }
        : (kneeSink > 0 || (posture?.pelvisDrop ?? 0) > 0
          // v0.9.290：**静态屈膝不受单帧限幅**。
          //
          // `maxCorrectionDeg` 是防抖的：FK 每帧从基准重来，IK 只允许改这么多，
          // 免得两者打架时脚抽搐。但 `kneeSink` / `posture.pelvisDrop` 是**姿态**——
          // 骨盆被压下去 d，腿必须弯 `2·acos(1−d/L)` 才能把脚留在地上。腿长 0.42、
          // d=0.10 时是 81°，超过缺省 70° 的限幅，于是每帧都差 11°：脚稳定陷 26mm，
          // 而且看起来「IK 明明开着」（`ikOverReach = 0`、`ikWeight = 1`）。
          // 蛙人（`bodyTypes.frog`）的深蹲就是这么撞墙的 —— 造型侧记成了「等 foot-plant 重构」。
          //
          // 放开只对**穿过静态体态**的调用生效：走路 / 攻击的 IK 仍按 `ikCfg` 限幅。
          ? { ...ikCfg, maxCorrectionDeg: 180 }
          : ikCfg),
      grounded: c.grounded,
      attacking,
      // 地板兜底：锚点低于角色脚下地面时顶回去（否则 IK 会把脚钉在地里）
      groundY: c.position?.y,
      // v9s.x：膝盖跟着脚掌转一半 —— 脚被钉住、身体转过去之后，膝若仍朝身体正前方，
      // 整条腿读作「被拧了一圈」。`kneeShare` 取一半、`kneeMaxDeg` 封顶，避免大幅落后时
      // 膝盖扭到侧面。只在本层接管期间给：走路时脚掌朝向由步态自己管，叠加会变成外八。
      footTargets: footOwner === 'turn' && tfOut
        ? [
          // v0.9.389：`turn-feet` 给的 `y` 是**抬脚偏移**，这里换算成 `rig-ik` 要的
          // **世界绝对高度**。用 `footFk`（IK **之前**的真实 FK 脚位）当基准：
          // 用 IK 之后的 `footLast` 会正反馈（脚被抬 45 → 下一帧起点 45 → 90）。
          // 换算放在这里，是因为只有这一处同时看得到「偏移」和「锚点口径」。
          {
            ...tfOut.targets[0],
            // 抬脚量为 0 时给 `undefined`（不接管高度）—— 与旧行为逐位等价：
            // 「目标高度 = 我本来就在的高度」看着无害，但锚点用的是**基准** FK，
            // 那个式子会把脚搬一个「基准与真实之差」（实测 17mm，波及弓 / 法杖 / 滞空）。
            y: (tfOut.targets[0].y ?? 0) > 1e-6 ? st.footFk[0].y + (tfOut.targets[0].y ?? 0) : undefined,
            kneeYaw: kneeYawPair[0],
          },
          {
            ...tfOut.targets[1],
            y: (tfOut.targets[1].y ?? 0) > 1e-6 ? st.footFk[1].y + (tfOut.targets[1].y ?? 0) : undefined,
            kneeYaw: kneeYawPair[1],
          },
        ]
        : footTargets,
      // 逐脚权重：支撑脚被钉住时满权重，摆动脚按全局淡出（见 `FootPlantResult.weights`）
      targetWeight: footOwner === 'turn' ? 1 : (footOwner === 'plant' ? plant.weights : 0),
      dtSec: dt,
      dropState: pelvisDropState,
      // A8：姿态层这一帧已经沉了多少，先从解算器的下沉额度里扣掉。
      // 落地缓冲（`2.7 land`）能沉 11cm、待机站姿能沉 1.3cm —— 它们沉过之后，
      // 解算器不该再从「髋够不着」这条理由里另外领一份（实测落地峰值多领 2.4mm）。
      // 上限取 `ikCfg` 而不是这个分支里的 `cfg`：后者只是权重 / 限幅的变体，
      // `pelvisDropM` 在三条分支里是同一个数。
      pelvisDropBudgetM: pelvisDropBudget(pelvisAccum, ikCfg.pelvisDropM ?? 0),
    });
    // IK 在真实节点上写（重心补偿 / 可达性收缩），这里把结果回读进缓冲 ——
    // 不回读的话下一次 `pose.commit()` 会拿缓冲里的旧值把 IK 的修正盖掉。
    pose.syncFromReal();
    // 腿已接语义通道：髋 / 膝的 IK 修正必须**同时**收回语义槽。
    // 只 syncFromReal 不够 —— `applyPose()` 下次 commit 会用语义槽（IK 之前的值）
    // 把骨骼盖回去，表现是「脚锁形同虚设、脚照旧跟着身体滑」。
    pullLegsFromBones();
    mark('4 ik');
  }

  /** 4.02 · 记下 IK 之后的真实脚位 + 接触状态机（影子，必须在 IK 之后读）。 */
  function recordFootAfterIk(
    f: FrameBoard,
    fp: { footOwner: FootOwner; legYawNow: number; legYawValid: boolean; plant: FootPlantResult },
  ): void {
    const { c, dt } = f;
    const { footOwner, legYawNow, legYawValid } = fp;
    const tfCfg = gaitCfg.turnFeet;
    // 4.02) v9s.155 · 记下 IK 之后的真实脚位。下一帧的落脚锚点必须从这里接 ——
    // IK 会把脚拉离 FK 位置（急转时差 0.3m），拿 FK 脚位当锚点，切换帧整只脚瞬移。
    //
    // v9s.x：**每帧都记**（原先只在两层之一接管时记）。落脚 IK 需要一个「脚现在在哪」
    // 的读数，无论本帧是否在接管 —— 站桩转身把脚摆好之后交还的那一帧，正是靠它接住
    // 落点；只在接管时记，交还帧就拿不到真实脚位，只能退回 FK（实测 25cm 瞬移）。
    // 代价是每帧一次世界矩阵刷新，`tfCfg.enabled` 时本来就躲不掉（下面 `footLast`）。
    st.footAfterIkFresh = footOwner !== 'none' || !!tfCfg?.enabled;
    if (st.footAfterIkFresh) {
      root.updateWorldMatrix(true, true);
      legR.tip.getWorldPosition(st.footAfterIk[0]);
      legL.tip.getWorldPosition(st.footAfterIk[1]);
    }
    if (tfCfg?.enabled) {
      // 下一帧起锚用：脚位 + 脚掌世界朝向都要记 IK 之后的真实值
      for (let i = 0; i < 2; i++) {
        const leg = i === 0 ? legR : legL;
        leg.tip.getWorldPosition(st.footLast[i]);
        st.footYawLast[i] = footYawOf(leg.ankle);
      }
      st.footLastValid = true;
    }
    footPlant.recordActual(st.footAfterIk);

    // 接触状态机（影子）：**必须在 IK 之后**读脚位。
    //
    // 第一版喂的是 IK 之前的 FK 脚位，读到的是「腿想往哪迈」而不是「脚实际在哪」。
    // 直线运动下两者接近（相位差只有 0.06~0.18 rad），侧移时差得最远：FK 的脚相对
    // 髋沿运动方向只走 ±0.11m，而 IK 把脚钉在锚点上 —— 实测脚跟着髋**同步平移**
    // （髋 −0.02/帧、脚 −0.026/帧），几何相位于是被读成常量，Δphase 一路涨到 1.7。
    // 那不是「相位错」，是尺子看错了对象。
    if ((footOwner !== 'none' || tfCfg?.enabled) && legYawValid) {
      // 与 `solveGait` 同一个「脚前伸半幅」：reach = stride × reachRatio。
      // stride 为 0（攻击等效驱动还没给步幅）时退回「maxAmp 兜底」的同款估算。
      const strideNow = driveS.lastDrive.stride ?? c.stride;
      contactCfg.reach = strideNow > 1e-6
        ? strideNow * gaitCfg.reachRatio
        : Math.min(
          gaitCfg.maxAmp,
          (Math.hypot(c.velocity.x, c.velocity.z) / Math.max(moveSpeed, 1e-6)) * gaitCfg.strideGain,
        ) * legLength;
      updateContact(contactS, {
        dt, feet: st.footAfterIk, hips: st.hipWorld, yaw: legYawNow, grounded: c.grounded,
        velX: c.velocity.x, velZ: c.velocity.z,
      }, contactCfg);
    }
  }

  /** 4.04 · 下盘所有权（影子）：不改任何求解，只把「归谁」变成有名字的值。 */
  function stepLowerOwnerShadow(
    f: FrameBoard, fp: { footOwner: FootOwner },
  ): void {
    const { c, dt } = f;
    const { footOwner } = fp;
    const tfCfg = gaitCfg.turnFeet;
    // 4.04) 下盘所有权（影子，v0.9.299）：把「这一帧下盘归谁」变成一个**有名字的值**。
    //
    // 位置在这里的理由：本帧该落定的都落定了 —— `stopT` 走完、IK 之后脚位可读、
    // `plantReach` 已算。放在帧首会读到上一帧的脚位，那正是 `contact.ts` 第一版
    // 「尺子看错对象」的同一个坑。
    //
    // **不改任何求解**。产出的 owner 与「现状反推」的答案并排进 `gaitDebug()`；
    // 两者分歧的帧数就是下一刀要不要接管的依据。见 `rig/lower-owner.ts` 文件头。
    {
      const feetFresh = footOwner !== 'none' || !!tfCfg?.enabled;
      stepLowerOwner(lowerOwnerS, {
        dt,
        grounded: c.grounded,
        speed: stopS.prevSpeed,
        prevSpeed: stopS.lastPrevSpeed,
        moveSpeed,
        stopEnterRatio: gaitCfg.stopEnterRatio,
        stopExitRatio: gaitCfg.stopExitRatio,
        stopT: stopS.stopT,
        // 脚位没刷新时值是上一帧的：当作「踩在地上」。站姿 / 无 IK 接管时脚本来就贴地，
        // 而这两种情况 `grounded` 守卫已经保证不在地面以下。
        footYR: feetFresh ? st.footAfterIk[0].y : 0,
        footYL: feetFresh ? st.footAfterIk[1].y : 0,
        plantReach: Math.max(st.lastPlantReach[0], st.lastPlantReach[1]),
      });
    }
  }

  /** 4.05 · heel-toe 抬踝（唯一一处在 IK 之后动 `ankle.position` 的层）。 */
  function stepHeelToeLift(): void {

    // 4.05) v9s.76 heel-toe 抬踝：蹬离时前掌下压，脚尖会插进地里（实测 10.5cm）。
    //   几何补偿 = sin(折角) × 前掌长度，只补「下压」那一侧 —— 脚跟着地时前掌上翘，
    //   最低点是脚跟，本来就不穿地。放在 IK **之后**：IK 的锚点是踝原点（tip），
    //   若在之前抬，IK 会把整条腿拉回去，补偿等于没写。
    //   这是唯一一处在 IK 之后动 `ankle.position` 的层，声明表里登记为 add。
    //    系数 1.8 不是凑数：`sin(折角) × 前掌长` 只补了「前掌绕枢轴转下去」那一段，
    //    但蹬离相位腿本身还在往后伸（踝被步态压低），实测这一项还要再赔 0.8 倍，
    //    才能把脚尖从「沉入 8cm」拉回「与同相位基线同量级」。
    //    v9s.98：基准是 `构造长 × s.leg`（骨长写在 position 上），**不读当前值** ——
    //    读当前值会把上一帧的 lift 叠进来，逐帧累加（实测 15 帧漂 12cm）。
    //    v9s.162：抬踝之后「膝 → 踝」比构造长短，小腿盒要跟着短（`fitLowerLeg`），
    //    否则刚体盒子的底端会留在构造位置、伸到鞋底以下 —— 用户报的「脚掌穿小腿」。
    const HT_LIFT_GAIN = 1.8;
    for (let i = 0; i < 2; i++) {
      const leg = i === 0 ? legR : legL;
      const a = leg.ball.rotation.x;
      const lift = a > 0 ? Math.sin(a) * leg.toeLen * HT_LIFT_GAIN : 0;
      leg.ankle.position.y = -leg.segLen * getStretch().leg + lift;
      fitLowerLeg(leg, getStretch().leg, lift);
    }
    mark('4.05 heel-toe lift');
  }

  /** 4.06 · 站桩转身：脚掌朝向钉在世界里（绕世界 Y 加增量，不写纯偏航）。 */
  function stepFootYawLock(
    tf: { tfOut: TurnFeetOutput | null; tfActive: boolean },
  ): void {
    const { tfOut, tfActive } = tf;
    commitPose();   // 4.x 的写入（踝 / 脚掌）之后，平衡与胡须要读真实矩阵

    // 4.06) v9s.167 · 站桩转身：脚掌朝向钉在世界里（不让身体把它带着转）。
    //
    // 为什么放在这里、而不是 IK 层：脚掌朝向是「最后一层说了算」的量 —— IK 的脚锁
    // 只负责不让髋 / 膝把脚拧歪，它每帧都以「父链当前朝向」为基准，天然跟着身体转。
    // 这里在**所有**姿态层之后动踝，绕开这套基准。
    //
    // 写法是「绕世界 Y 轴加一个增量」，不是「写一个纯偏航四元数」：后者会把脚掌的
    // 侧倾 / 内八一起抹平（实测站姿有 4~5° 侧倾，换成纯 yaw 之后脚被硬掰平，读作
    // 脚腕被拧了一下）。增量只用偏航差值，姿态里其余分量原样保留；而且增量是
    // 「相对当帧实测」算的，所以每帧都是绝对量，不会累加。
    if (tfActive && tfOut) {
      root.updateWorldMatrix(true, true);   // 父链矩阵必须是 4.05 提交之后的
      for (let i = 0; i < 2; i++) {
        const leg = i === 0 ? legR : legL;
        st.ankleNeutral[i].copy(leg.ankle.quaternion);
        const d = wrapAngle(tfOut.yaws[i] - footYawOf(leg.ankle));
        if (Math.abs(d) > 1e-5) {
          // local' = P⁻¹ · Ry(d) · P · local  ⇒  world' = Ry(d) · world
          leg.ankle.parent!.getWorldQuaternion(st.turnP);
          st.turnD.copy(st.turnP).invert().multiply(st.turnQ.setFromAxisAngle(Y_AXIS, d)).multiply(st.turnP);
          leg.ankle.quaternion.premultiply(st.turnD);
        }
      }
      // 注意：这里**不能**回写 `footYawLast`。下一帧喂给倒脚步的必须是「不接管时脚会
      // 自然待在哪」（上一帧 IK 之后、本节拍之前量到的那个值）；写成自己的输出，落后角
      // 会永远算成 0，看起来脚钉得很稳，其实一步都不会走。
      root.updateWorldMatrix(true, true);
    } else if (st.tfWasActive) {
      // 交还：把为钉朝向加在踝上的那笔修正撤掉。脚锁在 IK 权重 > 0 时会自己重写踝，
      // 但权重为 0（腾空 / 关掉 IK）时没人清 —— 留着这笔修正的话，人走起来脚朝后。
      for (let i = 0; i < 2; i++) {
        const leg = i === 0 ? legR : legL;
        leg.ankle.quaternion.copy(st.ankleNeutral[i]);
      }
      root.updateWorldMatrix(true, true);
    }
    st.tfWasActive = tfActive;
  }


  return { state: st, run: stepRealVelocity };
}
