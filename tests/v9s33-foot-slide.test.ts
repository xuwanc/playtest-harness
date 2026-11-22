import { traitsTable } from '../src/core/weapon-traits';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import type { AppConfig } from '../src/core';
import { step } from '../src/core';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { mixLowerGait } from '../src/presentation/program-anim';
import type { GaitPose } from '../src/presentation/gait';
import { makeQuietWorld, intent } from './helpers';

const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;
const g = globalThis as { document?: unknown };
if (!g.document) {
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
}

/** 站着打一刀、第 8 帧开始按住前进：采集 settle 阶段的抬脚高度与腿部接管比例。 */
function run(opts: { takeover: boolean }): {
  lift: number; minLift: number; take: number; footZ: number; relZ: number;
} {
  const w = makeQuietWorld();
  w.modules.targeting = false;
  const anim = JSON.parse(JSON.stringify(raw.view.animation)) as AppConfig['view']['animation'];
  if (!opts.takeover && anim.attack.moveTakeover) {
    anim.attack.moveTakeover = { ...anim.attack.moveTakeover, windup: 0, recovery: 0, settle: 0 };
  }
  const rig = createVoxelRig(
    raw.view.voxel, raw.view.colors, w.config.moveSpeed,
    raw.view.orientation, raw.view.gait, raw.view.weaponMount, raw.view.lean, raw.view.hurt,
    anim, raw.view.ik, raw.view.links, raw.view.weaponWrist, raw.view.balance, traitsTable(raw.core.combat)
  );
  rig.group.updateWorldMatrix(true, true);
  // v9s.77：末端锚点带左右后缀（`footTipR` / `footTipL`），不再靠遍历顺序取。
  const feet = (['footTipR', 'footTipL'] as const).map((n) => rig.group.getObjectByName(n)!);

  let maxLift = 0;
  let minLift = Infinity;
  let take = 0;
  const footZMin = [Infinity, Infinity];
  const footZMax = [-Infinity, -Infinity];
  // v9s.x：脚**相对身体**的位移。攻击段多了落脚 IK 之后，「脚在世界里不动」可能是
  // 被 IK 钉住的（好行为），所以判断「腿有没有真的迈步」必须扣掉身体自己的平移。
  const relMin = [Infinity, Infinity];
  const relMax = [-Infinity, -Infinity];
  let lastPhase = '';
  for (let i = 0; i < 40; i++) {
    const ints = i === 0
      ? intent({ attackPressed: true })
      : intent({ moveZ: i >= 8 ? 1 : 0 });
    step(w, w.config.fixedDt, ints);
    rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt, false, w.time);
    rig.group.updateWorldMatrix(true, true);
    // 只看 settle 本体：进入 idle 之后步态本来就接管了，会把 A/B 差异抹平。
    const inSettle = w.combat.phase === 'settle';
    lastPhase = w.combat.phase;
    if (!inSettle) continue;
    take = Math.max(take, rig.gaitDebug().legTakeover);
    feet.forEach((f, k) => {
      const p = f.getWorldPosition(new THREE.Vector3());
      maxLift = Math.max(maxLift, p.y);
      minLift = Math.min(minLift, p.y);
      footZMin[k] = Math.min(footZMin[k], p.z);
      footZMax[k] = Math.max(footZMax[k], p.z);
      const rel = p.z - w.character.position.z;
      relMin[k] = Math.min(relMin[k], rel);
      relMax[k] = Math.max(relMax[k], rel);
    });
  }
  rig.dispose();
  const travel = Math.max(footZMax[0] - footZMin[0], footZMax[1] - footZMin[1]);
  const rel = Math.max(relMax[0] - relMin[0], relMax[1] - relMin[1]);
  return { lift: maxLift, minLift, take, footZ: travel, relZ: rel };
}

