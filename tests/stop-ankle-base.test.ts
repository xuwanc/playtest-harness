/**
 * 停步踝基准：`FootTarget.y` 是**世界绝对高度**，不是偏移（v0.9.389）。
 *
 * ## 修的是什么
 *
 * 旧契约：`y` = 「相对本帧真实 FK 脚位的抬脚偏移」，`rig-ik` 把它加到**基准**变换
 * 下的 FK 锚点上。两个口径在停步时差 120mm 量级 —— 于是「收步落回地面」这个意图
 * 被翻译成「比我低 47mm」（要求穿地），可达性收缩再把脚提回来。两只脚最后能贴地
 * 是靠**两项误差互相抵消**：换个体型、换个停步时机就翻。
 *
 * 新契约：三个分量都是世界坐标。生产端只需回答「这只脚该在多高」，不必知道消费端
 * 用哪个基准。
 *
 * ## 两个守卫
 *
 * 1. **停稳后两只脚都贴地**：走 → 停 → 静置 60 帧，脚底高度都在 ±8mm 内。
 *    偏移口径下左脚被吊在 36~42mm（`known-limits` 记了两年的那条）。
 * 2. **收步目标不要求穿地**：收步期间 `targetY` 与 `refY`（双脚里较低那只）之差
 *    不超过 −10mm。旧式在 u=1 时读到 −47mm。
 *
 * ## 阈值
 *
 * 脚底 ±8mm：脚掌有厚度、踝有转角，绝对 0 不现实；40mm 是用户能看见的悬空，
 * 8mm 是「看起来踩着」的边界。
 * 目标 −10mm：留给「脚掌前低后高」的几百微米，但不允许一个「穿地」的目标存在。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const BODIES = ['standard', 'tall'] as const;

function voxelOf(body: string): Record<string, unknown> {
  const bt = (CONFIG.view as unknown as { bodyTypes?: Record<string, { voxel?: object }> })
    .bodyTypes?.[body];
  return { ...CONFIG.view.voxel, ...(bt?.voxel ?? {}) };
}

const makeRig = (body: string): Record<string, any> => createVoxelRig(
  voxelOf(body) as never, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
  CONFIG.view.lean, CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik,
  CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
  traitsTable(CONFIG.core.combat),
) as unknown as Record<string, any>;

type Sample = {
  i: number;
  minR: number; minL: number;
  fkR: number; fkL: number;
  tgtR: number; tgtL: number;
  /** 本帧双脚里较低那只的 FK 踝高（= plant 的 `refY`） */
  refY: number;
};

function trace(body: string): Sample[] {
  const w = makeWorld();
  w.modules.gaze = false;
  w.config.turnInPlace.enabled = false;
  const rig = makeRig(body);
  const stage = mountRig(rig as unknown as { group: THREE.Object3D });
  const out: Sample[] = [];
  let i = 0;
  for (const sc of [
    { n: 'idle', f: 20, it: {} },
    { n: 'run', f: 40, it: { moveZ: 1 } },
    { n: 'stop', f: 140, it: {} },
  ]) {
    for (let k = 0; k < sc.f; k++) {
      run(w, 1, intent(sc.it as never));
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
      const d = rig.legHeightDebug();
      out.push({
        i,
        minR: d.footMinYR, minL: d.footMinYL,
        fkR: d.fkYR, fkL: d.fkYL,
        tgtR: d.targetYR, tgtL: d.targetYL,
        refY: Math.min(d.fkYR, d.fkYL),
      });
      i++;
    }
  }
  rig.dispose();
  return out;
}

describe('停步 · 踝基准（绝对高度）', () => {
  for (const body of BODIES) {
    it(`${body}：停稳后两只脚都贴地（±8mm）`, () => {
      const rows = trace(body);
      // 停步从第 60 帧开始。窗口取 120~178：第一次收步走完、身体站定、还没触发
      // 第二次收步（180 帧之后会再收一次 —— 那是「反复收步」，另一条债，见 NEXT）。
      const tail = rows.filter((r) => r.i >= 120 && r.i <= 178);
      expect(tail.length, '停步段太短，取不到稳定样本').toBeGreaterThan(15);
      const worst = Math.max(...tail.flatMap((r) => [Math.abs(r.minR), Math.abs(r.minL)]));
      const at = tail.find((r) => Math.max(Math.abs(r.minR), Math.abs(r.minL)) === worst)!;
      expect(worst, `${body} 停稳后脚底离地 ${(worst * 1000).toFixed(1)}mm（第 ${at.i} 帧：`
        + `右 ${(at.minR * 1000).toFixed(1)} / 左 ${(at.minL * 1000).toFixed(1)}）`)
        .toBeLessThan(0.008);
    }, 120000);

    it(`${body}：收步目标不要求穿地（不低过 refY 10mm）`, () => {
      const rows = trace(body);
      // 只看「有高度目标」的帧：`targetY` 与 0 逐位相等的帧是未接管的（诊断里给 0）
      const aimed = rows.filter((r) => r.tgtR !== 0 || r.tgtL !== 0);
      expect(aimed.length, '收步一次都没接管高度').toBeGreaterThan(4);
      let worst = 0;
      let at = aimed[0];
      for (const r of aimed) {
        for (const [t, ref] of [[r.tgtR, r.refY], [r.tgtL, r.refY]] as const) {
          if (t === 0) continue;
          const dip = ref - t;   // 目标比地面低多少
          if (dip > worst) { worst = dip; at = r; }
        }
      }
      expect(worst, `${body} 收步目标要求穿地 ${(worst * 1000).toFixed(1)}mm（第 ${at.i} 帧，`
        + `目标 ${(at.tgtR * 1000).toFixed(1)} / refY ${(at.refY * 1000).toFixed(1)}）`)
        .toBeLessThan(0.010);
    }, 120000);
  }
});
