/**
 * v0.9.393 · 骨链投影层（`pose-frames.ts`）的数学正确性 + 「只读」守卫。
 *
 * 两层测试分开：
 * 1. **纯函数** `chainFrameOf` —— 用构造好的三点验证 `reach / bend / pole / twist`
 *    的语义。这些是数据格式的地基，算错一位就会让「读数是 0.99 还是 1.02」这类
 *    判断全错，而且肉眼看截图看不出来。
 * 2. **只读性** —— `chainFramesDebug()` 调用前后，整棵骨架树的局部变换必须逐位不变。
 *    它是诊断函数，一旦偷偷写骨骼，就会变成「打开调试日志改变游戏行为」。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { chainFrameOf } from '../src/presentation/pose-frames';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import { mountRig } from './rig-stage';

const NEG_Y = new THREE.Vector3(0, -1, 0);
const NEG_Z = new THREE.Vector3(0, 0, -1);

const P = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const Q = (x = 0, y = 0, z = 0, w = 1) => new THREE.Quaternion(x, y, z, w);
const deg = (r: number) => r * 180 / Math.PI;

describe('chainFrameOf：四点投影的语义', () => {
  it('直链：reach 1、bend 0、twist 0', () => {
    // 根在原点、关节在中点、末端在 1m 下方 —— 完全伸直
    const f = chainFrameOf('chest', P(0, 0, 0), P(0, -0.5, 0), P(0, -1, 0), Q(), 1, NEG_Y);
    expect(f.reach).toBeCloseTo(1, 6);
    expect(f.dist).toBeCloseTo(1, 6);
    expect(f.bend).toBeCloseTo(0, 6);
    expect(f.twist).toBeCloseTo(0, 6);
    expect(f.dir[1]).toBeCloseTo(-1, 6);
  });

  it('90° 折叠：bend ≈ π/2、reach ≈ √2/2', () => {
    // 关节在 (0,−0.5,0)，末端再往 −X 走 0.5：两段各 0.5m、内角 90°
    const f = chainFrameOf('chest', P(0, 0, 0), P(0, -0.5, 0), P(-0.5, -0.5, 0), Q(), 1, NEG_Y);
    expect(deg(f.bend)).toBeCloseTo(90, 4);
    expect(f.reach).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('reach 用**静止**骨长作分母，拉伸单独记', () => {
    // 静止 1m、实时 1.2m、末端在 1.2m 处 → reach 1.2、stretch 1.2
    const f = chainFrameOf(
      'chest', P(0, 0, 0), P(0, -0.6, 0), P(0, -1.2, 0), Q(), 1, NEG_Y, 1.2,
    );
    expect(f.reach).toBeCloseTo(1.2, 6);
    expect(f.stretch).toBeCloseTo(1.2, 6);
  });

  it('pole 朝后时 poleAngle ≈ 0（肘的自然姿态）', () => {
    // 根 (0,0,0)、末端 (0,−0.8,0)、关节 (0,−0.4,−0.2) —— 关节凸向 −Z
    const f = chainFrameOf('chest', P(0, 0, 0), P(0, -0.4, -0.2), P(0, -0.8, 0), Q(), 1, NEG_Y, 1, NEG_Z);
    expect(deg(f.poleAngle)).toBeCloseTo(0, 3);
    expect(f.pole[2]).toBeCloseTo(-1, 3);
  });

  it('pole 侧偏 90° 时 poleAngle ≈ ±π/2', () => {
    // 关节凸向 −X，基准 −Z → 夹角 90°
    const f = chainFrameOf('chest', P(0, 0, 0), P(-0.2, -0.4, 0), P(0, -0.8, 0), Q(), 1, NEG_Y, 1, NEG_Z);
    expect(Math.abs(deg(f.poleAngle))).toBeCloseTo(90, 3);
  });

  it('链打直时 pole 不产生 NaN（退化保护）', () => {
    const f = chainFrameOf('chest', P(0, 0, 0), P(0, -0.5, 0), P(0, -1, 0), Q(), 1, NEG_Y, 1, NEG_Z);
    expect(f.pole.every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(f.poleAngle)).toBe(true);
    expect(f.poleDegenerate).toBe(true);
  });

  it('twist 就是末端绕自身长轴的转（0.5 rad）', () => {
    // 末端朝向 = 绕 −Y 轴转 0.5
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, -1, 0), 0.5);
    const f = chainFrameOf('chest', P(0, 0, 0), P(0, -0.5, 0), P(0, -1, 0), q, 1, NEG_Y);
    expect(f.twist).toBeCloseTo(0.5, 4);
  });

  it('twist 折叠在 ±π 内', () => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, -1, 0), Math.PI * 1.9);
    const f = chainFrameOf('chest', P(0, 0, 0), P(0, -0.5, 0), P(0, -1, 0), q, 1, NEG_Y);
    expect(Math.abs(f.twist)).toBeLessThanOrEqual(Math.PI + 1e-9);
    expect(f.twist).toBeCloseTo(-Math.PI * 0.1, 4);
  });
});

/**
 * 多段链的 `bend` 口径（v0.9.396）。
 *
 * 背景：躯干是 3 段脊柱，被当成两段算过四个版本。旧读数把受击段（真实弯折 ~89°）
 * 读成 8.9° —— 差 10 倍，而肉眼看截图看不出「这个数字少了十倍」。
 */
