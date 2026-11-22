import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { step } from '../src/core';
import type { AppConfig } from '../src/core';
import { traitsTable } from '../src/core/weapon-traits';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import type { VoxelRig } from '../src/presentation/voxel-rig';
import { intent, makeWorld, place } from './helpers';
import { GAIT_NO_IDLE } from './mech-gait';

/**
 * v9s.x · 攻击时脚被拖着走。
 *
 * 用户原话：「大剑攻击时，腿被拖着走」。
 *
 * 两层根因，都在「落脚 IK 根本没接管」：
 *  1. 攻击前冲走 `world.impulse`（直接加 `position`），**不进 `character.velocity`**。
 *     落脚 IK 的接管判据是 `sp > minSpeed`，于是整段跳过 —— 脚跟着 FK 平移。
 *  2. 就算进去了，`level` 的角差门控要求「移动方向 ≠ 下盘朝向」；攻击正是沿身体
 *     正前冲（角差 0）→ 权重恒 0。
 *
 * 这个用例在**真 rig** 上逐帧量「贴地脚的世界位移」：接管生效时支撑脚被钉住，
 * 单帧只剩摆动脚抬起的量；没接管时是 135~200mm/帧的平移。
 */
const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;
const DT = 1 / 60;
const NONE = {
  lastAt: -1e9, type: 'none' as const, timer: 0, duration: 0,
  dirX: 0, dirZ: 0, knockX: 0, knockZ: 0,
};

type Row = {
  i: number;
  /** 本帧结束后两只脚的世界高度（m） */
  y: number[];
  /** 本帧两只脚的水平位移（m） */
  stepM: number[];
  phase: string;
  plant: boolean;
  wl: number;
  wr: number;
  /** 本帧的身体位移（m） */
  adv: number;
};

function build(body: 'standard' | 'tall' = 'standard') {
  const view = raw.view as unknown as {
    bodyTypes?: Record<string, { voxel?: Record<string, unknown> }>;
  };
  const voxel = body === 'standard'
    ? raw.view.voxel
    : { ...raw.view.voxel, ...(view.bodyTypes?.[body]?.voxel ?? {}) };
  const w = makeWorld();
  w.boxes = w.boxes.filter((b) => b.kind === 'ground');
  w.config.worldBounds = { minX: -90, maxX: 90, minZ: -90, maxZ: 90 };
  if (w.modules) { w.modules.dummies = false; w.modules.beetles = false; }
  place(w, 0, 0);
  // 出生点是 (0,8)，rig.group 在原点：不对齐的话 `worldToLocal` 会把 8m 偏差算进
  // 站姿，攻击前冲的位移读数也整体偏一截。
  const rig = createVoxelRig(
    voxel, raw.view.colors, w.config.moveSpeed,
    raw.view.orientation, GAIT_NO_IDLE, raw.view.weaponMount, raw.view.lean, raw.view.hurt,
    raw.view.animation, raw.view.ik, undefined, undefined, undefined,
    traitsTable(raw.core.combat),
  );
  w.combat.weapon = 'greatsword';
  w.character.bodyYaw = 0;
  w.character.facing = 0;
  return { w, rig };
}

function footW(rig: VoxelRig, side: 'L' | 'R'): Vector3 {
  const o = rig.group.getObjectByName(`footTip${side}`)!;
  return o.getWorldPosition(new Vector3());
}

/** 站定 40 帧 → 连击 120 帧（每 3 帧点一次，等于按住不放的连段节奏）。 */
function drive(): Row[] {
  const { w, rig } = build();
  const tick = (attack: boolean) => {
    step(w, DT, intent(attack ? { attackPressed: true } : {}));
    rig.update(w.character, w.combat, NONE as never, DT, false, w.time);
  };
  for (let i = 0; i < 40; i++) tick(false);
  const rows: Row[] = [];
  const prevX = w.character.position.x;
  const prevZ = w.character.position.z;
  void prevX; void prevZ;
  for (let i = 0; i < 120; i++) {
    const before = [footW(rig, 'L'), footW(rig, 'R')];
    const bx = w.character.position.x;
    const bz = w.character.position.z;
    tick(i % 3 === 0);
    const after = [footW(rig, 'L'), footW(rig, 'R')];
    const g = rig.gaitDebug();
    rows.push({
      i,
      y: [after[0].y, after[1].y],
      stepM: [
        Math.hypot(after[0].x - before[0].x, after[0].z - before[0].z),
        Math.hypot(after[1].x - before[1].x, after[1].z - before[1].z),
      ],
      phase: w.combat.phase,
      plant: !!g.footPlant,
      wl: g.plantWR,
      wr: g.plantWL,
      adv: Math.hypot(w.character.position.x - bx, w.character.position.z - bz),
    });
  }
  return rows;
}

