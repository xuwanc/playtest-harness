import { traitsTable } from '../src/core/weapon-traits';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { wrapAngle, step, restoreWorld, snapshot } from '../src/core';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import type { VoxelRig } from '../src/presentation/voxel-rig';
import { solveTurnStep, stopYawFade } from '../src/presentation/gait';
import { makeWorld, intent, run } from './helpers';
import { rigNodes } from './rig-nodes';
import { MECH_GAIT, RAW_CONFIG } from './mech-gait';
import type { GaitViewConfig, IKViewConfig, TurnInPlaceState } from '../src/core';

// 最小 DOM stub：createVoxelRig 不依赖 canvas，但保持与既有骨架用例一致
const g = globalThis as any;
if (!g.document) {
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
}

function makeRig(gait: GaitViewConfig = MECH_GAIT, ikCfg?: IKViewConfig): VoxelRig {
  return createVoxelRig(
    RAW_CONFIG.view.voxel, RAW_CONFIG.view.colors, RAW_CONFIG.core.moveSpeed,
    RAW_CONFIG.view.orientation, gait, RAW_CONFIG.view.weaponMount,
    RAW_CONFIG.view.lean, RAW_CONFIG.view.hurt, RAW_CONFIG.view.animation, ikCfg, undefined, undefined, undefined, traitsTable(RAW_CONFIG.core.combat)
  );
}

const DEG = Math.PI / 180;
/** 背后目视方向：facing 初始 0（朝 +Z），-Z 即 180° */
const BEHIND = intent({ aimActive: true, aimX: 0, aimZ: -1 });

/* -------------------------------------------------------------------------- *
 * 1) 默认参数（v9s 定稿）
 * -------------------------------------------------------------------------- */
describe('v9s 默认参数', () => {
  it('胸随下盘旋转 0.6 / 上限 40°，停步偏差默认 inStop，转身踏步已启用', () => {
    const gait = RAW_CONFIG.view.gait;
    expect(gait.chestYawScale).toBe(0.6);
    expect(gait.chestYawMaxDeg).toBe(40);
    expect(gait.stopYawBlendMode).toBe('inStop');
    expect(gait.stopYawAfterSec).toBe(0.3);
    // v9s.167：旧的「按 progress 摆腿」踏步通道退役 —— 站桩转身改由 turn-feet 接管
    // （支撑脚钉在世界位姿上，落后超 startDeg 倒一步，最多落后 maxDeg）
    //
    // v0.9.364：45/70 → 25/45。45° 的容忍度意味着「身体转过去 45°、脚还钉在原地」，
    // 那 45° 全落在膝上 —— 缓慢拖朝向（技能2）时读作「腿被拧着」。技能2 拖 90° 的
    // 实测脚-身夹角从 38° 降到 17°。再往下（20/40）会碰 `foot-ik-legspan` 的
    // 残差上限：抬脚更频繁，抬脚那一帧 IK 追一个移动目标，残差 15.4mm（腿长 3.8%）。
    expect(gait.turnStepEnabled).toBe(false);
    expect(gait.turnFeet.enabled).toBe(true);
    expect(gait.turnFeet.startDeg).toBe(25);
    expect(gait.turnFeet.maxDeg).toBe(45);
    expect(gait.turnStepPitch).toBe(0.5);
    expect(gait.turnStepKnee).toBe(0.35);
    expect(gait.turnStepDip).toBe(0.02);
  });

  it('Core 原地转身配置与模块开关写入默认配置 / World', () => {
    const tip = RAW_CONFIG.core.turnInPlace;
    expect(tip.enabled).toBe(true);
    expect(tip.triggerDeg).toBe(50);
    expect(tip.settleDeg).toBe(8);
    expect(tip.durationSec).toBe(0.45);
    expect(tip.idleSpeedRatio).toBe(0.05);
    expect(tip.inputDeadZone).toBe(0.12);
    expect(tip.lookRange).toBe(0);
    expect(tip.armSec).toBe(0.03);
    const w = makeWorld();
    expect(w.modules.turnInPlace).toBe(true);
    expect(w.turnInPlace.phase).toBe('idle');
    expect(w.turnInPlace.progress).toBe(0);
  });
});

