import { describe, expect, it } from 'vitest';
import { breathScale, createPostureState, stepIdlePosture } from '../src/presentation/anim/posture';
import { idleStanceConfig, solveIdleStance, blendIdleStance } from '../src/presentation/gait';
import type { GaitPose } from '../src/presentation/gait';
import { CONFIG } from './helpers';

/**
 * `posture` 族第一片 —— 待机斜跨站姿的编排（`anim/posture.ts`）。
 *
 * 这一片以前只被 422 帧哈希间接覆盖：改错权重速率、漏乘权重、把 `allowed` 的
 * 四个条件写漏一个，都只会看到「某帧哈希变了」。现在状态是显式的
 * （`PostureState` 五个数），可以直接断言。
 */

const CFG = idleStanceConfig(CONFIG.view.gait);
const DT = 1 / 60;

function base(): GaitPose {
  return {
    legR: { pitchX: 0.1, rollZ: 0.02, kneeX: 0.05 },
    legL: { pitchX: -0.1, rollZ: -0.02, kneeX: 0.05 },
    pelvisX: 0, pelvisY: 0.01, pelvisRoll: 0, sideLean: 0,
    armR: 0.03, armL: -0.03, strafe: 0, backward: 0,
  };
}

type StepOver = Partial<Parameters<typeof stepIdlePosture>[1]>;

/** v0.9.372：站姿的腿改由 `solveGait` 重解，夹具必须给相位 / 几何量。 */
const DEFAULTS: Parameters<typeof stepIdlePosture>[1] = {
  dt: DT, allowed: true, speed: 0, readyW: 1,
  gaitPose: base(), gaitScale: 1, cfg: CFG,
  drive: { speed: 0, phase: 0, localForward: 0, localRight: 0, stride: 0 },
  legLength: 0.4, moveSpeed: 4.2, gaitCfg: CONFIG.view.gait, grounded: true,
};

function step(
  state: ReturnType<typeof createPostureState>,
  frames: number,
  over: StepOver = {},
): ReturnType<typeof stepIdlePosture> {
  let out = stepIdlePosture(state, { ...DEFAULTS, ...over });
  for (let i = 1; i < frames; i++) {
    out = stepIdlePosture(state, { ...DEFAULTS, ...over });
  }
  return out;
}

describe('待机站姿：权重按速度给', () => {
  it('走路时权重精确为 0，姿态原样返回（几何与旧版逐字节相同）', () => {
    expect(CFG, '试配置里 idleStance 必须是开着的').toBeTruthy();
    const s = createPostureState();
    // `exitSpeed` 以上 = 走路，目标 0
    const out = step(s, 60, { speed: 3 });
    expect(s.idleW).toBe(0);
    expect(s.sink).toBe(0);
    expect(s.shift).toBe(0);
    expect(s.hipYaw).toBe(0);
    expect(out.gaitPose).toEqual(base());
  });

  it('站定 0.5s 后权重接近 1，且下沉 / 侧移 / 胯偏航都乘了权重', () => {
    const s = createPostureState();
    step(s, 30);
    expect(s.idleW).toBeGreaterThan(0.95);
    // v0.9.372：前脚由吸附相位决定（夹具 `phase = 0` → `leadFootIsRight(0) = true`），
    // 不再是外部传入的 `frontLeft: false`。
    const st = solveIdleStance(true, s.idleW, Math.sin(s.idleT * 1.15), blendIdleStance(CFG!, 1));
    expect(s.sink).toBeCloseTo(st.sink * s.idleW, 10);
    expect(s.shift).toBeCloseTo(st.shift * s.idleW, 10);
    expect(s.hipYaw).toBeCloseTo(st.hipYaw * s.idleW, 10);
  });

  it('权重按配置的 enter / exit 线性段：enterSpeed 处为 1、exitSpeed 处为 0', () => {
    const s1 = createPostureState();
    step(s1, 90, { speed: CFG!.enterSpeed });
    expect(s1.idleW).toBeGreaterThan(0.95);
    const s2 = createPostureState();
    step(s2, 90, { speed: CFG!.exitSpeed });
    expect(s2.idleW).toBe(0);
  });
});