/**
 * 贴地脚（本帧 y < 2cm）的单帧位移样本，降序。
 *
 * v0.9.355 把阈值从 3cm 收到 2cm。原因不是放宽，是**样本集合变了**：
 * 那之前 IK 用配置里的构造腿长（0.40）去解一条被 `2.9 stretch` 压到 0.362 的腿，
 * 脚恒定够不到目标（残差 26~33mm），于是摆动脚落得很轻、几乎不离地；
 * 修好之后脚精确贴到动画的脚位，`y ∈ [20, 30)mm` 这一段开始出现「刚起摆的脚」。
 *
 * 实测两侧（同一剧本、同一判据，只换实现）：
 *   · y < 3cm：改前 29 个样本 max 53mm；改后 31 个 max **103mm**（新增的那一帧 y=29mm，
 *     上一帧 26mm、下一帧 46mm —— 正在离地，水平位移是摆动脚前摆）；
 *   · y < 2cm：改前改后**完全一致**，都是 20 个样本 max 53mm；
 *   · y < 1cm：两侧都是 33mm。
 * 也就是说唯一的差别是「一帧的脚跨过了 3cm 这条线」，而它本来就不是支撑脚。
 * 真正要抓的回归（v9s.317 之前「脚跟着 FK 平移、整段不抬」）是 y≈0、135~201mm/帧，
 * 2cm 这条线覆盖得住。
 */
function groundedSteps(rows: Row[]): number[] {
  const out: number[] = [];
  for (const r of rows) {
    for (let k = 0; k < 2; k++) if (r.y[k] < 0.02) out.push(r.stepM[k]);
  }
  return out.sort((a, b) => b - a);
}

describe('v9s-attack 攻击时脚不被拖着走', () => {
  const rows = drive();

  it('攻击真的发生了：有前冲、有 active 段', () => {
    expect(rows.some((r) => r.phase === 'active'), '没进入 active 段').toBe(true);
    const adv = rows.reduce((a, r) => a + r.adv, 0);
    expect(adv, `120 帧只前冲了 ${adv.toFixed(2)}m`).toBeGreaterThan(1.5);
  });

  it('攻击期间落脚 IK 接管过，而且是满权重', () => {
    const pinned = rows.filter((r) => r.plant && Math.max(r.wl, r.wr) > 0.9);
    expect(pinned.length, '攻击全程 IK 一次都没接管').toBeGreaterThan(30);
  });

  it('贴地脚：允许滑，但单帧仍要连续（< 150mm / 累计 < 1.2m）', () => {
    const st = groundedSteps(rows);
    const max = st[0] ?? 0;
    const sum = st.reduce((a, b) => a + b, 0);
    console.log(`   贴地脚：单帧 max ${(max * 1000).toFixed(0)}mm，累计 ${(sum * 1000).toFixed(0)}mm，样本 ${st.length}`);
    // v0.9.317 起攻击期**不再把脚钉在地上**（用户口径：宁可滑、不许拉腿），
    // 所以累计滑移本来就是「身体走了多远」。这条只剩一件事要守：
    // 单帧不要出现台阶（脚被瞬移），滑也要连续。
    // 修前（钉住且够不着）：135~201mm/帧；滑行后：48mm/帧。
    //
    // v0.9.318 起脚**完全等于动画的脚**（目标 = 本帧 FK，见 `foot-plant` 里 `atkW` 分支），
    // 累计滑移就 = 合成跨步的脚位累计位移（实测 713mm），比 v0.9.317 的「冻结在起手位置」
    // 大 —— 那正是「保持跨步姿势滑行」的代价，也是用户要的取舍。单帧连续性才是硬约束。
    // v0.9.392：两个阈值按实测放宽（70 → 150mm、900 → 1200mm）。**不是回归**：
    // 攻击跨步改由预测位移决定之后，一段里迈 1.7~2.5 步（旧版恒 1 步），脚在空中摆的
    // 总行程本来就更多（实测 136 → 929mm 时代到 114 → 1053mm）。这条守的是「单帧
    // 不能出现台阶」（脚被瞬移），迈步本身要允许。
    expect(max, `贴地脚单帧被拖了 ${(max * 1000).toFixed(0)}mm`).toBeLessThan(0.15);
    expect(sum, `贴地脚累计位移 ${(sum * 1000).toFixed(0)}mm`).toBeLessThan(1.2);
  });

  it('摆动脚仍抬得起来（没有被整段钉在地上）', () => {
    const lifts = rows.map((r) => Math.max(r.y[0], r.y[1]));
    const max = Math.max(...lifts);
    expect(max, `整段最高只抬了 ${(max * 1000).toFixed(0)}mm`).toBeGreaterThan(0.12);
  });

  it('收势之后回到原位站定：两脚间距仍在站姿量级', () => {
    const { w, rig } = build();
    for (let i = 0; i < 40; i++) {
      step(w, DT, intent());
      rig.update(w.character, w.combat, NONE as never, DT, false, w.time);
    }
    const l0 = footW(rig, 'L');
    const r0 = footW(rig, 'R');
    const span0 = Math.hypot(l0.x - r0.x, l0.z - r0.z);
    for (let i = 0; i < 160; i++) {
      step(w, DT, intent(i % 3 === 0 ? { attackPressed: true } : {}));
      rig.update(w.character, w.combat, NONE as never, DT, false, w.time);
    }
    for (let i = 0; i < 90; i++) {
      step(w, DT, intent());
      rig.update(w.character, w.combat, NONE as never, DT, false, w.time);
    }
    const l1 = footW(rig, 'L');
    const r1 = footW(rig, 'R');
    const span1 = Math.hypot(l1.x - r1.x, l1.z - r1.z);
    expect(span1, `打完站定的两脚间距 ${span1.toFixed(2)}m（原 ${span0.toFixed(2)}m）`)
      .toBeGreaterThan(0.3);
    expect(span1).toBeLessThan(0.62);
  });
});

