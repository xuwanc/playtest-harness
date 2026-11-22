import { traitsTable } from '../src/core/weapon-traits';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import type { AppConfig, CharacterPosture, LeanViewConfig } from '../src/core';
import { makeWorld } from './helpers';

/**
 * v9s.x · 体态随速度（2.96 层，纯表现）。
 *
 * 这一层没有「画面」可断言，所以测的是必须成立的契约：
 *   1) 关掉开关（speedPitchDeg=0 / 字段缺省）逐帧等价旧行为；
 *   2) 死区：低速完全不倾斜，起步不点头；
 *   3) 单调：静止 < 常速 < 冲刺，满速吃满配置角度；
 *   4) smoothstep：中段权重小于线性，起步与满速都平缓；
 *   5) 预算：基础体态吃满 maxTotal 时速度那一笔被夹掉，不越上限；
 *   6) 攻击期 keep：attackBlend→1 时速度体态减半（与基础体态同一折扣）；
 *   7) 纯表现：跑 N 帧不改写 World.character；
 *   8) 帧率无关：等总时长下平滑结果一致；
 *
 * v9s.92 方向修正（本轮）：驱动量改为**带符号前向速度比 (v·forward)/moveSpeed**。
 * 身体朝向 bodyYaw=0 时 forward=+Z，所以：
 *   - velocity.z > 0 = 前进 → 前倾(+)
 *   - velocity.z < 0 = 后退 → 后仰(−)
 *   - velocity.x    = 侧移 → 不前后倾（侧倾交给 leanSide / gait.sideLean）
 * 早期版本用 hypot(vx,vz) 模长恒正，导致「面朝敌人后退时上身仍往前趴」。
 * 新增 9~ 项锁住方向契约。
 *
 * 注意：默认体型没有 style.posture，速度体态仍必须生效 —— 所以读数走独立的
 * speedPostureDebug()，不借用 postureDebug()（后者对无体态体型返回 null）。
 */

const raw = JSON.parse(
  readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'),
) as AppConfig;

const NONE = {
  lastAt: -1e9, type: 'none' as const, timer: 0, duration: 0,
  dirX: 0, dirZ: 0, knockX: 0, knockZ: 0,
};

const DT = 1 / 60;
const MOVE = raw.core.moveSpeed;                 // core.moveSpeed（不再硬编码）
const SPRINT = MOVE * raw.core.sprintMultiplier; // core.sprintMultiplier
const MAX_RAD = (raw.view.lean.speedPitchDeg ?? 0) * Math.PI / 180;
const DZ = raw.view.lean.speedPitchDeadzone ?? 0.22;

type Opts = {
  lean?: Partial<LeanViewConfig>;
  posture?: CharacterPosture;
  /** 前向速度（沿 +Z）：正=前进、负=后退。缺省 0。 */
  velocity?: number;
  /** 侧向速度（沿 +X）：用于侧移/斜向用例。缺省 0。 */
  lateral?: number;
  attacking?: boolean;
  frames?: number;
  dt?: number;
};

function rigWith(o: Opts = {}) {
  const w = makeWorld();
  // bodyYaw=0 → forward=(sin0,cos0)=(0,+1)=+Z。velocity.z 是前向，velocity.x 是侧向。
  w.character.velocity.z = o.velocity ?? 0;
  w.character.velocity.x = o.lateral ?? 0;
  if (o.attacking) w.combat.phase = 'windup';
  const voxel = o.posture
    ? { ...raw.view.voxel, style: { ...raw.view.voxel.style, posture: o.posture } }
    : raw.view.voxel;
  const leanCfg = { ...raw.view.lean, ...(o.lean ?? {}) } as LeanViewConfig;
  const rig = createVoxelRig(
    voxel, raw.view.colors, w.config.moveSpeed,
    raw.view.orientation, raw.view.gait, raw.view.weaponMount, leanCfg, raw.view.hurt,
    raw.view.animation, raw.view.ik, undefined, undefined, undefined, traitsTable(raw.core.combat)
  );
  const before = JSON.stringify(w.character);
  const dt = o.dt ?? DT;
  for (let i = 0; i < (o.frames ?? 120); i++) {
    rig.update(w.character, w.combat, NONE as never, dt);
  }
  return {
    w, rig, d: rig.speedPostureDebug(), total: rig.torsoTotal(),
    coreUnchanged: JSON.stringify(w.character) === before,
  };
}

