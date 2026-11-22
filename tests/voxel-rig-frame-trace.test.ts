/**
 * 逐帧行为对拍（结构改造的安全网）。
 *
 * 为什么需要它：`determinism` 只覆盖 Core 状态，**不覆盖渲染层**。
 * `voxel-rig.ts` 的 update() 是一条 1500 行流水线，里头有几十个跨帧 `let`；
 * 搬文件、拆函数时只要有一个量漏搬 / 归零点挪位，`tsc` 不会报、Core 快照也不会漂，
 * 但观感会坏 —— 这是历史上「查半天查不对」的根源。
 *
 * 做法：驱动一串固定剧本（走 / 跑 / 攻击 / 受击 / 停步 / 转身 / 滞空 / 换武器），
 * 每帧对所有读数 + 整棵骨架树的局部变换取值，量化后哈希，与 golden 逐帧对比。
 *
 * 唯一允许的更新方式：`UPDATE_FRAME_TRACE=1 npx vitest run tests/voxel-rig-frame-trace.test.ts`
 * —— 只在**确认观感变化是有意为之**时才这么干。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createVoxelRig } from '../src/presentation/voxel-rig';
import { traitsTable } from '../src/core/weapon-traits';
import { CONFIG, intent, makeWorld, run } from './helpers';
import type { Intents } from '../src/core';
import { type RigStage, mountRig } from './rig-stage';

const GOLDEN = new URL('./__golden__/voxel-rig-frame-trace.json', import.meta.url);

type ScriptStep = { note: string; frames: number; intent: Partial<Intents> };

/**
 * 剧本只用「玩家可做的事」表达，不塞内部状态。
 * 顺序刻意覆盖 update() 里的各个阶段，让每条分支都至少跑到一次。
 */
const SCRIPT: ScriptStep[] = [
  { note: '待机（呼吸 / 待机站姿）', frames: 24, intent: {} },
  { note: '前进（步态 / 落脚 IK / 重心转移）', frames: 40, intent: { moveZ: 1 } },
  { note: '前进 + 疾跑', frames: 30, intent: { moveZ: 1, sprintHeld: true } },
  { note: '后退', frames: 24, intent: { moveZ: -1 } },
  { note: '横向移动（下盘偏航）', frames: 30, intent: { moveX: 1 } },
  { note: '站立起手（攻击 windup）', frames: 8, intent: { attackPressed: true } },
  { note: '攻击 active → recovery', frames: 34, intent: {} },
  { note: '移动中攻击（跨步）', frames: 20, intent: { moveZ: 1, attackHeld: true } },
  { note: '停步收相', frames: 28, intent: {} },
  { note: '原地转身（甩镜头绕背）', frames: 40, intent: {} },
  { note: '滞空（跳跃）', frames: 18, intent: { jumpPressed: true } },
  { note: '换武器 → 弓（弓蓄力）', frames: 6, intent: { weaponSlot: 5 } },
  { note: '弓蓄力 → 释放', frames: 30, intent: { attackHeld: true } },
  { note: '松开释放', frames: 24, intent: { attackReleased: true } },
  { note: '换武器 → 法杖（引导）', frames: 6, intent: { weaponSlot: 4 } },
  { note: '法杖施法1', frames: 30, intent: { attackPressed: true } },
  { note: '收势待机', frames: 30, intent: {} },
];