/* -------------------------------------------------------------------------- *
 * 2) 停步偏差淡出系数（纯函数）
 * -------------------------------------------------------------------------- */
describe('v9s stopYawFade：两种消化窗口', () => {
  it('inStop：收相内从 1 平滑压到 0，单调递减', () => {
    expect(stopYawFade(0, 'inStop', true)).toBe(1);
    expect(stopYawFade(1, 'inStop', true)).toBe(0);
    expect(stopYawFade(0.5, 'inStop', true)).toBeCloseTo(0.5, 9);
    let prev = 1;
    for (let i = 1; i <= 20; i++) {
      const v = stopYawFade(i / 20, 'inStop', true);
      expect(v).toBeLessThanOrEqual(prev + 1e-9);
      prev = v;
    }
  });

  it('afterStop：收相期间保持 1，收相结束后按独立进度消化', () => {
    expect(stopYawFade(0, 'afterStop', true)).toBe(1);
    expect(stopYawFade(1, 'afterStop', true)).toBe(1);
    expect(stopYawFade(0, 'afterStop', false)).toBe(1);
    expect(stopYawFade(0.5, 'afterStop', false)).toBeCloseTo(0.5, 9);
    expect(stopYawFade(1, 'afterStop', false)).toBe(0);
  });

  it('inStop 收相结束后恒 0，且两端导数为 0（不抽动）', () => {
    expect(stopYawFade(0.7, 'inStop', false)).toBe(0);
    const h = 1e-4;
    const d0 = (stopYawFade(h, 'inStop', true) - stopYawFade(0, 'inStop', true)) / h;
    const d1 = (stopYawFade(1, 'inStop', true) - stopYawFade(1 - h, 'inStop', true)) / h;
    expect(Math.abs(d0)).toBeLessThan(0.01);
    expect(Math.abs(d1)).toBeLessThan(0.01);
  });
});

/* -------------------------------------------------------------------------- *
 * 3) 原地转身踏步姿态（纯函数）
 * -------------------------------------------------------------------------- */
// v9s.167：这套「按 progress 摆腿」的踏步不再是生产路径（配置默认关），但函数保留
// 供 A/B 对照 —— 用例显式打开它，覆盖的是解算本身，不是默认配置。
const TURN_STEP_ON: GaitViewConfig = { ...MECH_GAIT, turnStepEnabled: true };

describe('v9s solveTurnStep', () => {
  it('两端值与导数均为 0，中段达到峰值', () => {
    expect(solveTurnStep(0, 1, TURN_STEP_ON).env).toBe(0);
    expect(solveTurnStep(1, 1, TURN_STEP_ON).env).toBe(0);
    expect(solveTurnStep(0.5, 1, TURN_STEP_ON).env).toBeCloseTo(1, 9);
    const h = 1e-4;
    expect(Math.abs(solveTurnStep(h, 1, TURN_STEP_ON).env)).toBeLessThan(1e-5);
  });

  it('转向方向决定领先腿：右转左腿幅度大，左转右腿幅度大', () => {
    const r = solveTurnStep(0.5, 1, TURN_STEP_ON);
    const l = solveTurnStep(0.5, -1, TURN_STEP_ON);
    expect(Math.abs(r.legR.pitchX)).toBeGreaterThan(Math.abs(r.legL.pitchX));
    expect(Math.abs(l.legL.pitchX)).toBeGreaterThan(Math.abs(l.legR.pitchX));
    expect(r.legR.rollZ).toBeGreaterThan(0);
    expect(l.legR.rollZ).toBeLessThan(0);
    expect(r.legR.kneeX).toBeGreaterThan(0);
    expect(r.pelvisY).toBeLessThan(0);
  });

  it('enabled=false 精确回到全零（纯插值转身 A/B）', () => {
    const off = { ...MECH_GAIT, turnStepEnabled: false };
    const p = solveTurnStep(0.5, 1, off);
    expect(p.env).toBe(0);
    expect(p.legR.pitchX).toBe(0);
    expect(p.legL.kneeX).toBe(0);
    expect(p.pelvisY).toBe(0);
  });
});

