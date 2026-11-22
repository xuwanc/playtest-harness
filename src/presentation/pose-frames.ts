import * as THREE from 'three';

/**
 * v0.9.393 · 骨链的「IK 边界条件」投影（**只读诊断**，不参与渲染）。
 *
 * ## 为什么要有它
 *
 * 代码里三条链（手 / 腿 / 躯干）各自用一套完全不同的语言描述姿态：
 *
 * | 链 | 现在写成什么 | 换算点 |
 * |---|---|---|
 * | 手 | 锁骨空间欧拉（YXZ）+ 肘单轴 | `setJoint` / `editJoint` |
 * | 腿 | 世界脚位 → 髋空间 → 夹预算 | `rig-ik` / `foot-plant` |
 * | 躯干 | 总欧拉 + 每段分摊权重 + 偏航累计曲线 | `solveTorso` |
 *
 * 三套语言之间不可比，于是每加一个效果都要重新回答一遍「这个量写在哪一层免不免费」
 * （v0.9.390 的余量账就是这个问题的代价）。更具体的后果：`bladePitch` 的挂点反解
 * 只能读「肩 + 肘的欧拉 x 之和」，实测三连击 p95 偏 20.8~35.9°（见 known-limits）。
 *
 * 这一层把三条链**投影成同一组四个量**，只读、不改任何骨骼：
 *
 * ```
 *   dir    根 → 末端的单位方向（根骨父空间）        2 自由度
 *   reach  |根 → 末端| / 骨链总长                   1 自由度
 *   pole   关节在「垂直于 dir 的平面」上的朝向      1 自由度（= 上臂/大腿滚转）
 *   twist  末端绕自身长轴相对「无滚转链」的偏差     1 自由度
 * ```
 *
 * 前三个合起来就是两骨链的全部 4 个自由度；`twist` 是「末端朝向」里唯一不能被
 * 它们解释的那一个分量 —— 它现在由**上臂滚转**承担（没有 twist 骨），所以它和
 * `pole` 抢同一个量。这个投影层的作用就是把这件事变成可读的数字：
 *
 * - `pole` 的分布窄（全在 ±30° 内）→ 说明这个自由度现在没在用，独立出来收益小；
 * - `twist` 的分布宽（作者在用它表达掌心朝向）→ 说明末端朝向确实被需要，但正被
 *   `pole` 兼职承担，这就是「加 twist 骨」或「明确标 `twistAt: 'effector'`」的依据。
 *
 * ## 口径
 *
 * 一律在**链根挂载点的父骨骼空间**里表达（`frame` 字段会写清是哪一个）：
 *
 * - 手 → `chest`：`dir` 是「手相对胸口的方向」，胸口转了它不跟着转；
 * - 腿 → `pelvis`：`dir` 是「脚相对胯的方向」；
 * - 躯干 → `root`（模型空间）：`dir` 是「胸口相对骨盆的方向」。
 *
 * 三条链的参考骨骼不同，所以**同一个数字在三处含义不同** —— 这正是必须显式声明
 * 参考系的原因，不是设计缺陷。想让三条链共用一套读数，就得统一到这个口径。
 *
 * 纯函数 `chainFrameOf` 只吃数值、可单测；`projectChain` 负责从 Object3D 取数。
 */

/** 参考系名字：链根挂载点的父骨骼。写进数据 / 读数，避免「同一个 dir 三种含义」。 */
export type ChainFrameName = 'chest' | 'pelvis' | 'model';

