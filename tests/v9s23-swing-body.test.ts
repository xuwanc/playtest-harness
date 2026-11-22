import { traitsTable } from '../src/core/weapon-traits';
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import type { AppConfig, HurtState } from '../src/core';
import { step } from '../src/core';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { blendSwingPose, segEase, solveSwingPose } from '../src/presentation/swing-pose';
import type { SwingPoseViewConfig } from '../src/core';
import { makeWorld, intent } from './helpers';
import { spineChain } from './rig-nodes';

/**
 * v9s.23 · 「大剑三段各自一个方向」+「攻击时身体给更多幅度」+「肩膀（上臂根部）会动」。
 *
 * 覆盖三层：
 *  1) 纯函数：三段关键帧的方向（右→左 / 左→右 / 举顶下劈）、bodyScale 归零、段间插值；
 *  2) 骨架：真跑一次三连击，躯干三轴与肩部位移确实被写进节点，且 idle 时完整归位；
 *  3) 接缝：换段那一帧姿态不再单帧跳变（旧版 attackProgress 1→0 会「啪」地换姿势）。
 */

const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;
const g = globalThis as any;
if (!g.document) {
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
}

const NONE: HurtState = {
  lastAt: -1e9, type: 'none', timer: 0, duration: 0, dirX: 0, dirZ: 0, knockX: 0, knockZ: 0,
};

const SWING: SwingPoseViewConfig = raw.view.animation.swing!;

function playerRig() {
  const w = makeWorld();
  const rig = createVoxelRig(
    raw.view.voxel, raw.view.colors, w.config.moveSpeed, raw.view.orientation,
    raw.view.gait, raw.view.weaponMount, raw.view.lean, raw.view.hurt,
    raw.view.animation, { ...raw.view.ik, enabled: false }, undefined, undefined, undefined, traitsTable(raw.core.combat)
  );
  return { w, rig };
}

/** 按住攻击跑 n 帧，逐帧采集 rig 读数。 */
function swordRun(n: number, weapon: 'greatsword' | 'sword-shield' | 'dual-swords' = 'greatsword') {
  const { w, rig } = playerRig();
  (w.combat as any).weapon = weapon;
  const frames: {
    i: number; seg: number; kind: string; yaw: number; pitch: number; roll: number;
    strike: number; upperY: number; upperX: number; upperZ: number;
    shoulderR: { x: number; y: number; z: number };
    shoulderL: { x: number; y: number; z: number };
    phase: string;
  }[] = [];
  for (let i = 0; i < n; i++) {
    // 每帧都写一遍武器：Core 的切换逻辑会按 intents.weaponSlot 覆盖，这里只是保持
    step(w, w.config.fixedDt, i === 0 ? intent({ attackPressed: true }) : intent({ attackHeld: true }));
    (w.combat as any).weapon = weapon;
    rig.update(w.character, w.combat, NONE, w.config.fixedDt, false, w.time);
    const d = rig.swingDebug();
    // v9s.72：躯干总角 = 整条脊柱链之和（2~4 段都可配，不能只加两块）
    const chain = spineChain(rig);
    const sum = (k: 'x' | 'y' | 'z'): number => chain.reduce((a, n) => a + n.rotation[k], 0);
    frames.push({
      i, seg: d.seg, kind: d.kind, yaw: d.yaw, pitch: d.pitch, roll: d.roll,
      strike: d.strike,
      upperY: sum('y'),
      upperX: sum('x'),
      upperZ: sum('z'),
      shoulderR: d.shoulderR, shoulderL: d.shoulderL,
      phase: w.combat.phase,
    });
  }
  return { w, rig, frames };
}