describe('v9s.x 体态随速度', () => {
  it('开关关闭逐帧等价旧行为：读数为零、躯干总角与不配这三项时一致', () => {
    const off = rigWith({ lean: { speedPitchDeg: 0 }, velocity: MOVE });
    const legacy = rigWith({
      lean: { speedPitchDeg: undefined, speedPitchDeadzone: undefined, speedPitchRef: undefined,
              speedPitchBackScale: undefined },
      velocity: MOVE,
    });
    expect(off.d.enabled).toBe(false);
    expect(off.d.pitch).toBe(0);
    expect(off.d.weight).toBe(0);
    expect(legacy.d.enabled).toBe(false);
    expect(legacy.d.pitch).toBe(0);
    expect(off.total.pitch).toBeCloseTo(legacy.total.pitch, 12);
  });

  it('默认体型没有 posture 也能生效，且 postureDebug 的 null 契约不变', () => {
    const r = rigWith({ velocity: SPRINT });
    expect(r.rig.postureDebug()).toBeNull();
    expect(r.d.enabled).toBe(true);
    expect(r.d.pitch).toBeGreaterThan(0);
  });

  it('死区：0.1×常速完全不倾斜（起步不点头）', () => {
    const d = rigWith({ velocity: MOVE * 0.1 }).d;
    expect(d.smooth).toBeGreaterThan(0);
    expect(d.weight).toBe(0);
    expect(d.pitch).toBe(0);
  });

  it('单调：静止 < 常速 < 冲刺，满速吃满配置的 9°', () => {
    const a = rigWith({ velocity: 0 }).d;
    const b = rigWith({ velocity: MOVE }).d;
    const c = rigWith({ velocity: SPRINT }).d;
    expect(a.pitch).toBe(0);
    expect(b.pitch).toBeGreaterThan(0);
    expect(c.pitch).toBeGreaterThan(b.pitch);
    expect(c.weight).toBeGreaterThan(0.999);
    expect(c.pitch).toBeCloseTo(MAX_RAD, 4);
  });

  it('smoothstep：中段权重小于线性映射，起步与满速都平缓', () => {
    const d = rigWith({ velocity: SPRINT * 0.5 }).d;   // smooth ≈ 0.5
    const linear = (d.smooth - DZ) / (1 - DZ);
    expect(d.smooth).toBeGreaterThan(DZ);
    expect(d.smooth).toBeLessThan(1);
    expect(d.weight).toBeGreaterThan(0);
    expect(d.weight).toBeLessThan(linear);
  });

  it('预算裁剪：基础体态吃满 maxTotal 时速度那一笔被夹掉且不越剩余预算', () => {
    const d = rigWith({ posture: { pitch: 1.2, maxTotal: 1.05 }, velocity: SPRINT }).d;
    expect(d.clipped).toBe(true);
    expect(d.pitch).toBeLessThan(d.wanted);
    expect(d.pitch).toBeLessThanOrEqual(d.room + 1e-9);
  });

  it('攻击期 keep：attackBlend 收敛到 1 时，速度体态目标减半', () => {
    const idle = rigWith({ velocity: SPRINT }).d;
    const atk = rigWith({ velocity: SPRINT, attacking: true }).d;
    expect(idle.keep).toBeCloseTo(1, 6);
    expect(atk.keep).toBeLessThan(0.6);
    expect(atk.wanted).toBeCloseTo(idle.wanted * 0.5, 3);
    expect(atk.pitch).toBeLessThan(idle.pitch);
  });

  it('纯表现：跑满 120 帧不改写 World.character', () => {
    expect(rigWith({ velocity: SPRINT }).coreUnchanged).toBe(true);
  });

  it('帧率无关：1/60×120 帧 与 1/120×240 帧 收敛到同一平滑值', () => {
    const a = rigWith({ velocity: MOVE, frames: 120, dt: 1 / 60 }).d;
    const b = rigWith({ velocity: MOVE, frames: 240, dt: 1 / 120 }).d;
    expect(a.smooth).toBeCloseTo(b.smooth, 3);
    expect(a.pitch).toBeCloseTo(b.pitch, 3);
  });
});

