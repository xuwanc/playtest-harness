/**
 * v0.9.380 · 惯性倾斜的**支点几何**。
 *
 * ## 为什么要换
 *
 * 旧式是 `pelvisX = −leanSide × pelvisShift`，`pelvisShift` 与 `pelvisTiltGain` 之间
 * 没有任何几何关系。反推它隐含的支点：`0.018 / 0.35 = 5.1cm` —— 骨盆绕「髋下方 5cm」
 * 的一点转，不是脚底（40cm）。
 *
 * pitch 方向因此有一笔看不见的债：脚在髋下方 40cm，绕 5cm 支点转 4.55°，
 * 脚被前后甩 `0.349 × 0.0795 = 27.7mm`。脚又被 IK 钉死，腿只能被拉/压 27.7mm。
 *
 * ## 新式
 *
 * `pelvisPivot` ∈ [0,1]（0 = 髋，1 = 脚底），位移 = `legLen · pivot · sin(θ_p)`。
 * 这是「绕支点转 = 旋转 + 平移 (R−I)(C−P)」的小角度式，见 `inertia.ts` 的注释。
 *
 * 缺省（undefined）走旧式，逐位兼容 —— 头两个断言就是兼容性的守卫。
 *
 * ## v0.9.384 · 转臂乘的是**总倾角**
 *
 * 「位移 = `legLen · pivot · sin(θ_p)`」里的 θ 一度取的是 `pelvisRoll`（骨盆自己那份，
 * 过弯时约 `0.65 × leanSide`）。于是上身那一份把头顶推出去了，髋却没跟着推 ——
 * 腿竖直、腰折过去，读作「直着站探肩」。现在取 `leanSide`：骨盆是身体轴上的点，
 * 轴倒多少它就搬多少。守卫见「位移与倾斜怎么分配无关」那一条。
 */
import { describe, expect, it } from 'vitest';
import { solveInertiaPose } from '../src/presentation/inertia';
import type { LeanViewConfig } from '../src/core';
import { CONFIG } from './helpers';

const BASE: LeanViewConfig = { ...CONFIG.view.lean };
const LEG = 0.4;

// 默认把 `pelvisPivotRoll` 清掉：本文件测的是 `pelvisPivot`（两轴共用），
// 而线上配置单项设了 roll 的支点。不清的话「只改 pitch 支点」的用例会带上 roll 的。
function solve(over: Partial<LeanViewConfig>, f = 0.1, s = 0.1, legLen: number | undefined = LEG) {
  return solveInertiaPose(
    { leanForward: f, leanSide: s, crouchW: 0, legLen },
    { ...BASE, pelvisPivotRoll: undefined, ...over },
  );
}

