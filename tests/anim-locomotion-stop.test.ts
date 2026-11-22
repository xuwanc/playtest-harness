import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createStopSettleState, stepMoveTakeover, stepStopSettle }
  from '../src/presentation/anim/locomotion-stop';
import type { StopSettleInput, StopSettleState }
  from '../src/presentation/anim/locomotion-stop';
import type { AppConfig, GaitViewConfig } from '../src/core';
import type { GaitDrive } from '../src/presentation/program-anim';

/**
 * `locomotion` 族的停步收相 —— 从 `voxel-rig.ts` 搬出来之后的直接单测。
 *
 * 这一段以前只被 422 帧哈希与若干 v9s 哨兵间接覆盖，哨兵测的是「收相之后脚会不会
 * 被拉直」，不测「什么时候该收、什么时候该交还」。三组用例对应三个历史 bug：
 *
 *  1. v9n：松手后 Core 相位冻结，`solveGait` 仍按该相位输出 → 角色卡在跨步 pose；
 *  2. v9o：只看「速度 < 50% 移速」，低速巡航（摇杆轻推）被当成停步 → 身体匀速平移、
 *     腿完全静止（「低速滑行」）；
 *  3. v9s.55：斜跨的前脚与惯性的前脚必须同一判据，否则收相结束时「脚自己换了一次」。
 */

const DT = 1 / 60;
const MOVE = 4;

const cfg = {
  stopBlendSec: 0.18,
  stopEnterRatio: 0.35,   // 1.4 m/s 以下才可能进入
  stopExitRatio: 0.5,     // 2.0 m/s 以上一定交还
  plantLock: 0.15,
} as unknown as GaitViewConfig;

function drive(phase: number, speed: number): GaitDrive {
  return { speed, phase, localForward: speed, localRight: 0, stride: 1.4 };
}

function makeInput(over: Partial<StopSettleInput> = {}): StopSettleInput {
  return {
    dt: DT, attacking: false, speed: 0, knockActive: false,
    realDrive: drive(0.8, 0), drive: drive(0.8, 0),
    cfg, moveSpeed: MOVE, legLength: 0.4,
    gaitPhase: 0.8, stride: 1.4, velX: 3, velZ: 4, grounded: true,
    dirF: 1, dirR: 1,
    ...over,
  };
}

/** 一帧的结果 + 状态快照，方便逐条断言 */
function frame(st: StopSettleState, over: Partial<StopSettleInput> = {}) {
  return stepStopSettle(st, makeInput(over));
}

describe('locomotion-stop · 什么时候接管', () => {
  it('减速到低位才接管：高速一帧都不碰', () => {
    const st = createStopSettleState();
    // 4 → 3.5：还在高位，且减速幅度不小 —— 门控只看「已降到 enterAt 以下」
    expect(frame(st, { speed: 3.5 }).inStop).toBe(false);
    expect(st.stopT).toBe(-1);
  });

  it('v9o 回归：低速巡航（速度稳定、不减速）永不接管', () => {
    const st = createStopSettleState();
    // 先把 prevSpeed 抬到巡航速，再连续 60 帧同速
    frame(st, { speed: 1.0 });
    for (let i = 0; i < 60; i++) {
      expect(frame(st, { speed: 1.0 }).inStop).toBe(false);
    }
    expect(st.stopT).toBe(-1);
  });

  it('减速停步：接管、时钟走完后仍保持；重新加速立即交还', () => {
    const st = createStopSettleState();
    // 高 → 低且仍在减速：第一帧就接管
    frame(st, { speed: 3.0 });
    const r1 = frame(st, { speed: 1.2 });
    expect(r1.inStop).toBe(true);
    expect(st.stopT).toBeGreaterThan(0);

    // 继续减速到 0：stopT 一路推到 1，之后仍 inStop（斜跨在淡入）
    for (let i = 0; i < 40; i++) frame(st, { speed: 0.02 });
    expect(st.stopT).toBe(1);
    expect(frame(st, { speed: 0.02 }).inStop).toBe(true);
    expect(st.stopT).toBe(1);

    // 重新加速：速度回升 > exitRatio × moveSpeed 且不再减速 → 立即交还
    const r = frame(st, { speed: 3.0 });
    expect(r.inStop).toBe(false);
    expect(st.stopT).toBe(-1);
  });

  it('攻击 / 被击退 / 离地：一条都不接管（后撤步不能被抽回待机）', () => {
    for (const over of [{ attacking: true }, { knockActive: true }, { grounded: false }]) {
      const st = createStopSettleState();
      frame(st, { speed: 3.0 });
      expect(frame(st, { speed: 1.0, ...over }).inStop).toBe(false);
      expect(st.stopT).toBe(-1);
    }
  });

  /**
   * v0.9.308 · 诊断总闸。同一个「高 → 低且仍在减速」剧本，开着一定接管、关掉必须
   * 一帧都不碰 —— 否则用户勾掉面板复选框后腿还在扫相，归因就失效了。
   */
  it('`stopEnabled = false`：停步一条都不接管（停步 = 冻结最后一步）', () => {
    const st = createStopSettleState();
    const off = { ...cfg, stopEnabled: false } as unknown as GaitViewConfig;
    frame(st, { speed: 3.0, cfg: off });
    expect(frame(st, { speed: 1.2, cfg: off }).inStop).toBe(false);
    for (let i = 0; i < 40; i++) {
      expect(frame(st, { speed: 0.02, cfg: off }).inStop).toBe(false);
    }
    expect(st.stopT, '总闸关着还进了收相 —— 诊断会失效').toBe(-1);
    // 对照组：同一剧本开着一定接管，证明上面不是因为门控本来就不触发
    const on = createStopSettleState();
    frame(on, { speed: 3.0 });
    expect(frame(on, { speed: 1.2 }).inStop, '对照组没接管 —— 这条用例失去意义').toBe(true);
  });
});