/* ---------------- v9s.92 方向契约 ---------------- */

describe('v9s.92 体态随速度 · 方向', () => {
  it('前进：signedRatio 为正、dir=+1、前倾为正（与旧 speedRatio 模长逐位相同）', () => {
    const d = rigWith({ velocity: SPRINT }).d;
    expect(d.signedRatio).toBeCloseTo(SPRINT / MOVE, 6);
    expect(d.speedRatio).toBeCloseTo(SPRINT / MOVE, 6);
    expect(d.dir).toBe(1);
    expect(d.pitch).toBeCloseTo(MAX_RAD, 4);
  });

  it('后退：signedRatio 为负、dir=−1、体态为负（后仰），而不是继续前倾', () => {
    const d = rigWith({ velocity: -SPRINT }).d;
    expect(d.signedRatio).toBeLessThan(0);
    expect(d.dir).toBe(-1);
    expect(d.pitch).toBeLessThan(0);
  });

  it('侧移：前向投影为 0 → 速度体态不前后倾（俯视下不该「往前趴」）', () => {
    const d = rigWith({ lateral: SPRINT }).d;
    expect(d.signedRatio).toBeCloseTo(0, 9);
    expect(d.pitch).toBe(0);
  });

  it('后退幅度受 speedPitchBackScale 控制：满速后仰 ≈ −9°×系数，且不受前倾预算裁剪', () => {
    const half = rigWith({ velocity: -SPRINT }).d;                    // 缺省 0.5
    const full = rigWith({ velocity: -SPRINT, lean: { speedPitchBackScale: 1 } }).d;
    const zero = rigWith({ velocity: -SPRINT, lean: { speedPitchBackScale: 0 } }).d;
    const fwd = rigWith({ velocity: SPRINT }).d;
    expect(half.pitch).toBeCloseTo(-MAX_RAD * half.backScale, 4);
    expect(full.pitch).toBeCloseTo(-MAX_RAD, 4);
    // `-0` 与 `+0` 数值等价：运行时不再为「断言里别出现 -0」做规整（patch-audit C6），
    // 所以这里按数值判零，不按位模式判。
    expect(zero.pitch === 0).toBe(true);
    expect(Math.abs(full.pitch)).toBeCloseTo(Math.abs(fwd.pitch), 4);  // 系数 1 时前后对称
    expect(half.clipped).toBe(false);   // 后仰是松开前倾，不该被 maxTotal 夹
  });

  it('前进 / 后退回仰对称性与常速一致：|后仰| < 前倾（默认 0.5 系数）', () => {
    const fwd = rigWith({ velocity: MOVE }).d;
    const back = rigWith({ velocity: -MOVE }).d;
    expect(back.pitch).toBeLessThan(0);
    expect(Math.abs(back.pitch)).toBeLessThan(Math.abs(fwd.pitch));
  });

  // v0.9.383 · 轴统一之后契约变了：幅度由**世界速度大小**决定，方向在身体两轴上分解。
  // 旧版「斜向 45° 等价于纯前进」是因为只投影前向分量（侧向那一半被丢掉）；
  // 现在斜向 45° 的速度是 1.41 倍，压得更狠，且一半落到侧倾上。
  it('斜向 45°：前 / 侧按 cos / sin 分解，模长由速度大小决定', () => {
    const diag = rigWith({ velocity: MOVE, lateral: MOVE }).d;
    const fwd = rigWith({ velocity: MOVE }).d;
    expect(diag.alongRatio).toBeCloseTo(1, 6);                    // 前向投影 = MOVE / moveSpeed
    expect(diag.latRatio).toBeCloseTo(1, 6);                      // 侧向投影 = MOVE / moveSpeed
    expect(diag.pitch).toBeGreaterThan(0);
    expect(diag.side).toBeLessThan(0);                            // +X 是身体右侧 → 向右倾（负）
    // 45° 分解：两个分量等幅（`side` 还乘了 `speedSideScale`，默认 1）
    expect(Math.abs(diag.side)).toBeCloseTo(diag.pitch, 4);
    // 速度是纯前进的 √2 倍 → 倾得更狠（旧版两者相等）
    const diagMod = Math.hypot(diag.pitch, diag.side);
    expect(diagMod, `斜向模长 ${diagMod} 应大于纯前进 ${fwd.pitch}`).toBeGreaterThan(fwd.pitch);
  });

  it('关闭开关时三方向都归零且逐帧等价（含后退）', () => {
    const off = { speedPitchDeg: 0 };
    for (const o of [
      { velocity: SPRINT }, { velocity: -SPRINT }, { lateral: SPRINT },
    ]) {
      const on = rigWith({ ...o }).d;
      const d = rigWith({ ...o, lean: off }).d;
      expect(d.enabled).toBe(false);
      expect(d.weight).toBe(0);
      expect(d.pitch === 0).toBe(true);   // 同上：-0 也接受
      expect(d.clipped).toBe(false);
      void on;
    }
  });

  it('带基础体态的体型后退：后仰叠加不越界、头部反抬按实际总角反算', () => {
    const fwd = rigWith({ posture: { pitch: 0.4, maxTotal: 0.9 }, velocity: SPRINT }).d;
    const back = rigWith({ posture: { pitch: 0.4, maxTotal: 0.9 }, velocity: -SPRINT }).d;
    expect(back.pitch).toBeLessThan(0);
    expect(back.clipped).toBe(false);
    // 后仰幅度小于前进（backScale 折半）
    expect(Math.abs(back.pitch)).toBeLessThan(fwd.pitch + 1e-9);
  });

  it('方向翻转连续：前进→后退 平滑值跨 0 单调，不出现符号跳变残留', () => {
    // 直接构造一次「前进跑满再切后退」的连续序列，检查读数在切换后符号为负。
    const w = makeWorld();
    const leanCfg = { ...raw.view.lean } as LeanViewConfig;
    const rig = createVoxelRig(
      raw.view.voxel, raw.view.colors, w.config.moveSpeed,
      raw.view.orientation, raw.view.gait, raw.view.weaponMount, leanCfg, raw.view.hurt,
      raw.view.animation, raw.view.ik, undefined, undefined, undefined, traitsTable(raw.core.combat)
    );
    w.character.velocity.z = SPRINT;
    for (let i = 0; i < 120; i++) rig.update(w.character, w.combat, NONE as never, DT);
    const before = rig.speedPostureDebug();
    expect(before.dir).toBe(1);
    w.character.velocity.z = -SPRINT;
    for (let i = 0; i < 120; i++) rig.update(w.character, w.combat, NONE as never, DT);
    const after = rig.speedPostureDebug();
    expect(after.dir).toBe(-1);
    expect(after.pitch).toBeLessThan(0);
    expect(after.smooth).toBeLessThan(0);
  });
});