describe('惯性倾斜的支点几何', () => {
  it('缺省 pelvisPivot → 走旧式线性位移（逐位等价）', () => {
    const r = solve({ pelvisPivot: undefined });
    const shift = BASE.pelvisShift;
    expect(r.pelvisX).toBe(-0.1 * shift);
    expect(r.pelvisZ).toBe(0.1 * shift);
  });

  it('pivot = 0（支点在髋）→ 零平移，倾角不变', () => {
    const r = solve({ pelvisPivot: 0 });
    expect(r.pelvisX).toBeCloseTo(0, 12);
    expect(r.pelvisZ).toBeCloseTo(0, 12);
    expect(r.pelvisPitch).toBeCloseTo(0.1 * BASE.pelvisTiltGain, 12);
    expect(r.pelvisRoll).toBeCloseTo(0.1 * BASE.pelvisTiltGain, 12);
  });

  it('pivot = 1（支点在脚底）→ 位移 = legLen · sin(倾角)', () => {
    const r = solve({ pelvisPivot: 1 });
    // 前后仍用骨盆自己那份（`pelvisPitch`）：腿在**前后**方向没有余量，
    // 用总倾角会把脚顶出臂展（实测 tall 的直腿帧 0 → 2，见 `docs/systems/inertia-lean.md`）
    expect(r.pelvisZ).toBeCloseTo(Math.sin(0.1 * BASE.pelvisTiltGain) * LEG, 12);
    // v0.9.384 · 侧向用**总倾角**：骨盆是身体轴上的点，轴倒多少它就搬多少
    expect(r.pelvisX).toBeCloseTo(-Math.sin(0.1) * LEG, 12);
  });

  it('位移与「倾斜怎么分配给骨盆 / 上身」无关（v0.9.384）', () => {
    // 同一份 `leanSide`，共线度 0（腰上折，骨盆只拿 35%）与 1（一根杆，骨盆拿满）：
    // 骨盆是身体轴上的点，轴倒的角度一样，它就该搬一样多。
    // 旧实现拿 `pelvisRoll` 算，两者差 sin(0.65s)/sin(s) ≈ 0.66 倍 —— 正是「腰折过去、
    // 髋没过去」的来源。
    const flat = solve({ pelvisPivot: 1 }, 0, 0.19, LEG);
    const rod = solveInertiaPose(
      { leanForward: 0, leanSide: 0.19, crouchW: 0, legLen: LEG, cohesion: 1 },
      { ...BASE, pelvisPivot: 1, pelvisPivotRoll: undefined },
    );
    expect(rod.pelvisX).toBeCloseTo(flat.pelvisX, 12);
    // 但两者的骨盆**自己**的倾角是不同的（那才是「折点在哪」）
    expect(Math.abs(rod.pelvisRoll)).toBeGreaterThan(Math.abs(flat.pelvisRoll));
  });

  it('pivot 随腿长缩放：同角度下位移与 legLen 成正比', () => {
    const a = solve({ pelvisPivot: 1 }, 0.1, 0.1, 0.4);
    const b = solve({ pelvisPivot: 1 }, 0.1, 0.1, 0.68);
    expect(b.pelvisZ / a.pelvisZ).toBeCloseTo(0.68 / 0.4, 9);
  });

  it('缺省 pelvisPivot 的线性式不受 v0.9.384 影响（它不读倾角拆分）', () => {
    // 旧式是 `−leanSide × pelvisShift`，本来就乘的是**总倾角** —— 这条分支没有那个 bug。
    const a = solve({ pelvisPivot: undefined });
    const b = solveInertiaPose(
      { leanForward: 0.1, leanSide: 0.1, crouchW: 0, legLen: LEG, cohesion: 1 },
      { ...BASE, pelvisPivot: undefined, pelvisPivotRoll: undefined },
    );
    expect(b.pelvisX).toBeCloseTo(a.pelvisX, 12);
  });

  it('legLen 缺省 / 非法 → 退化零平移，不写 NaN', () => {
    // 不用 `solve()` 的默认参数：它会把 `undefined` 换成 0.4，正好绕开要测的分支。
    const cfg = { ...BASE, pelvisPivot: 1 };
    for (const bad of [undefined, 0, -0.4, Number.NaN]) {
      const r = solveInertiaPose({ leanForward: 0.1, leanSide: 0.1, crouchW: 0, legLen: bad }, cfg);
      expect(Number.isFinite(r.pelvisX)).toBe(true);
      expect(Number.isFinite(r.pelvisZ)).toBe(true);
      // `-0`：`−sin(0) × 0` 的符号位。数值等价，用 abs 避开 `Object.is` 的区分。
      expect(Math.abs(r.pelvisX)).toBe(0);
      expect(Math.abs(r.pelvisZ)).toBe(0);
    }
  });

  it('pivot 超出 [0,1] 被夹取，不会把骨盆甩出去', () => {
    const hi = solve({ pelvisPivot: 5 });
    const one = solve({ pelvisPivot: 1 });
    expect(hi.pelvisZ).toBeCloseTo(one.pelvisZ, 12);
    const lo = solve({ pelvisPivot: -3 });
    expect(lo.pelvisZ).toBe(0);
  });
});
