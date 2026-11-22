/**
 * v0.9.383 · **倾斜的轴只有一个**（用户 2026-11-20）。
 *
 * ## 用户的原话
 *
 * 「lean 的轴不应该拆前后和左右，应该是统一的，我拖着角色朝向转轮盘，角色只有前后倾斜，
 * 看起来很不合理，如果在绕圈，头应该是在绕同心圆的一个小圈，哪怕角色是在边绕圈边自转。」
 *
 * ## 拆成三条可验的性质
 *
 * | # | 性质 | 旧实现 |
 * | --- | --- | --- |
 * | 1 | 倾斜矢量 = 世界矢量在身体两轴上的**正交投影**（模长与 yaw 无关） | 前向投影 + 标量转向率 |
 * | 2 | 速度不变、只转朝向 → 倾角**绕着转**（前倾变侧倾），模长不掉 | 前倾掉到 0、侧倾不动 |
 * | 3 | 匀速绕圈 → 侧倾持续同号（向心加速度指向圆心） | 同（靠 `turnRate×speed` 巧合成立） |
 *
 * 第 1 条是纯函数，第 2 / 3 条必须跑骨架 —— 它们测的是「真实剧本里两条链路有没有对齐」。
 *
 * ## 第 2 条为什么这么造
 *
 * 线上 `bodyYaw` 追 `facing`（摇杆方向），速度由物理积分，两者之间天然有滞后 ——
 * 摇杆一甩，朝向 50ms 转到位、速度要 0.2s 才跟上。这段时间就是「朝向与速度不一致」。
 * 测试直接写 `bodyYaw` 是把这段滞后放到最大（90°），用来量「倾斜有没有跟着转」。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { leanAxes } from '../src/presentation/anim/lean-axis';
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

describe('倾斜的轴 · 投影', () => {
  it('yaw = 0：前向 +Z、右向 +X', () => {
    const f = leanAxes(0, 1, 0);
    expect(f.along).toBeCloseTo(1, 12);
    expect(f.lat).toBeCloseTo(0, 12);
    const r = leanAxes(1, 0, 0);
    expect(Math.abs(r.along)).toBe(0);
    expect(r.lat).toBeCloseTo(1, 12);
  });

  it('yaw = 90°：前向 +X、右向 −Z', () => {
    const f = leanAxes(1, 0, Math.PI / 2);
    expect(f.along).toBeCloseTo(1, 12);
    expect(f.lat).toBeCloseTo(0, 12);
    // 世界 +Z 在「朝 +X」的身体里是**左**边 → lat = −1
    const l = leanAxes(0, 1, Math.PI / 2);
    expect(Math.abs(l.along)).toBeLessThan(1e-9);
    expect(l.lat).toBeCloseTo(-1, 12);
    const r = leanAxes(0, -1, Math.PI / 2);
    expect(r.lat).toBeCloseTo(1, 12);
  });

  it('模长与朝向无关（正交投影，旋转不改变长度）', () => {
    for (let deg = 0; deg < 360; deg += 7) {
      const yaw = (deg * Math.PI) / 180;
      const a = leanAxes(2.5, -1.75, yaw);
      expect(Math.hypot(a.along, a.lat)).toBeCloseTo(Math.hypot(2.5, -1.75), 12);
    }
  });
});

type Sample = {
  /** 体态随速度（posture 层）在躯干两轴上的分量 */
  pitch: number; side: number; mod: number;
  /** 惯性层（`1.5 lean`）的侧倾总量 */
  leanSide: number; cohesion: number;
};

function capture(
  frames: number,
  drive: (i: number) => Record<string, unknown>,
  after?: (c: { bodyYaw: number; velocity: { x: number; z: number } }, i: number) => void,
): Sample[] {
  const w = makeWorld();
  w.modules.gaze = false;
  w.config.turnInPlace.enabled = false;
  const rig = makeRig();
  const stage = mountRig(rig as unknown as { group: THREE.Object3D });
  const out: Sample[] = [];
  for (let i = 0; i < frames; i++) {
    run(w, 1, intent(drive(i) as never));
    after?.(w.character, i);
    stage.place(w.character);
    rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
      false, w.time, w.playerLink, w.turnInPlace);
    stage.update();
    const p = rig.speedPostureDebug();
    const l = rig.lean();
    out.push({
      pitch: p.pitch * DEG,
      side: p.side * DEG,
      mod: Math.hypot(p.pitch * DEG, p.side * DEG),
      leanSide: l.side * DEG,
      cohesion: l.cohesion,
    });
  }
  rig.dispose();
  return out;
}

describe('倾斜的轴 · 体态随速度', () => {
  const WARM = 70;

  it('速度不变、只把朝向转 90° → 倾角向量跟着转，模长不掉', () => {
    const rows = capture(120, () => ({ moveZ: 1 }), (c, i) => {
      if (i < WARM) return;
      // 世界速度固定 +Z；朝向每帧 +3°，30 帧转 90°
      c.bodyYaw = Math.min(90, (i - WARM) * 3) * (Math.PI / 180);
      c.velocity.x = 0;
      c.velocity.z = 3.8;
    });
    const forward = rows[WARM - 1];          // yaw = 0
    const side = rows[WARM + 30];            // yaw = 90°
    expect(forward.pitch, '起始应是纯前倾').toBeGreaterThan(3);
    expect(side.side, '转到 90° 后应变成纯侧倾').toBeGreaterThan(3);
    // 模长守恒：±8%。旧实现这一步会掉到 0（前倾归零、侧倾恒 0）
    const ratio = side.mod / forward.mod;
    expect(ratio, `模长 ${side.mod.toFixed(2)}° / ${forward.mod.toFixed(2)}° = ${ratio.toFixed(2)}` +
      '，应在 1 附近（旧实现 → 0）').toBeGreaterThan(0.92);
    expect(ratio).toBeLessThan(1.08);
  });

  it('匀速绕圈 → 侧倾持续同号且接近上限（向心加速度在右侧）', () => {
    const rows = capture(150, (i) => {
      const a = (i * 1.5 * Math.PI) / 180;
      return { moveX: Math.sin(a), moveZ: Math.cos(a) };
    }).slice(40);
    const meanSide = rows.reduce((s, r) => s + r.leanSide, 0) / rows.length;
    // 每帧 +1.5° 是右转（yaw 增加），向心加速度指向右侧 → `lat > 0` → 侧倾为负
    expect(meanSide, `绕圈的平均 leanSide ${meanSide.toFixed(2)}°（应 < −6）`).toBeLessThan(-6);
    const minSide = Math.min(...rows.map((r) => r.leanSide));
    const maxSide = Math.max(...rows.map((r) => r.leanSide));
    expect(minSide * maxSide, '整段应同号（不能来回摆）').toBeGreaterThan(0);
    // 稳态段应该已经「一根杆」（共线度 = 持续一个方向的转动）
    const meanK = rows.reduce((s, r) => s + r.cohesion, 0) / rows.length;
    expect(meanK, `绕圈的共线度 ${meanK.toFixed(2)}（应 > 0.6）`).toBeGreaterThan(0.6);
  });
});