const SKIP_READOUTS = new Set([
  // 有副作用 / 需要参数 / 关资源，不属于「读数」
  'update', 'dispose', 'setClipT',
  'setAnimStages', 'soloAnimStage', 'restoreAnimStage', 'animStagePoseAt',
  // v0.9.306：落脚 IK 的逐脚诊断（锚点 / 目标 / 跨步落点 / 权重）。
  // 它是**按需打开的调试标记**，不是行为读数 —— 跟 `gaitDebug` 分家的原因就是这个
  // （见 `voxel-rig.footDebug` 的注释）。采进 hash 只会让以后调整诊断字段时必须
  // 重录整条 golden，而那跟姿态变没变毫无关系。
  'footDebug',
  // v0.9.393：三条链的统一投影（`dir / reach / pole / twist`）。纯诊断，行为一位没动 ——
  // 它读世界矩阵，但只在被调用时读，不写任何节点。
  'chainFramesDebug',
  // v0.9.394：腕第 3 轴（绕前臂长轴）的当前值。通道已开、驱动未接，恒 0 ——
  // 与姿态无关的诊断量；并进 `weaponDebug` 会让 golden 的 hash 无谓地变。
  'wristSpinDebug',
  // v0.9.389：同理，`footTargetDebug`（目标帧间位移 + IK 后脚位）也是按需调试标记。
  // v0.9.388 加它的时候漏了这一行 —— 结果 422 帧的 `ro` 全部变了，而姿态一帧没动
  // （诊断字段进哈希的代价就是这个：以后每调一次诊断都要重录整条 golden）。
  'footTargetDebug',
  // v0.9.397：主手挂点「链俯仰」口径对照。同样是与姿态无关的诊断 —— 进了哈希
  // 就等于「以后每次调这个读数都要重录 422 帧」。
  'bladeSolveDebug',
]);

/** 量化到 4 位小数：够严（毫米级），又不至于被浮点尾数抖动打红。 */
function q(v: number): number {
  return Number.isFinite(v) ? Number(v.toFixed(4)) : Number.NaN;
}

function flat(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return q(v);
  if (typeof v === 'boolean' || typeof v === 'string') return v;
  if (depth > 3) return '<deep>';
  if (Array.isArray(v)) return v.map((x) => flat(x, depth + 1));
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    // THREE.Vector3 / Quaternion / Euler：取数值三元组，别把原型链带进快照
    if ('x' in o && 'y' in o && 'z' in o && Object.keys(o).length <= 5) {
      return [q(o.x as number), q(o.y as number), q(o.z as number)];
    }
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) out[k] = flat(o[k], depth + 1);
    return out;
  }
  return String(v);
}

/** FNV-1a 32 位：只要一个字符不同就换哈希，够用来做「逐帧指纹」。 */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * 整棵骨架树的局部变换指纹。
 *
 * 用局部值（position / quaternion）而不是世界矩阵：update() 写的正是局部值，
 * 世界矩阵要额外 updateMatrixWorld，反而会掩盖「某层没写」的问题。
 * 也记 visible：武器切换 / 收纳状态一变它就翻。
 */
function treeSig(root: { traverse: (cb: (o: any) => void) => void }): string {
  const parts: string[] = [];
  root.traverse((o: any) => {
    const p = o.position;
    const r = o.quaternion;
    parts.push(
      `${o.name || '?'}:${q(p.x)},${q(p.y)},${q(p.z)}/${q(r.x)},${q(r.y)},${q(r.z)},${q(r.w)}/${o.visible ? 1 : 0}`,
    );
  });
  return hash(parts.join('|'));
}

/**
 * 整棵骨架树的**世界**变换指纹。
 *
 * `treeSig` 记局部值，那是 `update()` 真正写的东西，抓「某层没写」最灵。但它对
 * 「同一个世界结果换个节点挂」是**盲的**：把腕部滞后角从 `wrist` 节点挪到 `hand`
 * 节点，画面一模一样（`hand·wrist` 的乘积不变），局部值却整棵树都变了。
 *
 * 所以多记一列世界指纹。规矩是：**局部值可以重排，世界值不许动**。
 * 搬通道时若 `tree` 变了而 `world` 没变，那是「换了写法」；
 * `world` 也变了，才是「换了姿态」—— 后者必须有人解释。
 *
 * 只取平移与旋转矩阵的前两列（第三列是前两列的叉积，冗余）。
 */
