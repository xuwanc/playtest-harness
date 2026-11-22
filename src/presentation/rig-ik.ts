import * as THREE from 'three';
import type { IKViewConfig } from '../core';
import { blendIKAngles, solveTwoBoneIK } from './ik';
import { lockModelRotation, quatParentInModel } from './rig-space';
import { smoothDrop } from './anim/pelvis-drop';

/**
 * 足部 IK 锚定的 THREE 适配层（v8g）。
 *
 * 纯数学在 ik.ts（零 THREE），这里只做「世界锚点 ↔ 骨架节点」的搬运，玩家与假人共用：
 *
 *  1) 先把骨盆 / 下盘临时恢复到「基准变换」（步态层刚写完、还没被受击 / 落地 /
 *     攻击跨步 / 惯性层推走时的状态），此时腿的 FK 角度保持本帧最终值；
 *  2) 取两脚末端（footTip）的世界坐标作为锚点 —— 这就是「如果骨盆没被额外推走，
 *     脚应该踩在哪」；
 *  3) 恢复本帧真实变换，把锚点转回下盘局部坐标，用两骨 IK 反解髋 / 膝角并按权重写回。
 *
 * 于是「程序动画随便推骨盆，脚大体钉在原地」，且当额外变换为 0 时 IK 解恰好等于
 * 原 FK 角度（恒等，可单测）。悬浮 / 跳跃时整层跳过，脚随身体收起。
 *
 * 所有中间量都是临时矩阵运算，不写 World / Intents / 快照，不引入本地时间。
 */

/** 两骨解算被夹取前的臂展上限。改 1.0 就是「解成一根直棍」，别再改回去。 */
const REACH_BUDGET = 0.999;

/** 骨盆下沉的上升速率（1/s）：≈22ms 到位（一帧走掉一半）。够不着是突然发生的，慢不得。 */
const PELVIS_DROP_UP = 45;
/**
 * 骨盆下沉的**回正**速率（1/s）：≈170ms 回到中立。
 *
 * 回正比上升慢是刻意的：上升晚了会被读作「腿已经直了才沉」，回正快了会被读作
 * 「身体被顶了一下」。两条速率都不做「瞬间归零」，这就是用户说的回正约束。
 */
const PELVIS_DROP_DOWN = 6;
/** 脚底离地超过它就不参与「为它下沉」的计算（m）。与 `foot-plant` 的空中门槛同量级。 */
const PELVIS_CONTACT_M = 0.06;

/**
 * 骨盆下沉要维持的**膝弯预算**：腿只用到 98% 臂展，剩下 2% 换成 ≈0.4rad 膝弯。
 *
 * 比 `REACH_BUDGET` 更紧是刻意的：0.999 是「解算别被夹」的下限，0.98 是「腿要还是
 * 一条腿」的线。下沉按后者算，所以它会在腿快要伸直之前就把身体放下去。
 */
const PELVIS_DROP_BUDGET = 0.98;

export type IKLimb = {
  /** 根关节（hip），rotation.order 必须为 'ZYX' */
  root: THREE.Group;
  /** 中间关节（knee），只有 rotation.x */
  joint: THREE.Group;
  /** 末端标记（小腿末端），用于取世界锚点 */
  tip: THREE.Object3D;
  /**
   * v9s.66：踝关节（脚掌的父节点，挂在 knee 末端）。给出时 IK 会做「脚锁」：
   * 髋 / 膝被反解完之后，把踝的**模型空间**朝向拧回 IK 之前 —— 否则脚掌会跟着
   * 小腿一起被拧，读作「脚在地上打滑 / 掰脚腕」。缺省（老骨架）时退化为旧行为。
   */
  ankle?: THREE.Object3D;
  upperLen: number;
  lowerLen: number;
  bend: 1 | -1;
};

/** 步态层刚结束时的骨盆 / 下盘变换，作为「未被额外程序动画推移」的基准。 */
export type IKBase = {
  pelvisPos: THREE.Vector3;
  pelvisRotX: number;
  pelvisRotZ: number;
  lowerPos: THREE.Vector3;
  lowerRotZ: number;
};