/* -------------------------------------------------------------------------- *
 * 4) Core 原地转身状态机
 * -------------------------------------------------------------------------- */
describe('v9s Core turnInPlace：静止盯视触发、起步攻击立即中止', () => {
  it('目视方向在背后 → 超过阈值才触发，快照目标角并留余角', () => {
    const w = makeWorld();
    w.modules.dummies = false;
    w.modules.gaze = false;   // 隔离威胁注视：本测试验证「身体转向瞄准方向」的转身机制本身
    // 前 1 帧仍在防抖窗口内（armSec=0.03 ≈ 2 帧）
    run(w, 1, BEHIND);
    expect(w.turnInPlace.phase).toBe('idle');
    run(w, 6, BEHIND);
    expect(w.turnInPlace.phase).toBe('active');
    const t = w.turnInPlace;
    expect(t.dir).toBe(1);
    expect(Math.abs(wrapAngle(t.targetYaw - (Math.PI - 8 * DEG)))).toBeLessThan(0.02);
    expect(t.progress).toBeGreaterThan(0);
    expect(t.progress).toBeLessThan(1);
  });

  it('转身按固定进度推进 bodyYaw，完成后回 idle 且不残留', () => {
    const w = makeWorld();
    w.modules.dummies = false;
    w.modules.gaze = false;   // 隔离威胁注视：身体应转向瞄准方向（背后），而非威胁质心
    run(w, 9, BEHIND);
    expect(w.turnInPlace.phase).toBe('active');
    const mid = w.character.bodyYaw;
    expect(Math.abs(mid)).toBeGreaterThan(0.01);
    run(w, 40, BEHIND);   // 0.67s > durationSec 0.45
    expect(w.turnInPlace.phase).toBe('idle');
    expect(w.turnInPlace.progress).toBe(0);
    // 已经转到目标方向附近（余角 8° + 之后 approach 的少量追赶）
    expect(Math.abs(wrapAngle(w.character.bodyYaw - Math.PI))).toBeLessThan(20 * DEG);
  });

  it('小夹角不触发（仍走常规平滑插值），不会每帧抖动触发', () => {
    const w = makeWorld();
    w.modules.dummies = false;
    const near = intent({ aimActive: true, aimX: 0.1, aimZ: 1 });
    run(w, 60, near);
    expect(w.turnInPlace.phase).toBe('idle');
    expect(w.turnInPlace.armTime).toBe(0);
  });

  it('起步 / 攻击 / 冲刺 / 跳跃任一发生立即中止，交还常规 approach', () => {
    for (const abort of [
      intent({ moveX: 0, moveZ: 1 }),
      intent({ attackPressed: true }),
      intent({ sprintPressed: true }),
      intent({ jumpPressed: true }),
      intent({ skill2Pressed: true }),
    ]) {
      const w = makeWorld();
      w.modules.dummies = false;
      run(w, 10, BEHIND);
      expect(w.turnInPlace.phase).toBe('active');
      step(w, w.config.fixedDt, abort);
      expect(w.turnInPlace.phase).toBe('idle');
      expect(w.turnInPlace.progress).toBe(0);
      expect(w.turnInPlace.armTime).toBe(0);
    }
  });

  it('模块开关 / 配置总闸关闭后状态冻结且不留残留', () => {
    for (const disable of [
      (w: ReturnType<typeof makeWorld>) => { w.modules.turnInPlace = false; },
      (w: ReturnType<typeof makeWorld>) => { w.config.turnInPlace.enabled = false; },
    ]) {
      const w = makeWorld();
      w.modules.dummies = false;
      run(w, 10, BEHIND);
      expect(w.turnInPlace.phase).toBe('active');
      disable(w);
      step(w, w.config.fixedDt, BEHIND);
      expect(w.turnInPlace.phase).toBe('idle');
      expect(w.turnInPlace.targetYaw).toBe(0);
      expect(w.character.bodyYaw).toBeLessThan(Math.PI); // 没有被继续推到目标角
    }
  });

  it('v9s.4：附近假人不再触发整身转身（普通注视只转头），身体保持不动', () => {
    const w = makeWorld();
    w.modules.dummies = false;         // 冻结 AI，位置仍保留
    w.modules.targeting = false;       // 无锁定
    const p = w.character.position;
    // 只留一个假人放在玩家左后方（约 -135°），其余移到范围外
    w.dummies.forEach((d, i) => {
      d.position.x = p.x + (i === 0 ? -2 : 100);
      d.position.z = p.z + (i === 0 ? -2 : 100);
    });
    run(w, 15, intent());
    // 旧逻辑会「由最近假人兜底」触发原地转身；v9s.4 起普通注视只转头，不拽身体
    expect(w.turnInPlace.phase).toBe('idle');
    expect(Math.abs(wrapAngle(w.character.bodyYaw))).toBeLessThan(2 * DEG);
  });

  it('转身状态随 World 快照 / 恢复无损，可回放', () => {
    const w = makeWorld();
    w.modules.dummies = false;
    run(w, 12, BEHIND);
    const before = snapshot(w);
    const restored = restoreWorld(before);
    expect(restored.turnInPlace.phase).toBe('active');
    expect(snapshot(restored)).toBe(before);
    run(w, 30, BEHIND);
    run(restored, 30, BEHIND);
    expect(snapshot(restored)).toBe(snapshot(w));
  });

  it('转身期间不写 position / velocity（纯朝向机制，无位移）', () => {
    const w = makeWorld();
    w.modules.dummies = false;
    const before = JSON.stringify(w.character.position);
    run(w, 30, BEHIND);
    expect(JSON.stringify(w.character.position)).toBe(before);
    expect(Math.hypot(w.character.velocity.x, w.character.velocity.z)).toBeLessThan(1e-6);
  });
});

