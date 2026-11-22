/**
 * v0.9.381 · 惯性侧倾在「骨盆 / 上身」之间的分配。
 *
 * ## 一句话
 *
 * 用户口径：「左右晃的时候上半身倾斜小些，连续一个方向转的时候上半身倾斜趋向
 * 骨盆和脚支撑点的连线方向」。
 *
 * 这两件事的差别只是**稳态分量占比**，所以 `1.3 hip-yaw` 段用两遍一阶低通拆出
 * 共线度 `k`，本文件测的是**分配**那一半（`k` 由 `solveInertiaPose` 消费）：
 *
 * ```
 * pelvisRoll   = s · ( g + (1−g)·k )
 * upperRoll    = s · (1−k)·(1−g)
 * pelvisRoll + upperRoll ≡ s
 * ```
 *
 * 不变量是整个设计的支点：**总倾角恒等于 `leanSide`**，`k` 只决定折点在哪
 * （腰上 / 脚底）。所以调 `k` 时画面不会「忽然更倾 / 忽然更正」，只有几何形状在变。
 *
 * 旧写法是 `pelvis = s·g` + `upper = s`（`2.6 lean` 直接吃 `leanSide`），
 * 总倾角 `s·(1+g)` —— 上身折得比骨盆多近三倍，也就是「身体原地摇、重心没动」。
 */
import { describe, expect, it } from 'vitest';
import { solveInertiaPose } from '../src/presentation/inertia';
import type { InertiaPose } from '../src/presentation/inertia';
import type { LeanViewConfig } from '../src/core';
import { CONFIG } from './helpers';

const BASE: LeanViewConfig = { ...CONFIG.view.lean, pelvisPivot: undefined, pelvisPivotRoll: undefined };

function solve(over: Partial<LeanViewConfig>, s = 0.2, cohesion?: number): InertiaPose {
  return solveInertiaPose(
    { leanForward: 0, leanSide: s, crouchW: 0, legLen: 0.4, cohesion },
    { ...BASE, ...over },
  );
}

const G = BASE.pelvisTiltGain;

describe('惯性侧倾的骨盆 / 上身分配', () => {
  it('缺省 cohesion → 按 pelvisTiltGain 分摊，和等于 leanSide', () => {
    const r = solve({}, 0.2);
    expect(r.pelvisRoll).toBeCloseTo(0.2 * G, 12);
    expect(r.upperRoll).toBeCloseTo(0.2 * (1 - G), 12);
    expect(r.pelvisRoll + r.upperRoll).toBeCloseTo(0.2, 12);
  });

  it('cohesion = 1 → 全给骨盆，上身残差 0（一根杆）', () => {
    const r = solve({}, 0.2, 1);
    expect(r.pelvisRoll).toBeCloseTo(0.2, 12);
    expect(Math.abs(r.upperRoll)).toBeLessThan(1e-15);
  });

  it('cohesion = 0 与缺省逐位相同', () => {
    const a = solve({}, -0.15);
    const b = solve({}, -0.15, 0);
    expect(b.pelvisRoll).toBe(a.pelvisRoll);
    expect(b.upperRoll).toBe(a.upperRoll);
  });

  it('总倾角守恒：k 从 0 扫到 1，和恒等于 leanSide', () => {
    for (let k = 0; k <= 1.0001; k += 0.125) {
      const r = solve({}, 0.19, k);
      expect(r.pelvisRoll + r.upperRoll).toBeCloseTo(0.19, 12);
    }
  });

  it('k 越大：骨盆越多、上身越少，且单调', () => {
    let prevP = -Infinity;
    let prevU = Infinity;
    for (let k = 0; k <= 1.0001; k += 0.1) {
      const r = solve({}, 0.2, k);
      expect(r.pelvisRoll).toBeGreaterThan(prevP);
      expect(r.upperRoll).toBeLessThan(prevU);
      prevP = r.pelvisRoll;
      prevU = r.upperRoll;
    }
  });

  it('k 越界 / 非有限值 → 夹到 [0,1]，不写 NaN', () => {
    for (const [k, want] of [[-3, 0], [7, 1], [Number.NaN, 0], [Infinity, 1]] as const) {
      const r = solve({}, 0.2, k as number);
      const ref = solve({}, 0.2, want as number);
      expect(Number.isFinite(r.pelvisRoll)).toBe(true);
      expect(r.pelvisRoll).toBeCloseTo(ref.pelvisRoll, 12);
      expect(r.upperRoll).toBeCloseTo(ref.upperRoll, 12);
    }
  });

  it('pelvisTiltGain > 1 → 上身不反向折（份额夹到 1）', () => {
    const r = solve({ pelvisTiltGain: 1.4 }, 0.2, 0.5);
    expect(r.pelvisRoll).toBeCloseTo(0.2, 12);
    expect(Math.abs(r.upperRoll)).toBeLessThan(1e-15);
  });

  it('pitch 不受 cohesion 影响（只作用侧倾）', () => {
    const a = solveInertiaPose(
      { leanForward: 0.12, leanSide: 0.2, crouchW: 0, legLen: 0.4, cohesion: 0 }, BASE,
    );
    const b = solveInertiaPose(
      { leanForward: 0.12, leanSide: 0.2, crouchW: 0, legLen: 0.4, cohesion: 1 }, BASE,
    );
    expect(b.pelvisPitch).toBe(a.pelvisPitch);
    expect(b.pelvisZ).toBe(a.pelvisZ);
  });

  it('符号随 leanSide：左倾 / 右倾对称', () => {
    const a = solve({}, 0.2, 0.6);
    const b = solve({}, -0.2, 0.6);
    expect(b.pelvisRoll).toBeCloseTo(-a.pelvisRoll, 12);
    expect(b.upperRoll).toBeCloseTo(-a.upperRoll, 12);
    expect(b.pelvisX).toBeCloseTo(-a.pelvisX, 12);
  });
});
