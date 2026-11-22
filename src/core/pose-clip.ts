import { clamp } from './math';
import { validateClipMarks } from './clip-marks';
/**
 * v9s.25 · 姿态剪辑（PoseClip）—— 技能动作的**数据格式**。
 *
 * 为什么不是「把骨骼旋转烘焙成关键帧」：
 *  - 体素角色没有蒙皮，骨骼本身就是程序生成的；同一段动作要能套到大剑 / 短剑 / 双剑上，
 *    烘焙后的骨头角度换个武器长度就不对了；
 *  - 后续还要接四足 / 蜘蛛等不同骨架（见 rig 控制层设计），骨骼名与数量都会变。
 *
 * 所以这里存的是**语义通道**（躯干拧了多少、骨盆往哪偏、剑身离水平面多少度），
 * 由各骨架自己的 solver 翻译成骨骼输出。人类体素 rig 是一个 solver，
 * 将来的四足 rig 是另一个 solver，读的是同一份数据。
 *
 * 数据形状：
 * ```json
 * {
 *   "kind": "right-left",
 *   "lead": "R",
 *   "keys": [
 *     { "t": 0, "ease": "in", "pose": { "bodyYaw": 0.85, "bladePitch": 0.30, ... } },
 *     { "t": 1, "pose": { "bodyYaw": -0.95, "bladePitch": -0.05, ... } }
 *   ]
 * }
 * ```
 * - `t` 归一化 0..1，**不是**秒：起手 / 命中 / 收势的时间由技能 timing 决定，
 *   同一段动作可以配 0.35s 的快刀或 1.2s 的重劈；
 * - `ease` 描述「从本帧到下一帧」的缓动，缺省 linear（挥击要冲击力，默认不加缓动）；
 * - 通道缺省视为 0；某个通道只在部分帧出现时，用最近一帧的值补齐（作者少写不炸）。
 *
 * 纯函数、零依赖、无 THREE：可直接单测采样与校验，也能逐字节移植到 C#。
 */

