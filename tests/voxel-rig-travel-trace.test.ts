import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';
import type { Intents } from '../src/core';

/**
 * 世界位移对拍 —— 补上 `voxel-rig-frame-trace` 看不见的那一维。
 *
 * ## 为什么需要第二把尺子
 *
 * 落脚 IK 的契约是「把脚钉在**世界**的某个点上」。这个契约只有角色真的在世界里移动时
 * 才有意义 —— 而 `voxel-rig-frame-trace` 从不给骨架根节点设位置：它 `createVoxelRig()`
 * 之后逐帧 `update()`，`rig.group` 永远停在原点。于是「世界锚点」退化成「本地坐标常量」，
 * 髋走到哪脚就跟到哪，钉地修正量恒为几毫米 —— **整条链路在旧对拍里从未被执行过**。
 *
 * 线上不是这样：`three-scene` 每帧把 `playerRoot.position` 设成 `c.position`。差的
 * 就是这一行。用户报的「反向轻推摇杆脚被拉直」，本地对拍全绿、实机是直的，原因在此。
 *
 * ## 两种体型都跑
 *
 * 标准角色腿长 0.4m、瘦高 0.68m。绝对预算差 1.7 倍，而「半步 / 腿长」的比几乎不变 ——
 * 于是同一条腿在两副骨架上不一定同时直，短腿那副在俯视镜头里也不容易看出来。
 * 用户 2026-11-15：「可以在瘦高角色上做测试，默认角色腿太短很多问题无法暴露」。
 *
 * ## 量五件事
 *
 * 1. **直腿**：相位说「支撑」而 `髋脚距 / 腿长 > 0.995`（膝角 < 0.1rad）。**权重无关** ——
 *    纯 FK 也会这么干。
 * 2. **超伸**：锚点超出腿长多少。非零 = 两骨解算被夹取，夹取的结果必然是直腿。
 * 3. **浮脚**：`plantW ≥ 0.99` 且相位在支撑相的脚离地多高。
 * 4. **滑移**：支撑脚单帧水平位移。它是「钉地」的反面 —— 修 1/2/3 时不能把它换来。
 * 5. **空中被拽**：脚已经在空中（离地 > 5cm），单帧水平位移却超过 `YANK_M`。
 *    用户 2026-11-15：「可以接受离地正常摆动，但不能接受离地被拉扯」—— 这一项就是那条
 *    边界：空中可以走、可以甩，但不能一帧瞬移。
 *
 * ## 这几个数是**债**，不是目标
 *
 * 站姿把腿用满了（待机 髋脚距/腿长 = 0.975），水平方向只剩几厘米预算。锚点一旦落到
 * 可达圆外，两骨解算只有三条路：滑脚（溜冰）、直腿（拉直）、抬髋。解算层的旋钮只在
 * 这三者之间换（实测表见 `docs/systems/leg-reach-budget.md` §1.2）。真正的解法是驱动层长出
 * 「接触 + 骨盆高度」，在那之前这里锁的是**不许变差**。
 *
 * 唯一允许的更新方式：`UPDATE_TRAVEL_TRACE=1 npx vitest run tests/voxel-rig-travel-trace.test.ts`
 * 然后**必须**用 `TRAVEL_TRACE_OUT=<旧路径> ...` 导出旧 golden 逐帧比对，证明骨架树 0 差异、
 * 每一项数值差异都能解释，否则这份对拍就退化成「每次重录」。
 */

const RAW = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as { view: { ik: { footSwing: { enabled?: boolean } } } };

/** 剧本：慢速 / 反向 / 横移 —— 只有这几段会让落脚 IK 真正接管（角差 ≥ 8°）。 */
const SCRIPT: Array<{ note: string; frames: number; intent: Partial<Intents> }> = [
  { note: '待机', frames: 24, intent: {} },
  { note: '前进', frames: 36, intent: { moveZ: 1 } },
  { note: '前进轻推', frames: 40, intent: { moveZ: 0.22 } },
  { note: '后退', frames: 30, intent: { moveZ: -1 } },
  { note: '反向轻推', frames: 54, intent: { moveZ: -0.15 } },
  { note: '横移', frames: 30, intent: { moveX: 1 } },
  { note: '横移轻推', frames: 30, intent: { moveX: 0.2 } },
  { note: '斜退（反向 + 横）', frames: 30, intent: { moveZ: -0.6, moveX: 0.6 } },
  { note: '停步', frames: 28, intent: {} },
  // 用户报的原话：「反向轻推摇杆脚会被拉直」。从**站定**直接轻推反向，和「走着走着
  // 往后」不是一回事：相位停在原地、`hold` 还握着、脚已经钉住。
  { note: '站定 → 反向轻推', frames: 54, intent: { moveZ: -0.15 } },
];

