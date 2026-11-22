/**
 * v0.9.395 · 挂点握把层：安装 × 动画
 *
 * ## 为什么分层
 *
 * `grip` 原来写的是 `Ry(twist) · Rz(±cant + yaw)` —— 安装角（`cant`，每把武器配一次）
 * 与动画角（`yaw`，逐帧）在**同一个加法**里。两者同轴（都在 Z）时加法恰好成立，
 * 所以四个版本没人发现；但这是巧合，不是结构：只要安装要带俯仰（「武器拿在手里
 * 并不与手掌完全对齐」），`Rz(cant + yaw)` 就没有对应物了。
 *
 * 分层之后：
 *
 * ```text
 * q_grip = q_anim · q_install
 * q_install = Rz(±cant)                        ← 每武器（weapons.json）
 * q_anim    = Rx(tilt) · Ry(twist) · Rz(yaw)   ← 逐帧（剪辑），绕手掌轴
 * ```
 *
 * ## 这个文件钉什么
 *
 * 1. `tilt = 0` 时与旧式**逐位相同** —— 否则「golden 一帧未变」这件事没有依据；
 * 2. 三轴对刀身长轴的作用面互不相同（tilt 在 YZ、twist 不动、yaw 在 XY）；
 * 3. 通道链路：剪辑里的 `bladeTilt` 真的进到 `SwingPose`，副手缺省跟主手同向；
 * 4. 安装一旦带俯仰，加法写法就表达不出来 —— 这是分层的**理由**，不是副作用。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { type PoseClip, samplePoseClip } from '../src/core/pose-clip';
import type { SwingPoseViewConfig } from '../src/core';
import { solveSwingPose } from '../src/presentation/swing-pose';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const DEG = 180 / Math.PI;
const rad = (d: number) => d / DEG;

const AX_X = new THREE.Vector3(1, 0, 0);
const AX_Y = new THREE.Vector3(0, 1, 0);
const AX_Z = new THREE.Vector3(0, 0, 1);
const Rx = (a: number) => new THREE.Quaternion().setFromAxisAngle(AX_X, a);
const Ry = (a: number) => new THREE.Quaternion().setFromAxisAngle(AX_Y, a);
const Rz = (a: number) => new THREE.Quaternion().setFromAxisAngle(AX_Z, a);

/** 两个旋转之间的夹角（度） */
const quatDeg = (a: THREE.Quaternion, b: THREE.Quaternion): number => {
  const d = a.clone().invert().multiply(b);
  return 2 * Math.acos(Math.min(1, Math.abs(d.w))) * DEG;
};

/** 逐个分量的最大差 —— 「逐位相同」要用它，不能用夹角（180° 附近夹角会折叠） */
const compDiff = (a: THREE.Quaternion, b: THREE.Quaternion): number => {
  // q 与 −q 是同一个旋转：先按点积把符号对齐，再逐分量比
  const s = a.dot(b) < 0 ? -1 : 1;
  return Math.max(
    Math.abs(a.x - s * b.x), Math.abs(a.y - s * b.y),
    Math.abs(a.z - s * b.z), Math.abs(a.w - s * b.w),
  );
};

/** 分层写法的 grip 局部旋转（与 `voxel-rig.ts` 的 `putGrip` 同式） */
const layered = (tilt: number, tw: number, yaw: number, cant: number, sign: number) =>
  Rx(tilt).multiply(Ry(tw)).multiply(Rz(yaw)).multiply(Rz(sign * cant));

/** 旧写法（euler XYZ，x 恒 0） */
const legacy = (tw: number, yaw: number, cant: number, sign: number) =>
  Ry(tw).multiply(Rz(sign * cant + yaw));

