import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import type { AppConfig } from '../src/core';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { createDummyRig } from '../src/presentation/dummy-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { makeLabWorld, makeWorld, run, intent } from './helpers';

/**
 * v0.9.309 · 弓背体态转身：**头不能跟着歪，手要垂下来**。
 *
 * 用户报：「弓背形态 转身时会头会带 roll 旋转，手的朝向不是垂下来的，现在是和身体平行，
 * 像忍者跑」。
 *
 * 两条都是同一个根因的两种表现 —— 「前弯的躯干 + 绕 Y 的扭转」在多级欧拉链上复合：
 *
 *  1. **头歪**：`upper` 前弯 52° 之后，`chest` 再绕自己的 Y 转（胸带转 / 受击扭转），
 *     末端的头「右」轴被拽离水平面。实测假人转身 90° 时歪 **51.6°**，主角 14~45°。
 *     人的头是前庭稳的 —— 身体怎么弯怎么转，头保持水平。修法见
 *     `voxel-rig.putHeadLevel` / `dummy-rig.levelHead`（世界 roll 清零后反解）。
 *  2. **手像忍者跑**：体态压平躯干后上臂跟着倒，`armDrop` 抵消不足时手留在身后。
 *     实测假人「肩→手」偏离竖直 **28.4°（朝后）**；把 `armDrop` 提到 0.88 之后 6.6°。
 *
 * 这两条单测不看单帧绝对值（单帧永远能碰巧对），而是**扫一整段转身**取最大值 ——
 * 歪头是随朝向变化的，只测一个角度会漏。
 */

const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;

const g = globalThis as { document?: unknown };
if (!g.document) {
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
}

const STEP = 1 / 60;
type BodyType = { voxel: { style: Record<string, unknown>; armLength: number } };
const STOOPED = (raw.view as unknown as { bodyTypes: Record<string, BodyType> })
  .bodyTypes.stooped;

/** 世界朝向里「右」轴偏离水平面的角（度）—— 就是 roll。 */
function rollDeg(q: THREE.Quaternion): number {
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  return (Math.asin(Math.max(-1, Math.min(1, right.y))) * 180) / Math.PI;
}

/** 转身剧本：0 → 180° 用 60 帧走完，再停 60 帧。 */
function yawAt(i: number): number {
  return i < 60 ? 0 : Math.min(Math.PI, ((i - 60) / 60) * Math.PI);
}

function voxelRig() {
  return createVoxelRig(
    // 与线上同口径：体型覆盖整份 `.voxel`（头 / 躯干 / 腿长 / 臂长 + style），
    // 只换 style 会让手臂长度退回默认 0.42，量出来的「手垂到哪」不是玩家看到的。
    { ...raw.view.voxel, ...STOOPED.voxel },
    raw.view.colors, raw.core.moveSpeed,
    raw.view.orientation, raw.view.gait, raw.view.weaponMount, raw.view.lean, raw.view.hurt,
    raw.view.animation, { ...raw.view.ik, enabled: false },
    raw.view.links, raw.view.weaponWrist, undefined, traitsTable(raw.core.combat),
  );
}

function dummyRig() {
  return createDummyRig(
    { ...raw.view.voxel, style: STOOPED.voxel.style, armLength: STOOPED.voxel.armLength },
    raw.view.colors, '#e2a45c', 1, raw.view.dummies, 2.6,
    raw.view.gait, raw.view.hurt, raw.view.lean, raw.view.ik,
  );
}

const _q = new THREE.Quaternion();
const _rq = new THREE.Quaternion();
const _v = new THREE.Vector3();