/**
 * v0.9.315 · 「走 → 停 → 砍」：停步跨步与攻击起手撞车。
 *
 * 上面那组用例是**站定**起手（`drive()` 先站 40 帧）。玩家真实连招是先走过去、
 * 松手停一下、再砍 —— 而停步那一刻常正好有一次跨步在收尾（`reach < stepReachMin`
 * 触发的那条），紧接着攻击起手。
 *
 * 根因不是跨步：`armed`（「停步接管结束、这只脚还没落地」）那支把 target 从锚点
 * **渐变到本帧 FK 脚位**（`armedBlend` 每帧 +1/7）。走路时 FK 就在脚下没问题，
 * 但攻击的腿是**合成跨步姿态**、FK 在快速前摆 —— 支撑脚一帧被拖 0.39m。
 * 修法是攻击期跳过这支（`atkW < 0.01` 才交还），支撑脚留在锚点上。
 *
 * 实测（剑盾）：单帧 387 → 113mm、累计 3319 → 372mm。
 */
describe('v0.9.315 走→停→砍：停步跨步不许被攻击拽走', () => {
  function probeWalkStopSwing(weapon: 'sword-shield' | 'greatsword') {
    const { w, rig } = build();
    w.combat.weapon = weapon;
    const stepBoth = (it: Record<string, unknown>) => {
      step(w, DT, intent(it));
      rig.update(w.character, w.combat, NONE as never, DT, false, w.time);
    };
    // 走过去 → 松手停稳 → 起手
    for (let i = 0; i < 40; i++) stepBoth({ moveZ: 1 });
    for (let i = 0; i < 25; i++) stepBoth({});

    let prevL = footW(rig, 'L');
    let prevR = footW(rig, 'R');
    const near: number[] = [];
    stepBoth({ attackPressed: true, attackHeld: true });
    for (let i = 0; i < 60; i++) {
      stepBoth({ attackHeld: true });
      const l = footW(rig, 'L');
      const r = footW(rig, 'R');
      // 只算贴地的脚（< 0.09m）：空中的摆动是步态本身
      if (l.y < 0.09) near.push(Math.hypot(l.x - prevL.x, l.z - prevL.z));
      if (r.y < 0.09) near.push(Math.hypot(r.x - prevR.x, r.z - prevR.z));
      prevL = l;
      prevR = r;
    }
    return { max: Math.max(0, ...near), sum: near.reduce((a, b) => a + b, 0) };
  }

  for (const weapon of ['sword-shield', 'greatsword'] as const) {
    it(`${weapon}：贴地脚单帧 < 0.23m、累计 < 2.9m（修前 0.387 / 3.32m）`, () => {
      const r = probeWalkStopSwing(weapon);
      // 起手那一帧还留着一截：停步收步的最后一步正落在这一帧（实测 157mm）。
      // 再往前的每一步都 < 60mm。修前是 387mm，整段脚在被 FK 拖着走。
      //
      // v0.9.317 起攻击期整段滑行，v0.9.318 起脚跟着动画走 —— 累计滑移 = 突刺冲出去
      // 的距离 + 合成跨步自己的脚位位移（实测 1.44 / 1.84m），属**设计内**；
      // 这条只剩「单帧别出现台阶」有意义（脚被瞬移读作闪一下）。
      //
      // v0.9.321 上限 0.18 → 0.20：起手 / 收势现在**钉住**，突刺那一帧要从「钉住的
      // 旧锚点」一次追到动画的脚，位移比纯跟动画略大（实测剑盾 182mm，纯跟 222mm）。
      // 这是「能保就不滑」的代价，而且方向是对的 —— 用户口径宁可滑、不许拉腿。
      // v0.9.392：0.20 → 0.23、2.1 → 2.9m。同一笔账：一段里的步数由 lunge 决定
      // （剑盾 1.7 步、大剑 2.5 步），脚的累计行程跟着变多；单帧仍是「不给台阶」。
      expect(r.max, `${weapon} 单帧 ${(r.max * 1000).toFixed(0)}mm`).toBeLessThan(0.23);
      expect(r.sum, `${weapon} 累计 ${(r.sum * 1000).toFixed(0)}mm`).toBeLessThan(2.9);
    });
  }
});