describe('locomotion-stop · 相位与落脚', () => {
  /**
   * v0.9.310：表现层不再自己扫相。
   *
   * 停步相位改由 Core 在**减速期预判**（`movement.ts` 第 11 步），停稳那一帧已经落在
   * 跨步极值（一脚前一脚后）上。表现层再插一次值就是双重扫相 —— 脚会多走半步，
   * 而且扫相与「惯性 / 斜跨」叠在同一段时间里，正是「停步时腿晃」的来源。
   *
   * 所以这里钉的是「跟读」而不是「自己算」：`plantPhase` 必须逐位等于 Core 的相位，
   * 落脚 IK 与姿态才会同源。
   */
  it('plantPhase 跟读 Core 相位，不自己扫', () => {
    const st = createStopSettleState();
    frame(st, { speed: 3.0 });
    for (const p of [0.8, 2.2, 4.1]) {
      const r = frame(st, { speed: 0.6, drive: drive(p, 0.6) });
      expect(r.plantPhase, '表现层自己扫相了 —— 与 Core 双重推进，脚会多走半步').toBe(p);
    }
  });

  it('停步不改姿态：腿角完全由 Core 相位 + 真实速度决定', () => {
    // solveGait 要读十几个配置字段，缺一个就 NaN —— 用真配置，别手搓夹具
    const full = (JSON.parse(
      readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
    ) as AppConfig).view.gait;
    const st = createStopSettleState();
    frame(st, { speed: 3.0, cfg: full });
    const a = frame(st, { speed: 0.6, cfg: full, drive: drive(1.1, 0.6) });
    // 同相位、同速度下，接管中的姿态与「没接管」逐位相同 —— 停步不再叠任何东西
    const b = stepStopSettle(createStopSettleState(), makeInput({ speed: 0.6, cfg: full, drive: drive(1.1, 0.6) }));
    expect(a.gaitPose.legR.pitchX).toBeCloseTo(b.gaitPose.legR.pitchX, 12);
    expect(a.gaitPose.legL.pitchX).toBeCloseTo(b.gaitPose.legL.pitchX, 12);
    expect(a.gaitPose.pelvisY).toBeCloseTo(b.gaitPose.pelvisY, 12);
    // 速度趋零 → 摆幅归零（腿站直），不需要第二套「收相淡出」
    const still = frame(st, { speed: 0, cfg: full, drive: drive(1.1, 0) });
    expect(Math.abs(still.gaitPose.legR.pitchX)).toBeLessThan(1e-9);
  });

  it('前脚跟着相位走；相位冻结后它也就不动了', () => {
    const st = createStopSettleState();
    frame(st, { speed: 3.0 });
    frame(st, { speed: 1.2, gaitPhase: 0.4 });
    const locked = st.leadRight;
    // Core 停稳后相位是常数，此时再调多少帧都不该翻
    for (let i = 0; i < 20; i++) frame(st, { speed: 0.02, gaitPhase: 0.4 });
    expect(st.leadRight).toBe(locked);
  });
});

describe('locomotion-stop · 移动接管', () => {
  const takeoverCfg = { speed: 0.4, full: 1.2, windup: 0.35, recovery: 0.85, settle: 0.6 };
  // solveGait 要读十几个配置字段，缺一个就 NaN —— 直接用真配置，别手搓夹具
  const gaitCfg = (JSON.parse(
    readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
  ) as AppConfig).view.gait;

  const flat = () => ({
    legR: { pitchX: 0, rollZ: 0, kneeX: 0 },
    legL: { pitchX: 0, rollZ: 0, kneeX: 0 },
    pelvisX: 0, pelvisY: 0, pelvisRoll: 0, sideLean: 0,
    armR: 0, armL: 0, strafe: 0, backward: 0,
  });

  const base = (over: Record<string, unknown> = {}) => ({
    dt: DT, phase: 'recovery' as const, inStop: false, realSpeed: 3,
    realDrive: drive(0.5, 3), cfg: takeoverCfg, gaitCfg,
    moveSpeed: MOVE, legLength: 0.4, grounded: true,
    dirF: 1, dirR: 1, gaitPose: flat(),
    ...over,
  });

  it('active 阶段不接管：权重只降不升（位移归 lunge）', () => {
    let sm = 1;
    for (let i = 0; i < 10; i++) sm = stepMoveTakeover(sm, base({ phase: 'active' })).sm;
    expect(sm).toBeLessThan(0.4);
    expect(sm).toBeGreaterThan(0);
  });

  it('recovery + 正常移动：权重升到该阶段上限就停住', () => {
    let sm = 0;
    for (let i = 0; i < 60; i++) sm = stepMoveTakeover(sm, base()).sm;
    expect(sm).toBeCloseTo(takeoverCfg.recovery, 3);
  });

  it('速度低于接管门槛：不动（原地攻击不该被真实步态顶掉）', () => {
    let sm = 0;
    for (let i = 0; i < 30; i++) sm = stepMoveTakeover(sm, base({ realSpeed: 0.2 })).sm;
    expect(sm).toBeLessThan(0.02);
  });

  it('inStop 直接归零；接管生效时返回的姿态真的被真实步态改写', () => {
    expect(stepMoveTakeover(0.7, base({ inStop: true })).sm).toBe(0);
    // 权重 1 时腿部姿态来自 solveGait（与空姿态不同）
    const out = stepMoveTakeover(1, base());
    expect(Math.abs(out.gaitPose.legR.pitchX) + Math.abs(out.gaitPose.legL.pitchX)).toBeGreaterThan(1e-3);
  });
});
