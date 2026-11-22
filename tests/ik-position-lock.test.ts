import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { IKViewConfig } from '../src/core';
import { applyFootIK, captureIKBase, type IKLimb } from '../src/presentation/rig-ik';

/**
 * v0.9.375 · `ik.positionLock` —— 水平位置补偿的总闸。
 *
 * 这条链（锚点混合 → 骨盆下沉 → 可达性收缩 → 两骨解算）已经叠了七八层补丁，每层都在
 * 替上一层兜底。要判断「拉腿是它带来的」还是「FK 本来就这样」，只能整段摘掉再看。
 * 这个开关就是那个摘除点：关掉后脚位回到步态 FK（会滑步），但地板兜底 / 解算 / 脚锁
 * 仍然保留 —— 所以脚不会陷进地面，只是不再钉在世界落点上。
 *
 * 这里用最小骨架直接喂 `applyFootIK`，不经过 voxel-rig：要测的是「水平目标有没有被
 * 采纳」，混进姿态层 / 步态层的读数反而会掩盖这一点。
 */

const CFG: IKViewConfig = {
  enabled: true, weight: 1, attackScale: 1, maxCorrectionDeg: 120,
  pelvisDropM: 0, positionLock: true,
};

type Mini = {
  root: THREE.Group; pelvis: THREE.Group; lower: THREE.Group; limb: IKLimb;
  base: ReturnType<typeof captureIKBase>;
};

/** 一条弯着的腿：髋 −0.3rad、膝 +0.6rad，脚落在 y≈0 附近。 */
function makeMini(): Mini {
  const root = new THREE.Group();
  const pelvis = new THREE.Group();
  pelvis.position.set(0, 0.42, 0);
  root.add(pelvis);
  const lower = new THREE.Group();
  pelvis.add(lower);

  const hip = new THREE.Group();
  hip.rotation.order = 'ZYX';
  hip.position.set(0.09, 0, 0);
  hip.rotation.x = -0.3;
  lower.add(hip);
  const knee = new THREE.Group();
  knee.position.set(0, -0.2, 0);
  knee.rotation.x = 0.6;
  hip.add(knee);
  const tip = new THREE.Object3D();
  tip.position.set(0, -0.2, 0);
  knee.add(tip);

  root.updateMatrixWorld(true);
  const base = captureIKBase(pelvis, lower);
  return {
    root, pelvis, lower,
    limb: { root: hip, joint: knee, tip, upperLen: 0.2, lowerLen: 0.2, bend: 1 },
    base,
  };
}

function tipWorld(m: Mini): THREE.Vector3 {
  m.root.updateMatrixWorld(true);
  return m.limb.tip.getWorldPosition(new THREE.Vector3());
}

/** 跑一帧 IK，把落点目标放在「脚当前位置 + dx」。返回脚的实际位移。 */
function runWith(lock: boolean, dx: number): { moved: number; err: number; active: boolean } {
  const m = makeMini();
  const before = tipWorld(m).clone();
  const diag = applyFootIK({
    root: m.root, pelvis: m.pelvis, lower: m.lower, limbs: [m.limb],
    base: m.base, cfg: { ...CFG, positionLock: lock },
    grounded: true, attacking: false, groundY: -1,
    footTargets: [{ x: before.x + dx, z: before.z }],
    targetWeight: 1,
  });
  const after = tipWorld(m);
  return { moved: after.x - before.x, err: diag.maxError, active: diag.active };
}

describe('ik.positionLock —— 水平位置补偿总闸', () => {
  it('开启（缺省）：锚点向世界落点混合，脚被拉到目标上', () => {
    const r = runWith(true, 0.06);
    expect(r.active).toBe(true);
    expect(r.moved).toBeGreaterThan(0.05);     // 目标 +6cm，脚真的跟过去了
    expect(r.err).toBeLessThan(0.01);          // 解算残差 = 钉住了
  });

  it('关闭：目标被忽略，脚留在 FK 位置（滑步，不拉腿）', () => {
    const r = runWith(false, 0.06);
    expect(r.active).toBe(true);               // 仍在跑（解算 / 地板兜底 / 脚锁）
    expect(Math.abs(r.moved)).toBeLessThan(0.01);
  });

  it('省略字段 = 开（旧配置逐位不变）', () => {
    const m = makeMini();
    const before = tipWorld(m).clone();
    const { positionLock: _drop, ...noKey } = CFG;
    applyFootIK({
      root: m.root, pelvis: m.pelvis, lower: m.lower, limbs: [m.limb],
      base: m.base, cfg: noKey, grounded: true, attacking: false, groundY: -1,
      footTargets: [{ x: before.x + 0.06, z: before.z }], targetWeight: 1,
    });
    expect(Math.abs(tipWorld(m).x - before.x)).toBeGreaterThan(0.05);
  });

  it('关闭时仍会兜地板：脚不陷进地面', () => {
    const m = makeMini();
    // 把整副骨架压到地面以下 5cm —— FK 脚位穿地
    m.pelvis.position.y -= 0.05;
    m.root.updateMatrixWorld(true);
    const before = tipWorld(m).y;
    applyFootIK({
      root: m.root, pelvis: m.pelvis, lower: m.lower, limbs: [m.limb],
      base: m.base, cfg: { ...CFG, positionLock: false },
      grounded: true, attacking: false, groundY: 0,
    });
    const after = tipWorld(m).y;
    expect(before).toBeLessThan(-0.01);          // 确实穿地了
    expect(after).toBeGreaterThan(before);       // 被顶回来
    // 兜底只保证「不低于地面」，不保证正好贴地：锚点是基准变换下的脚位，解算在真实
    // 变换下做，两种变换的差会留一点残差（实测本例 +38mm）。
    expect(after).toBeGreaterThan(-0.005);
  });
});
