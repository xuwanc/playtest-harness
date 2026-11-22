import { describe, expect, it } from 'vitest';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import {
  advanceGaitPhaseShadow, createGaitPhaseShadow, gaitPhaseShadowDebug,
} from '../src/presentation/anim/gait-phase';
import { CONFIG, intent, makeWorld, run as advance } from './helpers';
import { mountRig } from './rig-stage';
import type { Intents } from '../src/core';

/**
 * 步态相位归表现层 —— 迁移的验收尺子。
 *
 * ## 这条测试在钉什么
 *
 * v0.9.379 之前，相位由 Core 推进（`movement.ts` 的 `c.gaitPhase += 位移/步幅`），
 * 表现层只读。现在 `1.0 lower` 层自己推进（`rig/lower-stage.ts` 的 `gaitPhaseS`），
 * Core 的同名量保留下来**只做对拍**。
 *
 * 所以验收只有一条硬要求：**两边的值逐位一致**。`phaseDebug().devFrames === 0`
 * 就是它 —— 任何一段（起步 / 巡航 / 侧移 / 后退 / 停步 / 停稳后起步 / 转身 / 攻击）
 * 不为 0，都说明表现层漏了一条 Core 的规则。
 *
 * 停步重置是唯一需要「借时刻」的规则：判据要「摇杆是否回中」，而 `inputLen` 还不在
 * `CharacterState` 里（从速度反推会把轻推 0.15m/s 误判成静止）。所以表现层只跟
 * Core 的 `gaitStandT` 信号走 —— 这条在纯函数用例里单独钉住。
 */

const TAU = Math.PI * 2;

describe('步态相位推进（纯函数）', () => {
  it('每帧按「位移 / 步幅」推进一个周期比例', () => {
    const s = createGaitPhaseShadow();
    // 首帧只建立起点，不推进（没有上一帧可差分）
    expect(advanceGaitPhaseShadow(s, 0, 0, 1 / 60, 0.9)).toBe(0);
    // 之后每帧前进 0.0633m（= 3.8m/s × 1/60），步幅 0.9
    let expectPhase = 0;
    for (let i = 0; i < 10; i++) {
      const z = 0.0633 * (i + 1);
      const p = advanceGaitPhaseShadow(s, 0, z, 1 / 60, 0.9);
      expectPhase = (expectPhase + (0.0633 / 0.9) * TAU) % TAU;
      expect(p, `第 ${i + 1} 帧`).toBeCloseTo(expectPhase, 12);
    }
  });

  it('0 步帧（dt=0、位置不动）相位不动', () => {
    const s = createGaitPhaseShadow();
    advanceGaitPhaseShadow(s, 1, 2, 1 / 60, 0.9);
    const before = s.phase;
    advanceGaitPhaseShadow(s, 1, 2, 0, 0.9);
    expect(s.phase).toBe(before);
  });

  it('停步重置跟随 Core 的时刻信号：standT 1 → −1 时相位跳到 π/2', () => {
    const s = createGaitPhaseShadow();
    advanceGaitPhaseShadow(s, 0, 0, 1 / 60, 0.9, undefined, -1);
    advanceGaitPhaseShadow(s, 0, 0.2, 1 / 60, 0.9, undefined, 1);   // 停稳
    expect(s.phase).toBeGreaterThan(0);
    advanceGaitPhaseShadow(s, 0, 0.2, 1 / 60, 0.9, undefined, -1);  // 起步：Core 重置
    expect(s.phase).toBeCloseTo(Math.PI / 2, 12);
  });

  it('偏差别忘了 wrap：跨 2π 的一小步不算「差了一个周期」', () => {
    const s = createGaitPhaseShadow();
    // 影子在 6.28、Core 在 0.00 —— 差值应当是 0.003 而不是 6.28
    s.phase = TAU - 0.003;
    advanceGaitPhaseShadow(s, 0, 0.0, 1 / 60, 0.9, 0.0);
    const d = gaitPhaseShadowDebug(s);
    expect(Math.abs(d.devMax)).toBeLessThan(0.01);
  });
});

const makeRig = () => createVoxelRig(
  CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount, CONFIG.view.lean,
  CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik, CONFIG.view.links,
  CONFIG.view.weaponWrist, CONFIG.view.balance, traitsTable(CONFIG.core.combat),
) as any;

const SCRIPT: Array<{ note: string; frames: number; intent: Partial<Intents> }> = [
  { note: '待机', frames: 20, intent: {} },
  { note: '半推起步', frames: 10, intent: { moveZ: 0.5 } },
  { note: '半推巡航', frames: 30, intent: { moveZ: 0.5 } },
  { note: '全推', frames: 40, intent: { moveZ: 1 } },
  { note: '侧移', frames: 30, intent: { moveX: 1 } },
  { note: '后退', frames: 30, intent: { moveZ: -1 } },
  { note: '停步', frames: 30, intent: {} },
  { note: '停稳后起步', frames: 15, intent: { moveZ: 1 } },
  { note: '再停步', frames: 24, intent: {} },
  { note: '原地转身', frames: 50, intent: { aimActive: true, aimX: 0, aimZ: -1 } },
  { note: '攻击', frames: 60, intent: { attackPressed: true, moveZ: 1 } },
];

describe('步态相位归表现层（逐位对拍）', () => {
  it('十个剧本段，表现层相位与 Core 的差恒为 0', () => {
    const w = makeWorld();
    const rig = makeRig();
    const stage = mountRig(rig);
    const per: string[] = [];
    for (const step of SCRIPT) {
      const a = rig.phaseDebug();
      for (let f = 0; f < step.frames; f++) {
        advance(w, 1, intent(step.intent));
        stage.place(w.character);
        rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
          false, w.time, w.playerLink, w.turnInPlace);
        stage.update();
      }
      const b = rig.phaseDebug();
      per.push(`${step.note}: ${b.devFrames - a.devFrames} 帧 / ${(b.devMax * 180 / Math.PI).toFixed(3)}°`);
    }
    const d = rig.phaseDebug();
    expect(d.devFrames, `分段偏差：\n${per.join('\n')}`).toBe(0);
    expect(Math.abs(d.devMax), `分段偏差：\n${per.join('\n')}`).toBeLessThan(1e-9);
  });

  it('相位真的在推进（不是两边一起冻住）', () => {
    const w = makeWorld();
    const rig = makeRig();
    const stage = mountRig(rig);
    for (let f = 0; f < 80; f++) {
      advance(w, 1, intent({ moveZ: 1 }));
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
    }
    expect(rig.phaseDebug().phase).toBeGreaterThan(0.5);
    expect(rig.gaitDebug().phase).toBeGreaterThan(0.5);
  });
});