export const POSE_CHANNELS = [
  /** 上身相对骨盆的扭转（+ = 转向角色右侧） */
  'bodyYaw',
  /** 上身前后倾（+ = 前压） */
  'bodyPitch',
  /** 上身侧倾（+ = 向角色左侧倒） */
  'bodyRoll',
  /** 骨盆左右（+ = 右） */
  'pelvisX',
  /** 骨盆前后（+ = 前） */
  'pelvisZ',
  /** 主手根关节俯仰（负 = 抬到身前 / 头顶） */
  'armPitch',
  /** 主手根关节偏航（正 = 向角色右侧） */
  'armYaw',
  /** 主手根关节滚转（正 = 手末端向角色右侧外张） */
  'armRoll',
  /** 肘（负 = 向前折） */
  'elbow',
  /**
   * 剑身仰角（rad，0 = 水平，正 = 剑尖朝上）。
   *
   * 这是整层的核心：作者只关心「剑应该是平的 / 朝上 / 朝下」，
   * 挂点相对手臂要转多少度由 rig 反解（`π/2 - 仰角 - 手臂链俯仰`）。
   * 旧版给的是「挂点相对前臂的角」，手臂一抬到 −80°，58° 挂点就变成剑尖竖直朝上 ——
   * 用户看到的「前两击剑尖都在头顶」就是这么来的。
   */
  'bladePitch',
  /**
   * 副手（主挥手之外的那只手）单独覆盖；缺省时由主手镜像推导。
   *
   * v9s.26：`lead=L` 时它指向右手 —— 双持段 2「左手挥、右手往右后方收」写的就是这组。
   * 「往同侧后方收」= pitch 正（后摆）+ yaw 指向自己那侧 + elbow 负（屈肘），
   * 与大剑的双手握持（副手由 IK 拉回柄上）不冲突。
   */
  'armRPitch',
  'armRYaw',
  'armRRoll',
  'elbowR',
  /**
   * v9s.26 · 整体转体（rad）：整个人绕世界 Y 轴带转，与 bodyYaw（腰椎扭转）叠加。
   *
   * 只拧腰椎到不了 135°：体素方块人拧过 ±0.9 rad 后头会甩到背后、副手也够不到柄。
   * 真实的大幅度横扫是「脚掌碾地 + 整个人带转」完成的，所以幅度拆成两层：
   *   bodyYaw  = 上身相对骨盆的拧（造型细节，±0.9 内）
   *   rootYaw  = 整个人绕重心的转（幅度主力，可到 ±1.2）
   * 两者相加才是剑尖真正扫过的世界角度。
   */
  'rootYaw',
  /**
   * v9s.26 · 副手武器挂点仰角（rad，0 = 水平）。语义同 bladePitch，但作用于**另一只手**。
   *
   * 双持「武器展开」时两把剑都要能被单独摆角度；剑盾「盾猛顶」时盾面要朝前
   * （盾不是刃，用同一套「挂点反解」把盾牌从竖直翻到正对前方）。
   * null（缺省）= 不接管，沿用武器默认挂点。
   */
  'bladePitchOff',
  /**
   * v9s.29 · 刃面滚转（rad，绕刀身长轴）。
   *
   * 为什么需要它：刀身在模型里是「薄在 X、宽在 Z」，挂点把刀身放平之后，
   * 宽面法线正好指向**挥击方向** —— 于是横扫时是拿刀身侧面在拍（用户反馈
   * 「现在刀都是以刀侧面在扫」）。绕长轴滚 90° 让刃口（模型 +Z 侧的亮边）
   * 朝向运动方向，才是「切」。
   *
   * 0 = 宽面朝侧面（待机 / 举刀时读得清轮廓），±1.2 ≈ 刃口朝挥击方向。
   * 正负跟着扫击方向走：向右扫取 +，向左扫取 −。不影响刀尖指向，只改刃口朝向。
   */
  'bladeTwist',
  /** v9s.29 · 副手刃面滚转（语义同 bladeTwist，双持的两把刀可以各自给角）。 */
  'bladeTwistOff',
  /**
   * v9s.29 · 刃身相对小臂的水平外撇（rad，+ = 刀尖偏向角色右侧）。
   *
   * 用户反馈「刀不要和小臂完全平行太直了」：只靠挂点俯仰时，刀身与小臂共线，
   * 读起来像「手臂加长了一截」。真实的握刀手腕是外撇的，刀和小臂约有 10~20° 夹角。
   * 这是一个**相对量**（不是世界朝向），所以不会影响 bladePitch 的语义。
   */
  'bladeYaw',
  /** v9s.29 · 副手刃身水平外撇（+ = 刀尖偏向角色右侧，双持时通常给与主手同号）。 */
  'bladeYawOff',
  /**
   * v0.9.395 · 刃身相对**手掌**的俯仰偏转（rad，绕握把局部 +X）。
   *
   * 这一条与 `bladePitch` 不是同一个量：`bladePitch` 是世界语义（剑尖相对水平面），
   * 由挂点反解出来；这一条是**相对手掌**的第 3 轴 —— 补「武器拿在手里并不与手掌
   * 完全对齐」的那点差，也供「剑在手里小幅翻转」这类动作用。
   *
   * 三轴的分工（都相对手掌，都与 `bladePitch` 的世界语义正交）：
   *   `bladeTilt`  绕 X —— 刀尖向前压 / 向后抬
   *   `bladeTwist` 绕 Y —— 绕刀身长轴转刃面
   *   `bladeYaw`   绕 Z —— 刀尖向体侧外撇
   *
   * 缺省 0 = 逐帧等于旧行为；与 twist / yaw 一样不吃幅度倍率。
   */
  'bladeTilt',
  /** v0.9.395 · 副手刃身俯仰偏转（语义同 `bladeTilt`）。 */
  'bladeTiltOff',
  /**
   * v9s.150 · 盾面水平侧旋（rad，+ = 盾面法线转向角色右侧 / +X 侧）。
   *
   * 只对剑盾生效。v9s.131 把盾牌姿态反解成「盾面恒朝躯干前方、盾板恒竖直」，
   * 于是剪辑里的 armYaw / armRYaw / bodyYaw 全被抵消 —— 盾击撕拉时盾心在走弧，
   * 盾面却始终朝前，玩家读成「直直横拉」。这条通道单独给盾面的**目标姿态**
   * 叠一个绕世界 Y 的偏航，让手拿的盾跟着身体往侧后旋过去，重量感才可见。
   *
   * 这是世界语义的绝对角，不吃幅度倍率；缺省 0 = 逐帧等于旧行为。
   * 注意：只在撕拉段给非零值，撞击帧必须为 0（盾面正对前方才能读成「撞实了」）。
   */
  'shieldSweep',
  /**
   * v9s.169 · 盾面滚转（rad，绕盾面法线；+ = 盾板上沿倒向角色右侧）。
   *
   * v9s.131 的盾面反解把「盾板上轴」钉死成世界上，于是盾永远竖直 ——
   * 「歪盾挡斜上劈」「盾面下压拍地」这两种读法根本写不出来。这条通道是目标姿态的
   * 第三个自由度：yaw 已有 `shieldSweep`、pitch 沿用 `bladePitchOff`，补上 roll。
   * 缺省 0 = 逐帧等于旧行为。
   */
  'shieldRoll',
  /**
   * v9s.169 · 盾面朝向跟随左小臂的比例（0..1）。
   *
   * 旧反解的基准前向固定成「躯干水平前方」并把 y 压平：手臂往哪顶都不改变盾面，
   * 剪辑里的 armRYaw / bodyYaw 全被抵消（v9s.150 只能另开 `shieldSweep` 打补丁）。
   * 0 = 旧行为（朝躯干正前）；1 = 盾面法线跟小臂走（举盾挡上 / 斜挡读得出来）。
   */
  'shieldFollow',
  /**
   * v9s.166 · 髋 / 膝（rad）。此前腿部姿态完全由步态与「空中硬编码」决定，
   * 剪辑只能摆上半身 —— 于是俯冲砍无论怎么调，两条腿都保持着起跳时的默认蜷姿，
   * 读起来像「上半身在空中收刀、下半身还挂在原地」。
   *
   * 符号沿用骨架约定（与 `gait.legR.pitchX` 同向）：
   *  - `hipR` / `hipL`：**负 = 大腿前摆（抬膝）**，正 = 向后蹬；
   *  - `kneeR` / `kneeL`：**正 = 小腿后折**（屈膝），0 = 伸直。
   * 与手臂一样是「相对基础步态的绝对值」：写了就接管该腿，没写（缺省）保持原行为。
   *
   * 左右分开给是必需的：俯冲砍落地是「一前一后错开」的，两腿同时对称会读成蛙跳。
   */
  'hipR',
  'hipL',
  'kneeR',
  'kneeL',
] as const;