/* -------------------------------------------------------------------------- *
 * 5) 骨架：停步偏差在收相内消化 + 停步惯性整体带动下半身
 * -------------------------------------------------------------------------- */
describe('v9s 骨架：停步偏差消化与惯性 IK', () => {
  /** 用纯侧移制造 hipYaw，松手后逐帧记录收相进度 / 淡出系数 / hipYaw */
  function stopTrace(gait: GaitViewConfig) {
    const w = makeWorld();
    w.modules.targeting = false;
    w.modules.turnInPlace = false;
    // v0.9.369：这条测的是「松手后的收相」，必须让 bodyYaw 真的停下来。夹具里的 4 个
    // 假人会激活注视，facing 一路跟着威胁中心走 —— 底盘按规则不动，落后就会一直涨，
    // 量到的不是收相。注视另有专项用例。
    w.modules.gaze = false;
    const rig = makeRig(gait, RAW_CONFIG.view.ik);
    run(w, 90, intent({ moveX: 1, moveZ: 0 }));
    const trace: Array<{ t: number; fade: number; hip: number }> = [];
    for (let i = 0; i < 100; i++) {
      run(w, 1, intent({}));
      rig.group.rotation.y = w.character.bodyYaw;
      rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt, false);
      const d = rig.gaitDebug();
      if (d.stopT >= 0) trace.push({ t: d.stopT, fade: d.stopYawFade, hip: d.hipYaw });
    }
    return { trace, rig };
  }

  it('inStop：收相内淡出系数从 1 降到 0，收相结束 hipYaw 已归零（不再有后续插值）', () => {
    const { trace } = stopTrace({ ...MECH_GAIT, stopYawBlendMode: 'inStop' });
    expect(trace.length).toBeGreaterThan(10);
    expect(trace[0].fade).toBeGreaterThan(0.8);
    expect(trace[trace.length - 1].fade).toBeLessThan(0.02);
    // 收相末尾 hipYaw 应已接近 0 —— 修掉「停步完成后明显插值到目标方向」
    expect(Math.abs(trace[trace.length - 1].hip)).toBeLessThan(0.02);
  });

  it('afterStop：收相期间保持偏转，收相结束后才消化（急停顿感）', () => {
    const { trace } = stopTrace({ ...MECH_GAIT, stopYawBlendMode: 'afterStop', stopYawAfterSec: 0.3 });
    expect(trace.length).toBeGreaterThan(10);
    // 收相前 80% 系数仍接近 1
    const early = trace.filter((x) => x.t < 0.8);
    expect(early.length).toBeGreaterThan(3);
    expect(Math.min(...early.map((x) => x.fade))).toBeGreaterThan(0.9);
  });

  it('站桩转身：脚钉在世界朝向上（倒脚步接管），旧踏步通道输出为 0', () => {
    const w = makeWorld();
    const rig = makeRig(MECH_GAIT, RAW_CONFIG.view.ik);
    const c = w.character;
    const dt = w.config.fixedDt;
    // 真实场景里角色朝向挂在 rig 外层的 group 上（`update()` 每帧把 root.rotation.y 归零，
    // 那是留给挥击转体的）。这里照抄那一层，否则「身体转了」在骨架里根本不成立。
    const holder = new THREE.Group();
    holder.add(rig.group);
    const ankle = (side: 'L' | 'R'): THREE.Object3D => rig.group.getObjectByName('ankle' + side)!;
    /** 脚掌朝向 = 脚掌局部 +Z 在世界里的投影（不用欧拉反解：侧倾会串扰） */
    const yawOf = (side: 'L' | 'R'): number => {
      const q = ankle(side).getWorldQuaternion(new THREE.Quaternion());
      const v = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      return Math.atan2(v.x, v.z);
    };
    const turn = (p: number): TurnInPlaceState => ({
      phase: 'active', fromYaw: 0, targetYaw: c.bodyYaw, dir: 1, progress: p, armTime: 0,
    });
    const step = (i: number): void => {
      holder.rotation.y = c.bodyYaw;
      rig.update(c, w.combat, w.playerHurt, dt, false, undefined, undefined, turn(i));
      holder.updateMatrixWorld(true);
    };
    // 先站定 20 帧：接管要求「量到的像站姿」，骨架还没稳的那几帧不该收
    for (let i = 0; i < 20; i++) step(0);

    // 取局部 −X 那一侧：v9s.x 骨架 L/R 改按解剖学对齐前它叫 ankleL，改名后叫 ankleR。
    // 站桩转身左右不对称（一只脚做轴、另一只倒步），必须固定到同一物理侧。
    let footYaw0 = yawOf('R');
    /**
     * v0.9.364：窗口从「前 8 帧（40°）」改成「前 startDeg 以内」。
     *
     * 这段要验证的是「还没到倒步阈值时脚真的钉住」——阈值本身就是窗口边界。
     * 写死 8 帧等于把 `startDeg=45` 抄进了测试：参数一改，测的就不再是那条不变式，
     * 而是「参数没变」。
     */
    const tfCfg = RAW_CONFIG.view.gait.turnFeet;
    const pinnedFrames = Math.max(1, Math.floor(tfCfg.startDeg / 5) - 1);
    let pinned = 0;
    let maxDrift = 0;
    let turnStep = 0;
    for (let i = 0; i < 40; i++) {
      c.bodyYaw = wrapAngle(c.bodyYaw + 5 * DEG);   // 身体每帧 5°
      step(i / 40);
      const cur = yawOf('R');
      if (i < pinnedFrames) pinned = Math.max(pinned, Math.abs(wrapAngle(cur - footYaw0)));
      maxDrift = Math.max(maxDrift, Math.abs(wrapAngle(cur - c.bodyYaw)));
      turnStep = Math.max(turnStep, rig.gaitDebug().turnStep);
      if (i === 7) footYaw0 = cur;
    }
    expect(turnStep).toBe(0);            // 旧「按 progress 摆腿」通道不再产生姿态
    // 到倒步阈值之前脚掌在世界里基本不动（真的钉住了，不是跟着转）
    expect(pinned, `前 ${pinnedFrames} 帧（${pinnedFrames * 5}°）脚掌漂移`).toBeLessThan(8 * DEG);
    // 落后不会无限累积：maxDeg + 站姿外八余量
    expect(maxDrift).toBeLessThan((tfCfg.maxDeg + 15) * DEG);
});
});

