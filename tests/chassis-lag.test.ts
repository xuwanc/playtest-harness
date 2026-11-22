import { describe, expect, it } from 'vitest';
import {
  createChassisLag, DRAG_LAG_DEG, MAX_LAG_DEG, MOVE_RATE_DEG, stepChassisLag, TURN_RATE_DEG,
} from '../src/presentation/chassis';

/**
 * 底盘「记忆」的纯函数（S1 的规则，尚未接线）。
 *
 * 用户 2026-11-20 定稿的三句：
 *   移动时向角色朝向平滑 / 静止时保持当前朝向 / turn-in-place 时在一个周期里随动画转，
 *   全程限制在 bodyYaw 相对 ±45°。
 *
 * 四条区间在这里各一条用例：冻结 / 转身追 / 移动追 / 夹取。
 */

const DEG = Math.PI / 180;
const DT = 1 / 60;

type Opt = { moving?: boolean; turning?: boolean; dt?: number };

/** 连续 `frames` 帧、每帧转 `deg/frames`，返回末态与逐帧偏转 */
function spin(deg: number, frames: number, o: Opt = {}) {
  const st = createChassisLag();
  const out: number[] = [];
  for (let i = 0; i < frames; i++) {
    out.push(stepChassisLag(st, {
      bodyDelta: (deg * DEG) / frames,
      moving: o.moving ?? false,
      turning: o.turning ?? false,
      dt: o.dt ?? DT,
    }));
  }
  return { st, out, lagDeg: st.lag / DEG };
}

