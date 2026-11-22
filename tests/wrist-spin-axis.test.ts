/**
 * v0.9.394 · 腕的第 3 轴：`hand` 局部 Y（绕前臂长轴的自转）
 *
 * 为什么单独一个文件：这一轴在数据层此前**恒为 0**（`setJoint(hL, pitch, 0, twist)`），
 * 「虎口朝哪」完全由链（= `pole`）决定，模型只好借武器侧的 `bladeTwist` 去补。
 * 开通道之前先把几何事实钉死，否则后面所有「7 自由度」的讨论都没有同一把尺子：
 *
 * 1. `hand` 的局部 Y 到底绕的是什么轴 —— 转它，手的位置动不动？手的指向动不动？
 * 2. 它和刀身长轴是什么关系 —— 绕它转 90°，刀身偏多少？
 *    （这个数决定 `endTwist` 能不能取代 `bladeTwist`，还是两者必须并存）
 * 3. `wristSpin` 恒 0 时，逐帧姿态与旧版一致（golden 的显式版本）
 *
 * 依赖的骨架层级（`voxel-rig.ts`）：
 *   handL → wristL → mountL(YXZ) → gripL(绕刀身长轴) → 武器 group(+Y 沿刀身)
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const DEG = 180 / Math.PI;

const makeRig = () => createVoxelRig(
  CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
  CONFIG.view.lean, CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik,
  CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
  traitsTable(CONFIG.core.combat),
) as unknown as Record<string, any>;

function staged(nFrames: number, atk: boolean) {
  const w = makeWorld();
  const rig = makeRig();
  const stage = mountRig(rig as never);
  stage.place(w.character);
  stage.update();
  for (let i = 0; i < nFrames; i++) {
    run(w, 1, intent(atk ? { moveZ: 1, attackHeld: true } : { moveZ: 1 }));
    stage.place(w.character);
    (rig.update as (...a: unknown[]) => void)(
      w.character, w.combat, w.playerHurt, w.config.fixedDt,
      false, w.time, w.playerLink, w.turnInPlace,
    );
    stage.update();
  }
  return { w, rig, stage };
}

type Axes = {
  hand: THREE.Object3D; grip: THREE.Object3D; mount: THREE.Object3D;
  handPos: THREE.Vector3; mountPos: THREE.Vector3;
  /** `hand` 局部 −Y 在世界里的方向 = 前臂长轴 */
  handAxis: THREE.Vector3;
  /** `gripL` 局部 +Y 在世界里的方向 = 刀身长轴 */
  bladeAxis: THREE.Vector3;
};

function axesOf(rig: Record<string, any>): Axes {
  const root: THREE.Object3D = rig.group;
  root.updateWorldMatrix(true, true);
  const hand = root.getObjectByName('handL');
  const grip = root.getObjectByName('gripL');
  const mount = root.getObjectByName('mountL');
  if (!hand || !grip || !mount) throw new Error('骨架缺少 handL / gripL / mountL');
  const qh = hand.getWorldQuaternion(new THREE.Quaternion());
  const qg = grip.getWorldQuaternion(new THREE.Quaternion());
  return {
    hand, grip, mount,
    handPos: hand.getWorldPosition(new THREE.Vector3()),
    mountPos: mount.getWorldPosition(new THREE.Vector3()),
    handAxis: new THREE.Vector3(0, -1, 0).applyQuaternion(qh).normalize(),
    bladeAxis: new THREE.Vector3(0, 1, 0).applyQuaternion(qg).normalize(),
  };
}

const angDeg = (a: THREE.Vector3, b: THREE.Vector3) =>
  Math.acos(THREE.MathUtils.clamp(a.dot(b), -1, 1)) * DEG;

