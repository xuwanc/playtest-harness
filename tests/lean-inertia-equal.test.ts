/**
 * 惯性倾角：**一条一阶惯性，两条轴，没有判据**。
 *
 * ## 用户报的
 *
 * > 「锁朝向 1 前后来回拖，中间还是有生硬的俯身和仰头，纯左右就不会。」
 * > 「不是不喜欢后仰，是生硬的前俯后仰不真实，且不要特例判断。」
 *
 * ## 旧实现为什么必然生硬
 *
 * v0.9.385 / v0.9.386 给「减速」单独开了缓释通道，判据从 `along < 0` 修到
 * `v·a < 0` 再到门闩 `decelHold` —— 每一版都在回答「哪些变化该慢」。答案是
 * **所有变化都该慢**：身体不能瞬间改变倾角。判据越精细，漏掉的边越多。
 *
 * 锁定朝向前后拖（W/S 交替，每 25 帧换向）实测：
 *
 * | 量 | 旧实现（有赋值分支） | v0.9.387（单一惯性） |
 * | --- | --- | --- |
 * | `leanForward` 单帧 | **9.97°** | 1.77° |
 * | 躯干总俯仰单帧 | **3.89°** | 0.77° |
 * | 侧向 `leanSide` 单帧 | 1.50° | 2.44° |
 *
 * 9.97° 那一帧：加速度从 −50 翻到 +50，`smoothA` 一帧走 +7，`targetF` 从 3°
 * 顶到 13°，`motion.leanForward = targetF` 原样送出去。侧向没有赋值分支
 * （一直是一阶惯性），所以同样换向只有 1.5°/帧 —— 这就是用户说的
 * 「纯左右就不会」。
 *
 * ## 现在
 *
 * ```
 * leanForward += (targetF − leanForward) · k
 * leanSide    += (targetS − leanSide)  · k
 * ```
 *
 * 同一个 `k`（`lean.smoothing`，8/s ≈ 0.125s）。后仰保留（减速时 `targetF` 为负），
 * 只是不再一帧到位。前 / 后 / 左 / 右 / 斜向 / 撞墙 / 转身走同一条路。
 *
 * ## 阈值
 *
 * 2.6°/帧。侧向换向是 2.44°（`target` 全幅 ±11°、k=0.125 的必然斜率），
 * 留一点余量；旧实现的 9.97° 会红。另守两条形态：
 * - 后仰确实发生（停步段最小 `leanForward` < −2°）—— 「平滑」不能变成「没有惯性」；
 * - 转身一帧不反号、6 帧内反号 —— 一帧反号说明又回到赋值了。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const DEG = 180 / Math.PI;
const THRESHOLD = 2.6;

const makeRig = (): Record<string, any> => createVoxelRig(
  CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
  CONFIG.view.lean, CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik,
  CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
  traitsTable(CONFIG.core.combat),
) as unknown as Record<string, any>;

interface Sample { f: number; s: number; tot: number }

/**
 * 锁定朝向（模拟瞄准锁定）：core 照常算转身，但每帧把 `bodyYaw` 覆盖回 0。
 * 不锁定的话 moveZ:-1 会先把角色转过去，测到的全是「转身后向前走」。
 * 假人移到世界外：撞上会触发 `hurt` 层，那是另一个来源（第一版就踩了）。
 */
function runPlan(plan: { n: string; f: number; it: Record<string, number> }[], wallAt?: number): {
  move: Sample[]; stop: Sample[];
} {
  const w = makeWorld();
  w.modules.gaze = false;
  w.config.turnInPlace.enabled = false;
  for (const d of (w as unknown as { dummies: any[] }).dummies) {
    d.position.x = 400; d.position.z = 400; d.alive = false;
  }
  const rig = makeRig();
  const stage = mountRig(rig as unknown as { group: THREE.Object3D });
  const nodes: Record<string, THREE.Object3D> = {};
  rig.group.traverse((o: THREE.Object3D) => { if (o.name) nodes[o.name] = o; });
  const move: Sample[] = [];
  const stop: Sample[] = [];
  const take = (): Sample => {
    const l = rig.lean();
    return {
      f: l.forward * DEG, s: l.side * DEG,
      tot: nodes.upper ? nodes.upper.rotation.x * DEG : 0,
    };
  };
  let i = 0;
  for (const sc of plan) {
    for (let k = 0; k < sc.f; k++) {
      if (wallAt !== undefined && i === wallAt) {
        w.character.velocity.x = 0;
        w.character.velocity.z = 0;
      }
      const it = wallAt !== undefined && i >= wallAt ? {} : sc.it;
      run(w, 1, intent(it as never));
      w.character.bodyYaw = 0;
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
      if (sc.n === 'stop') stop.push(take());
      else move.push(take());
      i++;
    }
  }
  rig.dispose();
  return { move, stop };
}

