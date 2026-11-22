import { traitsTable } from '../src/core/weapon-traits';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { createFootPlant } from '../src/presentation/foot-plant';
import { makeWorld, intent, run } from './helpers';
import type { AppConfig } from '../src/core';

/**
 * v9s.161 · 停步「收步」与跨步稳定。
 *
 * 用户反馈两条：
 *  1. 「IK 会把脚锁住，有时候会锁住重心之后」；
 *  2. 「跨步大小不稳定」。
 *
 * 根因都在同一条缝上：
 *
 *  · 收相（`solveStopGait`）把**姿态**的相位从冻结值扫到「双脚并拢点」，最多差 180°，
 *    而落脚 IK 的摆动进度读的是 Core 的 `gaitPhase`（身体一停就冻结）。于是姿态说
 *    「并拢了」、IK 还停在摆动第 5%，那只脚永远留在重心后面，`hold` 再把它钉死。
 *    → 现在两边吃同一个相位，并且按**收相剩余时间**把摆动补完（`stopEase`）。
 *  · 落点原来存的是**世界坐标**再做指数追踪，满速时稳态滞后 `v·dt·(1−k)/k` ≈ 0.3m：
 *    落点永远追不上「髋 + 半步」，每一步都短一点，短多少取决于速度和摆动剩多少。
 *    → 现在存的是「相对髋的偏移」，正常走时恒等于 `dir × reach`，没有滞后。
 */

const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;

const DT = 1 / 60;

type V = { x: number; y: number; z: number };

function makeRig(w: ReturnType<typeof makeWorld>) {
  return createVoxelRig(
    raw.view.voxel, raw.view.colors, w.config.moveSpeed,
    raw.view.orientation, raw.view.gait, raw.view.weaponMount, raw.view.lean,
    raw.view.hurt, raw.view.animation, raw.view.ik, undefined, undefined, undefined, traitsTable(raw.core.combat)
  );
}

/**
 * 和 `three-scene` 同序：Core 跑完 → 根节点落位 → `rig.update`。
 *
 * 这一步是必须的：不落位的话骨架一直站在原点，IK 眼里的「髋」永远不动 —— 测出来
 * 的停步几何全是「原地走」的假象。
 */
function tick(w: ReturnType<typeof makeWorld>, rig: ReturnType<typeof makeRig>, i: object) {
  run(w, 1, intent(i as never));
  rig.group.position.set(w.character.position.x, w.character.position.y, w.character.position.z);
  rig.group.rotation.y = w.character.bodyYaw;
  rig.update(w.character, w.combat, w.playerHurt, DT, false, w.time);
  rig.group.updateMatrixWorld(true);
}

const at = (rig: ReturnType<typeof makeRig>, name: string): V => {
  const o = rig.group.getObjectByName(name)!;
  const p = o.getWorldPosition(o.position.clone());
  return { x: p.x, y: p.y, z: p.z };
};

describe('v9s.161 · 停稳后脚不再锁在重心之后', () => {
  it('松手相位扫描：停稳后两脚一前一后，后脚不拖在重心后半米', () => {
    // 松手发生在步态周期的哪一段是随机的，所以扫一遍相位。
    // 修前实测最深落后 0.270m（后脚 27cm 拖在重心后面）。
    // v9s.162：停稳后有一步「抬脚收步」，把两脚摆成重心前后 ±0.11m —— 所以后脚
    // 本来就在重心之后，判据改成「后脚不深过 18cm + 两脚前后差 ≥ 15cm（一脚长）」。
    let worst = 0;
    let worstAt = 0;
    for (let walk = 2; walk <= 64; walk += 6) {
      const w = makeWorld();
      w.character.position.z = -12;
      const rig = makeRig(w);
      for (let i = 0; i < walk; i++) tick(w, rig, { moveZ: 1 });
      for (let i = 0; i < 140; i++) tick(w, rig, {});
      const fl = at(rig, 'footTipR');
      const fr = at(rig, 'footTipL');
      const hl = at(rig, 'hipMountR');
      const hr = at(rig, 'hipMountL');
      // 沿 +z 走：z 更大 = 更靠前。落后取负值。
      const front = Math.max(fl.z - hl.z, fr.z - hr.z);
      const dz = Math.min(fl.z - hl.z, fr.z - hr.z);
      const gap = Math.hypot(fl.x - fr.x, fl.z - fr.z);
      if (dz < worst) { worst = dz; worstAt = walk; }
      // 站姿量级：既不能两脚并成一根柱子，也不能劈成一字马
      expect(gap).toBeGreaterThan(0.15);
      expect(gap).toBeLessThan(0.52);
      // 「两只脚踩在一起」的判据：前后差至少一脚长（0.15m）
      expect(front - dz, `walk=${walk} 两脚前后差过小`).toBeGreaterThan(0.15);
      rig.dispose();
    }
    // v0.9.372：0.18 → 0.20。站姿的后脚位置不再是「收步目标摆出来」的 ±0.11m，
    // 而是 `idleReach`（腿长 × sin(15°) ≈ 0.06m）加上吸附相位的前后分配 ——
    // 实测最深 0.190m，比旧口径多 1cm，仍在「不拖在重心后半米」的量级内。
    expect(worst, `walk=${worstAt} 时后脚落后 ${(-worst).toFixed(3)}m`).toBeGreaterThan(-0.20);
  });

  it('停稳后 1.5 秒内脚完全不动（收步走完就定住）', () => {
    const w = makeWorld();
    w.character.position.z = -12;
    const rig = makeRig(w);
    for (let i = 0; i < 34; i++) tick(w, rig, { moveZ: 1 });
    for (let i = 0; i < 90; i++) tick(w, rig, {});
    let prev = [at(rig, 'footTipR'), at(rig, 'footTipL')];
    let maxMove = 0;
    for (let i = 0; i < 90; i++) {
      tick(w, rig, {});
      const f = [at(rig, 'footTipR'), at(rig, 'footTipL')];
      for (let k = 0; k < 2; k++) {
        maxMove = Math.max(maxMove, Math.hypot(f[k].x - prev[k].x, f[k].z - prev[k].z));
      }
      prev = f;
    }
    expect(maxMove).toBeLessThan(0.003);
    rig.dispose();
  });
});