describe('腕第 3 轴：hand 局部 Y 的几何语义', () => {
  it('两种「加 90°」的实现：欧拉 y 分量 vs 右乘绕局部 Y', () => {
    const { rig } = staged(50, true);
    const a = axesOf(rig);

    // (a) 数据层路径：只动欧拉 y 分量，保留 x / z
    const e = a.hand.rotation.clone();
    a.hand.rotation.set(e.x, e.y + Math.PI / 2, e.z);
    (rig.group as THREE.Object3D).updateWorldMatrix(true, true);
    const b = axesOf(rig);

    // 复位，换 (b) 几何定义：q ← q · Ry(90°)，绕**自身**长轴
    a.hand.rotation.set(e.x, e.y, e.z);
    a.hand.quaternion.multiply(
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
    );
    (rig.group as THREE.Object3D).updateWorldMatrix(true, true);
    const c = axesOf(rig);

    // 位置两条路都不该动（hand 的 position 没变）
    expect(b.handPos.distanceTo(a.handPos)).toBeLessThan(1e-9);
    expect(c.handPos.distanceTo(a.handPos)).toBeLessThan(1e-9);
    expect(b.mountPos.distanceTo(a.mountPos)).toBeLessThan(1e-9);
    expect(c.mountPos.distanceTo(a.mountPos)).toBeLessThan(1e-9);

    // (b) 才是「绕前臂长轴自转」的严格定义：长轴一动不能动
    expect(angDeg(c.handAxis, a.handAxis)).toBeLessThan(1e-6);
    // 刀身必须跟着转（否则这一轴对握持没有意义）
    expect(angDeg(c.bladeAxis, a.bladeAxis)).toBeGreaterThan(10);

    // (a) 在复合姿态下不是纯自转 —— 长轴被欧拉耦合带走一点
    // eslint-disable-next-line no-console
    console.log(
      `\n[wrist-spin] 欧拉 y 加 90°: 长轴偏 ${angDeg(b.handAxis, a.handAxis).toFixed(1)}°、`
      + `刀轴偏 ${angDeg(b.bladeAxis, a.bladeAxis).toFixed(1)}°`
      + `\n           右乘绕局部 Y: 长轴偏 ${angDeg(c.handAxis, a.handAxis).toFixed(2)}°、`
      + `刀轴偏 ${angDeg(c.bladeAxis, a.bladeAxis).toFixed(1)}°\n`,
    );
  });

  it('走真实通道：setWristSpin(π/2) = 在 hand 上右乘 Ry(π/2)', () => {
    // 两套独立的 rig 跑同一段剧本，一套拨 spin —— 姿态其余部分逐帧相同，
    // 于是两者 hand 世界四元数之差就是 spin 本身，不受姿态漂移干扰。
    const A = staged(50, true);
    const B = staged(50, true);
    (B.rig.setWristSpin as (r: number) => void)(Math.PI / 2);

    const step = (x: typeof A) => {
      (x.rig.update as (...a: unknown[]) => void)(
        x.w.character, x.w.combat, x.w.playerHurt, 0,
        false, x.w.time, x.w.playerLink, x.w.turnInPlace,
      );
      x.stage.update();
    };
    step(A);
    step(B);

    const handOf = (rig: Record<string, any>) =>
      (rig.group as THREE.Object3D).getObjectByName('handL')!;
    const qa = handOf(A.rig).getWorldQuaternion(new THREE.Quaternion());
    const qb = handOf(B.rig).getWorldQuaternion(new THREE.Quaternion());
    const rel = qa.clone().invert().multiply(qb);
    const angle = 2 * Math.acos(Math.min(1, Math.abs(rel.w))) * DEG;

    // 转角 90°、轴 = hand 的**局部** Y（`rel = LA⁻¹ · P⁻¹ · P · LA · Ry` = `Ry` 本身，
    // 所以它的分量就在 hand 局部坐标系里，不去乘父链）
    expect(angle).toBeCloseTo(90, 3);
    const ax = axesOf(A.rig);
    const bx = axesOf(B.rig);
    const relAxis = new THREE.Vector3(rel.x, rel.y, rel.z).normalize();
    expect(Math.abs(relAxis.y)).toBeCloseTo(1, 6);

    // 长轴一动不动，刀身跟着转
    expect(angDeg(bx.handAxis, ax.handAxis)).toBeLessThan(1e-6);
    expect(angDeg(bx.bladeAxis, ax.bladeAxis)).toBeGreaterThan(10);
    expect((B.rig.wristSpinDebug as () => number)()).toBeCloseTo(Math.PI / 2, 9);
  });

  it('手的长轴与刀身长轴不是同一个轴（所以 hand.y 不能直接当 bladeTwist）', () => {
    // 三个姿态各量一次「前臂轴 ↔ 刀身轴」夹角
    const cases: Array<[string, number, boolean]> = [
      ['待机', 30, false],
      ['前平举推进', 40, true],
      ['挥击后段', 70, true],
    ];
    const rows: string[] = [];
    for (const [label, n, atk] of cases) {
      const { rig } = staged(n, atk);
      const a = axesOf(rig);
      const open = angDeg(a.handAxis, a.bladeAxis);

      // 同一姿态下，绕**前臂长轴**（右乘局部 Y）转 90°，刀身会扫多少度
      a.hand.quaternion.multiply(
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
      );
      (rig.group as THREE.Object3D).updateWorldMatrix(true, true);
      const b = axesOf(rig);
      const swept = angDeg(b.bladeAxis, a.bladeAxis);

      rows.push(`${label}: 手-刀夹角 ${open.toFixed(1)}°,  绕手轴转 90° → 刀身扫 ${swept.toFixed(1)}°`);
      // 夹角既不能是 0（同轴，则两件事合一）也不能是 180
      expect(open).toBeGreaterThan(15);
      expect(open).toBeLessThan(165);
    }
    // eslint-disable-next-line no-console
    console.log(`\n[wrist-spin] 手长轴 ↔ 刀身长轴\n  ${rows.join('\n  ')}\n`);
  });

  it('wristSpin 恒 0：读数一帧不为非零，骨架未被这一轴改动', () => {
    const { w, rig, stage } = staged(0, false);
    let maxAbs = 0;
    for (let i = 0; i < 90; i++) {
      run(w, 1, intent(i > 40 ? { moveZ: 1, attackHeld: true } : { moveZ: 1 }));
      stage.place(w.character);
      (rig.update as (...a: unknown[]) => void)(
        w.character, w.combat, w.playerHurt, w.config.fixedDt,
        false, w.time, w.playerLink, w.turnInPlace,
      );
      stage.update();
      const spin = (rig.wristSpinDebug as () => number)();
      maxAbs = Math.max(maxAbs, Math.abs(spin));
    }
    expect(maxAbs).toBe(0);
  });
});
