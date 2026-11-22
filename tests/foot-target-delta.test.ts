/**
 * 「脚目标这一帧动了多少」—— A3（`ikCfg` 三变体）判得准不准的定量读数。
 *
 * ## 背景
 *
 * `1.0 lower` 每帧给 IK 造三种配置：转身接管 → `weight 0`、停步接管 → `weight 1`、
 * 其余沿用全局。台账 A3 的判断是「动画层不该知道 `weight` 是干什么的」—— 位置错，
 * 所以该搬。但它**判得对不对**从来没量过：三支的判据分别是 `turnActive` /
 * `inStop`，而这两个量本身也是从「移动状态」推的，没人验过它们与「脚到底在不在挪」
 * 是否一致。
 *
 * 本轮只加读数、不动行为，量出来的结论是**判得准**：
 *
 * | 段 | 帧数 | 目标位移 p50/max | 脚位移 p50/max | 目标不动·脚却走 |
 * | --- | --- | --- | --- | --- |
 * | 站桩转身 | 72 | 4.7 / 38.1mm | 4.5 / 40.4mm | **0 帧** |
 * | 停步 | 71 | 0.0 / 16.4mm | 0.0 / 12.4mm | **0 帧**（>20mm 判据） |
 * | 横移换脚 | 24 | 40.0 / 513.3mm | 65.5 / 370.5mm | 0 帧 |
 *
 * 转身段目标与脚几乎逐帧同步（4.7 vs 4.5mm），停步段两者同时归零 —— 说明
 * `turnActive` / `inStop` 与「目标在不在挪」是同一件事的两种说法。A3 是**位置错**
 * （判据住在动画层），不是**判据错**，搬的时候可以整支照搬，不必重新设计。
 *
 * ## 这两条断言守什么
 *
 * 1. **目标不动、脚却走**（> 20mm/帧）：说明有目标之外的力在拽脚 —— 钉地失效、
 *    或者 `ikW` 的补偿被绕过。这是 A3 若判错会露出的唯一形态。
 * 2. **脚的单帧位移不超过目标 + 15mm**：脚可以比目标慢（摆动追不上重锚），
 *    但不该比目标多走 —— 多出来的那部分没有人要它走。
 *
 * 阈值取「比实测宽一档」：实测最坏 12.4mm（停步收尾）与 +2.3mm（转身），
 * 判据是 20mm 与 +15mm，留了双倍余量。收紧到实测值会变成「改一个参数就红」的脆测试。
 *
 * ## 为什么不进 `gaitDebug()`
 *
 * 那个对象是逐帧对拍的读数哈希，加字段等于四份 golden 全重录。诊断走
 * `footTargetDebug()`，与 `footDebug()` / `phaseDebug()` 同一做法。
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const makeRig = (): Record<string, any> => createVoxelRig(
  CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
  CONFIG.view.lean, CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik,
  CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
  traitsTable(CONFIG.core.combat),
) as unknown as Record<string, any>;

type Frame = {
  i: number; seg: string;
  turn: boolean; stopping: boolean; owner: string;
  /** 目标单帧位移（两脚取大） */
  dT: number;
  /** 脚（踝）单帧位移（两脚取大） */
  dF: number;
};

type Plan = Array<{ n: string; f: number; it: Record<string, unknown> }>;

function trace(plan: Plan): Frame[] {
  const w = makeWorld();
  w.modules.gaze = false;
  const rig = makeRig();
  const stage = mountRig(rig as unknown as { group: THREE.Object3D });
  const out: Frame[] = [];
  let prev: { x: [number, number]; z: [number, number]; fresh: boolean } | null = null;
  for (const sc of plan) {
    for (let k = 0; k < sc.f; k++) {
      run(w, 1, intent(sc.it as never));
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
      const t = (rig as unknown as { footTargetDebug: () => {
        delta: [number, number]; footX: [number, number]; footZ: [number, number];
        fresh: boolean; owner: string; turn: boolean; stopping: boolean } }).footTargetDebug();
      // `fresh=false` 时缓冲里是上一次接管时的旧脚位：跨过那段算差会读成 1m 瞬移
      const dF = prev && prev.fresh && t.fresh
        ? Math.max(
          Math.hypot(t.footX[0] - prev.x[0], t.footZ[0] - prev.z[0]),
          Math.hypot(t.footX[1] - prev.x[1], t.footZ[1] - prev.z[1]),
        )
        : -1;
      out.push({
        i: out.length, seg: sc.n, turn: t.turn, stopping: t.stopping, owner: t.owner,
        dT: Math.max(t.delta[0], t.delta[1]), dF,
      });
      prev = { x: [t.footX[0], t.footX[1]], z: [t.footZ[0], t.footZ[1]], fresh: t.fresh };
    }
  }
  rig.dispose();
  return out;
}