export interface ChainFrame {
  /** 参考骨骼（`dir` / `pole` / `twist` 都在它的空间里） */
  frame: ChainFrameName;
  /** 根在参考空间的位置（米） */
  root: [number, number, number];
  /** 末端在参考空间的位置（米） */
  end: [number, number, number];
  /** 根 → 末端的单位方向 */
  dir: [number, number, number];
  /** `dist / spanRest`：1.0 = 刚好伸直；>1 = 骨被拉伸（`limb-stretch` 上限 1.6） */
  reach: number;
  /** 根 → 末端的实际距离（米，含骨拉伸） */
  dist: number;
  /** **静止**骨链总长（米，构造值，不含拉伸） */
  span: number;
  /** 实时骨长 / 静止骨长（`applyStretchPose` 写的 `boneU/boneL.scale.y`） */
  stretch: number;
  /**
   * 弯曲角（rad，0 = 伸直、π = 完全折叠）。
   *
   * **口径随 `segments` 变，见 `segments` 字段**：
   * - 2 段（手 / 腿）：余弦定理，就是折线内角的补角 —— 唯一确定；
   * - ≥3 段（躯干）：弦长 / 弧长反解**等效圆弧**的总转角。
   *
   * 为什么不能一套公式走到底：两段是**折线**（`d = 2s·sin(bend/2)`），三段以上
   * 趋近**圆弧**（`d/s = sin(θ/2)/(θ/2)`），是两个不同的几何。用折线公式套三段会
   * 系统性低估 —— 实测 stooped 的脊柱弦长/弧长 0.9923，折线公式读 13.2°，
   * 圆弧反解是 **24.5°**，差 11°。
   */
  bend: number;
  /**
   * 这条链按几段折线／弧段计。
   *
   * 2 = 两骨链（`bend` 走余弦定理）；≥3 = 多段脊柱（`bend` 走圆弧反解）。
   * **`bend` 的数字离开这个字段就没有意义**，所以它必须跟读数一起走。
   */
  segments: number;
  /** 关节（肘 / 膝 / 脊柱中点）在垂直于 `dir` 平面上的单位方向 */
  pole: [number, number, number];
  /**
   * `pole` 相对**参考方向**（`poleRef`，缺省 −Z = 角色身后）的极角（rad，±π）。
   *
   * 基准选身后而不是世界上方：四肢的关节在默认姿态下朝后（肘 / 膝都是），
   * 用 −Z 作 0 度时这个角在自然姿态下就接近 0，读数不会卡在 ±180 的跳变处
   * （v0.9.393 的探针第一版就是用 +Y 作基准，于是 p50 恒 −173°、毫无信息量）。
   *
   * 退化时（`dir` 几乎平行于 `poleRef`）改用 `dir` 的另一个正交轴，`poleDegenerate` 标出。
   */
  poleAngle: number;
  /** `dir` 与 `poleRef` 过于平行，`poleAngle` 的基准已切换 */
  poleDegenerate: boolean;
  /**
   * 末端绕自身长轴相对「无滚转链」的偏差（rad，±π）。
   *
   * 参考姿态取 `setFromUnitVectors(骨长轴, dir)` 的**最小旋转**（不含任何绕 `dir`
   * 的附加转），所以这个量就是「整条链累积出来的、末端额外的滚转」。
   * 对齐结果：躯干链的 `twist` 应当 ≈ `bodyYaw`（自检用），腿链应当 ≈ 0。
   */
  twist: number;
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qc = new THREE.Quaternion();

const AXIS_NEG_Y = /* @__PURE__ */ new THREE.Vector3(0, -1, 0);
const AXIS_POS_Y = /* @__PURE__ */ new THREE.Vector3(0, 1, 0);
const AXIS_NEG_Z = /* @__PURE__ */ new THREE.Vector3(0, 0, -1);

function wrapPi(a: number): number {
  const TAU = Math.PI * 2;
  let x = a % TAU;
  if (x > Math.PI) x -= TAU;
  if (x < -Math.PI) x += TAU;
  return x;
}

/**
 * 纯数值核心：给定已换算到参考空间的三点 + 骨链总长，算出 `ChainFrame`。
 *
 * `pRoot` / `pJoint` / `pEnd` 必须是**同一个空间**（参考骨骼空间）里的坐标；
 * `qEnd` 是末端在**同一空间**里的朝向。调用方负责换算，这里不碰 Object3D。
 *
 * @param boneAxis 骨长轴方向（四肢 `(0,-1,0)`、躯干 `(0,1,0)`），用于构造参考姿态
 * @param spanRest **静止**骨链总长（不含拉伸）；`spanLive` 是含拉伸的实时长度
 * @param poleRef  `poleAngle` 的 0 度基准（缺省 −Z = 角色身后）
 * @param segments 段数：2 = 两骨链（`bend` 走余弦定理），≥3 = 多段（走圆弧反解）
 */
export function chainFrameOf(
  frame: ChainFrameName,
  pRoot: THREE.Vector3,
  pJoint: THREE.Vector3,
  pEnd: THREE.Vector3,
  qEnd: THREE.Quaternion,
  spanRest: number,
  boneAxis: THREE.Vector3,
  spanLive = spanRest,
  poleRef: THREE.Vector3 = AXIS_NEG_Z,
  segments = 2,
  out?: ChainFrame,
): ChainFrame {
  const total = pEnd.distanceTo(pRoot);
  const dir = _v1.subVectors(pEnd, pRoot);
  if (dir.lengthSq() < 1e-12) dir.copy(boneAxis);
  dir.normalize();

  // ---- pole：关节位置投影到垂直于 dir 的平面 ----
  const toJoint = _v2.subVectors(pJoint, pRoot);
  const along = toJoint.dot(dir);
  const pole = _v3.copy(toJoint).addScaledVector(dir, -along);
  const poleLen = pole.length();
  const degenerate = poleLen < 1e-6;
  if (degenerate) {
    // 链打直：屈曲平面在物理上无定义，任选一个与 dir 正交的方向占位。
    // 注意不能写 `boneAxis × dir` —— 打直时两者平行，叉积是零向量，
    // 归一化会得到 NaN（v0.9.393 探针第一版就是这样，腿的 pole 全变 −174°）。
    pole.copy(poleRef).addScaledVector(dir, -poleRef.dot(dir));
    if (pole.lengthSq() < 1e-12) pole.copy(boneAxis).cross(dir);
    if (pole.lengthSq() < 1e-12) pole.set(1, 0, 0).addScaledVector(dir, -dir.x);
    pole.normalize();
  } else {
    pole.multiplyScalar(1 / poleLen);
  }

  // ---- poleAngle：参考方向投影到同一平面作 0 度 ----
  const refPerp = new THREE.Vector3().copy(poleRef).addScaledVector(dir, -poleRef.dot(dir));
  let refDegenerate = refPerp.length() < 0.2;
  if (refDegenerate) {
    // 换一个与 dir 夹角最大的基轴，避免「基准自己退化了还硬算」
    const alt = Math.abs(dir.y) < 0.9 ? AXIS_POS_Y : new THREE.Vector3(1, 0, 0);
    refPerp.copy(alt).addScaledVector(dir, -alt.dot(dir));
  }
  if (refPerp.lengthSq() < 1e-12) refPerp.copy(boneAxis);
  refPerp.normalize();
  const side = new THREE.Vector3().crossVectors(dir, refPerp).normalize();
  const poleAngle = Math.atan2(pole.dot(side), pole.dot(refPerp));

  // ---- twist：末端朝向相对「最小旋转链」的绕轴偏差 ----
  const qNatural = _qa.setFromUnitVectors(boneAxis, dir);
  const qRes = _qb.copy(qNatural).invert().multiply(qEnd);
  const twist = wrapPi(2 * Math.atan2(
    qRes.x * dir.x + qRes.y * dir.y + qRes.z * dir.z,
    qRes.w,
  ));

  // ---- bend ----
  let bend = 0;
  if (segments > 2) {
    // 多段：弦长 / 弧长反解等效圆弧的总转角。用**实时**弧长（含拉伸），
    // 否则被拉长的那部分会被算成「弯了」。
    bend = arcAngleOf(spanLive > 1e-9 ? total / spanLive : 1);
  } else {
    const lu = pJoint.distanceTo(pRoot);
    const ll = pEnd.distanceTo(pJoint);
    if (lu > 1e-6 && ll > 1e-6) {
      const c = clampCos((lu * lu + ll * ll - total * total) / (2 * lu * ll));
      bend = Math.PI - Math.acos(c);
    }
  }

  const dst = out ?? ({} as ChainFrame);
  dst.frame = frame;
  dst.root = [pRoot.x, pRoot.y, pRoot.z];
  dst.end = [pEnd.x, pEnd.y, pEnd.z];
  dst.dir = [dir.x, dir.y, dir.z];
  dst.dist = total;
  dst.span = spanRest;
  dst.stretch = spanRest > 1e-9 ? spanLive / spanRest : 1;
  dst.reach = spanRest > 1e-9 ? total / spanRest : 0;
  dst.bend = bend;
  dst.segments = segments;
  dst.pole = [pole.x, pole.y, pole.z];
  dst.poleAngle = poleAngle;
  dst.poleDegenerate = degenerate || refDegenerate;
  dst.twist = twist;
  return dst;
}

function clampCos(c: number): number {
  return c < -1 ? -1 : c > 1 ? 1 : c;
}

/**
 * 弦长 / 弧长比 → 等效圆弧的总转角（rad）。
 *
 * 等长等角弧段的链，末端弦长与总弧长之比是 `sin(θ/2) / (θ/2)`：伸直时 = 1，
 * 折成半圆（θ = π）时 = 2/π。`sin(x)/x` 在 `(0, π]` 上单调，二分即可。
 *
 * 为什么不用「各段 `rotation.x` 之和」：那是**欧拉分量之和**，`YXZ` 复合下没有
 * 几何意义。实测 stooped 体型三段 x 分量之和 58.6°，真实弯折只有 24.5° ——
 * 差 34°，因为每段转时前一段的 yaw 已经把后面那段的弯曲轴转走了。
 */
function arcAngleOf(z: number): number {
  if (!(z < 1)) return 0;        // z ≥ 1 或 NaN：当作伸直
  if (!(z > 0)) return Math.PI;  // z ≤ 0：当作完全折叠
  let lo = 0;
  let hi = Math.PI;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (Math.sin(mid) / mid > z) lo = mid;
    else hi = mid;
  }
  return 2 * ((lo + hi) / 2);
}