export function captureIKBase(pelvis: THREE.Group, lower: THREE.Group): IKBase {
  return {
    pelvisPos: pelvis.position.clone(),
    pelvisRotX: pelvis.rotation.x,
    pelvisRotZ: pelvis.rotation.z,
    lowerPos: lower.position.clone(),
    lowerRotZ: lower.rotation.z,
  };
}

/**
 * 膝盖偏转：脚掌世界朝向与身体朝向差多少，就让膝盖跟多少（按比例，带封顶）。
 *
 * 这是足 IK 输入侧的**最后一个换算** —— 生成 `FootTarget.kneeYaw` 的那一步。
 * 脚被钉在世界里之后，膝盖若还朝身体正前方，整条腿读作「被拧了一圈」：
 * 脚朝旧方向、膝朝新方向。整个腿的平面绕垂直轴转一半，读起来才像「转身时脚跟着
 * 转、膝盖在中间」。
 *
 * `share <= 0` 或 `cap <= 0` 都返回 0（= 旧行为），所以关配置就是精确退化。
 * 差值走 `atan2(sin, cos)` 归一到 (−π, π]，横跨 ±π 时不会整圈弹跳。
 */
export function kneeYawShare(
  cfg: { kneeShare?: number; kneeMaxDeg?: number } | undefined,
  footYaw: number, bodyYaw: number,
): number {
  if (!cfg) return 0;
  const share = Math.max(0, Math.min(1, cfg.kneeShare ?? 0));
  const cap = Math.max(0, cfg.kneeMaxDeg ?? 0) * Math.PI / 180;
  if (share <= 0 || cap <= 0) return 0;
  const d = Math.atan2(Math.sin(footYaw - bodyYaw), Math.cos(footYaw - bodyYaw)) * share;
  return Math.max(-cap, Math.min(cap, d));
}

export type IKDiagnostics = {
  /** 本帧是否真的跑了 IK */
  active: boolean;
  /** 实际采用的权重 */
  weight: number;
  /** 目标超出臂展、被夹取的腿数 */
  clamped: number;
  /** IK 后脚位与锚点的最大偏差（m） */
  maxError: number;
  /** v9s.x：本帧锚点被「可达性收缩」拉回的最大长度（m）。>0 = 有腿够不着落点 */
  overReach: number;
  /** v9s.155：落脚目标把锚点水平挪了多远（m，本帧最大值） */
  swingDeg: number;
  /** v9s.x：本帧骨盆为了够到脚而让出的高度（m）。>0 = 腿长度不够用了 */
  pelvisDrop: number;
  /**
   * A8：本帧的下沉**额度**（m）。0 有两种来路，读的时候要和 `pelvisDrop` 一起看：
   * 配置关（`ik.pelvisDropM = 0`）、或姿态层这一帧已经沉满了（落地缓冲 11.9cm）。
   */
  pelvisDropBudget: number;
};

export const EMPTY_IK_DIAGNOSTICS: IKDiagnostics = {
  active: false, weight: 0, clamped: 0, maxError: 0, overReach: 0, swingDeg: 0,
  pelvisDrop: 0, pelvisDropBudget: 0,
};

/**
 * v9s.155 · 落脚目标：每只脚的**世界水平目标**（y 仍取 FK）。
 *
 * 为什么不是「把锚点绕髋转一个角」：那个做法在下盘轴与移动方向差 180° 时会把左右脚
 * 转到对方那一侧（脚位互换），差 90° 时腿会被拧到侧面 —— 髋膝只有前后一个自由度，
 * 转不出去。真正的语义是 **世界目标点**：
 *
 *  - 支撑相：目标 = 进支撑那一刻的世界位置（脚钉住，彻底不滑）；
 *  - 摆动相：目标 = 从上一个锚点插到「髋 + 移动方向 × 半步」（落点沿移动方向）。
 *
 * 只改水平位置，抬腿弧线 / 膝弯 / 脚掌 roll 全部保留；`weight = 0` 时逐位等于旧行为。
 */
export type FootTarget =
  | {
    x: number;
    z: number;
    /** v9s.162：额外抬脚高度（m，加在 FK 脚高上）—— 停稳收步用 */
    y?: number;
    /**
     * v9s.x：膝盖偏转（rad，绕髋的垂直轴；正 = 朝 +yaw 方向带）。
     *
     * 脚掌被钉在世界里之后，膝盖若还朝身体正前方，整条腿读作「被拧了一圈」——
     * 脚朝旧方向、膝朝新方向。这里把**整条腿的平面**绕垂直轴转过去（两骨解算的目标
     * 先反向转回来，脚仍然落在同一个锚点上），于是膝盖跟着脚掌转一半。
     * 缺省 0 = 旧行为（膝盖朝身体正前方）。
     */
    kneeYaw?: number;
  }
  | null;

