import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { createFootPlant } from '../src/presentation/foot-plant';
import type { FootPlantInput, Vec3Like } from '../src/presentation/foot-plant';
import { makeWorld, intent, place } from './helpers';
import { step } from '../src/core';
import { rigNodes } from './rig-nodes';
import type { AppConfig } from '../src/core';

/**
 * v9s.173 · 移动时「脚被拉扯」的两刀（用户反馈原文）：
 *
 *  > 「移动时有时候后退会被拉扯，要不加一个限制 IK 修正限制在一定偏移内，超过了就随他滑吧」
 *
 *  1. **权重不许上跳**。`plantW` 以前是 `fade * (level > 1e-3 ? level : 1)` —— 角差衰减到 0
 *     的那一帧，乘子从 0.0x 跳成 1，权重一帧从 0.01 涨到 0.86，而锚点还在 0.34m 外，
 *     脚就跟着被一帧拽过去（实测走 / 退 / 侧移都能撞出 286~383mm 的单帧位移）。
 *  2. **修正上限** `maxCorrectionM`。支撑脚的目标离真实脚位超过它就截断：钉地少一点、
 *     多一点滑，腿不会被拽直。用户的原话就是「超过就随他滑」。
 *
 * 两刀各测各的：①在 rig 上量（只有那里知道脚到底在哪），②在纯函数层量（能精确构造
 * 「锚点在 0.5m 外」这种局面）。
 */

const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;

const g = globalThis as { document?: unknown };
if (!g.document) {
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
}

const DT = 1 / 60;

/* ------------------------------------------------------------------ ② 纯函数：修正上限 */

type Foot = { x: number; y: number; z: number };

const hipsAt = (dz: number): Vec3Like[] => [
  { x: 0, y: 0.7, z: dz },
  { x: 0, y: 0.7, z: dz },
];
const feetAt = (dz: number): Vec3Like[] => [
  { x: 0, y: 0, z: 0.1 + dz },
  { x: 0, y: 0, z: -0.1 + dz },
];

/** 沿 +Z 走 3 m/s、下盘朝 −Z（角差 180° → 满权重），相位 0 = 左脚刚进支撑相 */
function input(over: Partial<FootPlantInput> = {}): FootPlantInput {
  return {
    dt: DT, phase: 0, stride: 0.9, vx: 0, vz: 3, grounded: true,
    gaitYaw: Math.PI, combatPoseW: 0, reachRatio: 0.25, stopProgress: -1, cfg: {},
    ...over,
  };
}

describe('v9s173 修正上限（纯函数层）', () => {
  /** 走到「锚点已经钉住、身体却前移 0.5m」的那一帧，返回支撑脚目标的偏移量。 */
  function pinch(cap: number | undefined): { off: number; slip: number; slipMax: number } {
    const f = createFootPlant();
    // 站稳并进支撑相（锚点 = 脚位）
    for (let i = 0; i < 14; i++) f.update(input({ phase: 0.05 * i }), feetAt(0), hipsAt(0));
    // 急停 / 被推：脚还在原地，髋一帧跑出 0.5m（相位仍钉在支撑相）
    const res = f.update(
      input({ phase: 0.75, cfg: cap === undefined ? {} : { maxCorrectionM: cap } }),
      feetAt(0.5), hipsAt(0.5),
    );
    const off = Math.hypot(res.targets[0].x - feetAt(0.5)[0].x, res.targets[0].z - feetAt(0.5)[0].z);
    return { off, slip: res.slipCount, slipMax: res.slipMax };
  }

  it('不设上限：目标就是锚点，离脚 0.5m（旧行为）', () => {
    const r = pinch(undefined);
    expect(r.off).toBeGreaterThan(0.3);
    expect(r.slip).toBe(0);
  });

  it('设了上限：目标被截在 0.12m 以内，并记一次 slip', () => {
    const r = pinch(0.12);
    expect(r.off).toBeLessThan(0.121);
    expect(r.slip).toBe(1);
    // 诊断记的是**截断前**的偏移，用来判断「到底被拽多远」
    expect(r.slipMax).toBeGreaterThan(0.3);
  });

  it('上限不碰空中的脚：脚还在 20cm 高时，目标照样指到锚点', () => {
    // 摆动脚 / 抬脚收步都是「脚本来就不在地上」，截断它只会让步幅变短 —— 不许截。
    const f = createFootPlant();
    for (let i = 0; i < 14; i++) {
      f.update(input({ phase: 0.05 * i, cfg: { maxCorrectionM: 0.12 } }), feetAt(0), hipsAt(0));
    }
    // 脚在空中、且已经甩到锚点前方 0.3m（正是摆动相的样子）
    const air: Vec3Like[] = [
      { x: 0, y: 0.2, z: 0.4 },
      { x: 0, y: 0.2, z: 0.2 },
    ];
    const r = f.update(input({ phase: 0.75, cfg: { maxCorrectionM: 0.12 } }), air, hipsAt(0));
    const off = Math.hypot(r.targets[0].x - air[0].x, r.targets[0].z - air[0].z);
    expect(r.slipCount, '空中的脚被截断了').toBe(0);
    expect(off, '空中的脚目标被拉回来了').toBeGreaterThan(0.25);
  });
});

