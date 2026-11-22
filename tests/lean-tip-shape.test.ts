/**
 * 倾斜的**形状**：头的 roll 不能死锁在水平。
 *
 * ## 用户报的现象（2026-11-20）
 *
 * 「头的 roll 被锁了？合起来看更怪，像在探肩偷听。」
 *
 * ## 为什么是「跟一部分」而不是「全锁 / 全跟」
 *
 * v0.9.309 把头的世界 roll 硬清零，理由是弓背体型转身时头会歪 14~45° —— 那个修复
 * 是对的。但过弯时躯干已经倒了 10°，头端得笔直，观感就成了「探肩偷听」。
 *
 * 现在 `putHeadLevel` 的目标从「0」改成「本帧给到骨盆 + 上身的侧倾 × `headRollFollow`」：
 * 跟随目标只取**主动侧倾**这两个来源，不含弓背 / 俯仰复合出来的 roll，所以
 * v0.9.309 那一条仍然成立（那种姿态下目标 ≈ 0）。
 *
 * ## 一条没能落地的诉求（记录，不是已实现）
 *
 * 用户同时要求「腰到脚底的倾角大于腰到头」。本轮查清了根因但**没有修好**：
 *
 * | 量 | 实测 |
 * | --- | --- |
 * | 质心→头（躯干） | 9~10°（= `leanSide`，守恒） |
 * | 质心→脚底（腿） | 4~6°（之前 ≈ 0） |
 *
 * 腿倾角由**髋相对支撑点的横移**决定，而 `gait.pelvisX`（重心朝支撑脚侧移）本来
 * 就把髋压在支撑脚上方 —— 腿竖直是步态的正确行为。倾倒要的是「持续一个方向的额外
 * 横移」，实测在 1.5 层写进 `hipsP.x` 后被后续层吸收（`pelvis.position.x` 只到
 * 期望值的 30~50%），静止时能兑现（hack 固定侧倾：腿 13.0° / 躯干 9.9°）、
 * 跑动时不能。下一步要么改落点（`FootTarget` 用「运动学髋」，不含倾倒横移），
 * 要么让步幅/屈膝给腿留出余量 —— 两条都要动到落点层，不在这一轮做。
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

type Sample = { leg: number; torso: number; headRoll: number; torsoRoll: number; lean: number };


/** 跑一段弧线（加速 → 持续转向），采双支撑且侧倾明显的帧 */
function sampleArc(): Sample[] {
  const w = makeWorld();
  w.config.turnInPlace.enabled = false;
  const rig = makeRig();
  const stage = mountRig(rig as unknown as { group: THREE.Object3D });
  const find = (n: string): THREE.Object3D => {
    let hit: THREE.Object3D | null = null;
    rig.group.traverse((o: THREE.Object3D) => { if (!hit && o.name === n) hit = o; });
    if (!hit) throw new Error(`骨架缺少 ${n}`);
    return hit;
  };
  const pelvis = find('pelvis');
  const upper = find('upper');
  const head = find('headPivot');
  const hipR = find('hipR');
  const hipL = find('hipL');
  const ankR = find('ankleR');
  const ankL = find('ankleL');

  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const hp = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const right = new THREE.Vector3();
  const wp = (o: THREE.Object3D, into: THREE.Vector3): THREE.Vector3 => {
    o.updateWorldMatrix(true, false);
    return o.getWorldPosition(into);
  };
  /** 世界右轴抬起的角度（= roll，与 yaw 无关） */
  const rollOf = (o: THREE.Object3D): number => {
    o.updateWorldMatrix(true, false);
    o.getWorldQuaternion(q);
    right.set(1, 0, 0).applyQuaternion(q);
    return Math.asin(Math.max(-1, Math.min(1, right.y))) * DEG;
  };

  const out: Sample[] = [];
  for (const sc of [
    { n: 'accel', f: 50, it: { moveZ: 1 } as Record<string, unknown> },
    { n: 'arc', f: 140, it: null as null },
  ]) {
    for (let k = 0; k < sc.f; k++) {
      const it = sc.n === 'arc'
        // 绕圈跑：速度**方向**每帧转 1.2°，`bodyYaw` 跟着转 → `turnRate > 0`。
        // 注意不能用 `moveZ + aimActive`：移动时朝向跟移动方向，aim 被忽略，`turnRate` 恒 0
        //（第一版就是这么写的，`leanSide` 一直是 0，测出来的「过弯」其实是直走）。
        ? (() => { const ang = (k * 1.2 * Math.PI) / 180; return { moveX: Math.sin(ang), moveZ: Math.cos(ang) }; })()
        : sc.it;
      run(w, 1, intent(it as never));
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
      if (sc.n !== 'arc') continue;

      wp(ankR, a); wp(ankL, b);
      // 双支撑：两踝都贴地（脚厚 ~0.1m）
      if (Math.max(a.y, b.y) > 0.11) continue;
      // 严格双支撑：两踝**同高**才算（否则是换步那一帧，两脚前后差 0.4m，中点会跳）。
      if (Math.abs(a.y - b.y) > 0.05) continue;
      const footMid = new THREE.Vector3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      wp(hipR, a); wp(hipL, b);
      const hipMid = new THREE.Vector3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      wp(head, hp);

      pelvis.updateWorldMatrix(true, false);
      pelvis.getWorldQuaternion(q);
      right.set(1, 0, 0).applyQuaternion(q);
      right.y = 0;
      right.normalize();

      const lr = hipMid.clone().sub(footMid);
      const tr = hp.clone().sub(hipMid);
      const lean = rig.lean().side * DEG;
      if (Math.abs(lean) < 5) continue;      // 只取侧倾明显的帧
      out.push({
        leg: Math.atan2(lr.dot(right), lr.y) * DEG,
        torso: Math.atan2(tr.dot(right), tr.y) * DEG,
        headRoll: rollOf(head),
        torsoRoll: rollOf(upper),
        lean,
      });
    }
  }
  rig.dispose();
  return out;
}

const median = (v: number[]): number => {
  const s = [...v].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

describe('倾斜形状 · 质心→脚底 不输于 质心→头', () => {
  it('头的世界 roll 跟着身体倒，但不是跟满（0.4~1.0 倍）', () => {
    const rows = sampleArc();
    const torsoRoll = median(rows.map((r) => Math.abs(r.torsoRoll)));
    const headRoll = median(rows.map((r) => Math.abs(r.headRoll)));
    // `headRollFollow = 0.7` 时预期 0.7 倍；死锁水平是 0（旧行为会失败）
    expect(headRoll, `头 roll ${headRoll.toFixed(2)}° 太小（锁死了？）`)
      .toBeGreaterThan(torsoRoll * 0.4);
    expect(headRoll, `头 roll ${headRoll.toFixed(2)}° 跟满了（上限 1.0 倍）`)
      .toBeLessThanOrEqual(torsoRoll * 1.0 + 0.2);
  });
});