export interface ProjectChainInput {
  /** 参考骨骼：`dir` / `pole` / `twist` 都在它的空间里 */
  frame: ChainFrameName;
  /** 提供参考空间世界变换的节点（`frame` 名字对应它） */
  frameNode: THREE.Object3D;
  /** 链根（肩 / 髋 / 骨盆） */
  root: THREE.Object3D;
  /** 中间关节（肘 / 膝 / 脊柱中点） */
  joint: THREE.Object3D;
  /** 末端（手 / 踝 / 胸口） */
  end: THREE.Object3D;
  /** 骨长轴上段 / 下段（米，**静止**值），加起来是 `span` */
  lenU: number;
  lenL: number;
  /** 实时骨长 / 静止骨长（`boneU/boneL.scale.y`），供 `stretch` 读数；缺省 1 */
  stretchU?: number;
  stretchL?: number;
  /** 骨长轴（四肢 `(0,-1,0)`、躯干 `(0,1,0)`） */
  boneAxis?: THREE.Vector3;
  /** `poleAngle` 的 0 度基准（缺省 −Z = 角色身后） */
  poleRef?: THREE.Vector3;
  /**
   * 链的段数（缺省 2 = 两骨链）。
   *
   * 只影响 `bend` 的算法：2 段走余弦定理，≥3 段走弦长反解圆弧。躯干必须传真实
   * 段数（`spineSegs`），否则一条三段的脊柱会被当两段算，`bend` 系统性低估。
   */
  segments?: number;
  /** 复用上一次的返回对象，避免每帧分配 */
  out?: ChainFrame;
}