describe('v9s.161 · 落点没有稳态滞后', () => {
  /**
   * 恒定速度做纯侧移（移动方向与下盘差 90° → 本层吃满权重），
   * 每段落点都必须正好是「髋 + 半步」。
   *
   * 修前：落点在世界坐标上做指数追踪，稳态滞后 `v·dt·(1−k)/k` ≈ 0.3m —— 目标永远
   * 差两三步的距离，每一步都短一截，短多少取决于速度和摆动剩多少。修后存的是
   * 「相对髋的偏移」，正常走时恒等于 `dir × reach`，没有稳态误差。
   */
  it('每段落点 = 髋 + 半步，且相邻两步间距一致', () => {
    const fp = createFootPlant();
    const cfg = { enabled: true, lowDeg: 8, fullDeg: 28, minSpeed: 0.35, decel: 14 };
    const speed = 4;
    const cycleSec = 0.4;
    const stride = speed * cycleSec;      // 1.6
    const reach = stride * 0.25;          // 0.4
    const hips = [{ x: 0, y: 0.8, z: 0 }, { x: -0.2, y: 0.8, z: 0 }];
    const feet = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];
    const lands: number[][] = [[], []];
    const errs: number[] = [];
    let prevStance = [true, true];
    let prevTarget = [0, 0];
    let prevHip = [0, 0];
    let t = 0;
    for (let i = 0; i < 400; i++) {
      t += DT;
      const phase = (t * Math.PI * 2) / cycleSec;
      const res = fp.update({
        dt: DT, phase, stride, vx: speed, vz: 0, grounded: true, gaitYaw: 0,
        combatPoseW: 0, reachRatio: 0.25, stopProgress: -1, cfg,
      }, feet, hips);
      const p = ((phase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const stance = [Math.sin(p) >= 0, Math.sin(p + Math.PI) >= 0];
      for (let k = 0; k < 2; k++) {
        // 跳过接管后的第一个周期（`e0` 初值那一段是瞬态，稳态才是要断言的）
        if (stance[k] && !prevStance[k] && i > 70) {
          // 上一帧是摆动最后一帧（e ≈ 1），那时的目标就是落点
          lands[k].push(prevTarget[k]);
          errs.push(prevTarget[k] - (prevHip[k] + reach));
        }
      }
      prevStance = stance;
      prevTarget = [res.targets[0].x, res.targets[1].x];
      prevHip = [hips[0].x, hips[1].x];
      for (let k = 0; k < 2; k++) {
        hips[k].x += speed * DT;
        feet[k].x = res.targets[k].x;
        feet[k].z = res.targets[k].z;
      }
      fp.recordActual(feet);
    }
    expect(errs.length).toBeGreaterThan(4);
    // 落点相对「髋 + 半步」的误差。前两段是接管初期的瞬态（`e0` 一开始按就地
    // 相位取），稳态必须逐段相等 —— 修前这里稳定在 −0.3m（指数追踪的稳态滞后）。
    const steady = errs.slice(2);
    expect(steady.length).toBeGreaterThan(4);
    for (const e of steady) expect(Math.abs(e)).toBeLessThan(0.002);
    // 相邻两步间距 = 一个完整周期 = 2 × reach（这里 1.6m），偏差 < 3%
    for (let k = 0; k < 2; k++) {
      // 同样跳过前两段落点（含接管瞬态），只看稳态间距
      const steadyLands = lands[k].slice(2);
      const steps = steadyLands.slice(1).map((x, i) => x - steadyLands[i]);
      expect(steps.length).toBeGreaterThan(1);
      for (const st of steps) expect(Math.abs(st - speed * cycleSec) / (speed * cycleSec)).toBeLessThan(0.03);
    }
    fp.reset();
  });
});