/* ---------------- v9s.93 世界空间平滑 · 转身即时重映射 ----------------
 *
 * 数学：低通与随时间旋转的投影不可交换 —— LPF[R(t)·v(t)] ≠ R(t)·LPF[v(t)]，
 * 只有 R（bodyYaw）恒定时才相等。所以惯性必须在**世界空间**平滑矢量，
 * 再每帧投影到当帧身体前向。下面锁住三件事：
 *   1) 世界速度矢量不变、只原地转身 → 体态**第 1 帧**即到新稳态，无虚假惯性尾巴；
 *   2) 世界速度矢量真的反向（朝向不变）→ 仍保留真实的平滑过渡（惯性没被一起丢掉）；
 *   3) 世界平滑矢量与朝向解耦（转身前后不变），且朝向往返无残留。
 */

/** 可中途改朝向 / 速度的连续序列夹具（rig.update 不写回 Core，纯表现层） */
function rigSeq() {
  const w = makeWorld();
  const leanCfg = { ...raw.view.lean } as LeanViewConfig;
  const rig = createVoxelRig(
    raw.view.voxel, raw.view.colors, w.config.moveSpeed,
    raw.view.orientation, raw.view.gait, raw.view.weaponMount, leanCfg, raw.view.hurt,
    raw.view.animation, raw.view.ik, undefined, undefined, undefined, traitsTable(raw.core.combat)
  );
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) rig.update(w.character, w.combat, NONE as never, DT);
  };
  return { w, step, d: () => rig.speedPostureDebug(), lean: () => rig.lean() };
}

