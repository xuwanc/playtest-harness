import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { makeWorld, intent, run } from './helpers';
import type { AppConfig, World } from '../src/core';

/**
 * v0.9.370 · 「只留朝向」调试开关。
 *
 * 这个开关不参与任何游戏逻辑，它只把动作剪辑层静音、把腿的输入换成常量，
 * 好让人**用眼睛**判断 `bodyYaw` / `headYaw` / `hipYaw`（含底盘 lag）/ `lean`
 * 这几条叠加链本身连不连续 —— 平时它们被摆臂、挥砍、收步盖住。
 *
 * 所以这里守的也不是数值美学，而是三件「开关没说谎」的事：
 *  1. 该静的真的静了（动作层权重 0，腿的角度逐帧不动）；
 *  2. 该活的还活着（`hipYaw` 仍在响应，且单帧不跳）；
 *  3. 关掉能原样还回去（权重恢复到进开关前的值，腿重新摆）。
 *
 * 第 3 条是重点：开关如果「出得去回不来」，之后所有 A/B 都是在错的前提上做的。
 */

const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;

const DT = 1 / 60;

function makeRig(w: World) {
  return createVoxelRig(
    raw.view.voxel, raw.view.colors, w.config.moveSpeed,
    raw.view.orientation, raw.view.gait, raw.view.weaponMount, raw.view.lean,
    raw.view.hurt, raw.view.animation, undefined, undefined, undefined, undefined,
    traitsTable(raw.core.combat),
  );
}

/** 跑 n 步并推进骨架（`run` 每步是一个 Core tick，`update` 是表现层一拍） */
function tick(w: World, rig: ReturnType<typeof makeRig>, n: number, moveZ = -1): void {
  for (let i = 0; i < n; i++) {
    run(w, 1, intent({ moveZ }));
    rig.update(w.character, w.combat, w.playerHurt, DT, false, w.time);
  }
}

function span(a: number[]): number {
  return a.length === 0 ? 0 : Math.max(...a) - Math.min(...a);
}

function maxStep(a: number[]): number {
  let m = 0;
  for (let i = 1; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - a[i - 1]));
  return m;
}