export type PoseChannel = (typeof POSE_CHANNELS)[number];

/**
 * v0.9.337 · **非姿态通道**：写的是表现参数，不是关节角。
 *
 * 为什么和 `POSE_CHANNELS` 分成两族而不是混在一张表里：
 *
 *  - 姿态通道有「语义 → 骨骼」的翻译（每个骨架一套 solver），非姿态通道没有 ——
 *    它们由**唯一的消费点**直接读（`fx.flash` → 材质发光），换个骨架甚至换个引擎
 *    也还是同一个数。混在一张表里，将来接四足时会逼着四足 solver 实现一遍
 *    「受击闪白」这种和骨架无关的东西。
 *  - 姿态通道受 `weaponScale` / `bodyScale` 缩放（离身体越远幅度越大），
 *    非姿态通道**不该被缩放**：闪白强度乘 0.9 没有任何物理意义。
 *
 * 共同点是「作者写在剪辑里、按 `t` 插值、缺省 0」—— 所以采样 / 校验 / 混合
 * 全部共用一条路（`samplePoseClip` 遍历两族的并集）。
 */
export const FX_CHANNELS = [
  /**
   * 自发光强度（0..1，乘 `hurt.flashColor`）。受击闪白。
   *
   * 以前它由 `applyHurt` 直接 `m.emissive.copy(hurtColor).multiplyScalar(...)` ——
   * 动画层写材质，等于绕开层权重、快照、跨骨架缩放。现在它是一条通道：
   * 动画层只写 `AnimPose.fx.flash`，由帧尾**唯一**的材质桥落盘。
   *
   * 缺省 0 = 不发光（与旧行为逐位一致：不受击时每帧写 0）。
   */
  'flash',
] as const;