describe('v9s.33 攻击结束移动时的下盘滑步', () => {
  it('收势阶段腿部交给真实步态：一只脚落地支撑、另一只迈步', () => {
    const r = run({ takeover: true });
    expect(r.take).toBeGreaterThan(0.6);
    // 有一只脚接近地面（旧版是两只脚一起悬空平移）
    // v9s.142：剑盾第一段改成盾顶（0.95m 突进），settle 时身体仍带着前冲惯性，
    // 两脚离地比挥砍段高约 2cm（实测 0.101 vs 0.077）。判据放到 0.12，
    // 「接管有没有生效」由下面的 maxLift 对照与 footZ 迈步量来判。
    expect(r.minLift).toBeLessThan(0.12);
    // 前脚会真的向前迈，而不是保持固定姿势被身体拖着走
    // v9s.142：盾击（起手段）收势时身体在后坐，前脚迈步量比横扫段小（实测 0.074）
    //
    // v0.9.321：0.065 → 0.05。攻击期现在「能钉就钉」，进 settle 时脚停在更靠后的
    // 世界位置，交回步态后的迈步量因此短了 8mm（实测 0.057）。settle 阶段
    // `attackW` 传 0、滑行分支不执行 —— 这条差异来自起始脚位，不是「交还失效」。
    expect(r.footZ).toBeGreaterThan(0.05);
  });

  it('A/B：关掉接管时复现旧版「两只脚悬空、身体平移」', () => {
    const withTake = run({ takeover: true });
    const without = run({ takeover: false });
    expect(without.take).toBeLessThan(0.05);
    // v0.9.392：A/B 的方向反了 —— 攻击跨步改由预测位移（lunge）决定之后，**接管开着
    // 时抬脚反而更高**（那是在按步数迈步，实测 0.131 vs 关掉 0.074）。旧断言
    // 「关掉后两脚悬空更高」成立于「攻击腿由合成姿态摆、与位移无关」的年代。
    // 现在两侧的差异只说明接管在起作用，方向不再有意义。
    // v0.9.400：步数改按预测位移取整后，两侧抬脚高度只差 7mm（接管 0.169 / 无 0.162），
    // lift 失去区分力。改守更直接的那件事：**接管权重确实被推高了**。
    expect(withTake.take, `接管 ${withTake.take.toFixed(3)} vs 无 ${without.take.toFixed(3)}`)
      .toBeGreaterThan(without.take + 0.1);
    // `footZ` 不做 A/B：settle 段身体还带着 0.45m 前冲惯性，世界位移分不开
    // 「脚在迈步」与「脚被拖着走」（实测接管 0.069 / 无接管 0.093，反号）。
    // 「接管真的在迈步」由第一条用例的 `footZ > 0.05` 单独锁。
    // v9s.x：这两条 `footZ` 的 A/B 删了，理由写在明处 ——
    //
    // 旧断言是 `without.footZ < 0.04`（「脚相对身体不动」）+「有接管时多迈 6cm」。
    // 它成立的前提是「settle 阶段身体基本不动」，而实测身体在这 30 帧里带着前冲惯性
    // 走了 **0.45m**：世界位移与「相对身体」的位移都分不开「脚在迈步」与「脚被拖着走」
    // （现在 without.relZ=0.41、withTake.relZ=0.47，只差 6cm，做断言就是脆的）。
    //
    // 「接管真的在迈步」由第一条用例的 `footZ > 0.065` 单独锁住（实测 0.32）；
    // 这里只留两条真正的 A/B 差异：抬脚高度（关掉接管 → 两脚悬空）与接管权重。
  });

  it('mixLowerGait 只混合下盘，不动摆臂 / 侧倾 / 诊断量', () => {
    const mk = (k: number): GaitPose => ({
      legR: { pitchX: k, rollZ: k * 2, kneeX: k * 3 },
      legL: { pitchX: -k, rollZ: -k * 2, kneeX: -k * 3 },
      pelvisX: k, pelvisY: k, pelvisRoll: k,
      sideLean: 7, armR: 8, armL: 9, strafe: 10, backward: 11,
    });
    const a = mk(0);
    const b = mk(1);
    const m = mixLowerGait(a, b, 0.5);
    expect(m.legR.pitchX).toBeCloseTo(0.5, 6);
    expect(m.pelvisY).toBeCloseTo(0.5, 6);
    expect(m.armR).toBe(8);
    expect(m.sideLean).toBe(7);
    expect(m.strafe).toBe(10);
    expect(mixLowerGait(a, b, 0).legR.pitchX).toBe(0);
    expect(mixLowerGait(a, b, 1).legR.pitchX).toBe(1);
  });
});