describe('v0.9.370 · 只留朝向（屏蔽动作 / 摆腿）', () => {
  it('打开后动作层权重归 0，朝向 / 倾斜链保留', () => {
    const w = makeWorld();
    const rig = makeRig(w);
    tick(w, rig, 10);

    rig.setPoseOnly(true);
    // 权重是 0.12s 渐变，跑够 0.3s 让它走完（`weight()` 读的是**当前**权重）
    tick(w, rig, 24);

    const lw = rig.layerWeights();
    for (const id of [
      '2.0 combat', '2.05 channel', '2.06 link', '2.5 hurt',
      '2.7 land', '2.8 step', '2.82 heel-toe', '2.85 shoulder', '2.88 balance', '2.9 stretch',
    ]) {
      expect(lw[id], `${id} 应被静音`).toBeCloseTo(0, 6);
    }
    // 留下来的三条：下盘 / 待机站姿 / 惯性倾斜 + 脊柱（胸随下盘）
    expect(lw['1.0 lower']).toBeCloseTo(1, 6);
    expect(lw['1.1 stance']).toBeCloseTo(1, 6);
    expect(lw['2.6 lean']).toBeCloseTo(1, 6);
    expect(lw['3.0 spine']).toBeCloseTo(1, 6);
    expect(rig.poseOnlyEnabled()).toBe(true);
  });

  it('移动时腿钉在静态跨步上不动，hipYaw 照常响应', () => {
    const w = makeWorld();
    const rig = makeRig(w);
    // 预热：先真的跑起来（步态 / 停步状态机都进到「在走」）
    tick(w, rig, 40);
    rig.setPoseOnly(true);
    // 过渡 + 收相扫完（`stepStopSettle` 从「走」回到「站」要扫一段相位）
    tick(w, rig, 60);

    const legs: number[] = [];
    const hips: number[] = [];
    for (let i = 0; i < 60; i++) {
      run(w, 1, intent({ moveZ: -1 }));
      // 边走边让身体转 —— 下盘要跟着修，这正是要看的量
      w.character.bodyYaw = 0.9 * (i / 59);
      rig.update(w.character, w.combat, w.playerHurt, DT, false, w.time);
      legs.push(rig.gaitDebug().legRPitch);
      hips.push(rig.gaitDebug().hipYaw);
    }

    // 1) 腿不动：整段行程里腿角不动（1 mrad 容差 = 数值噪声）
    expect(span(legs)).toBeLessThan(0.001);
    // 2) 下盘在动：bodyYaw 转了 0.9 rad，下盘必须跟着修出可见的角度
    expect(span(hips)).toBeGreaterThan(0.05);
    // 3) 下盘不跳：单帧位移不超过 2.5°（平滑链没被开关破坏）
    expect(maxStep(hips)).toBeLessThan((2.5 * Math.PI) / 180);
  });

  it('静止时底盘不动、落后量长到 45° 就夹住（腿不跟着拧）', () => {
    const w = makeWorld();
    const rig = makeRig(w);
    // 站定（不给移动输入），身体以 ~60°/s 慢慢转：不触发 turn-in-place
    tick(w, rig, 40, 0);
    rig.setPoseOnly(true);
    tick(w, rig, 30, 0);

    const offs: number[] = [];
    const legs: number[] = [];
    for (let i = 0; i < 120; i++) {
      run(w, 1, intent({ moveZ: 0 }));
      // 60°/s ≈ 1.047 rad/s：低于 FAST_TURN_DEG(90°/s)，底盘按「静止即不追」处理
      w.character.bodyYaw = i * (Math.PI / 180) * 1.0;
      rig.update(w.character, w.combat, w.playerHurt, DT, false, w.time);
      offs.push(rig.gaitDebug().chassisOff);
      legs.push(rig.gaitDebug().legRPitch);
    }
    // 落后量确实长出来了，且被 45° 夹住（120 帧 × 1° = 120°，早就顶到上限）
    expect(span(offs)).toBeGreaterThan(0.02);
    const maxDeg = Math.max(...offs.map((v) => Math.abs(v))) * 180 / Math.PI;
    expect(maxDeg).toBeLessThanOrEqual(45.5);
    // 下半身整体是「底盘 + 身体」两段拧出来的，腿本身仍是一个静态跨步
    expect(span(legs)).toBeLessThan(0.001);
  });

  it('关掉之后权重回到进开关前的值（不是一律 1），腿重新摆起来', () => {
    const w = makeWorld();
    const rig = makeRig(w);
    tick(w, rig, 20);

    // 先做一个单层 A/B：把战斗层压到 0.5
    rig.setLayerWeight('2.0 combat', 0.5);
    rig.setPoseOnly(true);
    tick(w, rig, 24);
    expect(rig.layerWeights()['2.0 combat']).toBeCloseTo(0, 6);

    rig.setPoseOnly(false);
    tick(w, rig, 30);
    expect(rig.poseOnlyEnabled()).toBe(false);
    // 恢复的是 0.5 —— 如果这里回到 1，说明开关把别人的 A/B 拨掉了
    expect(rig.layerWeights()['2.0 combat']).toBeCloseTo(0.5, 3);
    expect(rig.layerWeights()['2.8 step']).toBeCloseTo(1, 3);

    // 腿重新摆：同一段行程里腿角要出现可见变化
    const legs: number[] = [];
    for (let i = 0; i < 40; i++) {
      run(w, 1, intent({ moveZ: -1 }));
      rig.update(w.character, w.combat, w.playerHurt, DT, false, w.time);
      legs.push(rig.gaitDebug().legRPitch);
    }
    expect(span(legs)).toBeGreaterThan(0.05);
  });

  it('重复调用同值不重置（否则每帧 `.listen()` 都会把渐变打回起点）', () => {
    const w = makeWorld();
    const rig = makeRig(w);
    tick(w, rig, 10);
    rig.setPoseOnly(true);
    tick(w, rig, 24);
    const a = rig.layerWeights()['2.0 combat'];
    rig.setPoseOnly(true);
    tick(w, rig, 1);
    expect(rig.layerWeights()['2.0 combat']).toBeCloseTo(a, 9);
  });
});