export type FxChannel = (typeof FX_CHANNELS)[number];

/** 所有可采样通道（姿态 + 非姿态）。采样 / 校验 / 「这条剪辑写了什么」都走它。 */
export const ALL_CHANNELS: readonly (PoseChannel | FxChannel)[] = [
  ...POSE_CHANNELS, ...FX_CHANNELS,
];

/** 一段完整姿态（通道子集）。 */
export type PoseFrame = Partial<Record<PoseChannel | FxChannel, number>>;

export type PoseEase = 'linear' | 'in' | 'out' | 'inOut';

export type PoseKey = {
  /** 归一化时间 0..1 */
  t: number;
  /** 本帧 → 下一帧的缓动，缺省 linear */
  ease?: PoseEase;
  pose: PoseFrame;
  /**
   * v0.9.333 · 本帧上的**标记**（离散事实，见 `clip-marks.ts`）。
   *
   * 播到这一帧时「发生过什么」：`cast.fire`（该放火球了）、`sfx.blade-air`（该出风声）、
   * `swing.hit`（判定窗口起）。
   *
   * 三条约束（都由 `validateClipMarks` 锁住）：
   *  - 名字必须 `<域>.<名>` 全小写 —— 强制命名空间才能「按域订阅、未登记就丢」；
   *  - 同一帧同一名字只写一次；
   *  - **只描述事实，不写意图**。`cast.fire` 行，`spawnFireball()` 不行 ——
   *    后者会让动作数据变成逻辑的调用方，耦合就是这么长出来的。
   */
  marks?: string[];
};

/**
 * v9s.26 · 剪辑级「原地整圈旋转」。
 *
 * 为什么不写成 `rootYaw` 通道：通道按**挥击曲线** `swing = −1→+1→0` 采样，
 * 收势时会回摆，转到一半又倒回去；而「转一圈」需要按**攻击进度**单调推进到 2π，
 * 结束时 2π ≡ 0 正好回到原朝向，不留残余。所以它是剪辑级元数据，不是通道。
 *
 * 这也是「表现层带转 ≠ 判定范围」的边界：Core 的攻击扇形 / 索敌完全不看它，
 * 只改角色朝向的观感；要扩判定范围得另配 Core 参数。
 */
export type PoseSpin = {
  /** 转几圈：1 = 原地一整圈，−1 = 反向一整圈，0.5 = 半圈 */
  turns: number;
  /**
   * 在 attackProgress 达到多少时转满（0..1，缺省 1）。
   *
   * 连击的 `cancelWindow` 会在 recovery 过半就接下一段，实测段内 progress 最多只到
   * ~0.71 —— 若按线性进度转，永远转不满一圈就被打断。把 span 设成 0.6 可让转体
   * 在换段前完成，之后一直停在 2π ≡ 0（正对前方），收招与换段都不甩头。
   */
  span?: number;
  /** 沿 attackProgress/span 的缓动，缺省 linear（inOut 起停更柔和） */
  ease?: PoseEase;
};

export type PoseClip = {
  /** 语义类型，调试 / 验收读（right-left / left-right / overhead / spin / bash / 任意字符串） */
  kind?: string;
  /** 作者备注（不影响采样，方便以后几十种技能靠数据自查） */
  note?: string;
  /** 主挥手：R = 右手（默认），L = 左手（双剑第二段） */
  lead?: 'R' | 'L';
  /** v9s.26：整段动作的整体转体（按 attackProgress 单调，不参与 key 采样） */
  spin?: PoseSpin;
  keys: PoseKey[];
};

