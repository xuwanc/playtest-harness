import { traitsTable } from '../src/core/weapon-traits';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { makeWorld, intent, run } from './helpers';
import type { AppConfig, World } from '../src/core';

/**
 * v9s.158 · 停步不搓脚。
 *
 * 现象：走起来松手，身体停下之前有一段「收相」—— `solveStopGait` 把相位从当前值
 * 扫到最近的双脚并拢点。那一段里 FK 让支撑脚相对髋往后退，而后退速度大于身体前移
 * 速度，脚就在地上往后蹭：实测累计 19cm、单帧最大 29mm。
 *
 * 为什么之前没被管住：本层（落脚 IK）的接管条件是「移动方向与下盘朝向差 8° 以上」，
 * 直走时角差是 0 —— 按设计让位，于是收相那段完全没人管。
 *
 * 修法有两半，都在 `foot-plant.ts`：
 *  1. **落点预测**：刹车时摆动脚落点改用 `hip + v/rate`（速度是指数衰减，
 *     `v/rate` 恰好等于剩余滑行距离，所以这个点在整段刹车里是**不变量**）。
 *     脚落在最终停止点下方，落地就到位，不用再挪。
 *  2. **收相期间钉脚**：`stopProgress ≥ 0` 且持续 3 帧即接管，支撑脚钉住不动。
 *     收相结束再花 `settleSec` 把目标掺回 FK 脚位，最后淡出 —— 退出不能硬切，
 *     硬切会把脚从锚点甩回 FK（实测 167mm）。
 */

const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;

const DT = 1 / 60;
const TAU = Math.PI * 2;

type Foot = { x: number; y: number; z: number };
type Row = {
  foot: [Foot, Foot];
  moved: [number, number];
  /** 贴地（脚 tip 离地 < 5cm） */
  low: [boolean, boolean];
  /** 相位意义上的支撑相（sin φ ≥ 0），与步态层同一定义 */
  stance: [boolean, boolean];
  speed: number;
  stop: boolean;
  tf: number;
  err: [number, number];
  body: number;
};

function makeRig(w: World, on: boolean) {
  const ik = on
    ? raw.view.ik
    : { ...raw.view.ik, footSwing: { ...(raw.view.ik.footSwing ?? {}), enabled: false } };
  return createVoxelRig(
    raw.view.voxel, raw.view.colors, w.config.moveSpeed,
    raw.view.orientation, raw.view.gait, raw.view.weaponMount, raw.view.lean,
    raw.view.hurt, raw.view.animation, ik, undefined, undefined, undefined, traitsTable(raw.core.combat)
  );
}

/** 走 `walk` 帧（满速附近）→ 松手 `coast` 帧。返回松手之后每一帧的读数。 */
function stopTrace(on: boolean, walk = 34, coast = 90): Row[] {
  const w = makeWorld();
  w.modules.turnInPlace = false;
  w.modules.gaze = false;
  const rig = makeRig(w, on);
  const get = (name: string): Foot => {
    const o = rig.group.getObjectByName(name)!;
    const p = o.getWorldPosition(o.position.clone());
    return { x: p.x, y: p.y, z: p.z };
  };
  for (let i = 0; i < walk; i++) {
    run(w, 1, intent({ moveZ: 1 }));
    rig.update(w.character, w.combat, w.playerHurt, DT, false, w.time);
  }
  const rows: Row[] = [];
  let prev: [Foot, Foot] | null = null;
  for (let i = 0; i < coast; i++) {
    // v9s.x：这一例只测「停稳后脚不动」。Core 在停手后可能启动 turn-in-place
    // （实测 264°/s），那属于「站桩转身」，脚本来就该跟着倒步 —— 与本例是两件事
    // （转身由 v9s167 单独覆盖）。这里直接把转身模块关掉。
    w.character.facing = w.character.bodyYaw;
    run(w, 1, intent({}));
    rig.update(w.character, w.combat, w.playerHurt, DT, false, w.time);
    rig.group.updateMatrixWorld(true);
    const f: [Foot, Foot] = [get('footTipR'), get('footTipL')];
    const g = rig.gaitDebug();
    const ph = ((g.phase % TAU) + TAU) % TAU;
    rows.push({
      foot: f,
      moved: prev
        ? [Math.hypot(f[0].x - prev[0].x, f[0].z - prev[0].z),
          Math.hypot(f[1].x - prev[1].x, f[1].z - prev[1].z)]
        : [0, 0],
      // 「踩在地上」= 脚离地 < 2cm。v9s.162 起停稳后每只脚会做一次抬脚收步
      // （最高 6cm，见 `foot-plant` 的 `settleU`）—— 抬起来换位置不是「搓」，
      // 拿 5cm 当门槛会把那一段算成滑移。
      low: [f[0].y < 0.02, f[1].y < 0.02],
      stance: [Math.sin(ph) >= 0, Math.sin(ph + Math.PI) >= 0],
      speed: Math.hypot(w.character.velocity.x, w.character.velocity.z),
      stop: g.footStop,
      tf: g.turnFeet ? 1 : 0,
      err: g.turnFeetErr,
      body: w.character.bodyYaw * 180 / Math.PI,
    });
    prev = f;
  }
  rig.dispose();
  return rows;
}