const maxStep = (xs: number[]): number => {
  let mx = 0;
  for (let k = 1; k < xs.length; k++) mx = Math.max(mx, Math.abs(xs[k] - xs[k - 1]));
  return mx;
};

describe('惯性倾角 · 一条曲线，没有判据', () => {
  it('锁定朝向前后拖（W/S 交替）：单帧 ≤ 2.6°，总俯仰 ≤ 1.0°', () => {
    // 用户报的原场景：25 帧前、25 帧后，来回三轮
    const plan: { n: string; f: number; it: Record<string, number> }[] = [];
    for (let r = 0; r < 3; r++) {
      plan.push({ n: 'move', f: 25, it: { moveZ: 1 } });
      plan.push({ n: 'move', f: 6, it: {} });
      plan.push({ n: 'move', f: 25, it: { moveZ: -1 } });
      plan.push({ n: 'move', f: 6, it: {} });
    }
    const { move } = runPlan(plan);
    const df = maxStep(move.map((m) => m.f));
    const dt = maxStep(move.map((m) => m.tot));
    expect(df, `前后拖：leanForward 单帧 ${df.toFixed(2)}°（旧实现 9.97°）`).toBeLessThan(THRESHOLD);
    expect(dt, `前后拖：总俯仰单帧 ${dt.toFixed(2)}°（旧实现 3.89°）`).toBeLessThan(1.0);
    // 后仰还在：换向与松手时 target 会翻负
    expect(Math.min(...move.map((m) => m.f)), '不该为了平滑把后仰抹掉').toBeLessThan(-2);
  }, 120000);

  it('六方向停步：前后与左右同一量级，都不超过 2.6°', () => {
    const dirs: [string, Record<string, number>][] = [
      ['前进', { moveZ: 1 }],
      ['后退', { moveZ: -1 }],
      ['左移', { moveX: -1 }],
      ['右移', { moveX: 1 }],
      ['斜前右', { moveZ: 1, moveX: 1 }],
      ['斜后左', { moveZ: -1, moveX: -1 }],
    ];
    for (const [name, mv] of dirs) {
      const { stop } = runPlan([
        { n: 'idle', f: 20, it: {} },
        { n: 'move', f: 40, it: mv },
        { n: 'stop', f: 60, it: {} },
      ]);
      const df = maxStep(stop.map((s) => s.f));
      const ds = maxStep(stop.map((s) => s.s));
      expect(df, `${name}停步：沿向单帧 ${df.toFixed(2)}°`).toBeLessThan(THRESHOLD);
      expect(ds, `${name}停步：侧向单帧 ${ds.toFixed(2)}°`).toBeLessThan(THRESHOLD);
    }
  }, 180000);

  it('撞墙（速度一帧归零）：同样走一阶惯性', () => {
    const { move } = runPlan([
      { n: 'idle', f: 20, it: {} },
      { n: 'move', f: 40, it: { moveZ: 1 } },
      { n: 'stop', f: 40, it: {} },
    ], 48);
    const df = maxStep(move.map((m) => m.f));
    expect(df, `撞墙后沿向单帧 ${df.toFixed(2)}°`).toBeLessThan(THRESHOLD);
  }, 60000);

  it('转身：一帧不反号（否则又是赋值），6 帧内完成反号（否则惯性把转身读成减速）', () => {
    const w = makeWorld();
    w.modules.gaze = false;
    w.config.turnInPlace.enabled = false;
    const rig = makeRig();
    const stage = mountRig(rig as unknown as { group: THREE.Object3D });
    let v = 0;
    for (let i = 0; i < 60; i++) {
      v += 0.05;
      w.character.velocity.z = v;
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
    }
    expect(rig.lean().forward, '加速中应前倾').toBeGreaterThan(0);
    w.character.bodyYaw = Math.PI;
    v += 0.05;
    w.character.velocity.z = v;
    stage.place(w.character);
    rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
      false, w.time, w.playerLink, w.turnInPlace);
    stage.update();
    expect(rig.lean().forward, '转身一帧就反号 = 又回到赋值').toBeGreaterThan(0);
    for (let i = 0; i < 6; i++) {
      v += 0.05;
      w.character.velocity.z = v;
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
    }
    expect(rig.lean().forward, '6 帧内应完成反号').toBeLessThan(0);
    rig.dispose();
  }, 60000);
});