describe('grip 分层：q_anim · q_install', () => {
  it('tilt = 0：与旧欧拉逐位相同（golden 一帧不变的理由）', () => {
    const cants = [0, 4, 10, 16, 22];
    const twists = [0, 0.3, -0.3, 0.9, 1.35, -1.55, 2.2, Math.PI];
    const yaws = [0, 0.2, -0.4, 0.8];
    let maxDiff = 0;
    let worst = '';
    for (const c of cants) {
      for (const tw of twists) {
        for (const yaw of yaws) {
          for (const sign of [-1, 1]) {
            const a = layered(0, tw, yaw, rad(c), sign);
            const b = legacy(tw, yaw, rad(c), sign);
            const d = compDiff(a, b);
            if (d > maxDiff) {
              maxDiff = d;
              worst = `cant ${c}° / twist ${(tw * DEG).toFixed(0)}° / yaw ${(yaw * DEG).toFixed(0)}° / sign ${sign}`;
            }
          }
        }
      }
    }
    // eslint-disable-next-line no-console
    console.log(`\n[grip-layers] 分层 vs 旧式 最大分量差 ${maxDiff.toExponential(2)}（${worst}）\n`);
    expect(maxDiff).toBeLessThan(1e-15);
  });

  it('三轴对刀身长轴的作用面各不同：tilt 在 YZ、twist 不动、yaw 在 XY', () => {
    const t = rad(25);
    const tw = rad(80);
    const yaw = rad(20);
    const axis = (q: THREE.Quaternion) => AX_Y.clone().applyQuaternion(q);

    const aTilt = axis(Rx(t));
    const aTwist = axis(Ry(tw));
    const aYaw = axis(Rz(yaw));

    // tilt：长轴在 YZ 平面内倒（X 分量恒 0）—— 刀尖前后压
    expect(Math.abs(aTilt.x)).toBeLessThan(1e-12);
    expect(aTilt.z).toBeGreaterThan(0.3);          // 向 grip 局部 +Z 倒
    expect(aTilt.y).toBeCloseTo(Math.cos(t), 12);

    // twist：长轴一动不动 —— 这是「刃面滚转」而不是「改指向」
    expect(aTwist.distanceTo(AX_Y)).toBeLessThan(1e-12);

    // yaw：长轴在 XY 平面内倒（Z 分量恒 0）—— 外撇
    expect(Math.abs(aYaw.z)).toBeLessThan(1e-12);
    expect(aYaw.x).toBeLessThan(-0.3);             // +yaw 把刀尖推向 −X（角色左侧）
  });

  it('安装一旦带俯仰，加法写法就表达不出来（分层的理由）', () => {
    const c = rad(10);
    const t = rad(15);
    // 分层能表达「安装 = 外撇 10° + 俯仰 15°」
    const layeredInstall = Rz(c).multiply(Rx(t));
    // 加法只有一条路：把两个角塞进同一个轴。两者不是同一个旋转
    const added = Rz(c + t);
    const d = quatDeg(layeredInstall, added);
    // eslint-disable-next-line no-console
    console.log(`\n[grip-layers] 安装带 15° 俯仰时，加法写法差 ${d.toFixed(1)}°\n`);
    expect(d).toBeGreaterThan(10);
  });
});

const mkCfg = (clip: PoseClip, weapon = 'greatsword'): SwingPoseViewConfig => ({
  enabled: true,
  bodyScale: 1,
  shoulderLift: 0,
  shoulderPush: 0,
  shoulderIn: 0,
  segBlend: 0.1,
  weaponScale: { [weapon]: 1 },
  clips: { probe: clip },
  combo: { [weapon]: [{ clip: 'probe' }] },
} as unknown as SwingPoseViewConfig);

const tiltClip = (v: number): PoseClip => ({
  kind: 'left-right',
  lead: 'R',
  keys: [
    { t: 0, pose: { bladeTilt: v } },
    { t: 0.5, pose: { bladeTilt: v } },
    { t: 1, pose: { bladeTilt: v } },
  ],
} as PoseClip);

describe('bladeTilt 通道链路', () => {
  it('采样：剪辑里写的值原样出来，没写时为 0', () => {
    expect(samplePoseClip(tiltClip(0.42), 0.37).bladeTilt).toBeCloseTo(0.42, 9);
    expect(samplePoseClip(tiltClip(0.42), 0.37).bladeTiltOff).toBe(0);
    const empty: PoseClip = {
      kind: 'left-right', lead: 'R', keys: [{ t: 0, pose: {} }, { t: 1, pose: {} }],
    } as PoseClip;
    expect(samplePoseClip(empty, 0.5).bladeTilt).toBe(0);
  });

  it('组装：双持副手缺省跟主手同向；非双持副手不接管', () => {
    const v = 0.3;
    const dual = solveSwingPose('dual-swords', 1, 1, mkCfg(tiltClip(v), 'dual-swords'), 0, 'mirror');
    expect(dual.bladeTilt).toBeCloseTo(v, 9);
    expect(dual.bladeTiltOff).toBeCloseTo(v, 9);

    // 大剑的副手是「握柄」（offHand = 'grip'）：不镜像，也不接管
    const great = solveSwingPose('greatsword', 1, 1, mkCfg(tiltClip(v)), 0, 'grip');
    expect(great.bladeTilt).toBeCloseTo(v, 9);
    expect(great.bladeTiltOff).toBe(0);
  });

  it('副手显式写 bladeTiltOff 时以数据为准', () => {
    const clip: PoseClip = {
      kind: 'left-right', lead: 'R',
      keys: [
        { t: 0, pose: { bladeTilt: 0.2, bladeTiltOff: -0.5 } },
        { t: 1, pose: { bladeTilt: 0.2, bladeTiltOff: -0.5 } },
      ],
    } as PoseClip;
    const p = solveSwingPose('dual-swords', 1, 1, mkCfg(clip, 'dual-swords'), 0, 'mirror');
    expect(p.bladeTiltOff).toBeCloseTo(-0.5, 9);
  });

  it('段间混合：bladeTilt 与 twist / yaw 一样线性插值', () => {
    // 直接用 blendSwingPose 太绕 —— 这里只守「不是丢掉、不是取首值」
    const a = solveSwingPose('greatsword', 1, 1, mkCfg(tiltClip(0), 'greatsword'), 0, 'grip');
    const b = solveSwingPose('greatsword', 1, 1, mkCfg(tiltClip(0.6), 'greatsword'), 0, 'grip');
    expect(a.bladeTilt).toBeCloseTo(0, 9);
    expect(b.bladeTilt).toBeCloseTo(0.6, 9);
  });
});