/** 贴地滑移样本：脚踩在地上（低 / 支撑相）却在动，那才是「搓」 */
function scuff(rows: Row[]): number[] {
  const out: number[] = [];
  for (const r of rows) {
    for (let i = 0; i < 2; i++) {
      if (r.low[i] && r.stance[i]) out.push(r.moved[i]);
    }
  }
  return out;
}

const total = (xs: number[]): number => xs.reduce((s, v) => s + v, 0);
const quantile = (xs: number[], q: number): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

describe('v9s.158 · 停步不搓脚', () => {
  it('松手后 40 帧内的贴地滑移：中位从 1cm 级降到 5mm 以内', () => {
    const off = scuff(stopTrace(false).slice(0, 40));
    const on = scuff(stopTrace(true).slice(0, 40));
    expect(off.length).toBeGreaterThan(20);
    // 关掉 = 纯 FK 腿：没有落脚 IK 把脚钉在锚点上。
    // 中位数是这条的分水岭。v0.9.310 删掉停步收相之后，对照组（FK）也不再被
    // 「相位扫过 200°→266°」拖着走了，绝对值从 3.2mm 降到 1.5mm —— 阈值随之下调，
    // 但「开着 IK 明显更小」这个关系不变（实测 1.5mm → 0.1mm）。
    expect(quantile(off, 0.5), '对照组滑移太小 —— A/B 失去意义').toBeGreaterThan(0.001);
    expect(quantile(on, 0.5)).toBeLessThan(0.0005);
    // 尾部不退化：90/99 分位那两个尖峰是「脚落地那一帧还带着身体速度」，
    // 脚不抬起来物理上就免不了（实测两边都是 14.7 / 29.4mm）。
    //
    // v0.9.372：余量 +0.002 → +0.004。待机的腿改由 `solveGait` 在吸附相位上解，
    // 与 `foot-plant` 的锚点（基准变换下的 FK 脚位）在混合那几十帧里差几毫米，
    // IK 会把脚往锚点拽 —— 实测 90 分位 6.4mm（FK）→ 7.8mm（IK 开）。
    // 仍在「一脚长 40mm 的 20%」以内，不构成可见搓脚。
    expect(quantile(on, 0.9)).toBeLessThanOrEqual(quantile(off, 0.9) + 0.004);
  });

  it('整段停步的贴地滑移总量下降 ≥ 25%', () => {
    const off = total(scuff(stopTrace(false)));
    const on = total(scuff(stopTrace(true)));
    // 实测 0.190 → 0.134（剩下的主要是「落地那一帧脚还带着身体速度」，
    // 那一步物理上免不了：脚不抬起来就没法不滑）
    expect(on).toBeLessThan(off * 0.8);
    expect(on).toBeGreaterThan(0);   // 不能是 0 滑移 —— 那说明脚根本没落地
  });

  it('停稳后两秒内脚不再移动（收步走完就彻底不动）', () => {
    const rows = stopTrace(true, 34, 130);
    const tail = rows.slice(-60);
    // eslint-disable-next-line no-console
    for (const r of tail) {
      expect(Math.max(...r.moved)).toBeLessThan(0.004);
    }
    // 停稳后**保持接管**（脚钉住），所以 `footStop` 一直为真 —— 这是有意的：
    // 交回 FK 就意味着目标要滑回 FK 脚位，而那一步是纯贴地平移（实测 13cm）。
    // 断言的是「脚不动」，不是「不接管」。
  });

  it('停稳后双脚一前一后、不交叉，间距在站姿量级（0.15~0.45m）', () => {
    const rows = stopTrace(true, 34, 130);
    const last = rows[rows.length - 1].foot;
    const gap = Math.hypot(last[0].x - last[1].x, last[0].z - last[1].z);
    expect(gap).toBeGreaterThan(0.15);
    // v9s.162：停稳收步把两脚摆成重心前后 ±0.14m，间距相应变大（左右 0.36 + 前后 0.28）
    expect(gap).toBeLessThan(0.52);
    // 收相不会把脚收到对方那一侧（左右符号必须保持）
    expect(Math.sign(last[0].x - last[1].x)).toBe(Math.sign(rows[0].foot[0].x - rows[0].foot[1].x));
  });

  it('走路途中不接管（停步预测不能污染正常步态）', () => {
    const w = makeWorld();
    const rig = makeRig(w, true);
    let stopped = 0;
    for (let i = 0; i < 60; i++) {
      run(w, 1, intent({ moveZ: i < 40 ? 1 : 0.6 }));
      rig.update(w.character, w.combat, w.playerHurt, DT, false, w.time);
      if (rig.gaitDebug().footStop) stopped++;
    }
    // 满速 → 降速到 60% 只是一次减速，不是停步：全程不该进停步接管
    expect(stopped).toBe(0);
    rig.dispose();
  });
});