describe('v0.9.309 弓背体态：转身不歪头', () => {
  it('主角：转身全程头世界 roll < 1°（修前 14~45°）', () => {
    const w = makeWorld();
    const rig = voxelRig();
    const root = rig.group;
    const head = root.getObjectByName('headPivot')!;
    let worst = 0;
    for (let i = 0; i < 150; i++) {
      w.character.bodyYaw = yawAt(i);
      rig.update(w.character, w.combat, w.playerHurt, STEP, false, w.time);
      root.updateWorldMatrix(true, true);
      head.getWorldQuaternion(_q);
      root.getWorldQuaternion(_rq);
      _q.premultiply(_rq.invert());
      worst = Math.max(worst, Math.abs(rollDeg(_q)));
    }
    expect(worst, `头最歪 ${worst.toFixed(1)}°`).toBeLessThan(1);
    rig.dispose();
  });

  it('假人：转身全程头世界 roll < 1°（修前 51.6°）', () => {
    const r = dummyRig();
    const base = makeLabWorld().dummies[0];
    const head = r.group.getObjectByName('headPivot')!;
    let worst = 0;
    for (let i = 0; i < 150; i++) {
      r.update({
        ...base, velocity: { x: 0, y: 0, z: 0 }, bodyYaw: yawAt(i), headYaw: 0,
      }, STEP);
      r.group.updateWorldMatrix(true, true);
      head.getWorldQuaternion(_q);
      r.group.getWorldQuaternion(_rq);
      _q.premultiply(_rq.invert());
      worst = Math.max(worst, Math.abs(rollDeg(_q)));
    }
    expect(worst, `头最歪 ${worst.toFixed(1)}°`).toBeLessThan(1);
    r.dispose();
  });

  it('脊柱链：胸段世界 roll < 2°（欧拉序 YXZ，修前 6.4°）', () => {
    // 前弯 52° 的身体再转 17°：XYZ 序（R = Rx·Ry）下俯仰绕世界 X 转，整个上身歪 6.4°。
    const w = makeWorld();
    const rig = voxelRig();
    const chest = rig.group.getObjectByName('chest')!;
    let worst = 0;
    for (let i = 0; i < 60; i++) {
      rig.update(w.character, w.combat, w.playerHurt, STEP, false, w.time);
      rig.group.updateWorldMatrix(true, true);
      chest.getWorldQuaternion(_q);
      rig.group.getWorldQuaternion(_rq);
      _q.premultiply(_rq.invert());
      worst = Math.max(worst, Math.abs(rollDeg(_q)));
    }
    expect(worst, `胸最歪 ${worst.toFixed(1)}°`).toBeLessThan(2);
    rig.dispose();
  });
});

describe('v0.9.309 弓背体态：手垂下来', () => {
  it('主角：上臂偏离竖直 < 12°（旧基准只补胸段，实测 26.8°）', () => {
    // v0.9.311：`armDrop` 的基准从「胸段那一节」改成「整条躯干链的模型空间俯仰」。
    // 修前玩家看到的仍是「手臂和躯干平行」—— 51° 的前倾只补了 8.8°。
    const w = makeWorld();
    const rig = voxelRig();
    const root = rig.group;
    const armU = root.getObjectByName('armBoneUR')!;
    let worst = 0;
    const off = (): number => {
      root.updateWorldMatrix(true, true);
      _v.set(0, -1, 0).applyQuaternion(armU.getWorldQuaternion(_q));
      return (Math.acos(Math.max(-1, Math.min(1, -_v.y))) * 180) / Math.PI;
    };
    const seq: number[] = [];
    for (const it of [{}, { moveZ: 1 }] as const) {
      for (let i = 0; i < 40; i++) {
        run(w, 1, intent(it));
        root.position.set(w.character.position.x, w.character.position.y, w.character.position.z);
        rig.update(w.character, w.combat, w.playerHurt, STEP, false, w.time);
        const v = Math.abs(off());
        seq.push(v);
        worst = Math.max(worst, v);
      }
    }
    // 只看**站定**后的稳态：起步前 10 帧是体态淡入（躯干还没压下去，23.8° → 2.1°），
    // 走路段本身有摆臂（峰值 16.8°，那是步态不是「平行躯干」）。
    const settled = seq.slice(10, 40);
    const worstSettled = Math.max(...settled);
    // v0.9.369：底盘允许落后身体（静止时不动），注视让躯干缓慢拧一点，手臂跟着歪 ——
    // 实测 9.7°（加底盘记忆前 ≤ 4°）。这是「腰吸收、脚不动」的代价，不是 armDrop 失效。
    // 阈值取标题里的 12°，超过就是真的「手臂与躯干平行」了。
    expect(worstSettled, `站定后上臂偏离竖直 ${worstSettled.toFixed(1)}°`
      + `（修前 26.8°，只补胸段时 17°）`).toBeLessThan(12);
    rig.dispose();
  });

  it('假人：肩 → 手偏离竖直 < 10°（修前 28.4° 朝后 = 忍者跑）', () => {
    const r = dummyRig();
    const base = makeLabWorld().dummies[0];
    const sh = r.group.getObjectByName('shoulderR')!;
    let worst = 0;
    for (let i = 0; i < 120; i++) {
      r.update({ ...base, velocity: { x: 0, y: 0, z: 0 }, bodyYaw: 0, headYaw: 0 }, STEP);
      r.group.updateWorldMatrix(true, true);
      _v.set(0, -STOOPED.voxel.armLength, 0).applyMatrix4(sh.matrixWorld);
      const sw = new THREE.Vector3().setFromMatrixPosition(sh.matrixWorld);
      const dir = _v.clone().sub(sw).normalize();
      dir.applyQuaternion(r.group.quaternion.clone().invert());
      const off = (Math.atan2(Math.hypot(dir.x, dir.z), -dir.y) * 180) / Math.PI;
      worst = Math.max(worst, Math.abs(off));
    }
    expect(worst, `手偏离竖直 ${worst.toFixed(1)}°`).toBeLessThan(10);
    r.dispose();
  });
});