/**
 * 从 Object3D 取数并投影。**调用方必须先 `updateWorldMatrix(true, true)`。**
 *
 * 只读：不写任何节点的 position / quaternion / matrix，也不改 `matrixAutoUpdate`。
 */
export function projectChain(input: ProjectChainInput, out?: ChainFrame): ChainFrame {
  const { frameNode, root, joint, end } = input;
  const boneAxis = input.boneAxis ?? AXIS_NEG_Y;

  const qFrameInv = frameNode.getWorldQuaternion(new THREE.Quaternion()).invert();
  const pFrame = frameNode.getWorldPosition(new THREE.Vector3());

  const pRoot = root.getWorldPosition(new THREE.Vector3()).sub(pFrame).applyQuaternion(qFrameInv);
  const pJoint = joint.getWorldPosition(new THREE.Vector3()).sub(pFrame).applyQuaternion(qFrameInv);
  const pEnd = end.getWorldPosition(new THREE.Vector3()).sub(pFrame).applyQuaternion(qFrameInv);

  const qEndWorld = end.getWorldQuaternion(new THREE.Quaternion());
  const qEnd = qFrameInv.clone().multiply(qEndWorld);

  const spanRest = Math.max(1e-6, input.lenU + input.lenL);
  const spanLive = Math.max(1e-6,
    input.lenU * (input.stretchU ?? 1) + input.lenL * (input.stretchL ?? 1));

  return chainFrameOf(
    input.frame, pRoot, pJoint, pEnd, qEnd,
    spanRest, boneAxis, spanLive, input.poleRef,
    input.segments ?? 2,
    out ?? input.out,
  );
}

/** 一条链的静态描述，供 `voxel-rig` 构造时登记、逐帧投影。 */
export interface ChainSpec {
  frame: ChainFrameName;
  frameNode: THREE.Object3D;
  root: THREE.Object3D;
  joint: THREE.Object3D;
  end: THREE.Object3D;
  lenU: number;
  lenL: number;
  boneAxis?: THREE.Vector3;
}

/** 参考上方向常量导出，便于测试断言「躯干 twist ≈ bodyYaw」时的口径说明。 */
export const CHAIN_UP = AXIS_POS_Y;
export const CHAIN_NEG_Y = AXIS_NEG_Y;