/** 站桩转身：技2 拖朝向北再拖回东，速度全程 ≈ 0，只有 `bodyYaw` 在转。 */
function turnPlan(): Plan {
  const plan: Plan = [
    { n: 'idle', f: 20, it: {} },
    { n: 'press', f: 2, it: { skill2Pressed: true, aimActive: true, aimX: 0, aimZ: 1 } },
  ];
  for (let k = 1; k <= 50; k++) {
    const a = (k / 50) * (Math.PI / 2);
    plan.push({ n: 'turn', f: 1, it: { aimActive: true, aimX: Math.sin(a), aimZ: Math.cos(a) } });
  }
  for (let k = 1; k <= 40; k++) {
    const a = Math.PI / 2 - (k / 40) * (Math.PI / 2);
    plan.push({ n: 'back', f: 1, it: { aimActive: true, aimX: Math.sin(a), aimZ: Math.cos(a) } });
  }
  return plan;
}

const STOP = trace([
  { n: 'idle', f: 20, it: {} },
  { n: 'run', f: 40, it: { moveZ: 1 } },
  { n: 'stop', f: 80, it: {} },
]);
const TURN = trace(turnPlan());

const finite = (xs: number[]) => xs.filter((x) => x >= 0);
if (process.env.DUMP) {
  for (const r of [...STOP, ...TURN]) {
    if (r.dF > 0.1) console.log('JUMP', r.i, r.seg, 'dT', (r.dT * 1000).toFixed(1), 'dF', (r.dF * 1000).toFixed(1));
  }
}
const pct = (xs: number[], p: number) => {
  const v = [...xs].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.floor(p * v.length))];
};

describe('脚目标 · 帧间位移（A3 判据的定量复核）', () => {
  it('停步：目标是钉住的，脚不许比目标多走 20mm', () => {
    const seg = STOP.filter((f) => f.stopping);
    expect(seg.length, '停步段没有一帧被落脚层接管 —— 剧本或配置变了').toBeGreaterThan(40);
    const dT = finite(seg.map((f) => f.dT));
    const dF = finite(seg.map((f) => f.dF));
    // 目标在停步段是中位 0 的：`hold` 把锚点钉住，delta 只剩浮点噪声。
    expect(pct(dT, 0.5), `停步段目标位移中位 ${(pct(dT, 0.5) * 1000).toFixed(1)}mm`)
      .toBeLessThan(0.001);
    const slip = seg.filter((f) => f.dT < 0.005 && f.dF > 0.020);
    expect(slip, `停步段「目标不动、脚却走」${slip.length} 帧`
      + (slip.length ? `（首个 #${slip[0].i}：dT=${(slip[0].dT * 1000).toFixed(1)}mm `
        + `dF=${(slip[0].dF * 1000).toFixed(1)}mm）` : ''))
      .toHaveLength(0);
    // 脚不会比目标多走：多出来的部分没有人要它走
    // 只比「两边都有读数」的帧：`dT = −1` 是本帧目标交还 FK，差值无意义
    const over = Math.max(...seg.filter((f) => f.dT >= 0 && f.dF >= 0).map((f) => f.dF - f.dT));
    expect(over, `停步段脚比目标多走 ${(over * 1000).toFixed(1)}mm`).toBeLessThan(0.020);
  }, 60000);

  it('站桩转身：目标在动时脚跟着动，不存在「目标钉住、脚被带走」', () => {
    const seg = TURN.filter((f) => f.turn);
    expect(seg.length, '转身段没有一帧被转身层接管').toBeGreaterThan(40);
    const slip = seg.filter((f) => f.dT < 0.005 && f.dF > 0.020);
    expect(slip, `转身段「目标不动、脚却走」${slip.length} 帧`
      + (slip.length ? `（首个 #${slip[0].i}：dT=${(slip[0].dT * 1000).toFixed(1)}mm `
        + `dF=${(slip[0].dF * 1000).toFixed(1)}mm）` : ''))
      .toHaveLength(0);
    const over = Math.max(...seg.filter((f) => f.dT >= 0 && f.dF >= 0).map((f) => f.dF - f.dT));
    expect(over, `转身段脚比目标多走 ${(over * 1000).toFixed(1)}mm`).toBeLessThan(0.015);
    // 转身确实在挪脚（不然上面两条会退化成「一路都静止」的空断言）
    const dT = finite(seg.map((f) => f.dT));
    expect(pct(dT, 0.5), '转身段目标中位位移 —— 转身没在挪脚？').toBeGreaterThan(0.002);
  }, 60000);
});