export type FootIKInput = {
  /** rig.group（或其任意祖先）：用于刷新整棵骨架的世界矩阵 */
  root: THREE.Object3D;
  pelvis: THREE.Group;
  lower: THREE.Group;
  limbs: IKLimb[];
  base: IKBase;
  cfg: IKViewConfig;
  /** 落地才钉脚；空中让腿随身体收起 */
  grounded: boolean;
  /** 攻击期间权重乘 attackScale，给跨步留余地 */
  attacking: boolean;
  /**
   * 脚下地面高度（世界 y）。锚点低于它时会被顶到地面上。
   *
   * 为什么需要：这套 IK 的契约是「把脚钉在**基准变换下的脚位**」，它不判断那个位置
   * 合不合理。而 FK 给出的脚位本身就可能在地面以下（落地缓冲压低骨盆、步态滞后、
   * 站在地块边缘时基准高度差一点），于是 IK 忠实地把脚钉在地里 —— 越钉越沉，
   * 读作「脚掌穿地」。这里只做下限兜底，正常帧锚点就贴地，结果与原来一致。
   */
  groundY?: number;
  /**
   * v9s.155：落脚 IK 的世界目标（每只脚一个，顺序同 `limbs`）。
   * 给出时锚点按 `targetWeight` 向它混合；`null` 项表示这只脚不接管。
   */
  footTargets?: FootTarget[] | null;
  /** 0..1：向 `footTargets` 混合的权重（0 = 逐位等于旧行为） */
  targetWeight?: number | readonly number[];
  /** 帧时长（s）—— 骨盆下沉的上升 / 回正速率用。缺省 1/60。 */
  dtSec?: number;
  /**
   * 跨帧状态（由调用方持有，每副骨架一份）：骨盆当前下沉量（m）。
   *
   * 不给 = 无状态：需求多少当帧就沉多少。给了才会走「上升 / 回正」两条时间常数，
   * 跨过阈值的那一帧不会瞬移（实测无状态版单帧跳 24mm）。
   */
  dropState?: { v: number };
  /**
   * A8 · 本帧的**可下沉额度**（m）。缺省 = `cfg.pelvisDropM`（逐位回到旧行为）。
   *
   * 骨盆高度是下盘姿态语义，由动画层给；解算器只该消费「还允许沉多少」，而不是
   * 自己拿腿长反推一个上限。驱动层用 `pelvisDropBudget(acc, cap)` 算出来传进来 ——
   * 姿态层这一帧已经沉了多少，就从额度里先扣掉多少。
   *
   * 与 `cfg.pelvisDropM` 的关系是 `min`：传得比配置上限大不会突破配置，传 0 就是
   * 「这一帧一点都不许沉」（落地缓冲已经把身子压下去了）。
   */
  pelvisDropBudgetM?: number;
};