describe('待机站姿：allowed 的四个条件', () => {
  it('攻击 / 转身 / 空中 / 击退任一为真，权重就往下走（`allowed=false` 即可表达）', () => {
    const s = createPostureState();
    step(s, 60);
    expect(s.idleW).toBeGreaterThan(0.95);
    step(s, 40, { allowed: false });
    expect(s.idleW).toBeLessThan(0.05);
    // 权重降到 1e-4 以下才会被钳成 0，这一帧还剩约 0.026：派生量（0.012m × w）跟着
    // 缩到 0.3mm 量级 —— 「不再有站姿」而不是「残留一个姿势」。
    // v0.9.372：`hipYaw` 改用绝对值 —— 旧写法 `toBeLessThan(1e-3)` 对负数恒真，
    // 当时 `loadSide` 恰好给出 −0.16 的胯偏航，于是 3.2e-3 的残留一直是「蒙过」的。
    expect(s.sink).toBeLessThan(1e-3);
    expect(s.shift).toBeLessThan(1e-3);
    expect(Math.abs(s.hipYaw)).toBeLessThan(5e-3);
  });

  it('进入比退出慢（同一时间段里掉得比涨得多）', () => {
    const up = createPostureState();
    step(up, 8);
    const down = createPostureState();
    step(down, 60);
    const before = down.idleW;
    step(down, 8, { allowed: false });
    const gained = up.idleW;
    const lost = (before - down.idleW) / before;
    expect(gained).toBeGreaterThan(0);      // 8 帧涨出一点
    expect(lost).toBeGreaterThan(0.15);     // 8 帧掉得更多（rate × 1/0.85）
  });
});

describe('待机站姿：关掉整层时逐位回到旧行为', () => {
  it('cfg = null：权重保持 0，姿态与缩放都按原样返回', () => {
    const s = createPostureState();
    const out = step(s, 60, { cfg: null, gaitScale: 0.4 });
    expect(s.idleW).toBe(0);
    expect(out.gaitPose).toEqual(base());
    // gaitScale 仍生效（那是收招淡出，不属于站姿层）
    expect(out.gait.legR.kneeX).toBeCloseTo(0.05 * 0.4, 10);
  });

  it('gaitScale 只在 `gait` 上生效，`gaitPose` 保持未缩放（留给下一段）', () => {
    const s = createPostureState();
    const out = step(s, 1, { speed: 3, gaitScale: 0.5 });
    expect(out.gait.legR.pitchX).toBeCloseTo(0.05, 10);
    expect(out.gaitPose.legR.pitchX).toBeCloseTo(0.1, 10);
  });
});

/* -------------------------------------------------------------------------- *
 * 第二片：呼吸（`breathScale`）
 *
 * 它是全项目唯一写 `scale` 的一层，所以「幅度上限」「站定才呼吸」「关掉不推进相位」
 * 这三件事以前都没有任何直接断言 —— 只有 422 帧哈希间接兜着。
 * -------------------------------------------------------------------------- */
describe('呼吸：唯一写 scale 的一层', () => {
  it('幅度不超过 ±2%，且站定时在 1 附近摆动', () => {
    const st = createPostureState();
    let lo = 1;
    let hi = 1;
    for (let i = 0; i < 240; i++) {
      const v = breathScale(st, DT, 0, true);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    expect(hi - 1).toBeLessThanOrEqual(0.02 + 1e-12);
    expect(1 - lo).toBeLessThanOrEqual(0.02 + 1e-12);
    // 4 秒覆盖了 sin(t × 1.4) 的多个周期，摆幅应该接近满幅（不是贴着 1 抖）
    expect(hi - lo).toBeGreaterThan(0.035);
  });

  it('走路（> 0.6 m/s）完全停呼吸：恒等于 1', () => {
    const st = createPostureState();
    for (let i = 0; i < 60; i++) {
      expect(breathScale(st, DT, 0.6, true)).toBe(1);
      expect(breathScale(st, DT, 2.5, true)).toBe(1);
    }
  });

  it('半速时幅度按线性淡出：0.3 m/s 时为满幅的一半', () => {
    const st = createPostureState();
    let hi = 0;
    for (let i = 0; i < 240; i++) hi = Math.max(hi, breathScale(st, DT, 0.3, true) - 1);
    expect(hi).toBeCloseTo(0.01, 2);
  });

  it('关掉时不推进相位：重开从原地接着走（不会因为停了很久而恰好在最深点）', () => {
    const a = createPostureState();
    const b = createPostureState();
    // a 连续跑 1 秒；b 先跑 0.5 秒、关掉 1 秒、再跑 0.5 秒 —— 相位应当一致
    for (let i = 0; i < 60; i++) breathScale(a, DT, 0, true);
    for (let i = 0; i < 30; i++) breathScale(b, DT, 0, true);
    for (let i = 0; i < 60; i++) expect(breathScale(b, DT, 0, false)).toBe(1);
    for (let i = 0; i < 30; i++) breathScale(b, DT, 0, true);
    expect(b.breathT).toBeCloseTo(a.breathT, 12);
    expect(breathScale(b, DT, 0, true)).toBeCloseTo(breathScale(a, DT, 0, true), 12);
  });
});
