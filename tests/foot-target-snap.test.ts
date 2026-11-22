import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { createDummyState } from '../src/core/dummies';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';
import type { Intents } from '../src/core';

/**
 * v0.9.391 · 巡航时腿不许「阶段性跳到最大跨步」。
 *
 * 用户原话（2026-11-21）：
 *
 * > 接敌状态，侧向移动，腿会阶段性跳帧到最大跨步，是否能平滑表现
 *
 * 根因不在侧向，也不在接敌 —— 是 `view.ik.footSwing.maxTargetStepM` 的**闸门**：
 * 旧写法 `stance || foot.y < 0.05` 把「摆动脚刚离地那几帧」（y 只有 1~4cm）也算成
 * 「该限速的脚」，而目标那一刻正按弧线全速前摆（4.2m/s 时约 0.12m/帧）。被 0.04 削住
 * 的每一帧都记一笔欠账，等脚抬过 5cm、闸门一开，欠账**一帧还清**。
 *
 * 于是每个步态周期出现两次 0.3~0.5m 的单帧跨步。接敌横移最显眼：身体锁着朝向、
 * 腿在侧向做这件事，跳的方向与前进方向垂直，一眼就看出来。
 *
 * 这条用例量的是**脚在世界里的单帧水平位移**（`footTip` 世界坐标，父节点带 `bodyYaw`，
 * 见 `tests/rig-stage.ts`）。判据取 260mm：
 *
 * | 场景 | 修前 max | 修后 max |
 * | --- | --- | --- |
 * | 横移（standard / tall） | 471 / 579mm | 216 / 220mm |
 * | 接敌横移 | 358 / 466mm | 215 / 225mm |
 * | 接敌前后拖 | 516 / 612mm | 221 / 220mm |
 *
 * 260 是「自然摆动的上限 + 余量」：全速前进（IK 不接管、纯 FK）实测 189mm，那是这条
 * 曲线的天花板；260 只拦「一帧跨半步」这种量级。别把它当目标收紧 —— 步幅随速度变，
 * 冲刺时本来就更长。
 */
function voxelOf(body: 'standard' | 'tall'): Record<string, unknown> {
  const bt = (CONFIG.view as unknown as { bodyTypes?: Record<string, { voxel?: object }> })
    .bodyTypes?.[body];
  return { ...CONFIG.view.voxel, ...(bt?.voxel ?? {}) };
}

const MAX_STEP = 0.26;

type Case = { name: string; move: Partial<Intents>; enemy: boolean };

const CASES: Case[] = [
  { name: '横移', move: { moveX: 1 }, enemy: false },
  { name: '接敌横移', move: { moveX: 1 }, enemy: true },
  { name: '接敌前后拖', move: { moveZ: 1 }, enemy: true },
];

function maxFootStep(body: 'standard' | 'tall', sc: Case): { max: number; at: number } {
  const rig = createVoxelRig(
    voxelOf(body) as never, CONFIG.view.colors, makeWorld().config.moveSpeed,
    CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
    CONFIG.view.lean, CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik,
    CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
    traitsTable(CONFIG.core.combat),
  ) as ReturnType<typeof createVoxelRig>;
  const w = makeWorld();
  w.config.turnInPlace.enabled = false;
  // 正前方 2.2m 的 follow 假人 → `gaze` 主动接敌，身体锁朝向、脚侧向走
  if (sc.enemy) w.dummies.push(createDummyState(1, 'follow', 0, 8 - 2.2, null, 0, 0, true));
  const stage = mountRig(rig);
  stage.place(w.character);
  stage.update();

  const fR = new Vector3();
  const fL = new Vector3();
  const pR = new Vector3();
  const pL = new Vector3();
  let max = 0;
  let at = -1;
  for (let i = 0; i < 130; i++) {
    run(w, 1, intent(i < 30 ? {} : sc.move));
    stage.place(w.character);
    rig.update(
      w.character, w.combat, w.playerHurt, w.config.fixedDt,
      false, w.time, w.playerLink, w.turnInPlace,
    );
    stage.update();
    stage.tip('R', fR);
    stage.tip('L', fL);
    if (i > 30) {
      const d = Math.max(fR.distanceTo(pR), fL.distanceTo(pL));
      if (d > max) { max = d; at = i; }
    }
    pR.copy(fR);
    pL.copy(fL);
  }
  rig.dispose();
  return { max, at };
}

describe('v0.9.391 巡航时脚不会被一帧拽到最大跨步', () => {
  for (const body of ['standard', 'tall'] as const) {
    for (const sc of CASES) {
      it(`${body} · ${sc.name}：单帧脚位移 ≤ ${(MAX_STEP * 1000).toFixed(0)}mm`, () => {
        const { max, at } = maxFootStep(body, sc);
        expect(max, `${body} ${sc.name} 第 ${at} 帧单帧走了 ${(max * 1000).toFixed(0)}mm`
          + `（闸门开着时是 0.3~0.6m：欠账攒在抬脚那几帧、闸门一开一帧还清）`)
          .toBeLessThanOrEqual(MAX_STEP);
      });
    }
  }
});
