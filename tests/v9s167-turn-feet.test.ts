import { describe, expect, it } from 'vitest';
import { wrapAngle } from '../src/core/math';
import type { TurnFeetConfig } from '../src/core';
import { createTurnFeetState, updateTurnFeet } from '../src/presentation/turn-feet';

/**
 * v9s.167 · 站桩转身倒脚步。
 *
 * 契约（对应方案里对齐的四条）：
 *  1. 支撑相脚**不跟身体转**：身体转多少，脚就落后多少，脚的目标朝向纹丝不动；
 *  2. 落后超过 startDeg 抬一次脚，位置与朝向一起挪到「当前朝向下的同一局部位姿」；
 *  3. 连续触发时步长递减（有下限），转 180° 大约 2~6 步；
 *  4. 落后任何时刻不超过 maxDeg（超过就 clamp，脚被拖着转）；
 *  5. 不是站桩（canTake=false）立刻交还；身体没转（< engageDeg）不接管。
 *
 * 喂进去的必须是「**自然**位姿」—— 也就是不接管时脚会长成什么样（FK 跟着身体转）。
 * 真实 rig 里这一份读数每帧都被脚锁按父链重写，与本模块写出去的朝向无关；测试照抄这个
 * 关系，否则「落后角」会永远等于 0，看起来一切正常。
 */

const DEG = Math.PI / 180;
const cfg: TurnFeetConfig = {
  enabled: true, engageDeg: 3, startDeg: 45, maxDeg: 70,
  stepSec: 0.18, minStepSec: 0.1, repeatSec: 0.35, speedUp: 0.75, liftM: 0.045,
  pivotDeg: 120, shiftM: 0.032, sinkM: 0.012,
  shiftSmoothSec: 0, kneeShare: 0.5, kneeMaxDeg: 26,
};
/** 站姿：左右各 0.14m、脚尖外八 8°（与 rig 的实际站姿同量级） */
const STANCE = 8 * DEG;
/** 身体坐标系里的脚位（左 / 右），与 rig 的站姿同量级 */
const LOCAL: [Foot, Foot] = [
  { x: -0.14, z: 0.02, yaw: STANCE },
  { x: 0.14, z: -0.02, yaw: -STANCE },
];

type Foot = { x: number; z: number; yaw: number };

/** 不接管时脚会待的地方（FK 跟着身体转）。 */
function natural(bodyYaw: number): [Foot, Foot] {
  const s = Math.sin(bodyYaw);
  const c = Math.cos(bodyYaw);
  return LOCAL.map((f) => ({
    x: s * f.z + c * f.x,
    z: c * f.z - s * f.x,
    yaw: wrapAngle(bodyYaw + f.yaw),
  })) as [Foot, Foot];
}

function actualOf(out: { active: boolean; targets: { x: number; z: number; yaw: number }[] },
  bodyYaw: number): [Foot, Foot] {
  const nat = natural(bodyYaw);
  return out.active
    ? [
      { x: out.targets[0].x, z: out.targets[0].z, yaw: out.targets[0].yaw },
      { x: out.targets[1].x, z: out.targets[1].z, yaw: out.targets[1].yaw },
    ]
    : nat;
}