const BODIES = ['standard', 'tall'] as const;
type Body = typeof BODIES[number];

/** 体型覆盖（腿长 / 躯干 / 头）—— 与 `view.bodyTypes` 的语义一致，取 `.voxel` 那半。 */
function voxelOf(body: Body): Record<string, unknown> {
  const bt = (CONFIG.view as unknown as { bodyTypes?: Record<string, { voxel?: object }> })
    .bodyTypes?.[body];
  return { ...CONFIG.view.voxel, ...(bt?.voxel ?? {}) };
}

const GOLDEN = new URL('./__golden__/voxel-rig-travel-trace.json', import.meta.url);

/**
 * 债的上限。**目标都是 0**，只是还没到 —— 两副骨架分开记，因为绝对尺码不同，
 * 合成一个数只会互相掩盖（矮个子的 40mm 在瘦高身上是 68mm）。
 *
 * 改这些数必须在提交信息里写清「为什么这次允许变差」。
 */
const DEBT: Record<Body, {
  straight: number; overReach: number; floating: number; yank: number; sink: number;
}> = {
  // v9s.x：`ik.weight` 0.9 → 1 之后重锁。这一改把**穿地**从 9.5mm 打到 0.1mm：
  // 那 9.5mm 从来不是「摆动脚擦地」，而是 IK 只做九成时，姿态层 4.5cm 下沉的
  // 10% 泄漏 —— 落在**支撑脚脚尖**上（详见 `systems/pelvis-height.md` §4）。
  //
  // 2026-11-16 二改：`moveCrouchM` 0.045 → 0.065（用户「6.5cm 不算大」）。下沉多 2cm，
  // 支撑脚被压进去的量从 0.1mm 涨到 1.9mm —— 这一项天生与下沉深度同阶（髋沉多少、
  // IK 拉不回来的那部分就压多深），不是新债。**陷地帧数仍是 0**（超 2mm 的帧为 0），
  // 所以是「极值抬高」而不是「一片脚在地上」。
  // 连带（standard / tall）：直腿 6/0 → 3/0，超伸 39/9 → 17/2，浮脚与被拽持平。
  //
  // === v0.9.361：整套上限**重置**，因为旧值被坐标系错误污染 ===
  //
  // 上一版把 `rig.group.position` 设成角色位置，却从不设朝向 —— 而这套剧本里
  // `bodyYaw` 从 0° 一路转到 **279.8°**（后退段就已经 91°：角色是转身向后走，不是
  // 倒退走）。于是整张位移表的四分之三是在「骨架朝向 0、角色其实已经转走」的
  // 混合坐标系里量的，IK 按错的朝向解算，量出来的债务里混着脚手架自己造的伪债。
  //
  // 换成 `mountRig` 之后全线下降（不是「变差了所以放宽」，是**变好了所以收紧**）：
  //
  // | 项 | standard 旧 → 新 | tall 旧 → 新 |
  // |---|---|---|
  // | 直腿帧 | 3 → **0** | 0 → **0** |
  // | 超伸 | 34.3mm → **5.3mm** | 16.3mm → **0** |
  // | 浮脚帧 | 76 → **69** | 52 → **36** |
  // | 被拽帧 | 2 → **1** | 3 → **2** |
  // | 脚底最低 | 0.1mm → **0.0mm** | 0.8mm → **0.0mm** |
  //
  // 上限收到实测值（+ 千分位余量），否则「超伸 34mm 上限」会放过一个 30mm 的回归。
  // 2026-11-20 · v0.9.380 惯性倾斜支点：超伸 5.3 → **9.6mm**（只 standard），这是**换来**的。
  //
  // `pelvisPivot` 0.13 → 0.4（骨盆绕「髋下方 5.1cm」→「下方 16cm」的一点转），侧倾
  // 3.85° 时的骨盆横移从 3.5mm 涨到 10.7mm。换来的是**支撑脚浮空帧下降**
  // （149 → 145）—— 脚更贴地，因为「绕支点转」把脚从「被甩开」变成了「几乎不动」。
  //
  // 超伸全部记在「斜退（反向 + 横）」那一格：角色转身向后走时骨盆横移 10.7mm，
  // 脚被锚在侧后方，腿的**横向余量**不够。不是脚被甩开，是膝盖顶死（`ikOverReach`
  // 是几何上的「够不着」，IK 钳制之后脚并没有飞起来）。
  //
  // 上限只放到实测值 + 0.4mm。**再往上（pivot 0.6 / 0.8 / 1.0）实测 12.6 / 15.6 / 16.0mm，
  // 全部落在斜退同一格**，根因是腿的横向余量，不是支点本身 —— 那条路要先把站姿 /
  // 屈膝的横向余量给够（`docs/systems/inertia-lean.md` §4），不能靠放松债务过。
  //
  // === v0.9.381：侧倾「共线」上线，超伸 10 → 17.1mm（有意的兑换） ===
  //
  // 新语义：连续一个方向转（过弯）时骨盆多担倾角、上身少担 —— 总倾角仍是 `leanSide`，
  // 只是折点从腰降到脚底。代价落在腿上：骨盆绕 Z 转 θ 会让一侧髋升高 `hipHalf·sinθ`，
  // 而默认站姿直腿、横向没有余量。上限滑到 0.5 时：
  //
  // | 上限 | 最大超伸 | 直腿帧 | 浮脚帧 |
  // | --- | --- | --- | --- |
  // | 0（旧行为） | 9.6mm | 0 | 69 |
  // | **0.5（本档）** | **17.1mm** | **0** | **64** |
  // | 1.0 | 22.1mm | 1 | 66 |
  //
  // 换来的：过弯时上身观感侧倾从 `0.31·leanSide` 降到 `0.11·leanSide`，浮脚少 5 帧，
  // 滑移中位 2.7 → 2.6mm。**直腿帧仍是 0** —— 那一条是硬线，所以没取 1.0。
  //
  // === v0.9.390：侧向支点走到脚底（`pelvisPivotRoll` 0.8 → 1.0） ===
  //
  // 当年卡住 1.0 的理由逐条复核，一条都没了：
  //   · 「tall 直腿 0 → 2」是 `leanLegGain = 0` 时代的读数 —— 0.45 的外展上线后不再复现；
  //   · 「斜退横向余量不够」实测只剩 **斜退 3 帧 1.7mm**（摆动相，`dip` 峰值 0.995）；
  //   · 浮脚反而**变少**（standard 64 → 53、tall 40 → 29），滑移中位不变。
  //
  // 所以超伸上限从 0.5mm 放到 2mm（实测 1.7mm + 0.3 余量），浮脚按实测收紧。
  // 这 1.7mm 不是「放松债务」换来的姿态 —— 是 `ikOverReach` 在摆动脚上夹取了 0.25%
  // 腿长，视觉无感；直腿帧仍是 0（硬线没动）。等接触状态机接管相位后再看它会不会归零。
  //
  // === v0.9.391：目标限速的闸门改了（`stance || foot.y < 0.05` → 支撑 / 收相 / 减速中） ===
  //
  // 那 1.7mm 超伸也一起没了，连带全线收紧（**不是放宽债务**）：
  // 浮脚 53 → 47、超伸 17.5 → 0mm、空中被拽 1 → 0 帧（单帧 max 434 → 196mm）、
  // 滑移 max 67.3 → 53.8mm。原因见 `foot-ik.md` §6.10：旧闸门在抬脚那几帧削目标，
  // 欠账攒着，等脚抬过 5cm 一帧还清 —— 那既是「跳到最大跨步」的成因，也是浮脚与
  // 被拽的成因。
  standard: { straight: 0, overReach: 0.001, floating: 47, yank: 0, sink: 0.001 },
  // 瘦高：直腿仍是 0；斜退那 3 帧 1.7mm 超伸也一起没了（浮脚 29 → 21）。
  tall: { straight: 0, overReach: 0.001, floating: 21, yank: 0, sink: 0.001 },
};