/** 采样结果：每个通道都有值（缺省 0），调用方不用再判空。 */
export type PoseSample = Record<PoseChannel, number> & Record<FxChannel, number>;

const EPS = 1e-9;

export function clamp01(v: number): number {
  return clamp(Number.isFinite(v) ? v : 0, 0, 1);
}

function easeValue(kind: PoseEase, t: number): number {
  const k = clamp01(t);
  if (kind === 'in') return k * k;
  if (kind === 'out') return 1 - (1 - k) * (1 - k);
  if (kind === 'inOut') return k * k * (3 - 2 * k);
  return k;
}

/**
 * 全零采样（每个通道都有值）。
 *
 * **导出**是为了让「兜底采样」不再各自抄一份通道表：`swing-pose.ts` 里那份副本
 * 在加 `flash` 时就漏了一格（v0.9.337），类型检查逮住的 —— 但下次不一定。
 * 通道表只能有一个来源。
 */
export function emptyPoseSample(): PoseSample {
  const out = {} as PoseSample;
  for (const c of ALL_CHANNELS) out[c] = 0;
  return out;
}

/**
 * 在归一化时间 t 处采样一条剪辑。
 *
 * 段定位用「最后一个 t <= time 的帧」，因此 t 超出 0..1 会夹到两端，
 * 重复时间戳（作者手滑）也不会除零 —— 但仍然建议用 `validatePoseClip` 拦掉。
 */
export function samplePoseClip(clip: PoseClip, t: number): PoseSample {
  const out = emptyPoseSample();
  const keys = clip?.keys ?? [];
  if (keys.length === 0) return out;
  const time = clamp01(t);
  let i = 0;
  while (i < keys.length - 1 && time > keys[i + 1].t + EPS) i += 1;
  const a = keys[i];
  const b = keys[Math.min(i + 1, keys.length - 1)];
  const span = b.t - a.t;
  const raw = span > EPS ? (time - a.t) / span : 0;
  const u = easeValue(a.ease ?? 'linear', raw);
  for (const c of ALL_CHANNELS) {
    const va = a.pose[c] ?? b.pose[c] ?? 0;
    const vb = b.pose[c] ?? a.pose[c] ?? 0;
    out[c] = va + (vb - va) * u;
  }
  return out;
}

/**
 * v9s.26 · 采样整圈旋转，返回本帧应叠加的**世界 Y 轴角度**（rad）。
 *
 * @param progress 攻击进度 0..1（单调），与挥击曲线 swing 无关。
 * 返回 `turns · 2π · ease(progress)`：进度 1 时正好是整圈（2π ≡ 0），
 * 收招后 rootYaw 归零不会出现「转回去」的甩头。
 */
export function sampleSpin(clip: PoseClip | null | undefined, progress: number): number {
  const spin = clip?.spin;
  if (!spin || !Number.isFinite(spin.turns) || spin.turns === 0) return 0;
  const ease = spin.ease ?? 'linear';
  // span 把「转到满」的时刻提前到换段之前；超出后 clamp 到 1，角度停在 turns·2π ≡ 0。
  const span = Number.isFinite(spin.span) && (spin.span as number) > 0
    ? Math.min(1, spin.span as number) : 1;
  const u = easeValue(ease, progress / span);
  return spin.turns * Math.PI * 2 * u;
}

/**
 * 校验一条剪辑，返回错误描述（空数组 = 合法）。
 *
 * 放在 Core 侧的纯函数里，`portable.test.ts` 会把 game.json 里全部剪辑过一遍：
 * 加技能时写错时间戳 / 写成字符串 / 忘了 pose，测试直接报出来，而不是上线后动作诡异。
 */