describe('v9s.23 三段方向（纯函数）', () => {
  it('段 1：躯干从右转扫到左转', () => {
    const wind = solveSwingPose('greatsword', 1, -1, SWING);
    const hit = solveSwingPose('greatsword', 1, 1, SWING);
    expect(wind.kind).toBe('right-left');
    expect(wind.yaw).toBeGreaterThan(0.5);
    expect(hit.yaw).toBeLessThan(-0.5);
    // 起手重心在右、命中重心在左
    expect(wind.pelvisX).toBeGreaterThan(0);
    expect(hit.pelvisX).toBeLessThan(0);
  });

  it('段 2：承接左侧起手，反向扫回右侧', () => {
    const wind = solveSwingPose('greatsword', 2, -1, SWING);
    const hit = solveSwingPose('greatsword', 2, 1, SWING);
    expect(wind.kind).toBe('left-right');
    expect(wind.yaw).toBeLessThan(-0.4);   // 起手就在左侧
    expect(hit.yaw).toBeGreaterThan(0.5);
    // 与段 1 正好相反
    const s1 = solveSwingPose('greatsword', 1, 1, SWING);
    expect(Math.sign(hit.yaw)).toBe(-Math.sign(s1.yaw));
  });

  it('段 3：举过头顶 → 往下劈', () => {
    const wind = solveSwingPose('greatsword', 3, -1, SWING);
    const hit = solveSwingPose('greatsword', 3, 1, SWING);
    expect(wind.kind).toBe('overhead');
    expect(wind.armL!.pitch).toBeLessThan(-1.7);  // 手臂抬到头顶前上
    // v9s.25：数据里给的是剑身仰角（世界语义），举顶时剑尖朝上而不是「挂点角 > 2」
    expect(wind.bladePitch).not.toBeNull();
    expect(wind.bladePitch!).toBeGreaterThan(0.8);
    expect(wind.pitch).toBeLessThan(-0.2);       // 躯干后仰
    expect(hit.armL!.pitch).toBeGreaterThan(-0.2); // 劈到身前下方
    expect(hit.pitch).toBeGreaterThan(0.4);      // 躯干前压
    // 下劈必须比另两段的前压更大
    expect(hit.pitch).toBeGreaterThan(solveSwingPose('greatsword', 1, 1, SWING).pitch);
  });

  it('bodyScale=0 时躯干 / 骨盆完全不动，手臂仍在挥（A/B 对照）', () => {
    const off = { ...SWING, bodyScale: 0 };
    const hit = solveSwingPose('greatsword', 1, 1, off);
    expect(Math.abs(hit.yaw)).toBeLessThan(1e-9);
    expect(Math.abs(hit.pitch)).toBeLessThan(1e-9);
    expect(Math.abs(hit.roll)).toBeLessThan(1e-9);
    expect(Math.abs(hit.pelvisZ)).toBeLessThan(1e-9);
    expect(Math.abs(hit.pelvisX)).toBeLessThan(1e-9);
    expect(hit.armL!.pitch).toBeLessThan(-1);
  });

  it('短剑幅度收敛但方向一致', () => {
    // 都取「横扫」那一段：剑盾 v9s.142 起第一段是盾顶（末帧 yaw 归零），不能拿它对大剑横扫
    const gs = solveSwingPose('greatsword', 1, 1, SWING);
    const ss = solveSwingPose('sword-shield', 2, 1, SWING);
    expect(Math.sign(ss.yaw)).toBe(Math.sign(gs.yaw));
    expect(Math.abs(ss.yaw)).toBeLessThan(Math.abs(gs.yaw));
    // v9s.55：剑盾有了自己的横扫剪辑，盾臂由数据接管（护胸 → 前送）。
    // 旧版沿用大剑剪辑、没有 armR 通道，盾在挥击时被交还给步态摆臂，甩得很散。
    expect(ss.armR).not.toBeNull();
  });

  it('双剑段 2 换左手主挥（左右交替）', () => {
    const a = solveSwingPose('dual-swords', 1, 1, SWING);
    const b = solveSwingPose('dual-swords', 2, 1, SWING);
    expect(a.armL).not.toBeNull();
    expect(b.armR).not.toBeNull();
  });

  it('段 3 起手：剑尖真的在头顶上方，剑身不穿过头部', () => {
    const { w, rig } = playerRig();
    (w.combat as any).weapon = 'greatsword';
    w.combat.comboIndex = 3;
    w.combat.phase = 'windup';
    w.combat.attackProgress = 0;
    // 多跑几帧让 attackBlend 从 0 淡入到 1（否则手臂还在步态摆臂姿态）
    for (let i = 0; i < 40; i++) {
      (w.combat as any).weapon = 'greatsword';
      rig.update(w.character, w.combat, NONE, w.config.fixedDt, false, w.time);
    }
    const b = rig.weaponBlade()!;
    const head = rig.group.getObjectByName('headPivot')!.getWorldPosition(new THREE.Vector3());
    expect(b).not.toBeNull();
    // 剑尖至少高过头顶 0.3m（角色总高 1.2，头顶约 0.8）
    expect(b.tip.y).toBeGreaterThan(head.y + 0.3);
    // 剑身中段不能落在头的包围盒里（头 0.4 立方）
    const mid = new THREE.Vector3(
      (b.base.x + b.tip.x) / 2, (b.base.y + b.tip.y) / 2, (b.base.z + b.tip.z) / 2,
    );
    const headLocal = head.clone();
    // v9s.95：加了一条高度条件。旧断言只看水平重叠 —— 但「举顶」本来就把剑竖在
    // 头顶正上方，水平投影落在头的 ±0.2 里是**正确姿态**。真正的「穿过头部」是
    // 剑身与头处在同一高度且水平重叠，所以把 y 也纳入判定。
    const overlapXZ = Math.abs(mid.x - headLocal.x) < 0.2
      && Math.abs(mid.z - headLocal.z) < 0.2;
    const inside = overlapXZ && mid.y < headLocal.y + 0.2;
    expect(inside).toBe(false);
    rig.dispose();
  });

  it('段间插值端点精确落在两端姿态上', () => {
    const a = solveSwingPose('greatsword', 1, 0.4, SWING);
    const b = solveSwingPose('greatsword', 2, -0.6, SWING);
    const f0 = blendSwingPose(a, b, 0);
    const f1 = blendSwingPose(a, b, 1);
    expect(f0.yaw).toBeCloseTo(a.yaw, 6);
    expect(f1.yaw).toBeCloseTo(b.yaw, 6);
    expect(f1.armL!.pitch).toBeCloseTo(b.armL!.pitch, 6);
    // 单调过渡
    const mid = blendSwingPose(a, b, segEase(0.5));
    expect(mid.yaw).toBeGreaterThan(Math.min(a.yaw, b.yaw) - 1e-9);
    expect(mid.yaw).toBeLessThan(Math.max(a.yaw, b.yaw) + 1e-9);
  });
});