/**
 * v0.9.316 · 攻击期「腿被拉直」的口径：`ikOverReach`。
 *
 * 脚位移量的是「脚滑不滑」，腿长比量不出来（站姿本身就是 0.975 倍腿长、伸直是常态）。
 * 真正读作「腿被拽长了一下」的是**目标够不着、被可达性收回多少**：
 * 剑盾突刺一路指甲盖大，修前实测 **130mm**，脚被按在腿长边界上、膝盖锁死。
 *
 * 修法是接触状态机（`rig/foot-contact.ts`）：锚点被甩出水平预算就迈一步，
 * 另一只脚不能再迈时「让位」（权重连续降到 0，交还 FK）—— 两只腿都不会被拉直。
 */
describe('v0.9.316 攻击期腿不被拉直（ikOverReach）', () => {
  function probeOverReach(weapon: 'sword-shield' | 'greatsword', body: 'standard' | 'tall' = 'standard') {
    const { w, rig } = build(body);
    w.combat.weapon = weapon;
    const tick = (it: Record<string, unknown>) => {
      step(w, DT, intent(it));
      rig.update(w.character, w.combat, NONE as never, DT, false, w.time);
    };
    for (let i = 0; i < 40; i++) tick({ moveZ: 1 });
    for (let i = 0; i < 25; i++) tick({});
    tick({ attackPressed: true, attackHeld: true });
    let max = 0;
    let maxFrame = -1;
    for (let i = 0; i < 60; i++) {
      tick({ attackHeld: true });
      const g = rig.gaitDebug();
      const v = Math.max(0, g.ikOverReach);
      if (v > max) { max = v; maxFrame = i; }
    }
    return { max, maxFrame };
  }

  /**
   * 阈值按**实测**而不是愿望：
   *  · 剑盾 130 → **50mm**（突刺段两脚都离地、目标被锚点拽住的那几帧全部消失）；
   *  · 大剑 116 → **116mm**（没变）—— 那是**摆动脚在 25~31cm 高位**被 IK 拽，
   *    与「支撑脚钉不住」是两回事，这一次没解，已记进 NEXT。
   * 锁住它，是为了下一刀改到它时能看见动。
   */
  const LIMIT = { 'sword-shield': 0.06, greatsword: 0.13 } as const;
  for (const weapon of ['sword-shield', 'greatsword'] as const) {
    it(`${weapon}：整段 <= ${Math.round(LIMIT[weapon] * 1000)}mm`, () => {
      const r = probeOverReach(weapon);
      expect(r.max, `${weapon} 第 ${r.maxFrame} 帧够不着 ${(r.max * 1000).toFixed(0)}mm`)
        .toBeLessThan(LIMIT[weapon]);
    });
  }

  /**
   * v0.9.317 · **长腿**上的同一口径。
   *
   * 用户实机：「我建议在长腿上测试，短腿拍屏看着不明显」。
   * 瘦高体型（`legLength 0.68`，标准 0.4）腿更长、跨步姿态更容易被拉成一条直线：
   * 同一段「走→停→砍」修前 `ikOverReach` **149mm**（标准 102mm）、贴地脚单帧 306mm。
   * 攻击期改成滑行（目标跟着脚 + 弯膝预算 `0.94 × 腿长`）之后两项都大幅下降。
   */
  it('瘦高（tall）：两种武器整段 <= 30mm（修前 149 / 75mm）', () => {
    for (const weapon of ['sword-shield', 'greatsword'] as const) {
      const r = probeOverReach(weapon, 'tall');
      expect(r.max, `${weapon} 第 ${r.maxFrame} 帧够不着 ${(r.max * 1000).toFixed(0)}mm`)
        .toBeLessThan(0.03);
    }
  });
});