export function applyFootIK(input: FootIKInput): IKDiagnostics {
  const { root, pelvis, lower, limbs, base, cfg } = input;
  // A8：额度 = min(配置上限, 驱动层给的剩余额度)。不给 = 配置上限（旧行为逐位）。
  // 提前算：早退分支也要把它报出去 —— 「这帧没跑 IK」与「跑了但没额度」是两件事。
  const budgetIn = input.pelvisDropBudgetM;
  const dropCap = Math.max(0, cfg.pelvisDropM ?? 0);
  const dropBudget = budgetIn === undefined
    ? dropCap
    : Math.max(0, Math.min(dropCap, budgetIn));
  if (!cfg.enabled || cfg.weight <= 0 || !input.grounded || limbs.length === 0) {
    // v9s.x：不跑的时候把「膝盖偏转」归零。髋的 yaw 只有这里写，留着上一帧的值会让
    // 腿在 FK 里一直偏着，脚跟着歪出去（实测交还后膝盖停在 +25°、脚位偏 30cm）。
    for (const limb of limbs) limb.root.rotation.y = 0;
    // 骨盆下沉也得收回：跳起 / 关 IK 的那一帧不能把上一帧的下沉留在身上。按**回正**速率
    // 淡出而不是清零 —— 清零等于起跳瞬间身体被顶高 3cm。
    const st = input.dropState;
    let rest = 0;
    if (st && st.v > 1e-4) {
      const dt = Math.max(1e-4, input.dtSec ?? 1 / 60);
      // 与 3.4 同一个平滑函数（两条时间常数，回正慢）—— 形状只有一处定义。
      st.v = smoothDrop(st.v, 0, dt, { up: PELVIS_DROP_UP, down: PELVIS_DROP_DOWN });
      rest = st.v;
      if (rest > 1e-4) pelvis.position.y -= rest;
    } else if (st) {
      st.v = 0;
    }
    return { ...EMPTY_IK_DIAGNOSTICS, pelvisDrop: rest, pelvisDropBudget: dropBudget };
  }

  // 0) 本帧的有效权重：`weight × 攻击时 attackScale`。
  //
  // 提前到这里算，是因为 3.4 的骨盆下沉也要按它缩放 —— 下沉与解算是同一件事的两半
  // （都是「把脚放到目标上」），权重不同步会出现「IK 只拉 65%、骨盆却 100% 地沉」。
  const ikWeight = Math.max(0, Math.min(1, cfg.weight))
    * (input.attacking ? Math.max(0, Math.min(1, cfg.attackScale)) : 1);

  // 1) 记下本帧真实变换，临时恢复基准（只动会被上层程序动画改写的位置 / 倾角）
  const current = {
    pelvisPos: pelvis.position.clone(),
    pelvisRotX: pelvis.rotation.x,
    pelvisRotZ: pelvis.rotation.z,
    lowerPos: lower.position.clone(),
    lowerRotZ: lower.rotation.z,
  };
  pelvis.position.copy(base.pelvisPos);
  pelvis.rotation.x = base.pelvisRotX;
  pelvis.rotation.z = base.pelvisRotZ;
  lower.position.copy(base.lowerPos);
  lower.rotation.z = base.lowerRotZ;

  // 2) 基准变换下取两脚锚点（腿 FK 角度保持本帧最终值，跨步 / 屈膝 / 抬膝都保留）
  root.updateWorldMatrix(true, true);
  const anchors = limbs.map((limb) => limb.tip.getWorldPosition(new THREE.Vector3()));
  // 地板兜底：锚点只有**低于**地面时才被顶上来。抬脚 / 迈步帧锚点在地面之上，
  // 这行不会动它 —— 所以「脚抬起」与「脚贴地」的原有语义都不变。
  const groundY = input.groundY;
  if (groundY !== undefined && Number.isFinite(groundY)) {
    for (const a of anchors) {
      if (a.y < groundY) a.y = groundY;
    }
  }

  // 2.5) v9s.155 落脚目标：锚点向世界目标点混合（只动水平，y 保留 FK）。
  //      `targetWeight` 由调用方按「下盘轴与移动方向的角差 / 速度」淡入，
  //      为 0 时这条分支整段跳过 —— 直线行走逐位等于旧行为。
  //
  // v0.9.375 · `positionLock: false` 跳过本段与 3.4（见 `IKViewConfig.positionLock`）。
  // 这两段是「拉腿」的**唯一**来源：把脚钉在世界落点上，身体走开 / 被惯性推走，髋脚距
  // 超过腿长就只能解成直棍。关掉后锚点就是**基准 FK 脚位**，下面的地板兜底 / 3.5 收缩 /
  // 两骨解算照跑 —— 脚仍不会陷进地面（那是垂直方向，不产生拉腿），但水平会滑。
  const positionLock = cfg.positionLock !== false;
  let swingDeg = 0;
  const tg = input.footTargets;
  // v9s.162：逐脚权重。停步交接时「被钉住的支撑脚」必须满权重，而摆动脚已经该
  // 交回 FK —— 一个数表达不了这件事，于是允许传数组。
  const twOf = (i: number): number => {
    const w = input.targetWeight;
    const v = typeof w === 'number' ? w : (w?.[i] ?? 0);
    return Math.max(0, Math.min(1, v));
  };
  const twMax = Math.max(twOf(0), twOf(1));
  if (tg && twMax > 1e-3 && positionLock) {
    let maxShift = 0;
    for (let i = 0; i < anchors.length; i++) {
      const t = tg[i];
      if (!t) continue;
      const twi = twOf(i);
      if (twi <= 1e-3) continue;
      const dx = t.x - anchors[i].x;
      const dz = t.z - anchors[i].z;
      maxShift = Math.max(maxShift, Math.hypot(dx, dz));
      anchors[i].x += dx * twi;
      anchors[i].z += dz * twi;
      // v9s.162 / v0.9.389：目标高度是**世界绝对高度**（与 `t.x` / `t.z` 同口径）。
      // 旧版把它当「偏移」加在锚点上 —— 而锚点是**基准**变换下的 FK 脚位，生产端量的
      // 是**真实**变换下的脚位，停步时差 120mm 量级，偏移必然加错基准。给绝对值就
      // 没有「基准」这回事了。按权重插值，与水平两条同形。
      if (t.y !== undefined && Number.isFinite(t.y)) {
        anchors[i].y += (t.y - anchors[i].y) * twi;
      }
    }
    swingDeg = maxShift;   // 诊断：本帧最大水平修正（m），见 IKDiagnostics.footShift

    // 可达性：锚点的 y 仍是 FK 的（脚离地高度不能让），水平一改，脚到髋的距离就可能
    // 超过腿长 —— 两骨解算会 clamp，脚停在球面上、方向对但位置不对（残差 0.1m，
    // 读作「脚滑」）。这里按球面**等比收一点**（0.1%）：脚被拖着走一两毫米，
    // 但绝不会出现「够不着」的抖动，也不会把脚抬离地面。
    // 注意：这一遍用的是**基准髋**（下面 3.5 还会在真实髋下再兜一次）。
    const hip = new THREE.Vector3();
    for (let i = 0; i < anchors.length; i++) {
      const limb = limbs[i];
      const L = (limb.upperLen + limb.lowerLen) * REACH_BUDGET;
      if (!(L > 0)) continue;
      limb.root.getWorldPosition(hip);
      const dx = anchors[i].x - hip.x;
      const dy = anchors[i].y - hip.y;
      const dz = anchors[i].z - hip.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > L && d > 1e-6) {
        const k = L / d;
        anchors[i].set(hip.x + dx * k, hip.y + dy * k, hip.z + dz * k);
      }
    }
  }

  // 3) 恢复真实变换
  pelvis.position.copy(current.pelvisPos);
  pelvis.rotation.x = current.pelvisRotX;
  pelvis.rotation.z = current.pelvisRotZ;
  lower.position.copy(current.lowerPos);
  lower.rotation.z = current.lowerRotZ;
  root.updateWorldMatrix(true, true);
  lower.updateWorldMatrix(true, false);

  // 3.4) 骨盆下沉 —— 「脚够不着就把身子沉下去」（`cfg.pelvisDropM`，默认关）。
  //
  // 站姿把腿用满了（待机 髋脚距/腿长 = 0.975），水平方向只剩几厘米余量。锚点一旦超出，
  // 两骨解算只有三条出路：脚滑走（溜冰）、腿解成直棍（拉直）、让髋降低。这条走第三条 ——
  // 人在够不着的时候本来就会把身体沉一点（Paragon 里步幅拉大时拉骨盆，同一思路）。
  //
  // 三条约束：
  //  · **只看踩在地上的脚**：空中的脚（跨步 / 抬腿）不该把身体拽下去 —— 那是正常摆动；
  //  · **按最紧的那只脚算一次**、一次落到位：逐脚迭代会让两脚互相推着往下沉；
  //  · **有状态**：需求出现时上升、消失时回正，各自一条时间常数。每帧直接算到位的话，
  //    跨过阈值那一帧骨盆瞬移（实测 24mm/帧），读作「身体被砸了一下」。
  const maxDropCfg = dropBudget;
  const dropState = input.dropState;
  let pelvisDrop = 0;
  if (maxDropCfg > 0 && positionLock) {
    const floorY = Number.isFinite(groundY as number) ? (groundY as number) : 0;
    const hipDropProbe = new THREE.Vector3();
    let need = 0;
    for (let i = 0; i < anchors.length; i++) {
      const limb = limbs[i];
      const maxLen = limb.upperLen + limb.lowerLen;
      if (!(maxLen > 0)) continue;
      if (anchors[i].y - floorY > PELVIS_CONTACT_M) continue;   // 在空中：不参与
      limb.root.getWorldPosition(hipDropProbe);
      const h = Math.hypot(anchors[i].x - hipDropProbe.x, anchors[i].z - hipDropProbe.z);
      const safe = maxLen * PELVIS_DROP_BUDGET;
      if (h >= safe) continue;          // 水平自己就超了，下沉救不了（交给 3.5 滑）
      const allowedDown = Math.sqrt(safe * safe - h * h);
      const actualDown = hipDropProbe.y - anchors[i].y;
      if (actualDown > allowedDown) need = Math.max(need, actualDown - allowedDown);
    }
    // 按有效权重缩放：IK 只把脚拉 65% 的时候，身体也就只该沉 65%。
    need = Math.min(need * ikWeight, maxDropCfg);
    if (dropState) {
      const dt = Math.max(1e-4, input.dtSec ?? 1 / 60);
      // 上升 / 回正两条时间常数在 `anim/pelvis-drop.ts` 的 `smoothDrop` 里（与不跑 IK
      // 时那条淡出同源，避免「这里一套、那里一套」的两份实现）。
      dropState.v = Math.max(0, Math.min(maxDropCfg,
        smoothDrop(dropState.v, need, dt, { up: PELVIS_DROP_UP, down: PELVIS_DROP_DOWN })));
      pelvisDrop = dropState.v;
    } else {
      pelvisDrop = need;
    }
    if (pelvisDrop > 1e-4) {
      pelvis.position.y -= pelvisDrop;
      root.updateWorldMatrix(true, true);
    }
  } else if (dropState) {
    // 功能关掉 → 立刻回中立。不写 `pelvis`：关掉的帧本来就该逐位等于旧行为。
    dropState.v = 0;
  }

  // 3.5) 可达性收缩 —— 必须在**真实变换**下做。
  //
  // 锚点取的是「基准变换下的 FK 脚位」，而 `captureIKBase` 之后还有好几层会推骨盆：
  // 1.1 停步惯性（`pelvis.position.x/z += stopBodyX/Z`）、1.7 基础体态升降、
  // v9s.55 待机斜跨下沉、4.03 转身重心转移。髋跟着走、锚点留在世界里 —— 两者的
  // 距离可能超过上/下骨之和。旧版只在 2.5 步用「基准髋」收过一次，推完之后就没人
  // 管了，`solveTwoBoneIK` 只能把 D 夹到 `maxReach`：此时 α=β=0 → 膝完全伸直，
  // 一条腿被解成一根直棍 —— 用户说的「停下来一瞬间腿被拉平」。
  //
  // 真 rig 逐帧实测：走→停收相 `stopT` 0.63~0.89 连续 10 帧 `clamped=1`、右膝
  // `0.00rad`、残差 11mm（瘦高 5mm），同期 `stopShift` 峰值 7cm 把髋横着推离落点。
  // 垂直方向早有 `lower.position.y += stopBodyDip` 补偿（见 voxel-rig 1.1），
  // 水平方向是 v9q 故意不补的（让上下半身同步），于是这份差值全压在腿长上。
  //
  // 这里在求解前按**真实髋**把「真正够不着」的那部分等比收回来，收到
  // `maxReach × REACH_BUDGET`（0.999）留一点膝弯余量（与站定姿态实测的 0.09rad 一致）。
  // 阈值刻意取 `maxReach` 而不是 `0.999 × maxReach`：只有 `solveTwoBoneIK` 本来
  // 要 clamp 的帧才动，可达帧一律不碰 —— 否则会把好端端弯着的腿也收成直的。
  // 等比收缩不改变方向，脚仍落在同一条视线里，只沿「髋→锚点」退几毫米；
  // `overReach` 记下原本够不着多少，供诊断 / 验收读。正常帧 d ≤ maxReach，
  // 这一整段零影响（正常行走 golden / 快照逐位不变）。
  const hipReal = new THREE.Vector3();
  let overReach = 0;
  for (let i = 0; i < anchors.length; i++) {
    const limb = limbs[i];
    const maxLen = limb.upperLen + limb.lowerLen;
    if (!(maxLen > 0)) continue;
    limb.root.getWorldPosition(hipReal);
    const dx = anchors[i].x - hipReal.x;
    const dy = anchors[i].y - hipReal.y;
    const dz = anchors[i].z - hipReal.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > maxLen && d > 1e-6) {
      const safe = maxLen * REACH_BUDGET;
      const k = safe / d;
      anchors[i].set(hipReal.x + dx * k, hipReal.y + dy * k, hipReal.z + dz * k);
      overReach = Math.max(overReach, d - safe);
    }
  }

  const weight = ikWeight;
  const maxCorrection = (Math.max(0, cfg.maxCorrectionDeg) * Math.PI) / 180;
  let clamped = 0;

  // 脚锁的参考朝向：此刻髋 / 膝还是本帧的 FK 值。**只取踝的父链**，不含踝自己的局部旋转 ——
  // 否则上一帧写进去的补偿会被当成「基准」，逐帧累加，脚腕会一直往里拧。
  // 契约：踝节点的局部旋转归 IK 独占，其它层不要写它。
  //
  // v9s.167：站桩转身的「脚掌钉住世界朝向」**不在这里做** —— 这个 target 的语义是
  // 「保持 IK 之前的模型朝向」，它天然跟着身体转；把世界 yaw 塞进来等于换掉这套基准，
  // 换算与优先级都会打架。脚掌朝向由最后一层（`voxel-rig` 的 4.06）统一写。
  const footRest = limbs.map((limb) => (limb.ankle ? quatParentInModel(limb.ankle, root) : null));

  for (let i = 0; i < limbs.length; i++) {
    const limb = limbs[i];
    // 锚点转到下盘局部；再减去 hip 的固定局部位置 → 相对 hip 原点（未旋转）的目标向量
    const local = lower.worldToLocal(anchors[i].clone());
    const target = {
      x: local.x - limb.root.position.x,
      y: local.y - limb.root.position.y,
      z: local.z - limb.root.position.z,
    };
    // v9s.x：膝盖偏转 —— 先把髋绕垂直轴转过去，再把目标向量反着转回髋的局部坐标，
    // 这样两骨解算仍在「已经转过去的平面」里进行，脚掌依旧落在锚点上（只是膝朝那边弯）。
    // `limb.root.rotation.y` 没有别的层写（髋的偏航在下盘 `lower` 上），所以这里是**赋值**
    // 不是自增 —— 自增会逐帧累积。
    const ky = weight * (tg?.[i]?.kneeYaw ?? 0) * twOf(i);
    limb.root.rotation.y = ky;
    if (Math.abs(ky) > 1e-6) {
      const ck = Math.cos(ky);
      const sk = Math.sin(ky);
      const tx = target.x * ck - target.z * sk;
      const tz = target.x * sk + target.z * ck;
      target.x = tx;
      target.z = tz;
    }
    const sol = solveTwoBoneIK(target, limb.upperLen, limb.lowerLen, limb.bend);
    if (sol.clamped) clamped += 1;
    const angles = blendIKAngles(
      {
        rootPitch: limb.root.rotation.x,
        rootRoll: limb.root.rotation.z,
        jointPitch: limb.joint.rotation.x,
      },
      sol,
      weight,
      maxCorrection,
    );
    limb.root.rotation.x = angles.rootPitch;
    limb.root.rotation.z = angles.rootRoll;
    limb.joint.rotation.x = angles.jointPitch;
    // 脚锁放在最后：髋 / 膝的新角度已经在链上，此刻算出来的局部四元数才把「被拧掉的那部分」抵消掉。
    if (footRest[i] && limb.ankle) {
      lockModelRotation(limb.ankle, root, footRest[i]!, weight);
    }
  }

  // 4) 诊断：钉地后脚位与锚点的残差（权重 1 且目标可达时应趋近 0）
  root.updateWorldMatrix(true, true);
  let maxError = 0;
  for (let i = 0; i < limbs.length; i++) {
    const p = limbs[i].tip.getWorldPosition(new THREE.Vector3());
    maxError = Math.max(maxError, p.distanceTo(anchors[i]));
  }
  return { active: true, weight, clamped, maxError, swingDeg, overReach, pelvisDrop, pelvisDropBudget: dropBudget };
}