describe('底盘记忆：三区间 + 上限', () => {
  it('静止 + 无转身：冻结 —— 落后原样留在身上（上半身自己转）', () => {
    const { lagDeg, out, st } = spin(5, 30);
    expect(lagDeg).toBeGreaterThan(4.99);
    expect(lagDeg).toBeLessThan(5.01);
    expect(st.held).toBe(true);
    // 返回的是「底盘相对身体的偏转」，符号相反
    expect(out[out.length - 1]).toBeLessThan(0);
  });

  it('静止 + 原地转身：落后**不再增长**（追速 ≥ 身体角速度）', () => {
    // turnInPlace: 117° / 0.45s = 260°/s
    const frames = Math.round(0.45 / DT);
    const st = createChassisLag();
    // 起步先欠 10°，看转身期间它是缩小而不是涨到上限
    for (let i = 0; i < 30; i++) {
      stepChassisLag(st, { bodyDelta: (10 * DEG) / 30, moving: false, turning: false, dt: DT });
    }
    const before = st.lag / DEG;
    expect(before).toBeCloseTo(10, 6);
    for (let i = 0; i < frames; i++) {
      stepChassisLag(st, {
        bodyDelta: (117 * DEG) / frames, moving: false, turning: true, dt: DT,
      });
    }
    // 追速 = 身体角速度：落后**原样平移**，不在转身当下继续拉大（否则腿会被拧着）
    expect(st.lag / DEG).toBeCloseTo(before, 6);
    expect(TURN_RATE_DEG).toBeLessThanOrEqual(MOVE_RATE_DEG);
  });

  it('移动：追速取 max(档位, 身体角速度) —— 身体转多快底盘都咬得住', () => {
    // 90° / 0.2s = 450°/s（高于移动档 360），单靠档位会剩 18°
    const { lagDeg } = spin(90, 12, { moving: true });
    expect(Math.abs(lagDeg)).toBeLessThan(0.01);
    expect(MOVE_RATE_DEG).toBeGreaterThanOrEqual(TURN_RATE_DEG);
  });

  it('移动优先于转身：两条都为真时走动那一档生效', () => {
    const a = spin(30, 30, { moving: true, turning: true });
    const b = spin(30, 30, { moving: true });
    expect(a.lagDeg).toBeCloseTo(b.lagDeg, 12);
  });

  it('上限：关掉「落后阈值」后，静止慢转 200° 仍被夹在 45°', () => {
    // `dragLagDeg: 0` = 精确回到 v0.9.369 的三行规则，专门用来守「上限本身」还在。
    // 默认值下这个场景走的是下面那条「一档一档跟」的路径。
    const st = createChassisLag();
    for (let i = 0; i < 200; i++) {
      stepChassisLag(st, {
        bodyDelta: (200 * DEG) / 200, moving: false, turning: false, dt: DT, dragLagDeg: 0,
      });
    }
    expect(st.lag / DEG).toBeCloseTo(MAX_LAG_DEG, 6);
  });

  it('静止慢拖：落后涨到 DRAG_LAG_DEG 就追一步，不会顶到 45° 卡死', () => {
    // 30°/s（0.5°/帧）拖 100° —— 这个速度既触发不了 turn-in-place（夹角只有几度），
    // 也过不了 FAST_TURN_DEG(90°/s)，正是 v0.9.371 补的那个死角。
    const lags: number[] = [];
    const st = createChassisLag();
    for (let i = 0; i < 200; i++) {
      stepChassisLag(st, { bodyDelta: (100 * DEG) / 200, moving: false, turning: false, dt: DT });
      lags.push(Math.abs(st.lag / DEG));
    }
    // 锯齿的上沿 = 阈值 + 一帧的账（0.5°），下沿回到 SETTLE 附近
    expect(Math.max(...lags)).toBeLessThan(DRAG_LAG_DEG + 1);
    expect(Math.max(...lags)).toBeGreaterThan(DRAG_LAG_DEG - 1);
    expect(Math.min(...lags)).toBeLessThan(1);
    // 关键：永远到不了上限（旧版在这里卡在 45° 不动）
    expect(Math.max(...lags)).toBeLessThan(MAX_LAG_DEG - 5);
  });

  it('上限：转身档也会被夹住（260°/s 转满 180°）', () => {
    const { lagDeg } = spin(180, 42, { turning: true });
    expect(lagDeg).toBeLessThanOrEqual(MAX_LAG_DEG + 1e-9);
  });

  it('帧率无关：1/60×4 帧与 1/15×1 帧末态一致（线性限速，可交换）', () => {
    const fine = createChassisLag();
    for (let i = 0; i < 40; i++) {
      stepChassisLag(fine, {
        bodyDelta: (90 * DEG) / 40, moving: false, turning: true, dt: DT,
      });
    }
    const coarse = createChassisLag();
    for (let i = 0; i < 10; i++) {
      stepChassisLag(coarse, {
        bodyDelta: (90 * DEG) / 10, moving: false, turning: true, dt: DT * 4,
      });
    }
    expect(Math.abs((fine.lag - coarse.lag) / DEG)).toBeLessThan(0.01);
  });

  it('移动停下后闩自动关：阈值以内的小幅慢转仍然不追（「静止时底盘不动」）', () => {
    const st = createChassisLag();
    // 移动 0.5s（身体先转 60°，追得上）
    for (let i = 0; i < 30; i++) {
      stepChassisLag(st, { bodyDelta: (60 * DEG) / 30, moving: true, turning: false, dt: DT });
    }
    expect(Math.abs(st.lag / DEG)).toBeLessThan(0.5);
    // 停下：闩关
    stepChassisLag(st, { bodyDelta: 0, moving: false, turning: false, dt: DT });
    expect(st.held).toBe(true);
    // 再慢转 15°（36°/s）：没到 DRAG_LAG_DEG(20°)，一动不动
    for (let i = 0; i < 25; i++) {
      stepChassisLag(st, { bodyDelta: (15 * DEG) / 25, moving: false, turning: false, dt: DT });
    }
    expect(st.lag / DEG).toBeCloseTo(15, 6);
    expect(st.held).toBe(true);
  });

  it('越过阈值就追：从 15° 再转 10°，闩置真并一路追到贴合', () => {
    const st = createChassisLag();
    for (let i = 0; i < 25; i++) {
      stepChassisLag(st, { bodyDelta: (15 * DEG) / 25, moving: false, turning: false, dt: DT });
    }
    expect(st.following).toBe(false);
    const trace: number[] = [];
    for (let i = 0; i < 20; i++) {
      stepChassisLag(st, { bodyDelta: (10 * DEG) / 20, moving: false, turning: false, dt: DT });
      trace.push(Math.abs(st.lag / DEG));
    }
    // 越过 20° 之后闩住，一路追到 SETTLE；追上之后身体还在慢慢转，落后又从头累积
    expect(Math.min(...trace)).toBeLessThan(1);
  });

  it('转身结束后落后没消完：继续追到贴合，然后回到冻结', () => {
    const st = createChassisLag();
    // 急转 90°（200°/s，越过 `FAST_TURN_DEG`）：追速 = 身体角速度，落后不增长
    for (let i = 0; i < 27; i++) {
      stepChassisLag(st, { bodyDelta: (90 * DEG) / 27, moving: false, turning: false, dt: DT });
    }
    expect(Math.abs(st.lag / DEG)).toBeLessThan(0.5);
    expect(st.held).toBe(false);
  });

  it('从没追过就静立：小幅慢转（< 阈值）完全不追', () => {
    const st = createChassisLag();
    for (let i = 0; i < 60; i++) {
      stepChassisLag(st, { bodyDelta: (15 * DEG) / 60, moving: false, turning: false, dt: DT });
    }
    expect(st.lag / DEG).toBeCloseTo(15, 6);
    expect(st.following).toBe(false);
  });

  it('不转时什么都不发生（逐位 0）', () => {
    const st = createChassisLag();
    for (let i = 0; i < 60; i++) {
      expect(stepChassisLag(st, { bodyDelta: 0, moving: true, turning: false, dt: DT })).toBe(-0);
    }
  });

  it('符号：往右转（正 yaw）→ 返回负偏转', () => {
    // 15° 保持在阈值以内，量的是纯符号（越过 20° 会被追，末值不再是原角度）
    const { out } = spin(15, 20);
    expect(out[out.length - 1]).toBeLessThan(-15 * DEG * 0.99);
  });
});