describe('v9s.93 世界空间平滑 · 转身即时重映射', () => {
  it('纯转身 180°（世界速度不变）：第 1 帧即到后仰稳态，无 12 帧状态追赶', () => {
    const s = rigSeq();
    s.w.character.velocity.z = MOVE;   // 世界速度 (0, +4.2)，bodyYaw=0 前进
    s.step(120);
    const fwd = s.d();
    expect(fwd.pitch).toBeGreaterThan(0);

    s.w.character.bodyYaw = Math.PI;   // 只翻朝向，世界速度矢量完全不变
    s.step(1);
    const first = s.d();
    expect(first.dir).toBe(-1);
    expect(first.pitch).toBeLessThan(0);   // 立刻后仰，不是先停在 0 再慢慢爬

    s.step(120);
    const settled = s.d();
    // 核心判据：第 1 帧 == 长期稳态 → 转身不再被当成一次减速反向去滤波
    expect(first.pitch).toBeCloseTo(settled.pitch, 6);
    expect(first.smooth).toBeCloseTo(settled.smooth, 6);
  });

  it('对照：朝向不变而世界速度真的反向 → 仍保留真实惯性过渡', () => {
    const s = rigSeq();
    s.w.character.velocity.z = MOVE;
    s.step(120);
    s.w.character.velocity.z = -MOVE;  // 真·减速反向（物理变化）
    s.step(1);
    const first = s.d();
    s.step(120);
    const settled = s.d();
    expect(settled.pitch).toBeLessThan(0);
    // 世界平滑矢量需要时间从 +4.2 收敛到 −4.2，第 1 帧明显未到位
    expect(Math.abs(first.pitch - settled.pitch)).toBeGreaterThan(0.005);
    expect(first.worldVz).toBeGreaterThan(0);   // 仍带着旧朝向的正向惯性
    expect(settled.worldVz).toBeLessThan(0);
  });

  it('世界平滑矢量与朝向解耦：转身与不转身两条序列的 worldV 逐位相同', () => {
    // 严格判据：LPF 的输入只依赖世界速度，与 bodyYaw 无关 → 两条序列同一帧必须 bit-level 相等。
    const turn = rigSeq();
    const ctrl = rigSeq();
    for (const s of [turn, ctrl]) { s.w.character.velocity.z = MOVE; s.step(120); }
    turn.w.character.bodyYaw = Math.PI / 2;   // 转 90°（此时世界 +Z 是侧移）
    turn.step(1);
    ctrl.step(1);
    expect(turn.d().worldVx).toBe(ctrl.d().worldVx);
    expect(turn.d().worldVz).toBe(ctrl.d().worldVz);
    expect(turn.d().signedRatio).toBeCloseTo(0, 6);   // 但投影因朝向不同 → 不前后倾
    expect(turn.d().pitch).toBeCloseTo(0, 9);         // cos(π/2) 不是精确 0，留 1e-9
    expect(ctrl.d().pitch).toBeGreaterThan(0);        // 对照仍是前进前倾
  });

  it('朝向往返无残留：A → B → A 与「一直 A」同帧体态逐位相同', () => {
    const trip = rigSeq();
    const ctrl = rigSeq();
    for (const s of [trip, ctrl]) { s.w.character.velocity.z = SPRINT; s.step(120); }
    trip.w.character.bodyYaw = Math.PI;
    trip.step(3);
    trip.w.character.bodyYaw = 0;
    trip.step(1);
    ctrl.step(4);                       // 同样 4 帧、朝向不变
    expect(trip.d().pitch).toBe(ctrl.d().pitch);
    expect(trip.d().smooth).toBe(ctrl.d().smooth);
    expect(trip.d().signedRatio).toBe(ctrl.d().signedRatio);
  });

  it('匀速绕圈：worldV 与不转身对照逐位相同，signedRatio 严格等于当帧投影（无相位滞后）', () => {
    // 世界速度恒定、朝向匀速旋转时，相对身体的移动方向本就周期变化（前进→侧移→后退），
    // 这是正确的物理；要排除的是旧实现把 f(t) 旋转也 LPF 造成的滞后/幅度衰减。
    const orbit = rigSeq();
    const ctrl = rigSeq();
    for (const s of [orbit, ctrl]) { s.w.character.velocity.z = MOVE; s.step(120); }
    const moveSpeed = orbit.w.config.moveSpeed;
    for (let i = 0; i < 60; i++) {
      const yaw = i * 0.1047;          // 每帧 6°
      orbit.w.character.bodyYaw = yaw;
      orbit.step(1);
      ctrl.step(1);
      const d = orbit.d();
      const c = ctrl.d();
      // 世界平滑矢量与朝向完全解耦（连仍在收敛的尾数都逐位一致）
      expect(d.worldVx).toBe(c.worldVx);
      expect(d.worldVz).toBe(c.worldVz);
      // signedRatio 严格 = worldV 投到当帧 f，没有历史相位残留
      const expectRatio = (c.worldVx * Math.sin(yaw) + c.worldVz * Math.cos(yaw)) / moveSpeed;
      expect(d.signedRatio).toBeCloseTo(expectRatio, 9);
    }
  });

  it('惯性层同样解耦：转身时世界平滑加速度矢量连续、前向投影随朝向重映射', () => {
    const s = rigSeq();
    let v = 0;
    // 每帧 +0.05 m/s 制造恒定世界加速度，让 smoothA 收敛
    for (let i = 0; i < 90; i++) {
      v += 0.05;
      s.w.character.velocity.z = v;
      s.step(1);
    }
    const before = s.lean();
    expect(before.worldAz).toBeGreaterThan(0);
    expect(before.forward).toBeGreaterThan(0);

    s.w.character.bodyYaw = Math.PI;   // 只翻朝向，加速度矢量不变
    v += 0.05;
    s.w.character.velocity.z = v;
    s.step(1);
    const after = s.lean();
    // 世界空间平滑加速度连续（只有正常 LPF 收敛，不因转身跳变）
    expect(after.worldAz).toBeCloseTo(before.worldAz, 3);
    expect(after.worldAx).toBeCloseTo(before.worldAx, 3);
    // v0.9.387：**目标**随朝向即时重映射，**身体**由一阶惯性吸收 —— 不再一帧反号。
    // 一帧翻不过去（否则又是赋值），但 6 帧内必须过去（说明惯性没有把转身读成减速）。
    expect(after.forward, '一帧就反号 = 又变回赋值了').toBeGreaterThan(0);
    for (let i = 0; i < 6; i++) {
      v += 0.05;
      s.w.character.velocity.z = v;
      s.step(1);
    }
    expect(s.lean().forward, '6 帧内应完成反号').toBeLessThan(0);
  });

  it('纯表现：转身序列跑满不改写 World.character', () => {
    const s = rigSeq();
    s.w.character.velocity.z = MOVE;
    s.w.character.bodyYaw = 0;
    const snapshot = JSON.stringify(s.w.character);
    s.step(60);
    s.w.character.bodyYaw = Math.PI;   // 用例主动改朝向（不是 rig 写的）
    const mid = JSON.stringify(s.w.character);
    s.step(60);
    expect(JSON.stringify(s.w.character)).toBe(mid);   // rig.update 不改写 World
    s.w.character.bodyYaw = 0;
    expect(JSON.stringify(s.w.character)).toBe(snapshot);
  });
});