/**
 * 空中单帧水平位移超过这个值 = 被拽。
 *
 * 0.25m/帧 @60fps = 15 m/s。参照：全速跑（4.19 m/s）时摆腿**正常**峰值 185mm/帧
 * （脚要追上身体再甩到前面，9 帧走完 1.3m），9~12 m/s 是正常的。定 15 m/s 是为了
 * 只抓「瞬移」，不冤枉「甩得快」。
 *
 * 当前超线的帧全在斜退 / 后退：根因是「相位说摆动、脚还在地上蹭」那一段（锚点留在
 * 起摆点、身体走出 0.8m，最后两帧 `e→1` 一把甩过去），修法是接触状态机，见
 * `docs/systems/leg-reach-budget.md` §1.5。
 */
const YANK_M = 0.25;
/** 离地超过这个高度才算「在空中」（与 `foot-plant` 的 0.05 门槛一致）。 */
const AIR_M = 0.05;

function q(v: number): number {
  return Number.isFinite(v) ? Number(v.toFixed(4)) : Number.NaN;
}

function treeSig(root: { traverse: (cb: (o: any) => void) => void }): string {
  const parts: string[] = [];
  root.traverse((o: any) => {
    const p = o.position;
    const r = o.quaternion;
    parts.push(`${o.name || '?'}:${q(p.x)},${q(p.y)},${q(p.z)}/${q(r.x)},${q(r.y)},${q(r.z)},${q(r.w)}`);
  });
  const s = parts.join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * 世界变换指纹（与 `voxel-rig-frame-trace` 的同名列同一个用途）。
 *
 * `treeSig` 只认局部值：把腕部滞后角从 `wrist` 挪到 `hand`，世界结果逐位不变，
 * 局部指纹却整棵翻 —— 这把尺子会误报。世界指纹不误报：**换写法它不动，换姿态它才动**。
 */
function worldSig(root: any, stage: { update: () => void }): string {
  stage.update();
  const parts: string[] = [];
  root.traverse((o: any) => {
    const e = o.matrixWorld.elements;
    parts.push(`${o.name || '?'}:${q(e[12])},${q(e[13])},${q(e[14])}/${q(e[0])},${q(e[1])},${q(e[2])},${q(e[4])},${q(e[5])},${q(e[6])}`);
  });
  const s = parts.join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

type FootMetric = {
  w: number; y: number; dip: number; stance: boolean; air: boolean; x: number; z: number;
};

/**
 * 逐脚读数。`dip` = 髋到脚的三维距离 / 腿长 —— 1.0 就是腿伸直了，
 * 比读膝角稳（膝角在 0 附近受浮点噪声影响）。
 */
function feetMetrics(rig: any, legLen: number, gy: number): [FootMetric, FootMetric] {
  const out: FootMetric[] = [];
  for (const side of ['R', 'L'] as const) {
    let tip: any = null;
    rig.group.traverse((o: any) => { if (o.name === `footTip${side}`) tip = o; });
    const hip = tip.parent.parent.parent.parent;
    const hw = hip.getWorldPosition(new (tip.position.constructor as any)());
    const tw = tip.getWorldPosition(new (tip.position.constructor as any)());
    out.push({
      w: 0, y: tw.y, dip: hw.distanceTo(tw) / legLen, stance: false,
      air: tw.y - gy > AIR_M, x: tw.x, z: tw.z,
    });
  }
  return out as [FootMetric, FootMetric];
}

const makeRig = (body: Body, ik?: Record<string, unknown>, lean?: Record<string, unknown>) => createVoxelRig(
  voxelOf(body) as typeof CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
  { ...CONFIG.view.lean, ...lean },
  CONFIG.view.hurt, CONFIG.view.animation, { ...CONFIG.view.ik, ...ik }, CONFIG.view.links,
  CONFIG.view.weaponWrist, CONFIG.view.balance, traitsTable(CONFIG.core.combat),
) as any;

type Frame = {
  i: number;
  note: string;
  tree: string;
  /** 世界变换指纹 —— 搬通道时「局部变了、世界没变」由它来作证 */
  world: string;
  /** 最大超伸量（m）：锚点超出腿长的部分 */
  over: number;
  /** 本帧水平速度（m/s）。直腿只统计「在走」的帧 —— 待机起步那几帧本来就直。 */
  spd: number;
  /** 骨盆本帧下沉量（m） */
  drop: number;
  /** 本帧地面高度（角色根 y），用来算脚底穿入 */
  gy: number;
  feet: [FootMetric, FootMetric];
};

function capture(body: Body, ik?: Record<string, unknown>, lean?: Record<string, unknown>): Frame[] {
  const w = makeWorld();
  const rig = makeRig(body, ik, lean);
  // v0.9.361：摆位交给 `mountRig`（位置 + `bodyYaw`）。
  //
  // 旧写法只设 `rig.group.position`，朝向永远是 0 —— 横移 / 后退段 `bodyYaw` 转过
  // 90°~180°，整张位移表的水平量都少了旋转分量。这份对拍量的**全是水平量**，
  // 所以它是这次清洗里受影响最大的一个。
  const stage = mountRig(rig);
  stage.place(w.character);
  stage.update();
  const legLen = voxelOf(body).legLength as number;
  const frames: Frame[] = [];
  let i = 0;
  for (const step of SCRIPT) {
    for (let f = 0; f < step.frames; f++) {
      run(w, 1, intent(step.intent));
      // 这一行就是这把尺子的全部：线上 `three-scene` 每帧做的事（位置 + 朝向）。
      stage.place(w.character);
      rig.update(
        w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace,
      );
      stage.update();
      const g = rig.gaitDebug();
      const feet = feetMetrics(rig, legLen, w.character.position.y);
      feet[0].w = g.plantWR;
      feet[1].w = g.plantWL;
      // 相位上的支撑相：与 `foot-plant` 的 `sin φ ≥ 0` 同一判据（i=0 是右脚）。
      feet[0].stance = Math.sin(g.phase) >= 0;
      feet[1].stance = Math.sin(g.phase + Math.PI) >= 0;
      frames.push({
        i: i++, note: step.note, tree: treeSig(rig.group), world: worldSig(rig.group, stage), over: g.ikOverReach,
        spd: Math.hypot(w.character.velocity.x, w.character.velocity.z),
        drop: g.ikPelvisDrop, gy: w.character.position.y, feet,
      });
    }
  }
  rig.dispose();
  return frames;
}

type Audit = {
  n: number;
  dropMax: number;
  dropJump: number;
  straight: Frame[]; over: Frame[]; floating: Array<{ f: Frame; k: number; x: FootMetric }>;
  yanked: Array<{ f: Frame; k: number; d: number }>;
  slideP50: number; slideP95: number; slideMax: number; worstOver: Frame;
  airStepMax: number;
  /** 全剧本最低的「脚底相对地面」高度（m）；< 0 = 脚陷进地里 */
  footMin: number;
  /** 脚底陷进地面超过 5mm 的帧数（只数更深的那只脚） */
  sunk: number;
  /** 陷地帧的段名 → 最深值（m）。只在 `TRAVEL_STATS=1` 时打印 */
  sunkNotes: Record<string, number>;
};

/** 五项指标的实际值。测试和 `TRAVEL_STATS=1` 共用同一份计算。 */
function audit(frames: Frame[]): Audit {
  const straight = frames.filter(
    (f) => f.spd > 0.2 && f.feet.some((x) => x.stance && x.dip > 0.995),
  );
  const over = frames.filter((f) => f.over > 0);
  const worstOver = frames.reduce((a, b) => (b.over > a.over ? b : a), frames[0]);
  const floating = frames.flatMap((f) => f.feet
    .map((x, k) => ({ f, k, x }))
    .filter(({ x }) => x.stance && x.w > 0.99 && x.y > 0.08));
  const slides: number[] = [];
  const yanked: Array<{ f: Frame; k: number; d: number }> = [];
  let airStepMax = 0;
  for (let k = 1; k < frames.length; k++) {
    for (let j = 0; j < 2; j++) {
      const p0 = frames[k - 1].feet[j];
      const p1 = frames[k].feet[j];
      const d = Math.hypot(p1.x - p0.x, p1.z - p0.z);
      if (p0.stance && p1.stance && p0.w > 0.99 && p1.w > 0.99) slides.push(d);
      // 「被拽」只看**两帧都还在空中**的那一段：起飞 / 落地那一帧本来就该动。
      if (p0.air && p1.air) {
        airStepMax = Math.max(airStepMax, d);
        if (d > YANK_M) yanked.push({ f: frames[k], k: j, d });
      }
    }
  }
  slides.sort((a, b) => a - b);
  let dropJump = 0;
  for (let k = 1; k < frames.length; k++) {
    dropJump = Math.max(dropJump, Math.abs(frames[k].drop - frames[k - 1].drop));
  }
  // 脚底穿入：`tip` 是脚掌前缘，站姿时它本来就贴着地面 —— 只看它低于地面多少。
  // 它同时是「骨盆下沉会不会把摆动脚压进地里」的唯一读数：下沉写的是髋，脚由 IK 拉回，
  // 拉不回来的（摆动脚权重低）就会陷下去。
  const lows = frames.map((f) => Math.min(...f.feet.map((x) => x.y - f.gy)));
  const footMin = lows.length ? Math.min(...lows) : 0;
  const sunkNotes: Record<string, number> = {};
  frames.forEach((f, k) => {
    if (lows[k] >= -0.005) return;
    sunkNotes[f.note] = Math.min(sunkNotes[f.note] ?? 0, lows[k]);
  });
  const sunk = lows.filter((v) => v < -0.005).length;
  return {
    n: frames.length,
    dropMax: frames.reduce((a, b) => Math.max(a, b.drop), 0),
    dropJump,
    straight,
    over,
    floating,
    yanked,
    airStepMax,
    worstOver,
    footMin,
    sunk,
    sunkNotes,
    slideP50: slides[Math.floor(slides.length * 0.5)] ?? 0,
    slideP95: slides[Math.floor(slides.length * 0.95)] ?? 0,
    slideMax: slides[slides.length - 1] ?? 0,
  };
}

function report(body: Body, a: Audit): string {
  const notes = (xs: string[]): string => [...new Set(xs)].join(' / ');
  return `[travel-trace ${body}] ${a.n} 帧\n`
    + `  直腿 ${a.straight.length} 帧：${notes(a.straight.map((f) => f.note))}\n`
    + `  超伸 ${a.over.length} 帧，最大 ${(a.worstOver.over * 1000).toFixed(1)}mm`
    + `（第 ${a.worstOver.i} 帧 · ${a.worstOver.note}）\n`
    + `  浮脚 ${a.floating.length} 帧：${notes(a.floating.map((x) => x.f.note))}\n`
    + `  支撑脚单帧滑移：中位 ${(a.slideP50 * 1000).toFixed(1)}mm `
    + `p95 ${(a.slideP95 * 1000).toFixed(1)}mm max ${(a.slideMax * 1000).toFixed(1)}mm\n`
    + `  空中单帧水平位移 max ${(a.airStepMax * 1000).toFixed(1)}mm，`
    + `超 ${(YANK_M * 1000).toFixed(0)}mm（被拽）${a.yanked.length} 帧\n`
    + `  骨盆下沉 max ${(a.dropMax * 1000).toFixed(1)}mm，单帧最大跳变 `
    + `${(a.dropJump * 1000).toFixed(1)}mm\n`
    + `  脚底最低 ${(a.footMin * 1000).toFixed(1)}mm（${a.sunk} 帧陷地 > 5mm：`
    + `${Object.entries(a.sunkNotes).map(([n, v]) => `${n} ${(v * 1000).toFixed(0)}mm`).join(' / ') || '无'}）`;
}

describe('voxel-rig 世界位移对拍（落脚 IK 真正被施加力的那一维）', () => {
  it.each(BODIES)('%s：固定剧本逐帧一致', (body) => {
    const frames = capture(body);

    if (process.env.TRAVEL_STATS === '1') {
      // eslint-disable-next-line no-console
      console.log(report(body, audit(frames)));
    }
    if (process.env.TRAVEL_TRACE_OUT) {
      mkdirSync(dirname(process.env.TRAVEL_TRACE_OUT), { recursive: true });
      writeFileSync(process.env.TRAVEL_TRACE_OUT, JSON.stringify({ frames }, null, 1) + '\n');
      return;
    }
    if (process.env.UPDATE_TRAVEL_TRACE === '1' || !existsSync(GOLDEN)) {
      // 逐体型重录：两个体型互不覆盖。
      mkdirSync(dirname(GOLDEN.pathname), { recursive: true });
      const prev = existsSync(GOLDEN)
        ? (JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, Frame[]>)
        : {};
      writeFileSync(GOLDEN, JSON.stringify({ ...prev, [body]: frames }, null, 1) + '\n');
      return;
    }

    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, Frame[]>;
    const want = golden[body];
    expect(want, `golden 缺 ${body}：UPDATE_TRAVEL_TRACE=1 重录`).toBeTruthy();
    expect(frames.length).toBe(want.length);
    for (let k = 0; k < frames.length; k++) {
      const a = frames[k];
      const b = want[k];
      if (a.world !== b.world) {
        expect.fail(
          `[${body}] 第 ${a.i} 帧（${a.note}）世界变换变了：${b.world} → ${a.world}\n`
          + '  世界结果不许变 —— 变了就是姿态真的变了，不是换写法。',
        );
      }
      if (a.tree !== b.tree) {
        expect.fail(
          `[${body}] 第 ${a.i} 帧（${a.note}）骨架树局部值变了：${b.tree} → ${a.tree}\n`
          + '  若这是有意的：UPDATE_TRAVEL_TRACE=1 重录，并在提交信息里写清为什么。',
        );
      }
    }
  });

  it.each(BODIES)('%s：直腿 / 超伸 / 浮脚 / 被拽不超过债务上限', (body) => {
    const a = audit(capture(body));
    const d = DEBT[body];
    if (a.straight.length > d.straight) {
      const first = a.straight[0];
      expect.fail(
        `[${body}] 直腿帧从 ${d.straight} 涨到 ${a.straight.length}（首帧 #${first.i} · `
        + `${first.note}，髋脚距/腿长 = ${first.feet.map((x) => x.dip.toFixed(3)).join(' / ')}）。\n`
        + '站姿没有屈膝余量，任何「把脚钉住」的力都会把腿解成直棍 —— 别在这里加补偿。',
      );
    }
    if (a.worstOver.over > d.overReach) {
      expect.fail(
        `[${body}] 第 ${a.worstOver.i} 帧（${a.worstOver.note}）超伸 `
        + `${(a.worstOver.over * 1000).toFixed(1)}mm > ${d.overReach * 1000}mm。`,
      );
    }
    if (a.floating.length > d.floating) {
      expect.fail(
        `[${body}] 支撑脚被抬离地面的帧从 ${d.floating} 涨到 ${a.floating.length}`
        + `（首个 #${a.floating[0].f.i} · ${a.floating[0].f.note}，y = `
        + `${a.floating[0].x.y.toFixed(3)}）。`,
      );
    }
    if (a.yanked.length > d.yank) {
      const y = a.yanked[0];
      expect.fail(
        `[${body}] 空中被拽 ${a.yanked.length} 帧（首帧 #${y.f.i} · ${y.f.note}，`
        + `${y.k === 0 ? '右脚' : '左脚'}单帧挪 ${(y.d * 1000).toFixed(0)}mm）。\n`
        + '离地正常摆动可以，被 IK 一帧拽过去不行 —— 去查摆动的目标插值 / 锚点交接。',
      );
    }
    if (a.footMin < -d.sink - 1e-6) {
      expect.fail(
        `[${body}] 脚底最低 ${(a.footMin * 1000).toFixed(1)}mm，比允许的 `
        + `${-(d.sink * 1000)}mm 更深（${a.sunk} 帧陷地：`
        + `${Object.entries(a.sunkNotes).map(([n, v]) => `${n} ${(v * 1000).toFixed(0)}mm`).join(' / ')}）。\n`
        + '骨盆下沉写的是髋，摆动脚靠 IK 拉回；拉不回来的部分就是这一项。\n'
        + '要抬上限就先看「陷地」涨到哪 —— 前进段的擦地全是这么来的。',
      );
    }
  });
});

/**
 * 「骨盆下沉」开关的 A/B —— 这一条不锁行为，锁**机制有效**。
 *
 * `view.ik.pelvisDropM` 现在**默认 5cm**（用户 2026-11-15 拍板）。这一条仍保留，
 * 因为锁的不是行为而是**机制有效**：把闸门推到 0，超伸必须显著变多。
 *
 * 关键一点：**滑移不增加**。前面在解算层试的方案都是「用滑移买直腿」，这个不是 ——
 * 它花的是高度。
 *
 * v9s.x：移动下沉改成按绝对速度的形状之后，「直腿」这一项不再是这条 A/B 的主角 ——
 * 走路时主动下沉（3.5cm）已经先手把腿的余量让出来了，被动下沉只剩**边际**（10→9 帧 /
 * 5→5 帧）。真正还能看出差别的是超伸（61→54 / 26→23）与下沉量本身（max 9.9mm，
 * 而不是旧曲线的 26.9mm）。所以这里从「直腿少 10%」改成「不许变多 + 超伸变少」。
 */
describe('pelvisDropM：够不着时让髋沉（A/B）', () => {
  it.each(BODIES)('%s：关掉后超伸变多、滑移不涨、下沉有界且不跳', (body) => {
    // 默认开 →「关」要显式写 0。
    const off = audit(capture(body, { pelvisDropM: 0 }));
    const on = audit(capture(body));
    // eslint-disable-next-line no-console
    console.log(
      `[pelvis-drop ${body}] 直腿 ${off.straight.length} → ${on.straight.length}，`
      + `超伸 ${off.over.length} → ${on.over.length}，`
      + `滑移中位 ${(off.slideP50 * 1000).toFixed(1)} → ${(on.slideP50 * 1000).toFixed(1)}mm，`
      + `最大下沉 ${(on.dropMax * 1000).toFixed(1)}mm，单帧跳变 ${(on.dropJump * 1000).toFixed(1)}mm`,
    );
    expect(on.straight.length).toBeLessThanOrEqual(off.straight.length);
    // v9s.x：`moveCrouch` 抬到 0.045 之后，走路时主动下沉已经把大头吃掉，被动下沉只剩
    // 边际（超伸 44 → 42）。这个「只剩 2 帧」本身就是结论：再抬上限，收益来自移动下沉，
    // 不来自 3.4 段。断言因此从「少 5%」改成「严格更少」。
    // v0.9.310：停步惯性删掉后，这段剧本里已经没有「够不着」的帧了（29 → 29，
    // 两边的超伸都是行走段本来就有的）。机制仍在，只是没有缺口可补 —— 所以这里
    // 从「严格更少」放宽成「不许变多」，一旦哪天真出现缺口，它会重新变成严格不等。
    expect(on.over.length).toBeLessThanOrEqual(off.over.length);
    expect(on.slideP50).toBeLessThanOrEqual(off.slideP50 * 1.05);
    expect(on.dropMax).toBeLessThanOrEqual(0.05 + 1e-6);
    // 回正约束：一帧不能跳（没有状态量时这里会是「0 → 31mm」的瞬跳）
    expect(on.dropJump).toBeLessThan(0.02);
  });
});

/**
 * 「移动下沉」形状扫描 —— 不设断言，只在 `TRAVEL_CROUCH_SWEEP=1` 时打印。
 *
 * `lean.moveCrouch` 是**速度驱动**的下沉（`1.5 inertia`，按平滑后的 `speedRatio` 线性给），
 * 与 `ik.pelvisDropM`（误差驱动，够不着才沉）是两件事：前者是「跑起来本来就该低一点」，
 * 后者是「腿不够长时的补救」。两者的代价不同 —— 前者花的是**高度**（观感变矮），
 * 后者花的是**髋**。这条扫描就是那句「更多的移动下移重心」代价表。
 */
describe('移动下沉扫描（lean.moveCrouch）', () => {
  it('打印各档代价', () => {
    if (process.env.TRAVEL_CROUCH_SWEEP !== '1') return;
    for (const v of [0, 0.035, 0.05, 0.065, 0.08, 0.1]) {
      for (const body of BODIES) {
        const a = audit(capture(body, undefined, { moveCrouch: v }));
        // eslint-disable-next-line no-console
        console.log(
          `[crouch ${v.toFixed(3)} ${body}] 直腿 ${a.straight.length}`
          + ` 超伸 ${a.over.length}(${(a.worstOver.over * 1000).toFixed(1)}mm)`
          + ` 浮脚 ${a.floating.length} 滑移中位 ${(a.slideP50 * 1000).toFixed(1)}mm`
          + ` 被拽 ${a.yanked.length} 脚底 ${(a.footMin * 1000).toFixed(1)}mm`
          + ` 陷地 ${a.sunk} 帧 [`
          + Object.entries(a.sunkNotes).map(([n, d]) => `${n}:${(d * 1000).toFixed(0)}`).join(' ')
          + ']',
        );
      }
    }
  });
});

// 夹具自检：这一步依赖 `view.ik.footSwing.enabled`，关掉本对拍就只是空转。
describe('夹具自检', () => {
  it('落脚 IK 在测试配置里是开着的', () => {
    expect(RAW.view.ik.footSwing.enabled).not.toBe(false);
  });
  it('两个体型真的不一样（腿长差 ≥ 1.5 倍）', () => {
    const a = voxelOf('standard').legLength as number;
    const b = voxelOf('tall').legLength as number;
    expect(b).toBeGreaterThan(a * 1.5);
  });
});
