import { describe, expect, it } from 'vitest';
import { createFootPlant } from '../src/presentation/foot-plant';
import type { FootPlantInput, Vec3Like } from '../src/presentation/foot-plant';

/**
 * 落点方向的**世界性** —— 「下盘怎么转，脚往哪迈不变」。
 *
 * ## 为什么需要这一条
 *
 * `foot-plant` 里唯一决定「脚往哪迈」的量是 `tx/tz`。它原来是
 * `travelYaw = sp > 1e-4 ? atan2(vx, vz) : gaitYaw` —— 速度读数一归零就退回
 * `gaitYaw`（**下盘朝向**）。当时几乎跑不到（速度归零时这一层只在 `stopping` /
 * 攻击里干活），所以没有症状；但它是代码里**唯一一处字面上的「落点跟下盘转」**。
 *
 * 一旦 `chassisYaw` 真的滞后于 `bodyYaw`（S1），「站着 + 下盘在转」会持续几十帧，
 * 这条退化分支就会变成脚在地上画弧的 bug。改法是给方向加**世界记忆**
 * （`landDirWorldX/Z`，只在 `sp > LAND_DIR_MIN_SPEED` 时更新），这里把新语义钉住：
 *
 *  1. 有速度时 = 速度方向（与 `gaitYaw` 无关）；
 *  2. 速度归零后 = 冻结在最后一次运动方向（不退回 `gaitYaw`）；
 *  3. 从未移动过 = 只能退回 `gaitYaw`（没有更好的答案）；
 *  4. 攻击期 = 沿用旧式（跨步是合成姿态，不吃运动方向）。
 *
 * 第 2 条是这次的改动本体；第 1、4 条防「顺手把别的路径也改了」。
 */

const DT = 1 / 60;
const deg = (d: number): number => (d * Math.PI) / 180;

/** 脚位固定：本节只关心「方向」，位置不参与断言。 */
const feet: Vec3Like[] = [{ x: 0, y: 0, z: 0.1 }, { x: 0, y: 0, z: -0.1 }];
const hips: Vec3Like[] = [{ x: 0, y: 0.7, z: 0 }, { x: 0, y: 0.7, z: 0 }];

function input(over: Partial<FootPlantInput> = {}): FootPlantInput {
  return {
    dt: DT, phase: 0, stride: 0.9, vx: 0, vz: 0, grounded: true,
    gaitYaw: 0, combatPoseW: 0, reachRatio: 0.25, stopProgress: -1, cfg: {},
    ...over,
  };
}

const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) <= eps;

describe('落点方向（世界记忆）', () => {
  it('有速度时 = 速度方向，与下盘朝向无关', () => {
    const f = createFootPlant();
    // 沿 +Z 走，下盘却朝 +X 45°（= chassisYaw 滞后 45° 的场景）
    let r = f.update(input({ vz: 3, gaitYaw: deg(45) }), feet, hips);
    for (let i = 0; i < 12; i++) r = f.update(input({ vz: 3, gaitYaw: deg(45) }), feet, hips);
    expect(near(r.landDirX, 0, 1e-9), `landDirX=${r.landDirX}`).toBe(true);
    expect(near(r.landDirZ, 1, 1e-9), `landDirZ=${r.landDirZ}`).toBe(true);
  });

  it('速度归零 + 下盘转 90°：方向冻结在最后一次运动方向', () => {
    const f = createFootPlant();
    // 1) 沿 +Z 跑，建立记忆（`fade` 需要 0.12s 吃完，这里给足 20 帧）
    for (let i = 0; i < 20; i++) f.update(input({ vz: 3, gaitYaw: 0, phase: 0.1 * i }), feet, hips);
    // 2) 停稳（`stopping` 让这一层继续跑），下盘转到 +X
    let r = f.update(input({ vz: 0, vx: 0, gaitYaw: deg(90), stopProgress: 0.5 }), feet, hips);
    for (let i = 0; i < 20; i++) {
      r = f.update(input({ vz: 0, vx: 0, gaitYaw: deg(90), stopProgress: 0.5 }), feet, hips);
    }
    // 旧实现这里会给出 (1, 0) —— 落点跟着下盘转了 90°
    expect(near(r.landDirX, 0, 1e-9), `landDirX=${r.landDirX}`).toBe(true);
    expect(near(r.landDirZ, 1, 1e-9), `landDirZ=${r.landDirZ}`).toBe(true);
  });

  it('从未移动过：退回下盘朝向（没有更好的答案）', () => {
    const f = createFootPlant();
    let r = f.update(input({ vz: 0, vx: 0, gaitYaw: deg(90), stopProgress: 0.5 }), feet, hips);
    for (let i = 0; i < 20; i++) {
      r = f.update(input({ vz: 0, vx: 0, gaitYaw: deg(90), stopProgress: 0.5 }), feet, hips);
    }
    expect(near(r.landDirX, 1, 1e-9), `landDirX=${r.landDirX}`).toBe(true);
    expect(near(r.landDirZ, 0, 1e-9), `landDirZ=${r.landDirZ}`).toBe(true);
  });

  it('攻击期沿用旧式：方向跟 `travelYaw`，不吃运动记忆', () => {
    const f = createFootPlant();
    // 先沿 +Z 跑，建立记忆
    for (let i = 0; i < 20; i++) f.update(input({ vz: 3, gaitYaw: 0, phase: 0.1 * i }), feet, hips);
    // 站定出刀：速度 0、下盘朝 +X —— 攻击跨步应沿朝向，而不是沿旧的运动方向
    let r = f.update(input({ vz: 0, vx: 0, gaitYaw: deg(90), attackW: 1 }), feet, hips);
    for (let i = 0; i < 10; i++) {
      r = f.update(input({ vz: 0, vx: 0, gaitYaw: deg(90), attackW: 1 }), feet, hips);
    }
    expect(near(r.landDirX, 1, 1e-9), `landDirX=${r.landDirX}`).toBe(true);
    expect(near(r.landDirZ, 0, 1e-9), `landDirZ=${r.landDirZ}`).toBe(true);
  });
});