describe('v9s.167 · 站桩转身倒脚步', () => {
  it('转 180°：落后不超 maxDeg，落地后回到站姿', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    const rate = 260 * DEG;
    let yaw = 0;
    let worst = 0;
    let lifted = 0;
    for (let i = 0; i < 120; i++) {
      yaw = wrapAngle(yaw + (i < 42 ? rate * dt : 0));   // 0.7s 转完 180°，之后保持
      const out = updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
      worst = Math.max(worst, Math.abs(out.err[0]), Math.abs(out.err[1]));
      if ((out.targets[0].y ?? 0) > 0.001 || (out.targets[1].y ?? 0) > 0.001) lifted += 1;
    }
    expect(worst).toBeLessThanOrEqual(cfg.maxDeg * DEG + 1e-6);
    // 停手后再等 0.65s：脚回到「身体朝向 + 站姿」
    let feet = actualOf({ active: false, targets: [] }, yaw);
    for (let i = 0; i < 40; i++) {
      const out = updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
      feet = actualOf(out, yaw);
    }
    expect(Math.abs(wrapAngle(feet[0].yaw - (yaw + LOCAL[0].yaw)))).toBeLessThan(0.02);
    expect(Math.abs(wrapAngle(feet[1].yaw - (yaw + LOCAL[1].yaw)))).toBeLessThan(0.02);
    // 两脚仍分在身体的左右两侧（按**身体局部**看：转 180° 后世界 X 是反的）
    expect(st.localX[0]).toBeLessThan(0);
    expect(st.localX[1]).toBeGreaterThan(0);
    expect(st.stepped).toBeGreaterThanOrEqual(2);
    expect(st.stepped).toBeLessThanOrEqual(6);
    expect(lifted).toBeGreaterThan(10);   // 真的抬过脚，不是原地滑
  });

  it('支撑脚不跟身体转：摆动期间另一只脚的朝向保持不变', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    let yaw = 0;
    for (let i = 0; i < 40; i++) {         // 每帧 5°，慢慢转
      yaw = wrapAngle(yaw + 5 * DEG);
      updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
    }
    expect(st.active).toBe(true);
    expect(st.swing).toBeGreaterThanOrEqual(0);

    const still = 1 - st.swing;
    let base: number | null = null;
    for (let i = 0; i < 5; i++) {
      yaw = wrapAngle(yaw + 5 * DEG);
      const out = updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
      if (!out.active) break;
      if (st.swing === still) { base = null; continue; }        // 轮到它摆，基准作废
      const target = out.yaws[still];
      if (base === null) { base = target; continue; }
      if (Math.abs(st.lag[still]) < cfg.maxDeg * DEG - 1e-6) {
        expect(Math.abs(wrapAngle(target - base))).toBeLessThan(1e-6);
      }
    }
    expect(base).not.toBeNull();
  });

  it('身体一帧跳 120°（锁定目标换人）：clamp 生效，落后不超上限', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    for (let i = 0; i < 6; i++) {
      const body = (10 + i * 2) * DEG;
      updateTurnFeet(st, cfg, {
        dt, bodyYaw: body, bodyX: 0, bodyZ: 0, feet: natural(body), canTake: true,
      });
    }
    const out = updateTurnFeet(st, cfg, {
      dt, bodyYaw: 130 * DEG, bodyX: 0, bodyZ: 0, feet: natural(130 * DEG), canTake: true,
    });
    expect(Math.abs(out.err[0])).toBeLessThanOrEqual(cfg.maxDeg * DEG + 1e-6);
    expect(Math.abs(out.err[1])).toBeLessThanOrEqual(cfg.maxDeg * DEG + 1e-6);
    expect(st.clamped).toBeGreaterThan(0);
  });

  it('连续触发时步长递减（有下限）', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    let yaw = 0;
    const secs: number[] = [];
    let last = 0;
    for (let i = 0; i < 90; i++) {
      yaw = wrapAngle(yaw + 7 * DEG);      // ≈ 420°/s：连续触发
      updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
      if (st.stepped !== last) {
        last = st.stepped;
        secs.push(st.stepSec);
      }
    }
    expect(secs.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < secs.length; i++) {
      expect(secs[i]).toBeLessThanOrEqual(secs[i - 1] + 1e-9);
    }
    expect(Math.min(...secs)).toBeGreaterThanOrEqual(cfg.minStepSec - 1e-9);
  });

  it('engageDeg 与帧率无关：240fps 下 1°/帧 也照样接管', () => {
    const st = createTurnFeetState();
    const dt = 1 / 240;                       // 每帧 1° = 240°/s，单帧远小于 engageDeg(3°)
    let yaw = 0;
    let engaged = -1;
    for (let i = 0; i < 9; i++) {
      yaw = wrapAngle(yaw + 1 * DEG);
      const out = updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
      if (out.active && engaged < 0) engaged = i;
    }
    expect(engaged).toBe(2);                  // 累计到 3° 就接管（不是永远不接管）
  });

  it('小角度（20°）拖完停住：不抬脚，靠碾转把落后收掉', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    let yaw = 0;
    for (let i = 0; i < 12; i++) {          // 0.2s 转 20°（100°/s，低于 startDeg 的触发线）
      yaw = wrapAngle(yaw + 20 * DEG / 12);
      updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
    }
    expect(st.active).toBe(true);
    expect(st.stepped).toBe(0);             // 一步都不该走
    let lifted = 0;
    for (let i = 0; i < 40; i++) {          // 停住 0.66s：碾转收尾
      const out = updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
      if ((out.targets[0].y ?? 0) > 0.001 || (out.targets[1].y ?? 0) > 0.001) lifted += 1;
      if (!out.active) break;
    }
    expect(lifted).toBe(0);                 // 全程没有离地
    expect(st.stepped).toBe(0);
    expect(Math.abs(st.lag[0])).toBeLessThan(0.5 * DEG);
    expect(st.active).toBe(false);          // 收干净后交还
  });

  it('抬脚时重心压向支撑脚，落地后回到中间', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    let yaw = 0;
    let sawLeftSwing = false;
    let sawRightSwing = false;
    for (let i = 0; i < 90; i++) {
      yaw = wrapAngle(yaw + 5 * DEG);        // 300°/s
      const out = updateTurnFeet(st, cfg, {
        dt, bodyYaw: yaw, bodyX: 0, bodyZ: 0, feet: natural(yaw), canTake: true,
      });
      if (!out.active) continue;
      if (out.swing === 0) {                 // 抬左脚 → 重心压右脚 → 局部 x 往右（负）
        sawLeftSwing = true;
        if ((out.targets[0].y ?? 0) > 0.01 && (out.targets[0].y ?? 0) < cfg.liftM - 1e-3) {
          expect(out.shift).toBeLessThan(-0.005);
          expect(out.sink).toBeGreaterThan(0.002);
        }
      } else if (out.swing === 1) {
        sawRightSwing = true;
        if ((out.targets[1].y ?? 0) > 0.01 && (out.targets[1].y ?? 0) < cfg.liftM - 1e-3) {
          expect(out.shift).toBeGreaterThan(0.005);
        }
      } else {
        expect(out.shift).toBe(0);           // 双脚着地时重心回中间
        expect(out.sink).toBe(0);
      }
    }
    expect(sawLeftSwing && sawRightSwing).toBe(true);
  });

  it('停步 hold 期间身体先转掉的角度，接管时还原成落后角（不当成新站姿）', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    // 1) 站定几帧：ref 采到真站姿（外八 8°）
    for (let i = 0; i < 5; i++) {
      updateTurnFeet(st, cfg, {
        dt, bodyYaw: 0, bodyX: 0, bodyZ: 0, feet: natural(0), canTake: true,
      });
    }
    expect(st.refValid).toBe(true);
    // 2) 身体转到 13°，脚被 hold 钉着一动不动（这就是「停步后脚被锁住」的现场）
    const held = natural(0);
    const out = updateTurnFeet(st, cfg, {
      dt, bodyYaw: 13 * DEG, bodyX: 0, bodyZ: 0, feet: held, canTake: true,
    });
    expect(out.active).toBe(true);
    // 落后角 = 身体转掉的 13°，站姿仍是外八 8°（不是 21°）
    expect(Math.abs(out.err[0] - 13 * DEG)).toBeLessThan(0.5 * DEG);
    expect(Math.abs(st.stance[0] - LOCAL[0].yaw)).toBeLessThan(1e-6);
    // 目标朝向仍是脚现在的位置（接管瞬间不跳），差量交给后续的碾转 / 倒脚步
    expect(Math.abs(wrapAngle(out.yaws[0] - held[0].yaw))).toBeLessThan(1e-6);
  });

  it('走起来 / 攻击时立刻交还，不接管', () => {
    const st = createTurnFeetState();
    const out = updateTurnFeet(st, cfg, {
      dt: 1 / 60, bodyYaw: 90 * DEG, bodyX: 0, bodyZ: 0, feet: natural(90 * DEG), canTake: false,
    });
    expect(out.active).toBe(false);
    expect(st.active).toBe(false);
  });

  it('身体没转（< engageDeg）时不接管，站桩微摆留给 FK', () => {
    const st = createTurnFeetState();
    for (let i = 0; i < 10; i++) {
      const out = updateTurnFeet(st, cfg, {
        dt: 1 / 60, bodyYaw: 2 * DEG, bodyX: 0, bodyZ: 0, feet: natural(2 * DEG), canTake: true,
      });
      expect(out.active).toBe(false);
    }
    expect(st.active).toBe(false);
  });

  it('接管那一帧脚不跳（目标就是脚现在待的地方）', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    // 身体一帧转 5°：超过 engageDeg，脚的自然位姿也跟着转过去了
    const out = updateTurnFeet(st, cfg, {
      dt, bodyYaw: 5 * DEG, bodyX: 0, bodyZ: 0, feet: natural(5 * DEG), canTake: true,
    });
    expect(out.active).toBe(true);
    expect(Math.abs(wrapAngle(out.yaws[0] - natural(5 * DEG)[0].yaw))).toBeLessThan(1e-6);
    expect(Math.abs(wrapAngle(out.yaws[1] - natural(5 * DEG)[1].yaw))).toBeLessThan(1e-6);
  });

  it('启动瞬态读数（相对偏航 112° / 站位离谱）时不接管，等下一帧', () => {
    const st = createTurnFeetState();
    const dt = 1 / 60;
    const bad: [Foot, Foot] = [
      { x: -1.4, z: 1.2, yaw: (25 + 112) * DEG },
      { x: 1.4, z: 1.2, yaw: (25 + 122) * DEG },
    ];
    const out = updateTurnFeet(st, cfg, {
      dt, bodyYaw: 25 * DEG, bodyX: 0, bodyZ: 0, feet: bad, canTake: true,
    });
    expect(out.active).toBe(false);
    expect(st.deferred).toBe(1);
    // 下一帧姿势正常了 —— 立刻接管，且基线是正常的站姿（不是那 112°）
    const ok = updateTurnFeet(st, cfg, {
      dt, bodyYaw: 26 * DEG, bodyX: 0, bodyZ: 0, feet: natural(26 * DEG), canTake: true,
    });
    expect(ok.active).toBe(true);
    expect(Math.abs(st.stance[0] - LOCAL[0].yaw)).toBeLessThan(1e-6);
  });
});