function worldSig(root: {
  traverse: (cb: (o: any) => void) => void;
}, stage: RigStage): string {
  // v0.9.361：从 `holder`（等价线上的 `playerRoot`）起算，位置与朝向都算进去。
  // 旧版从 `rig.group` 起算，而 `rig.group` 在线上恒在原点、朝向恒 0 —— 这份指纹
  // 一直记的是「角色站在原点、面朝 +Z」的世界，和线上对不上。
  stage.update();
  const parts: string[] = [];
  root.traverse((o: any) => {
    const e = o.matrixWorld.elements;
    parts.push(
      `${o.name || '?'}:${q(e[12])},${q(e[13])},${q(e[14])}`
      + `/${q(e[0])},${q(e[1])},${q(e[2])},${q(e[4])},${q(e[5])},${q(e[6])}`,
    );
  });
  return hash(parts.join('|'));
}

function readouts(rig: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(rig).sort()) {
    const f = rig[k];
    if (typeof f !== 'function' || SKIP_READOUTS.has(k) || f.length > 0) continue;
    try {
      out[k] = hash(JSON.stringify(flat((f as () => unknown)())));
    } catch {
      out[k] = 'throw';
    }
  }
  return out;
}

/**
 * 出问题时定位单个读数：`DUMP_FRAME=137 npx vitest run tests/voxel-rig-frame-trace.test.ts`
 * 会打印该帧全部读数的实际取值（golden 里只存哈希，省体积）。
 */
function dumpFrame(n: number): void {
  const w = makeWorld();
  const rig = makeRig();
  const stage = mountRig(rig as never);
  stage.place(w.character);
  stage.update();
  let i = 0;
  for (const sc of SCRIPT) {
    for (let f = 0; f < sc.frames; f++) {
      run(w, 1, intent(sc.intent));
      step(rig, w, stage);
      if (i === n) {
        const raw: Record<string, unknown> = {};
        for (const k of Object.keys(rig).sort()) {
          const fn = rig[k];
          if (typeof fn !== 'function' || SKIP_READOUTS.has(k) || fn.length > 0) continue;
          try { raw[k] = flat((fn as () => unknown)()); } catch { raw[k] = 'throw'; }
        }
        // eslint-disable-next-line no-console
        console.log(`[frame-trace] 第 ${n} 帧（${sc.note}）\n` + JSON.stringify(raw, null, 1));
        (rig.dispose as () => void)();
        return;
      }
      i++;
    }
  }
}

type Frame = {
  i: number; note: string;
  /** 局部变换指纹（`update()` 写的就是局部值） */
  tree: string;
  /** 世界变换指纹（换节点挂 / 换写法时唯一可信的那一列） */
  world: string;
  ro: Record<string, string>;
};

const makeRig = (): Record<string, unknown> => createVoxelRig(
  CONFIG.view.voxel,
  CONFIG.view.colors,
  makeWorld().config.moveSpeed,
  CONFIG.view.orientation,
  CONFIG.view.gait,
  CONFIG.view.weaponMount,
  CONFIG.view.lean,
  CONFIG.view.hurt,
  CONFIG.view.animation,
  CONFIG.view.ik,
  CONFIG.view.links,
  CONFIG.view.weaponWrist,
  CONFIG.view.balance,
  traitsTable(CONFIG.core.combat),
) as unknown as Record<string, unknown>;

/**
 * 一帧：摆父节点（位置 + `bodyYaw`）→ `rig.update` → 刷世界矩阵。
 *
 * v0.9.361 之前这里只有中间那一步。缺的两步正是 `three-scene` 每帧做的事，
 * 而 `bodyYaw` 在这套剧本里并不恒 0（后退段 91°、横移段 158°）—— 于是 IK 一直在
 * 「骨架朝向 0」的坐标系里解算，`treeSig` 记的也是那个姿态。
 */
const step = (rig: Record<string, unknown>, w: ReturnType<typeof makeWorld>, stage: RigStage): void => {
  stage.place(w.character);
  (rig.update as (...a: unknown[]) => void)(
    w.character, w.combat, w.playerHurt, w.config.fixedDt,
    false, w.time, w.playerLink, w.turnInPlace,
  );
  stage.update();
};

