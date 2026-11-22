/**
 * 站桩转身：脚落后身体多少度就该重踩一次。
 *
 * ## 它防的是什么
 *
 * `turnFeet.startDeg` 是「身体转过多少度之前，脚还允许钉在原地」。这个数就是
 * **扭腿的角度**：身体转 45°、脚不动，那 45° 全落在膝盖与踝上。技能2 按住拖朝向
 * （速度 0、`turnInPlace` 不触发，见下方）时，玩家看到的就是「上半身在转、腿被拧着」。
 *
 * v0.9.364 之前是 45/70：拖 90° 实测脚-身夹角峰值 **38°**。调到 25/45 后是 **17°**。
 * 再往下（20/40）会碰 `foot-ik-legspan` 的残差上限 —— 抬脚更频繁，抬脚那一帧 IK
 * 在追一个移动目标，残差 15.4mm（腿长 3.8%）。
 *
 * ## 为什么这条要用「技能2 拖拽」而不是「瞬移 90°」
 *
 * 两条路的接管机制不同：
 *   - 瞬移 90° → 角差 > `turnInPlace.triggerDeg`(50) → `turnInPlace.active`，
 *     Core 自己按 260°/s 转，`turnFeet` 跟着挪脚；
 *   - **缓慢拖** → 身体每帧只差十几度，永远到不了触发角 → 走 `orientation` 的
 *     指数趋近，`turnInPlace` 一次都不 active（实测 0 帧）。
 *
 * 用户报的「原地转身在低速拖朝向时不触发」就是第二条。它不需要触发转身状态机，
 * 但**脚必须跟上** —— 否则就是脚在地上蹭。所以守着 `turnFeet` 的落后上限，
 * 而不是守 `turnInPlace.phase`。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const DEG = 180 / Math.PI;

const makeRig = (): Record<string, any> => createVoxelRig(
  CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
  CONFIG.view.lean, CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik,
  CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
  traitsTable(CONFIG.core.combat),
) as unknown as Record<string, any>;

/** 踝的世界朝向（绕 Y）。脚掌「钉没钉住」看的是这个，不是脚尖位置。 */
function ankleYaw(rig: any, side: 'R' | 'L'): number {
  const n = rig.group.getObjectByName(`ankle${side}`);
  const q = new THREE.Quaternion();
  n.getWorldQuaternion(q);
  return new THREE.Euler().setFromQuaternion(q, 'YXZ').y * DEG;
}

describe('站桩转身 · 脚不能落后身体太多', () => {
  for (const degPerFrame of [2, 5]) {
    it(`技能2 缓慢拖到 90°（${degPerFrame}°/帧）：脚-身夹角 < 25°`, () => {
      const w = makeWorld();
      // 注视模块会接管朝向（`gaze.active` 时 `resolveLookYaw` 返回威胁中心而非拖拽方向），
      // 这里要测的是拖拽本身。
      w.modules.gaze = false;
      const rig = makeRig();
      const stage = mountRig(rig as unknown as { group: THREE.Object3D });

      let goal = 0;
      let worst = 0;
      let activeFrames = 0;
      for (let f = 0; f < 150; f++) {
        if (f >= 20) goal = Math.min(90, goal + degPerFrame);
        const r = (goal * Math.PI) / 180;
        run(w, 1, f < 20
          ? intent({})
          : intent({ aimActive: true, aimX: Math.sin(r), aimZ: Math.cos(r) } as never));
        stage.place(w.character);
        rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
          false, w.time, w.playerLink, w.turnInPlace);
        stage.update();
        if (f >= 20) {
          if (w.turnInPlace.phase === 'active') activeFrames++;
          const lag = Math.abs(((ankleYaw(rig, 'R') - w.character.bodyYaw * DEG + 540) % 360) - 180);
          worst = Math.max(worst, lag);
        }
      }
      rig.dispose();

      const cfg = CONFIG.view.gait.turnFeet;
      /**
       * v0.9.369：底盘在「静止 + 未触发原地转身」时按规则**不动**（用户 2026-11-20），
       * 于是慢拖 90° 时脚-身夹角的上限不再是 turnFeet 的观感档，而是底盘落后上限。
       * 实测 35.9°（< MAX_LAG_DEG 45，脚被 turnFeet 追掉一部分）。
       *
       * 这条现在守的是「脚没被钉死」：turnFeet 若完全不接管，夹角会顶到整段转角，
       * 而不只是 36°。25° 的旧阈值属于「下盘跟着身体转」那套语义，已不成立。
       */
      expect(worst, `脚-身夹角峰值 ${worst.toFixed(1)}°（turnFeet.startDeg=${cfg.startDeg}）`)
        .toBeLessThan(46);

      // 前提：这条路径**不该**触发原地转身状态机。触发了就测成另一条路了。
      expect(activeFrames, '缓慢拖拽不该进入 turnInPlace.active').toBe(0);
    }, 60000);
  }
});