describe('chainFrameOf：多段链的 bend', () => {
  /** 等长等角圆弧三点：总转角 `theta`、总弧长 `sTotal`，向 +X 弯 */
  const arc = (theta: number, sTotal: number) => {
    const R = sTotal / theta;
    return {
      root: P(0, 0, 0),
      mid: P(R - R * Math.cos(theta / 2), R * Math.sin(theta / 2), 0),
      end: P(R - R * Math.cos(theta), R * Math.sin(theta), 0),
      s: sTotal,
    };
  };

  it('60° 圆弧：bend 就是总转角 60°（三段口径）', () => {
    const c = arc(Math.PI / 3, 0.3);
    const f = chainFrameOf('model', c.root, c.mid, c.end, Q(), c.s, NEG_Y, c.s, NEG_Z, 3);
    expect(deg(f.bend)).toBeCloseTo(60, 3);
    expect(f.segments).toBe(3);
    // 弦长 / 弧长 = sin(x)/x 的解析解
    expect(f.reach).toBeCloseTo(Math.sin(Math.PI / 6) / (Math.PI / 6), 6);
  });

  it('同样三点按两段算会给出另一个数 —— 口径必须显式', () => {
    const c = arc(Math.PI / 3, 0.3);
    const two = chainFrameOf('model', c.root, c.mid, c.end, Q(), c.s, NEG_Y, c.s, NEG_Z, 2);
    const three = chainFrameOf('model', c.root, c.mid, c.end, Q(), c.s, NEG_Y, c.s, NEG_Z, 3);
    // 同一个几何：折线公式（两段）与圆弧反解（三段）不相等，差 5° 以上
    expect(Math.abs(deg(two.bend) - deg(three.bend))).toBeGreaterThan(5);
    expect(two.segments).toBe(2);
  });

  it('四段与三段对同一条圆弧给出同一个总转角（与段数无关）', () => {
    const c = arc(Math.PI / 2, 0.4);
    const a = chainFrameOf('model', c.root, c.mid, c.end, Q(), c.s, NEG_Y, c.s, NEG_Z, 3);
    const b = chainFrameOf('model', c.root, c.mid, c.end, Q(), c.s, NEG_Y, c.s, NEG_Z, 4);
    expect(deg(a.bend)).toBeCloseTo(90, 3);
    expect(deg(b.bend)).toBeCloseTo(90, 3);
  });

  it('伸直时 bend 0；完全折叠时趋近 π', () => {
    const straight = chainFrameOf('model', P(0, 0, 0), P(0, 0.5, 0), P(0, 1, 0), Q(), 1, NEG_Y, 1, NEG_Z, 3);
    expect(deg(straight.bend)).toBeLessThan(1e-6);
    // 首尾重合（弧长 1 m、弦长 → 0）≈ 折成整圈
    const folded = chainFrameOf('model', P(0, 0, 0), P(0, 0.3, 0), P(0, 0, 0), Q(), 1, NEG_Y, 1, NEG_Z, 3);
    expect(deg(folded.bend)).toBeGreaterThan(170);
  });
});

