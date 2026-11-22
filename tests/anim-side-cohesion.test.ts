/**
 * v0.9.381 · 侧倾「稳态 vs 波动」分离的**信号侧**。
 *
 * ## 判据从哪来
 *
 * 用户：「左右晃的时候，上半身倾斜小些；连续一个方向转的时候，上半身倾斜趋向
 * 骨盆和脚支撑点的连线方向。」
 *
 * 两种情况的差别只是**稳态分量占比**，所以 `1.3 hip-yaw` 段做两遍一阶低通：
 *
 * ```
 * d = LPF(leanSide)                稳态（过弯的向心分量）
 * e = LPF(|leanSide − d|)          波动的平滑包络（左右换向）
 * k = |d| / (|d| + e)              共线度 0..1
 * ```
 *
 * 本文件守两条线：
 *
 * 1. **分离度**：横移来回 k≈0.03、过弯 k≈0.82，两档差 30 倍。若哪天有人把
 *    `sideCohesionSmoothing` 调到让两档混在一起（比如 0.1 /s，τ=10s），这条会红。
 * 2. **兑现**：过弯时上身的侧倾残差必须明显小于 `leanSide` —— 旧实现是 1.0 倍
 *    （`2.6 lean` 直接吃满额），共线之后应该只有两三成。
 *
 * 为什么用骨架跑而不是纯函数：`d/e` 的输入 `leanSide` 本身来自 `turnRate × speed`
 * 的世界量，纯函数测的是「给定序列算得对不对」，测不到「真实剧本里序列长什么样」。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const DEG = 180 / Math.PI;

const makeRig = () => createVoxelRig(
  CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount, CONFIG.view.lean,
  CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik, CONFIG.view.links,
  CONFIG.view.weaponWrist, CONFIG.view.balance, traitsTable(CONFIG.core.combat),
) as any;

type Frame = { side: number; cohesion: number; upperZ: number; upperRoll: number };

function capture(frames: number, drive: (i: number) => Record<string, unknown>): Frame[] {
  const w = makeWorld();
  // 自动转身会在停稳后踏步、`gaze` 会改写朝向 —— 两者都会把「纯侧倾」剧本搅乱。
  w.modules.gaze = false;
  w.config.turnInPlace.enabled = false;
  const rig = makeRig();
  const stage = mountRig(rig as unknown as { group: THREE.Object3D });
  let upper: THREE.Object3D | null = null;
  rig.group.traverse((o: THREE.Object3D) => { if (!upper && o.name === 'upper') upper = o; });
  if (!upper) throw new Error('骨架缺少 upper 节点');
  const out: Frame[] = [];
  for (let i = 0; i < frames; i++) {
    run(w, 1, intent(drive(i) as never));
    stage.place(w.character);
    rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
      false, w.time, w.playerLink, w.turnInPlace);
    stage.update();
    const ln = rig.lean();
    out.push({
      side: ln.side * DEG,
      cohesion: ln.cohesion,
      upperZ: (upper as THREE.Object3D).rotation.z * DEG,
      upperRoll: ln.upperRoll * DEG,
    });
  }
  rig.dispose();
  return out;
}

const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
/** 丢掉前 30 帧的建立过程：低通从 0 起步，前几帧的比值恒在 0.5 附近（d 与 e 同阶）。 */
const steady = (rows: Frame[]): Frame[] => rows.slice(30);

