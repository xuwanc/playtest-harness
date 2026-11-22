/**
 * v0.9.384 · 过弯时**腿要跟着斜**（脚比髋走的圆大）。
 *
 * ## 用户报的是形状
 *
 * 「转弯时腰到脚底看起来倾角大于腰到头的，现在是反过来的，看起来像直着站探肩」。
 * 「腰到脚底」量的是**腿的斜度**（髋 → 脚），不是「骨盆 → 脚」—— 后者里有一大半是
 * 站距（标准体型髋间距 ±160mm，光这一项就有 22°），量它只会量到几何噪声。
 *
 * | 线 | 从哪到哪 | 旧 | 新 |
 * | --- | --- | --- | --- |
 * | 腰 → 头 | 骨盆 → `headPivot` | +9.5°（往倾斜方向） | +9.5° |
 * | 腰 → 脚底 | 髋 → 支撑脚脚尖 | +1~2°（同向，= 腿几乎竖直） | −10° |
 *
 * 同向还是反向，就是「腿跟着身体倒」与「身体探出去、脚留在原地」的分界。
 *
 * ## 只量支撑脚
 *
 * 摆动腿在空中的横向位置由落点决定（离地 20cm 时能飘出 30°），混进来全是噪声。
 * 这条坑 `journal/2026-11-20-17` 记过：单腿取脚必须确认它是支撑相。
 *
 * ## 断言只看形状
 *
 * 反向、量级、关掉开关会回落 —— 绝对度数由 `maxSideDeg` / `leanLegGain` 定，
 * 调参不该让测试红。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const DEG = 180 / Math.PI;

type Sample = { head: number; leg: number; side: number };

function rigWith(lean: Record<string, unknown>): Record<string, any> {
  return createVoxelRig(
    CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
    CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
    { ...CONFIG.view.lean, ...lean } as never, CONFIG.view.hurt, CONFIG.view.animation,
    CONFIG.view.ik, CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
    traitsTable(CONFIG.core.combat),
  ) as unknown as Record<string, any>;
}

/** 跑一段剧本，收「腰→头」与「支撑腿」的侧倾角（沿身体右向）。 */
function capture(
  frames: number,
  inp: (i: number) => Record<string, number>,
  lean: Record<string, unknown> = {},
): Sample[] {
  const w = makeWorld();
  w.modules.gaze = false;
  w.config.turnInPlace.enabled = false;
  const rig = rigWith(lean);
  const stage = mountRig(rig as unknown as { group: THREE.Object3D });
  const com = new THREE.Vector3();
  const head = new THREE.Vector3();
  const fr = new THREE.Vector3();
  const fl = new THREE.Vector3();
  const hr = new THREE.Vector3();
  const hl = new THREE.Vector3();
  const out: Sample[] = [];
  for (let k = 0; k < frames; k++) {
    run(w, 1, intent(inp(k) as never));
    stage.place(w.character);
    rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt, false, w.time, w.playerLink, w.turnInPlace);
    stage.update();
    const yaw = w.character.bodyYaw;
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    com.copy(stage.world('pelvis'));
    head.copy(stage.world('headPivot'));
    stage.tip('R', fr); stage.tip('L', fl);
    stage.world('hipR', hr); stage.world('hipL', hl);
    const lat = (v: THREE.Vector3, o: THREE.Vector3) => (v.x - o.x) * rx + (v.z - o.z) * rz;
    const gd = (rig as any).gaitDebug?.() ?? {};
    const modes: string[] = gd.footModes ?? [];
    const i = modes[0] === 'plant' ? 0 : (modes[1] === 'plant' ? 1 : -1);
    const foot = i === 0 ? fr : fl;
    const hip = i === 0 ? hr : hl;
    out.push({
      head: Math.atan2(lat(head, com), Math.max(1e-3, head.y - com.y)) * DEG,
      leg: i < 0
        ? Number.NaN
        : Math.atan2(lat(foot, hip), Math.max(1e-3, hip.y - foot.y)) * DEG,
      side: ((rig as any).lean().side as number) * DEG,
    });
  }
  rig.dispose();
  return out;
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const ARC = (i: number): Record<string, number> => {
  const a = (i * 1.25 * Math.PI) / 180;
  return { moveX: Math.sin(a), moveZ: Math.cos(a) };
};