/* -------------------------------------------------------------------------- *
 * v9s.1 · 转身驱动权移交：修 dirJump（无输入单帧 170° 跳变）与「转身卡一下」
 * -------------------------------------------------------------------------- */
describe('v9s.1 转身驱动权移交：修 dirJump 与卡顿', () => {
  it('非拖拽（锁定背后目标）：激活帧 facing 不瞬跳到 targetYaw（修遥测 dirJump），激活期跟随 bodyYaw 平滑旋转并收敛', () => {
    const w = makeWorld();
    // v9s.4：无自动兜底后，用「锁定背后目标」构造非拖拽目视方向。
    // targeting 受 modules.dummies 总闸控制，故保留假人模块（设为 idle 避免攻击打断转身）。
    w.config.targeting.maxAngleDeg = 180;
    const p = w.character.position;
    // 背后放一个假人（朝向初始 +Z，假人在 -Z = 180°）
    w.dummies.forEach((d) => { d.position.x = p.x; d.position.z = p.z - 3; d.mode = 'idle'; });
    // 跑到激活
    for (let i = 0; i < 30 && w.turnInPlace.phase !== 'active'; i++) run(w, 1, intent());
    expect(w.turnInPlace.phase).toBe('active');
    let prevF = w.character.facing;
    let prevB = w.character.bodyYaw;
    let maxJump = 0;
    for (let i = 0; i < 50; i++) {
      run(w, 1, intent());
      const df = Math.abs(wrapAngle(w.character.facing - prevF));
      if (df > maxJump) maxJump = df;
      prevF = w.character.facing;
      prevB = w.character.bodyYaw;
    }
    // 单帧跳变远小于 50°，旧逻辑会在激活帧把 facing 从旧值瞬跳到 targetYaw（170°+）
    expect(maxJump).toBeLessThan(50 * DEG);
    // 非拖拽：facing 全程跟随 bodyYaw（不再写死 targetYaw）
    expect(Math.abs(wrapAngle(w.character.facing - w.character.bodyYaw))).toBeLessThan(2 * DEG);
    // 完成回到 idle，facing≈bodyYaw≈targetYaw（留余角，无回拉）
    expect(w.turnInPlace.phase).toBe('idle');
    expect(Math.abs(wrapAngle(w.character.facing - w.character.bodyYaw))).toBeLessThan(5 * DEG);
  });

  it('拖拽：激活前 orientation 跳过 approach，bodyYaw 不被预旋（修「转身卡一下」）', () => {
    const w = makeWorld();
    w.modules.dummies = false;
    // 关掉注视：本用例只验「拖拽分支」的驱动权移交（注视优先级更高，会盖住拖拽）
    w.modules.gaze = false;
    const start = w.character.bodyYaw;
    // 拖拽瞄准指向背后 (-Z)：facing 会被瞬间拉向 ~π，但 bodyYaw 不该提前甩过去
    run(w, 1, intent({ aimActive: true, aimX: 0, aimZ: -1 }));
    expect(w.turnInPlace.phase).toBe('idle'); // arm 防抖首帧尚未激活
    expect(Math.abs(wrapAngle(w.character.facing - start))).toBeGreaterThan(15 * DEG); // facing 已转向目视方向
    expect(Math.abs(wrapAngle(w.character.bodyYaw - start))).toBeLessThan(3 * DEG);   // bodyYaw 未预旋（approach 被跳过）
    // 继续：转身被触发并平滑进行
    for (let i = 0; i < 20 && w.turnInPlace.phase !== 'active'; i++) {
      run(w, 1, intent({ aimActive: true, aimX: 0, aimZ: -1 }));
    }
    expect(w.turnInPlace.phase).toBe('active');
  });
});
