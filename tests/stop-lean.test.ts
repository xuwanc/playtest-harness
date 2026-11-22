/**
 * 停步时的上身俯仰：**后仰要小、要慢**。
 *
 * ## 现象
 *
 * 跑动中上身微微前倾（实测 +1.6°），一松手上身猛地往后仰：
 * 第 60 帧 −1.2°、第 63 帧 −4.0°、第 69 帧 **−5.0°** —— 4 帧（67ms）内翻了 6.6°，
 * 然后慢慢回正。用户口径：「停步时忽然身体后仰再回正，这个后仰太快」。
 *
 * ## 它是什么
 *
 * 不是新加的一层，是 `leanForward` 的另一半：`along = 平滑加速度 · 身体前向`，
 * 刹车时 `along` 是负的 → `targetF = along × accelGain` 直接拿到负值。
 *
 * 为什么一帧就顶满：`friction = 14`、3.8 m/s 的减速度是 **−53 m/s²**，
 * `accelGain = 0.02` 一乘是 −1.06 rad，而两侧共用同一个 `maxForwardDeg = 13°`。
 * 也就是说刹车这一侧**从第一帧起就饱和**，而加速那一侧受 `accel` 限制、是渐进的。
 *
 * ## 修法
 *
 * 后仰单独限幅（`view.lean.maxBackDeg`，默认 6°），前倾路径一位没动。
 * 峰值 −5.0° → **−2.3°**，到峰值从 4 帧变成 10 帧（限幅提前介入，`smoothA` 的
 * 指数尾巴把后半段摊开了）。
 *
 * ## v0.9.385：真正让它柔的是**缓释**，不是限幅
 *
 * 限幅只管峰值，管不了斜率：`motion.leanForward = targetF` 是赋值，而 `friction=14`
 * 的减速是阶跃 —— 停步第一帧 `leanForward` 从 +0.34° 直接落到 **−6.00°**（67ms 内
 * 翻 6.3°），总俯仰单帧跳 **2.54°**。用户口径从「后仰太快」变成「挺步瞬间抬头、
 * 上身绷了一下」：不是仰得深，是**一帧到位**。
 *
 * v0.9.385 / v0.9.386 试过给「减速」单独开缓释通道（`backSmoothing` →
 * `decelSmoothing`），判据从 `along < 0` 修到 `v·a < 0` + 门闩。每一版都在回答
 * 「哪些变化该慢」，而用户的原话是「生硬的前俯后仰不真实，且不要特例判断」。
 *
 * v0.9.387 把判据全删了：沿向与侧向共用**同一条一阶惯性**（`lean.smoothing`，8/s），
 * `lean += (target − lean) · k`。后仰保留（减速时 `targetF` 为负），只是不再一帧到位。
 * 停步段总俯仰单帧 2.54° → **0.77°**；前后拖（W/S 交替）`leanForward` 单帧
 * 9.97° → **1.77°**。全向 / 前后拖 / 撞墙 / 转身的用例见 `tests/lean-inertia-equal`。
 *
 * ## 阈值
 *
 * −4°（峰值）：旧行为 −5.0° 会红，新行为 −2.1° 有余量。
 * 另加一条**斜率**：总俯仰单帧不超过 1.0°。赋值分支会让它回到 2.5° 以上。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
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

describe('停步 · 后仰幅度', () => {
  it('松手后的上身俯仰不低于 −4°（后仰限幅）', () => {
    const w = makeWorld();
    w.modules.gaze = false;
    // 自动转身会在停稳后踏步，把「停步」这一段盖住
    w.config.turnInPlace.enabled = false;
    const rig = makeRig();
    const stage = mountRig(rig as unknown as { group: THREE.Object3D });
    let upper: THREE.Object3D | null = null;
    rig.group.traverse((o: THREE.Object3D) => { if (!upper && o.name === 'upper') upper = o; });
    if (!upper) throw new Error('骨架缺少 upper 节点');

    const pitch: number[] = [];
    let i = 0;
    for (const sc of [
      { n: 'idle', f: 20, it: {} },
      { n: 'run', f: 40, it: { moveZ: 1 } },
      { n: 'stop', f: 80, it: {} },
    ]) {
      for (let k = 0; k < sc.f; k++) {
        run(w, 1, intent(sc.it as never));
        stage.place(w.character);
        rig.update(w.character, w.combat, w.playerHurt, w.config.fixedDt,
          false, w.time, w.playerLink, w.turnInPlace);
        stage.update();
        if (sc.n === 'stop') pitch.push((upper as THREE.Object3D).rotation.x * DEG);
        i++;
      }
    }
    rig.dispose();

    const min = Math.min(...pitch);
    expect(min, `停步段后仰峰值 ${min.toFixed(1)}°（${i} 帧）`).toBeGreaterThan(-4);
    // 斜率：一帧的跳变。限幅能压峰值，压不住「一帧翻 6°」的绷紧感。
    const maxStep = Math.max(...pitch.map((v, k) => (k ? Math.abs(v - pitch[k - 1]) : 0)));
    expect(maxStep, `停步段单帧最大变化 ${maxStep.toFixed(2)}°`).toBeLessThan(1.0);
    // 回正：收相走完后不该停在仰着的姿势里
    expect(pitch[pitch.length - 1], '停步 80 帧后仍未回正').toBeGreaterThan(-1);
  }, 60000);
});