describe('过弯时腿的倾斜（v0.9.384）', () => {
  it('绕圈：腰→脚底与腰→头**反向**，且量级不低于它', () => {
    const rows = capture(150, ARC).slice(60).filter((r) => Number.isFinite(r.leg));
    expect(rows.length, '稳态段里应当有支撑脚帧').toBeGreaterThan(40);
    const head = mean(rows.map((r) => r.head));
    const leg = mean(rows.map((r) => r.leg));
    const side = mean(rows.map((r) => r.side));
    expect(side, `leanSide ${side.toFixed(1)}°（绕圈应有明显侧倾）`).toBeLessThan(-6);
    expect(head, `腰→头 ${head.toFixed(1)}° 应往倾斜方向倒`).toBeGreaterThan(4);
    expect(leg * head, `腰→脚底 ${leg.toFixed(1)}° 应与腰→头 ${head.toFixed(1)}° 异号`).toBeLessThan(0);
    expect(Math.abs(leg), `|腰→脚底| ${Math.abs(leg).toFixed(1)}° 应 ≥ |腰→头| ${Math.abs(head).toFixed(1)}°`)
      .toBeGreaterThanOrEqual(Math.abs(head) * 0.95);
  });

  it('直走：没有侧倾就没有外展（腿保持竖直）', () => {
    const rows = capture(120, () => ({ moveZ: 1 })).slice(60).filter((r) => Number.isFinite(r.leg));
    expect(Math.abs(mean(rows.map((r) => r.side))), '直走的 leanSide 应≈0').toBeLessThan(1);
    expect(Math.abs(mean(rows.map((r) => r.leg))), '直走时腿应竖直').toBeLessThan(2);
  });

  it('关掉 leanLegGain → 腿回到接近竖直（那是这个开关负责的那一半）', () => {
    const legOf = (gain: number): number => mean(
      capture(150, ARC, { leanLegGain: gain }).slice(60)
        .filter((r) => Number.isFinite(r.leg)).map((r) => r.leg),
    );
    const on = legOf(CONFIG.view.lean.leanLegGain ?? 0);
    const off = legOf(0);
    expect(CONFIG.view.lean.leanLegGain ?? 0, '线上配置应当开着').toBeGreaterThan(0);
    expect(off - on, `关掉后腿应回到竖直（${off.toFixed(1)}° vs ${on.toFixed(1)}°）`).toBeGreaterThan(4);
  });

  /**
   * v0.9.390 · 侧向支点走到脚底。
   *
   * 几何上最正确的支点是「绕支撑脚底转」—— 骨盆横移 `L·sinθ`，脚在世界里几乎不动。
   * 当年（v0.9.381）卡在 0.8 的理由是「tall 直腿 0 → 2」，复核下来那两条都已不成立：
   * 直腿是 `leanLegGain = 0` 时代的读数，超伸只剩斜退 3 帧 1.7mm（记在
   * `voxel-rig-travel-trace` 的 DEBT 里）。
   *
   * 这条锁两件事：配置确实是 1.0；1.0 确实比 0.8 更斜（不是「配了没接上」）。
   */
  it('侧向支点在脚底（1.0）：同样的侧倾，腰→脚底比 0.8 时更斜', () => {
    const legOf = (p: number): number => mean(
      capture(150, ARC, { pelvisPivotRoll: p }).slice(60)
        .filter((r) => Number.isFinite(r.leg)).map((r) => r.leg),
    );
    const at = legOf(1.0);
    const old = legOf(0.8);
    expect(CONFIG.view.lean.pelvisPivotRoll, '侧向支点应当绕脚底（1.0）').toBe(1);
    expect(old - at, `1.0 应比 0.8 更斜（${at.toFixed(1)}° vs ${old.toFixed(1)}°）`)
      .toBeGreaterThan(1);
  });
});