/* ------------------------------------------------------------------ ① rig：权重不上跳 */

const NONE = {
  lastAt: -1e9, type: 'none', timer: 0, duration: 0,
  dirX: 0, dirZ: 0, knockX: 0, knockZ: 0,
} as const;

function build(maxCorrectionM?: number) {
  const w = makeWorld();
  // 一块大地板 + 放大的边界：走到墙根被夹住，读数里就成了「脚瞬移」
  w.boxes.length = 0;
  w.boxes.push({
    id: 'test-ground', kind: 'ground',
    minX: -100, maxX: 100, minY: -1, maxY: 0, minZ: -100, maxZ: 100,
  });
  w.config.worldBounds = { minX: -90, maxX: 90, minZ: -90, maxZ: 90 };
  place(w, 0, 0);
  const ik = {
    ...raw.view.ik,
    enabled: true,
    footSwing: {
      ...raw.view.ik.footSwing,
      ...(maxCorrectionM === undefined ? {} : { maxCorrectionM }),
    },
  };
  const rig = createVoxelRig(
    raw.view.voxel, raw.view.colors, w.config.moveSpeed, raw.view.orientation,
    raw.view.gait, raw.view.weaponMount, raw.view.lean, raw.view.hurt,
    raw.view.animation, ik,
  );
  return { w, rig };
}

function tip(rig: ReturnType<typeof createVoxelRig>, side: 'L' | 'R'): THREE.Vector3 {
  const n = rigNodes(rig);
  const hip = side === 'L' ? n.hipL : n.hipR;
  const o = hip.getObjectByName('footTip' + side) ?? hip;
  return o.getWorldPosition(new THREE.Vector3());
}

type Row = {
  step: [number, number];
  y: [number, number];
  w: [number, number];
  dW: number;
  slip: number;
  ikErr: number;
  sp: number;
};

/**
 * 逐帧驱动。`plan` 每项 (moveX, moveZ, 朝向 | null, 帧数)：朝向 null = 交给 Core 自己转，
 * 给数字 = 钉死（「面朝别处移动」的真实形状：锁定敌人时的侧移 / 后退）。
 */
function drive(
  maxCorrectionM: number | undefined,
  plan: Array<[number, number, number | null, number]>,
): Row[] {
  const { w, rig } = build(maxCorrectionM);
  let prev = [tip(rig, 'L'), tip(rig, 'R')];
  let prevW: [number, number] = [0, 0];
  const rows: Row[] = [];
  const tick = (mx: number, mz: number, yaw: number | null) => {
    step(w, w.config.fixedDt, intent({ moveX: mx, moveZ: mz }));
    if (yaw !== null) w.character.bodyYaw = yaw;
    rig.update(w.character, w.combat, NONE as never, w.config.fixedDt, w.character.grounded, w.time);
    const now = [tip(rig, 'L'), tip(rig, 'R')];
    const dbg = rig.gaitDebug();
    const wNow: [number, number] = [dbg.plantWR, dbg.plantWL];
    rows.push({
      step: [now[0].distanceTo(prev[0]), now[1].distanceTo(prev[1])],
      y: [now[0].y, now[1].y],
      w: wNow,
      dW: Math.max(Math.abs(wNow[0] - prevW[0]), Math.abs(wNow[1] - prevW[1])),
      slip: dbg.footSlip,
      ikErr: dbg.ikErr,
      sp: dbg.speed,
    });
    prev = [now[0].clone(), now[1].clone()];
    prevW = wNow;
  };
  // 预热（rig 第一帧的姿态没有意义）。yaw 必须取 plan 的起始值：这几个 plan 用手写
  // `bodyYaw` 把朝向钉死，若从 0 预热、第一帧直接跳到 π，等于让身体瞬移 180° ——
  // 底盘会照规则落后 45°（实测 4 帧触发滑移截断），而那在真机上不可能发生
  // （Core 最快 260°/s，转 180° 要 0.7s）。
  for (let i = 0; i < 30; i++) tick(0, 0, plan[0][2]);
  rows.length = 0;
  for (const [mx, mz, yaw, n] of plan) for (let i = 0; i < n; i++) tick(mx, mz, yaw);
  return rows;
}