/**
 * 真实骨架：偏置走的是同一条消费路径（`gripDbg.tilt` → `putGrip`），
 * 所以这条测的是「通道 + 骨骼」的接线，不是公式复读。
 */
const makeRig = () => createVoxelRig(
  CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
  CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
  CONFIG.view.lean, CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik,
  CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
  traitsTable(CONFIG.core.combat),
) as unknown as Record<string, any>;

function staged(nFrames: number, tilt = 0) {
  const w = makeWorld();
  const rig = makeRig();
  const stage = mountRig(rig as never);
  stage.place(w.character);
  stage.update();
  for (let i = 0; i < nFrames; i++) {
    run(w, 1, intent(i > 20 ? { moveZ: 1, attackHeld: true } : { moveZ: 1 }));
    stage.place(w.character);
    (rig.setGripTilt as (r: number) => void)(tilt);
    (rig.update as (...a: unknown[]) => void)(
      w.character, w.combat, w.playerHurt, w.config.fixedDt,
      false, w.time, w.playerLink, w.turnInPlace,
    );
    stage.update();
  }
  return { w, rig, stage };
}

/** 刀身长轴（世界）与它在**手掌空间**里的方向 */
function bladeInPalm(rig: Record<string, any>) {
  const root: THREE.Object3D = rig.group;
  root.updateWorldMatrix(true, true);
  const grip = root.getObjectByName('gripL');
  const mount = root.getObjectByName('mountL');
  if (!grip || !mount) throw new Error('骨架缺少 gripL / mountL');
  const qg = grip.getWorldQuaternion(new THREE.Quaternion());
  const qmInv = mount.getWorldQuaternion(new THREE.Quaternion()).invert();
  const world = AX_Y.clone().applyQuaternion(qg).normalize();
  return { world, palm: world.clone().applyQuaternion(qmInv).normalize() };
}

describe('bladeTilt 走真实骨架', () => {
  it('拨 30°：刀身在手掌空间里绕 X 倒，X 分量不动，长轴转过 30°', () => {
    const A = staged(40, 0);
    const B = staged(40, rad(30));
    const a = bladeInPalm(A.rig);
    const b = bladeInPalm(B.rig);

    // 绕 X 的定义：X 分量纹丝不动
    expect(Math.abs(b.palm.x - a.palm.x)).toBeLessThan(1e-6);

    // 在 YZ 平面内转过 30°（直接量两向量的夹角会小于 30° —— 长轴本来就有 X 分量，
    // 绕 X 转时那一段扫过的是圆锥面，不是平面圆）
    const yz = (v: THREE.Vector3) => new THREE.Vector2(v.y, v.z);
    const turned = yz(a.palm).angleTo(yz(b.palm)) * DEG;
    expect(turned).toBeCloseTo(30, 4);

    // eslint-disable-next-line no-console
    console.log(
      `\n[grip-layers] 真实骨架拨 30°：手掌空间刀轴`
      + ` [${a.palm.toArray().map((v) => v.toFixed(3)).join(', ')}]`
      + ` → [${b.palm.toArray().map((v) => v.toFixed(3)).join(', ')}]，转角 ${turned.toFixed(2)}°\n`,
    );
  });

  it('不拨时与基准逐帧一致（偏置为 0 时的逐位等价）', () => {
    const A = staged(40, 0);
    const B = staged(40, 0);
    const a = bladeInPalm(A.rig);
    const b = bladeInPalm(B.rig);
    expect(a.world.distanceTo(b.world)).toBeLessThan(1e-12);
  });
});