describe('侧倾的稳态 / 波动分离', () => {
  it('左右晃 → k 接近 0（腰上折）', () => {
    // 8 帧换向的横移：`leanSide` 反复变号，均值≈0
    const rows = steady(capture(96, (i) => ({ moveX: Math.floor(i / 8) % 2 === 0 ? 1 : -1 })));
    const k = mean(rows.map((r) => r.cohesion));
    const side = mean(rows.map((r) => r.side));
    expect(Math.abs(side), `leanSide 均值 ${side.toFixed(2)}° 应在 0 附近`).toBeLessThan(1.5);
    expect(k, `横移来回的共线度 ${k.toFixed(3)}（应 ≈0，实测 0.03）`).toBeLessThan(0.15);
  });

  it('连续一个方向转 → k 高（共线）', () => {
    // v0.9.383：**真绕圈**（移动方向每帧转 1.5°），不是「前进 + 瞄准转向」。
    //
    // 旧写法是 `moveZ + aimActive`：身体转了，速度矢量还是 +Z，没有横向加速度。
    // 侧倾之所以出现过，是因为旧实现吃 `turnRate × speed` ——「在转」就当「在压」。
    // 轴统一之后侧倾只认加速度，那种剧本本来就不该侧倾（质心走直线），
    // 用它测「过弯」测的是错的东西。真绕圈才有向心加速度。
    const rows = steady(capture(96, (i) => {
      const a = (i * 1.5 * Math.PI) / 180;
      return { moveX: Math.sin(a), moveZ: Math.cos(a) };
    }));
    const k = mean(rows.map((r) => r.cohesion));
    const side = Math.abs(mean(rows.map((r) => r.side)));
    expect(side, `过弯的 leanSide 均值 ${side.toFixed(2)}° 应接近上限`).toBeGreaterThan(6);
    expect(k, `过弯的共线度 ${k.toFixed(3)}（应 >0.6，实测 0.82）`).toBeGreaterThan(0.6);
  });

  it('过弯时上身残差明显小于 leanSide（分配本身）', () => {
    const rows = steady(capture(96, (i) => {
      const a = (i * 1.5 * Math.PI) / 180;
      return { moveX: Math.sin(a), moveZ: Math.cos(a) };
    }));
    const side = Math.abs(mean(rows.map((r) => r.side)));
    const upperRoll = Math.abs(mean(rows.map((r) => r.upperRoll)));
    // 共线生效前：`upperRoll = side × (1 − 0) × (1 − g) = 0.65·side`；
    // 生效后：`× (1 − 0.82×0.5)` → 0.38·side。阈值 0.5 能分开这两档。
    expect(upperRoll, `上身残差 ${upperRoll.toFixed(2)}° / leanSide ${side.toFixed(2)}° = `
      + `${(upperRoll / side).toFixed(2)}，应 < 0.5（不共线是 0.65）`)
      .toBeLessThan(side * 0.5);
  });

  it('过弯时上身的**观感**角度也被压下去', () => {
    const rows = steady(capture(96, (i) => {
      const a = (i * 1.5 * Math.PI) / 180;
      return { moveX: Math.sin(a), moveZ: Math.cos(a) };
    }));
    const side = Math.abs(mean(rows.map((r) => r.side)));
    // `upper.rotation.z` 里还含 `gait.sideLean`（步态侧倾，方向与惯性侧倾相反，
    // 会抵消一部分）。旧实现实测 0.31·side，共线后 0.11·side —— 阈值 0.25 分开两档。
    const upper = Math.abs(mean(rows.map((r) => r.upperZ)));
    expect(upper, `上身（含步态侧倾）${upper.toFixed(2)}° / leanSide ${side.toFixed(2)}° `
      + `= ${(upper / side).toFixed(2)}，应 < 0.25（旧实现 0.31）`)
      .toBeLessThan(side * 0.25);
  });

  it('横移来回时上身没有被压到 0（保留「腰上折」的观感）', () => {
    // 左右晃时 k≈0，分配回到 `g:(1−g)`，upper 仍是峰值的主要承担者。
    // 若哪天有人把 k 也接到横移上（比如把平滑速率调到 0.1/s），这条会红。
    const rows = steady(capture(96, (i) => ({ moveX: Math.floor(i / 8) % 2 === 0 ? 1 : -1 })));
    const pp = (v: number[]) => Math.max(...v) - Math.min(...v);
    expect(pp(rows.map((r) => r.upperZ)), '横移时上身应还在摆').toBeGreaterThan(1);
  });
});