describe('chainFramesDebug：只读 + 量纲', () => {
  const makeRig = () => createVoxelRig(
    CONFIG.view.voxel, CONFIG.view.colors, makeWorld().config.moveSpeed,
    CONFIG.view.orientation, CONFIG.view.gait, CONFIG.view.weaponMount,
    CONFIG.view.lean, CONFIG.view.hurt, CONFIG.view.animation, CONFIG.view.ik,
    CONFIG.view.links, CONFIG.view.weaponWrist, CONFIG.view.balance,
    traitsTable(CONFIG.core.combat),
  ) as unknown as Record<string, any>;

  const treeOf = (root: THREE.Object3D): string => {
    const out: string[] = [];
    root.traverse((o) => {
      const p = o.position; const q = o.quaternion; const s = o.scale;
      out.push(`${o.name}:${p.x},${p.y},${p.z}/${q.x},${q.y},${q.z},${q.w}/${s.x},${s.y},${s.z}`);
    });
    return out.join('|');
  };

  it('调用前后骨架逐位不变（诊断不许写骨骼）', () => {
    const w = makeWorld();
    const rig = makeRig();
    const stage = mountRig(rig as never);
    stage.place(w.character);
    stage.update();
    for (let i = 0; i < 40; i++) {
      run(w, 1, intent(i > 20 ? { moveZ: 1, attackPressed: true } : { moveZ: 1 }));
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt, false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
    }
    const before = treeOf(rig.group);
    const beforeWorld = rig.group.matrixWorld.elements.slice();
    rig.chainFramesDebug();
    const after = treeOf(rig.group);
    const afterWorld = rig.group.matrixWorld.elements.slice();
    expect(after).toBe(before);
    expect(afterWorld).toEqual(beforeWorld);
    rig.dispose();
  });

  it('五条链的量都在物理区间内', () => {
    const w = makeWorld();
    const rig = makeRig();
    const stage = mountRig(rig as never);
    stage.place(w.character);
    stage.update();
    const keys = ['armR', 'armL', 'legR', 'legL', 'torso'] as const;
    for (let i = 0; i < 120; i++) {
      run(w, 1, intent(i > 60 ? { moveZ: 1, attackHeld: true } : { moveZ: 1 }));
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt, false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
      const cf = rig.chainFramesDebug();
      for (const k of keys) {
        const c = cf[k];
        for (const v of [c.reach, c.dist, c.span, c.stretch, c.bend, c.poleAngle, c.twist]) {
          expect(Number.isFinite(v)).toBe(true);
        }
        expect(c.reach).toBeGreaterThan(0.2);
        expect(c.reach).toBeLessThan(1.7);   // `limb-stretch` 上限 1.6
        expect(c.stretch).toBeGreaterThan(0.5);
        expect(c.stretch).toBeLessThan(1.7);
        expect(c.bend).toBeGreaterThanOrEqual(0);
        expect(c.bend).toBeLessThanOrEqual(Math.PI + 1e-9);
        expect(Math.abs(c.twist)).toBeLessThanOrEqual(Math.PI + 1e-9);
        expect(Math.abs(c.poleAngle)).toBeLessThanOrEqual(Math.PI + 1e-9);
        // dir 必须是单位向量
        expect(Math.hypot(...c.dir)).toBeCloseTo(1, 5);
        // pole 同理（除非打直退化，仍然归一化过）
        expect(Math.hypot(...c.pole)).toBeCloseTo(1, 5);
      }
    }
    rig.dispose();
  });

  it('躯干的 segments 与脊柱实际段数一致（口径不能默认 2）', () => {
    // v0.9.396：`bend` 的算法随段数变 —— 2 段走余弦定理、≥3 段走圆弧反解。
    // 躯干是 3 段脊柱，如果这里漏传 `segments`，一条真实弯到 89° 的脊柱会被读成 8.9°。
    const w = makeWorld();
    const rig = makeRig();
    const stage = mountRig(rig as never);
    stage.place(w.character);
    stage.update();
    run(w, 1, intent({ moveZ: 1 }));
    stage.place(w.character);
    rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt, false, w.time, w.playerLink, w.turnInPlace);
    stage.update();
    const cf = rig.chainFramesDebug();
    const sd = rig.spineDebug();
    expect(sd).not.toBeNull();
    expect(cf.torso.segments).toBe(sd.segments);
    expect(cf.torso.segments).toBeGreaterThanOrEqual(2);
    // 两骨链固定 2 段
    expect(cf.armR.segments).toBe(2);
    expect(cf.legL.segments).toBe(2);
    rig.dispose();
  });

  it('腿的 poleAngle 在自然姿态下接近 0（膝凸向前 = +Z 基准）', () => {
    const w = makeWorld();
    const rig = makeRig();
    const stage = mountRig(rig as never);
    stage.place(w.character);
    stage.update();
    // 待机 30 帧：腿微屈，膝的凸向应当稳定在身前
    for (let i = 0; i < 30; i++) {
      run(w, 1, intent({}));
      stage.place(w.character);
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt, false, w.time, w.playerLink, w.turnInPlace);
      stage.update();
    }
    const cf = rig.chainFramesDebug();
    expect(Math.abs(deg(cf.legR.poleAngle))).toBeLessThan(25);
    expect(Math.abs(deg(cf.legL.poleAngle))).toBeLessThan(25);
    rig.dispose();
  });
});