function capture(): Frame[] {
  const w = makeWorld();
  const rig = makeRig();
  const stage = mountRig(rig as never);
  stage.place(w.character);
  stage.update();

  const frames: Frame[] = [];
  let i = 0;
  for (const sc of SCRIPT) {
    for (let f = 0; f < sc.frames; f++) {
      run(w, 1, intent(sc.intent));
      step(rig, w, stage);
      frames.push({
        i: i++,
        note: sc.note,
        tree: treeSig(rig.group as never),
        world: worldSig(rig.group as never, stage),
        ro: readouts(rig),
      });
    }
  }
  (rig.dispose as () => void)();
  return frames;
}

describe('voxel-rig 逐帧行为对拍（结构改造安全网）', () => {
  it('固定剧本下每帧骨架树 + 读数与 golden 一致', () => {
    if (process.env.DUMP_FRAME) {
      dumpFrame(Number(process.env.DUMP_FRAME));
      return;
    }
    const frames = capture();

    // 导出当前实现的结果（不比对）：用来做「改造前 vs 改造后」的逐帧对照 ——
    // 重录 golden 会覆盖证据，所以先导出、比完再录。
    const out = process.env.FRAME_TRACE_OUT;
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify({ script: SCRIPT, frames }, null, 1) + '\n');
      return;
    }

    if (process.env.UPDATE_FRAME_TRACE === '1' || !existsSync(GOLDEN)) {
      mkdirSync(dirname(GOLDEN.pathname), { recursive: true });
      writeFileSync(GOLDEN, JSON.stringify({ script: SCRIPT, frames }, null, 1) + '\n');
      // eslint-disable-next-line no-console
      console.log(`[frame-trace] 已写入 golden：${frames.length} 帧`);
      return;
    }

    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as { frames: Frame[] };

    expect(frames.length).toBe(golden.frames.length);

    for (let k = 0; k < frames.length; k++) {
      const a = frames[k];
      const b = golden.frames[k];
      // 世界值先比：它变了是「姿态变了」，局部值变了可能只是「换了写法」。
      if (a.world !== b.world) {
        expect.fail(
          `第 ${a.i} 帧（${a.note}）世界变换变了：${b.world} → ${a.world}\n`
          + '  这一列不认「换个节点挂 / 换个写法」—— 世界结果必须一致，不一致就是姿态真的变了。',
        );
      }
      if (a.tree !== b.tree) {
        expect.fail(
          `第 ${a.i} 帧（${a.note}）骨架树指纹变了：${b.tree} → ${a.tree}\n`
          + `  定位单读数：DUMP_FRAME=${a.i} npx vitest run tests/voxel-rig-frame-trace.test.ts`,
        );
      }
      for (const key of Object.keys(a.ro)) {
        // 新增读数键（golden 里没有）**放行**：它是可观测性的增量，不是行为变化。
        // golden 是某个时刻的快照，不可能预知以后加了哪个诊断字段；把它判红只会逼人
        // 无条件重录 golden，反而丢掉「tree / world 有没有变」这个真正的信号。
        // 危险方向在下一段的 `dropped`：**存在的东西看不见了**才要拦。
        if (!(key in b.ro)) continue;
        if (a.ro[key] !== b.ro[key]) {
          expect.fail(
            `第 ${a.i} 帧（${a.note}）读数 ${key} 变了（${b.ro[key]} → ${a.ro[key]}）\n`
            + `  定位：DUMP_FRAME=${a.i} npx vitest run tests/voxel-rig-frame-trace.test.ts`,
          );
        }
      }
      const dropped = Object.keys(b.ro).filter((key) => !(key in a.ro));
      if (dropped.length) {
        expect.fail(`第 ${a.i} 帧读数 ${dropped.join(', ')} 消失了（返回表成员被删或改成带参）`);
      }
    }
  });

  it('重复实例化两次，结果逐帧一致（无隐藏的模块级状态）', () => {
    const a = capture();
    const b = capture();
    expect(a.length).toBe(b.length);
    for (let k = 0; k < a.length; k++) {
      if (a[k].tree !== b[k].tree || a[k].world !== b[k].world) {
        expect.fail(`第 ${a[k].i} 帧（${a[k].note}）两次实例化结果不同 —— 存在模块级可变状态`);
      }
    }
  });
});