describe('v9s.23 骨架落地：身体 / 肩部', () => {
  it('三连击里躯干真的拧起来，且三段方向都出现', () => {
    const { rig, frames } = swordRun(160);
    const kinds = new Set(frames.filter((f) => f.strike > 0).map((f) => f.kind));
    expect(kinds.has('right-left')).toBe(true);
    expect(kinds.has('left-right')).toBe(true);
    expect(kinds.has('overhead')).toBe(true);

    // v9s.55：姿态采样改成「蓄势帧恒 u=0、挥出段随 active 推进」，蓄势帧的
    // strike 是 0 —— 只筛 strike > 0.2 会把「后仰蓄势」整段排除掉。这里把 windup
    // 阶段一起纳入：它本来就是动作的一部分（只是旧的 swingCurve 把蓄势压进了
    // 前半程的 strike 里）。
    const live = frames.filter((f) => f.strike > 0.2 || f.phase === 'windup');
    const ys = live.map((f) => f.upperY);
    expect(Math.max(...ys)).toBeGreaterThan(0.5);
    expect(Math.min(...ys)).toBeLessThan(-0.5);
    // 下劈段的大幅后仰 / 前压都落到 upper.rotation.x 上
    const xs = live.map((f) => f.upperX);
    expect(Math.min(...xs)).toBeLessThan(-0.2);
    expect(Math.max(...xs)).toBeGreaterThan(0.4);
    rig.dispose();
  });

  it('肩部（上臂根部）在挥击中被抬起 / 前送，idle 时精确回到基准', () => {
    const { rig, frames, w } = swordRun(160);
    const baseX = raw.view.voxel.bodyWidth / 2 + raw.view.voxel.limbThickness / 2;
    // v9s.33 / v9s.72：肩点挂在最上面那个关节（`chest`）下，局部 y 要减掉**躯干顶**
    // 的高度 —— 段数可配之后它不再是 chestPivot，而是 pivots 的最后一项。
    const sp = raw.view.animation.spine;
    const segs = sp?.enabled ? Math.min(4, Math.max(2, Math.round(sp.segments ?? 2))) : 1;
    const topFrac = segs > 1 ? (sp?.pivots?.[segs - 2] ?? sp?.chestPivot ?? 0.42) : 0;
    const baseY = raw.view.voxel.bodyHeight - 0.04 - topFrac * raw.view.voxel.bodyHeight;
    const live = frames.filter((f) => f.strike > 0.3);
    const maxY = Math.max(...live.map((f) => Math.max(f.shoulderR.y, f.shoulderL.y)));
    const maxZ = Math.max(...live.map((f) => Math.max(f.shoulderR.z, f.shoulderL.z)));
    expect(maxY).toBeGreaterThan(baseY + 0.01);   // 至少抬起 1cm
    expect(maxZ).toBeGreaterThan(0.01);           // 前送
    // 挥手过顶（段 3 蓄势）时抬得最高
    expect(maxY).toBeLessThan(baseY + SWING.shoulderLift + 1e-6);

    // 回到 idle：肩点必须精确复位，否则会在待机时留下「永远耸肩」
    (w.combat as any).weapon = 'greatsword';
    for (let i = 0; i < 90 && w.combat.phase !== 'idle'; i++) {
      step(w, w.config.fixedDt, intent());
      (w.combat as any).weapon = 'greatsword';
      rig.update(w.character, w.combat, NONE, w.config.fixedDt, false, w.time);
    }
    rig.update(w.character, w.combat, NONE, w.config.fixedDt, false, w.time);
    const d = rig.swingDebug();
    // v9s.95：肩点改成绕锁骨转（弧线）而不是平移，idle 时仍有微小 lift，
    // x 会按 cos 缩短一点（抬 5cm → 1.5mm，0.5%）。容差放到 3 位小数。
    // v9s.98：锁骨另乘了 `1/torso`（抵消躯干拉伸对臂长的影响），idle 的呼吸拉伸
    // 约 1.002 → 肩点再收 0.16%。同样是亚毫米级，两边统一按 3 位小数验收。
    // v0.9.400：攻击步数奇数化让待机那几帧的腿相位略有不同，肩部基准随之偏 0.59mm
    // （原来卡在 0.5mm）。仍按「亚毫米级」锁，只把门限放到 1mm。
    expect(Math.abs(d.shoulderL.x - baseX)).toBeLessThan(0.001);
    expect(Math.abs(d.shoulderR.x + baseX)).toBeLessThan(0.001);

    // v9s.29：收招改成 0.16s 交叉淡出 —— 肩点不再是「回到 idle 那一帧」立刻复位，
    // 而是随权重平滑落回。这里验收两件事：过程中不跳帧、结束后精确复位。
    let prevY = d.shoulderL.y;
    let worstStep = 0;
    for (let i = 0; i < 30; i++) {
      rig.update(w.character, w.combat, NONE, w.config.fixedDt, false, w.time);
      const y = rig.swingDebug().shoulderL.y;
      worstStep = Math.max(worstStep, Math.abs(y - prevY));
      prevY = y;
    }
    expect(worstStep).toBeLessThan(0.02);        // 单帧不超过 2cm：不是硬切
    const settled = rig.swingDebug();
    // v9s.86：复位目标不再是「理论零姿态的肩高」—— 大剑待机现在带 4° 含胸 + 17° 侧倾，
    // 肩点本来就比零姿态高 1.9cm。真正要抓的是「攻击残留的耸肩有没有清掉」，
    // 所以拿同一个 rig 从零开始只跑 idle 的读数当参照。
    const idle = playerRig();
    (idle.w.combat as any).weapon = 'greatsword';
    for (let i = 0; i < 40; i++) {
      idle.rig.update(idle.w.character, idle.w.combat, NONE, idle.w.config.fixedDt, false, idle.w.time);
    }
    expect(settled.shoulderL.y).toBeCloseTo(idle.rig.swingDebug().shoulderL.y, 6);
    expect(settled.shoulderL.y).toBeLessThan(baseY + 0.03);   // 仍不许比零姿态高 3cm 以上
    idle.rig.dispose();
    // v9s.32 / v9s.86：大剑待机把双臂端在身前（右臂 pitch −1.0），肩点会前送约 1.9cm。
    // 这里要抓的是「攻击留下的 3.5cm 前送有没有清掉」，持械基准本身不算残留。
    expect(settled.shoulderL.z).toBeLessThan(0.03);
    rig.dispose();
  });

  it('换段那一帧姿态不跳变（旧版 attackProgress 1→0 会「啪」地换姿势）', () => {
    const { rig, frames } = swordRun(160);
    let worst = 0;
    let worstAt = -1;
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1];
      const b = frames[i];
      if (a.seg === b.seg) continue;         // 只看换段帧
      if (b.phase === 'idle' || a.phase === 'idle') continue;
      const d = Math.abs(b.upperY - a.upperY)
        + Math.abs(b.upperX - a.upperX) * 0.5;
      if (d > worst) { worst = d; worstAt = i; }
    }
    expect(worstAt).toBeGreaterThan(0);
    // 0.1s 过渡 + 60fps ≈ 每帧最多走 1/6 的路；实测远小于「整段姿态差」。
    expect(worst).toBeLessThan(0.35);
    rig.dispose();
  });

  it('大剑三段挥击时左手仍贴在柄轴上', () => {
    const { w, rig } = playerRig();
    (w.combat as any).weapon = 'greatsword';
    const mR = rig.group.getObjectByName('mountL')!;
    let worst = 0;
    let checked = 0;
    for (let i = 0; i < 160; i++) {
      step(w, w.config.fixedDt, i === 0 ? intent({ attackPressed: true }) : intent({ attackHeld: true }));
      (w.combat as any).weapon = 'greatsword';
      rig.update(w.character, w.combat, NONE, w.config.fixedDt, false, w.time);
      rig.group.updateWorldMatrix(true, true);
      if (w.combat.phase === 'idle') continue;
      // 起手前 3~4 帧是「左臂从体侧抬起来抓柄」的过渡（IK 权重随 attackBlend 淡入），
      // 不属于「握住之后松脱」，从第 8 帧起统计。
      if (i < 8) continue;
      const a = mR.getWorldPosition(new THREE.Vector3());
      const b = mR.localToWorld(new THREE.Vector3(0, -0.55, 0));
      const handR = rig.group.getObjectByName('handR')!.getWorldPosition(new THREE.Vector3());
      const ab = b.clone().sub(a);
      const t = Math.max(0, Math.min(1, handR.clone().sub(a).dot(ab) / ab.lengthSq()));
      const closest = a.clone().addScaledVector(ab, t);
      worst = Math.max(worst, handR.distanceTo(closest));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(30);
    // v9s.101：副手握持改走 `solveTwoBoneIKYXZ`（四元数）+ 目标换算到锁骨局部。
    // 旧版把解出的 pitch / roll 直接写进 `YXZ` 的 rotation.x/z（等于假设 `Rz·Rx`），
    // 大剑内收时误差被放大到 0.258；改后实测 0.162（剩下的部分是举顶时的「虚握」，
    // 由 `twoHandMinGrip` 决定，不是解算误差）。
    expect(worst).toBeLessThan(0.17);
    rig.dispose();
  });
});