export function validatePoseClip(clip: PoseClip): string[] {
  const errs: string[] = [];
  if (!clip || !Array.isArray(clip.keys) || clip.keys.length === 0) {
    return ['keys 为空'];
  }
  if (clip.spin) {
    if (typeof clip.spin.turns !== 'number' || !Number.isFinite(clip.spin.turns)) {
      errs.push('spin.turns 不是有限数');
    } else if (Math.abs(clip.spin.turns) > 4) {
      errs.push(`spin.turns=${clip.spin.turns} 过大（|turns| ≤ 4）`);
    }
    if (clip.spin.ease && !['linear', 'in', 'out', 'inOut'].includes(clip.spin.ease)) {
      errs.push(`spin.ease=${clip.spin.ease} 非法`);
    }
    if (clip.spin.span !== undefined
      && (typeof clip.spin.span !== 'number' || !Number.isFinite(clip.spin.span)
        || clip.spin.span <= 0 || clip.spin.span > 1)) {
      errs.push(`spin.span=${clip.spin.span} 超出 (0, 1]`);
    }
  }
  let prev = -Infinity;
  clip.keys.forEach((k, i) => {
    if (typeof k.t !== 'number' || !Number.isFinite(k.t)) errs.push(`keys[${i}].t 不是有限数`);
    else if (k.t < 0 || k.t > 1) errs.push(`keys[${i}].t=${k.t} 超出 0..1`);
    else if (k.t <= prev) errs.push(`keys[${i}].t=${k.t} 未严格递增`);
    if (k.t > prev) prev = k.t;
    if (!k.pose || typeof k.pose !== 'object') errs.push(`keys[${i}].pose 缺失`);
    else {
      for (const [name, v] of Object.entries(k.pose)) {
        if (!(ALL_CHANNELS as readonly string[]).includes(name)) {
          errs.push(`keys[${i}].pose.${name} 不是合法通道`);
        } else if (typeof v !== 'number' || !Number.isFinite(v)) {
          errs.push(`keys[${i}].pose.${name} 不是有限数`);
        }
      }
    }
    if (k.ease && !['linear', 'in', 'out', 'inOut'].includes(k.ease)) {
      errs.push(`keys[${i}].ease=${k.ease} 非法`);
    }
  });
  // 标记的校验在 `clip-marks.ts`（词汇表 + 同帧去重）；从这里委托出去，
  // 让「一条剪辑是否合法」只有一个入口，配置作者不会漏掉另一半。
  errs.push(...validateClipMarks(clip));
  return errs;
}

/** 一条剪辑是否覆盖了某个通道（调试面板 / 验收用来判断数据是否真的在驱动）。 */
export function clipHasChannel(clip: PoseClip, channel: PoseChannel | FxChannel): boolean {
  return (clip?.keys ?? []).some((k) => typeof k.pose[channel] === 'number');
}

/**
 * v0.9.332 · 「武器挂点」通道族：剑身仰角 / 刃面滚转 / 盾面朝向。
 *
 * 与身体通道的区别是**它们必须整体接管或整体不接管**：这些通道由 rig 反解成
 * 挂点的世界朝向，只要写了一个（哪怕写成 0），反解就会把武器从「待机 / 站姿」
 * 切到「按剪辑的目标姿态」。只写一半（比如给了 bladePitch 却没给 bladePitchOff）
 * 会让盾面按目标姿态反解、剑身按剪辑角 —— 那正是「手在动、武器不跟」的来源。
 *
 * 所以调用方问的不是「有没有 bladePitch」，而是「这一族有没有被作者表态」。
 */
export const BLADE_CHANNELS = [
  'bladePitch', 'bladePitchOff',
  'bladeTwist', 'bladeTwistOff',
  'bladeTilt', 'bladeTiltOff',
  'bladeYaw', 'bladeYawOff',
  'shieldSweep', 'shieldRoll', 'shieldFollow',
] as const;

/** 剪辑是否表态要接管武器挂点（见 `BLADE_CHANNELS`）。 */
export function clipHasBladeChannels(clip: PoseClip): boolean {
  return BLADE_CHANNELS.some((c) => clipHasChannel(clip, c));
}