const mm = (v: number): string => `${(v * 1000).toFixed(0)}mm`;

describe('v9s173 起步 / 掉头时脚不被拽（rig 层）', () => {
  it('角差衰减到 0 时权重不上跳（脚不跟着被拽）', () => {
    // 旧写法 `fade * (level > 1e-3 ? level : 1)` 会在这时候把乘子换成 1：
    // 权重一帧从 0.01 涨到 0.86，脚被拽到 0.34m 外的锚点上。
    const f = createFootPlant();
    // 角差 ~14°：`ss(8, 28, deg)` 只在 0.3 上下 —— 这正是出问题的那段：
    // level 小、fade 早就吃到 1，于是「level 归零」那一帧乘子换成 1 就成了 0.3 → 1。
    for (let i = 0; i < 30; i++) {
      f.update(input({ phase: 0.1 * i, gaitYaw: 0.245 }), feetAt(0), hipsAt(0));
    }
    const before = f.result.weights[0];
    expect(before).toBeGreaterThan(0.1);
    expect(before).toBeLessThan(0.6);
    // 下盘在 2 帧内追上新方向：角差 14° → 0° → level 归零
    const a = f.update(input({ phase: 0.35, gaitYaw: 0.1 }), feetAt(0), hipsAt(0));
    const b = f.update(input({ phase: 0.4, gaitYaw: 0 }), feetAt(0), hipsAt(0));
    // 允许下降（淡出），**不许上升**
    expect(a.weights[0]).toBeLessThanOrEqual(before + 1e-9);
    expect(b.weights[0], 'level 归零那一帧权重反而涨了').toBeLessThanOrEqual(a.weights[0] + 1e-9);
    // 淡出被 fade 兜住：不会一帧就掉到 0（那会变成「一帧交还」，脚被甩回 FK）
    expect(b.weights[0]).toBeGreaterThan(0.05);
  });

  it('起步 / 掉头 / 边转边走：脚的单帧位移不超摆动量级', () => {
    const cases: Array<[string, Array<[number, number, number | null, number]>]> = [
      ['起步', [[0, -1, Math.PI, 80]]],
      ['掉头', [[0, -1, 0, 70], [0, 1, 0, 70]]],
      ['边转边走', [[1, 0, 0, 70], [1, 0, Math.PI, 70]]],
    ];
    for (const [name, plan] of cases) {
      const rows = drive(undefined, plan);
      // 4.2 m/s 时摆动脚最快约 0.18m/帧；被拽的帧会到 0.29~0.38m
      const maxStep = Math.max(...rows.map((r) => Math.max(r.step[0], r.step[1])));
      expect(maxStep, `${name}：单帧脚位移 ${mm(maxStep)}`).toBeLessThan(0.2);
    }
  });

  it('默认上限在正常移动里一次都不截断（不改变手感）', () => {
    // 直走不列：按设计本层对「朝移动方向直走」完全让位（`lowDeg` 以下不接管），
    // 那种情况下连目标都不出，谈不上截断。
    for (const [name, plan] of [
      ['直走', [[0, -1, Math.PI, 120]]],
      ['后退', [[0, -1, 0, 120]]],
      ['斜后退', [[1, -1, 0, 120]]],
    ] as Array<[string, Array<[number, number, number | null, number]>]>) {
      const rows = drive(undefined, plan);
      expect(rows.filter((r) => r.slip > 0).length, `${name}：默认上限也截断了`).toBe(0);
      // 空跑守卫：落脚 IK 真的接管过
      if (name !== '直走') {
        expect(rows.some((r) => r.w[0] > 0.5 || r.w[1] > 0.5), `${name}：落脚 IK 没接管`).toBe(true);
      }
      expect(Math.max(...rows.map((r) => r.ikErr)), `${name}：钉地残差`).toBeLessThan(0.05);
    }
  });
});
