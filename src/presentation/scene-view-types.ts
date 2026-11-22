/**
 * `SceneView` 对外契约 + 玩家骨架公共面（纯类型，编译期擦除、零运行时）。
 *
 * 从 `three-scene.ts`（表现层组合根，近 2900 行）抽出的类型模块：这里只有对调用方可见的
 * 接口声明，`createSceneView` 的实现与它无关。抽出的理由与 `scene-debug.ts` /
 * `render-quality.ts` 一致 —— 给组合根瘦身；而 `SceneView` 又被 `lab-panel` /
 * `scene-debug` 直接 `import type`，独立成模块比埋在实现文件里更清晰。
 */
import type * as THREE from 'three';
import type { GroundBasis } from '../adapters/input';
import type { AoViewConfig, BreakHit, World } from '../core';
import type { VoxelRig, FiredMark } from './voxel-rig';
import type { MarkSweepDebug } from '../core';
import type { BalloonDebug } from './balloon-layer';
import type { WaterDebug } from './water-layer';
import type { AimHint, SkillIndicatorSpec } from './skill-indicator';
import type { QuantumRippleDebug, QuantumRippleRuntimeConfig } from './quantum-ripple';
import type { GaitVizDebug } from './gait-viz';
import type { ShotInfo, ShotSpec } from './shot-cam';
import type { GrassDebug } from './grass-layer';
import type { DestructibleDebug } from './destructible-layer';
import type { FighterGaitDebug } from './fighter-rig';
import type { AfterimageDebug } from './effects';
import type { HurtPose } from './hurt-pose';
import type { AoPipelineDebug } from './render-pipeline';
import type { AoViewMode } from './ao-config';

/**
 * 玩家骨架的公共面：渲染必需的三个成员必选，其余（武器 / 双足步态 / 受击分层读数）
 * 一律可选 —— 蜘蛛没有手、没有刀、没有两腿步态，**没有读数才是事实**，
 * 不该为了满足类型写一堆返回 0 的假实现。调用方按「有则读、无则显示 -」处理。
 *
 * 位置 / 朝向由外层 `playerRoot` 承担，两套骨架的 `update` 签名一致，
 * 因此主渲染路径（`hero.update(...)`）不需要为骨架类型分叉。
 */
export type PlayerRig = Pick<VoxelRig, 'group' | 'update' | 'dispose'>
  & Partial<Omit<VoxelRig, 'group' | 'update' | 'dispose'>>
  /** 多足骨架专有：8 条腿的最大伸展比 / 被夹住的腿数 / 当前步相。 */
  & { debug?: () => { maxReach: number; clamped: number; phase: number } };

/**
 * 表现层诊断读数（惯性倾斜 / 弓前向 / 下盘偏航 / 智相机 / 派生招 / 受击）。
 *
 * 单独成类型而不是内联进 `SceneView`：`three-scene.ts` 的实现签名也用它。
 * 此前两边各写一遍内联类型，字段一分叉就出现「实现多一个字段、契约不知道」。
 */
export type SceneDiagnostics = {
  lean: { forward: number; side: number };
  arrowForward: { x: number; y: number; z: number };
  /** v8b：下盘连续偏航 hipYaw 与 gait 投影基准 gaitYaw（= bodyYaw + hipYaw，自洽） */
  gait: { hipYaw: number; gaitYaw: number };
  /** v8c：攻击姿态混合系数（0 = 下盘完全由步态 / 静止基准接管） */
  attackBlend: number;
  /** v8d：两个下半身权重与本帧步态等效驱动，供验收「权重是否真的生效」 */
  attackWeights: {
    gaitScale: number; attackLegWeight: number; driveSpeed: number; stridePhase: number;
    /** v9s.41：本段跨步的起始相位 / 单调步序 */
    strideBase: number; stepIndex: number;
  };
  /** v8c：跳跃 / 落地蓄力缓冲脉冲读数（纯表现，不进 Core） */
  landing: {
    pulse: number; remaining: number; kind: 'none' | 'land' | 'jump'; impactVy: number;
  };
  /** v8f：分层受击姿态读数（部位 / 力度 / 重心 / 后坐 / 屈膝…），不进 Core */
  hurt: HurtPose;
  /** v8g：足部 IK 锚定诊断（是否生效 / 权重 / 钳制数 / 钉地残差） */
  ik: { active: boolean; weight: number; clamped: number; maxError: number };
  /** v9a：派生招状态读数（纯观测，Core 状态直接可读） */
  link: {
    phase: string; kind: string; window: number; cooldown: number;
    progress: number; hits: number; id: number;
  };
  dash: { rollAngle: number; activeRings: number; lastKind: string };
  camera: {
    threat: number;
    threatCount: number;
    distanceScale: number;
    offsetX: number;
    offsetZ: number;
    pitchDelta: number;
    /** v8e：平滑后的用户缩放倍率（>1 拉远、<1 拉近） */
    zoom: number;
    /** v9s.31：镜头震动能量 0..1（关键帧事件 / 命中共用），用于验收 notify 是否真的被消费 */
    shake: number;
    /** v9s.x：当前震动档位 / 波形参数，验收「按击中类型分档」直接读这里 */
    shakeKind: string;
    shakePreset: { amplitude: number; decay: number; freq: number; power: number };
    /** v9s.33：方向性微推能量 0..1（命中方向） */
    kick: number;
    /** v9s.33：累计触发的微推次数（确认命中上升沿确实调到了 addKick） */
    kickCount: number;
    /** v9s.61：主场景相机 lift 0..1（装备抽屉打开 → 相机下移，验收读这里） */
    lift: number;
  };
};

export type SceneView = {
  /** aim：可选的拖拽瞄准方向（世界 XZ），驱动技能指示器的指向 */
  render(world: World, frameDt: number, aim?: AimHint): void;
  /**
   * v0.9.322：把骨架推进到当前固定步（`dtSec` = `fixedDt`，world 为该步真实状态）。
   * 由组装层的 `onStep` 回调驱动；`render` 不再推进骨架。见 `three-scene.advance`。
   */
  advance(world: World, dtSec: number): void;
  resize(): void;
  /** v9s.266：后处理管线读数（开关 / 决策原因 / RT 尺寸 / 参数 / 耗时） */
  aoDebug(): AoPipelineDebug;
  /** v9s.266：运行时 A/B 开关，同帧切换不必重载页面 */
  setAoEnabled(on: boolean): void;
  aoEnabled(): boolean;
  /** v9s.266：通道直读（default / ao / denoise / diffuse） */
  setAoViewMode(mode: AoViewMode): void;
  /** 手动锁 AO 档位（0 满档 / 1 / 2），同时关掉自适应；返回实际档位。 */
  setAoQuality(tier: number): number;
  /** v9s.266：运行时调参，返回归一化后的完整参数 */
  setAoParams(patch: Partial<AoViewConfig>): AoViewConfig;
  getGroundBasis(): GroundBasis;
  setCollidersVisible(v: boolean): void;
  setGridVisible(v: boolean): void;
  /** v9s.x：地面命中落点点阵显隐（调试面板「命中落点点阵」开关） */
  setHitDotGridEnabled(v: boolean): void;
  /** v9s.x：扫掠门显隐（整段门 + 本帧瞬时门）；命中落点工位的情景按钮操控它 */
  setSweepGateEnabled(v: boolean): void;
  /** v9s.x：氢气球拿起 / 放下（绳头在右手挂点与工位地钉之间平滑切换） */
  setBalloonHeld(v: boolean): void;
  balloonHeld(): boolean;
  /** 气球实时读数（球心 / 锚点 / 绳长 / 抬升高度），供验收脚本直接读，不靠肉眼猜 */
  balloonDebug(): BalloonDebug | null;
  /** v9s.x（天枢/tianshu）· 水坑读数：波面高低 / 顶点数 / 6 件漂浮物的位置与倾角。 */
  waterDebug(): WaterDebug | null;
  /**
   * v9s.x · 量子破碎读数（累计生成 / 活跃波峰 / 已注入材质 / 波峰是否压在角色身上）。
   * 验收「闪一下就在落点生一波、半径确实在扩散、强度确实在衰减」直接读这里。
   */
  quantumRippleDebug(): QuantumRippleDebug;
  /** v9s.x · 量子破碎的实时参数对象（调试面板 / 验收脚本直接改，下一帧生效） */
  quantumRippleConfig(): QuantumRippleRuntimeConfig | null;
  /** v9s.x · 切力度预设（subtle 克制 / bold 明显），整组参数即时生效 */
  quantumRippleApplyPreset(name: 'subtle' | 'bold'): void;
  /** v9s.x · 在指定世界坐标手动生成一波（截图 / 验收用，玩法侧仍由闪现自动触发） */
  quantumRippleSpawn(x: number, y: number, z: number): void;
  /** v8e：设置用户缩放目标倍率（1 = 基础距离），由组装层每帧喂入 */
  setZoom(next: number): void;
  /**
   * v9s.30：切换体型预设（`view.bodyTypes` 的 id）。返回切换后的 id（未知 id 原样返回）。
   * 只重建骨架尺寸，不动 Core 状态 —— 用来观察同一套动画在长腿 / 长臂下的适配。
   */
  setBodyType(id: string): string;
  /** v9s.30：当前体型 id 与可选列表（HUD / 自动化用） */
  bodyTypes(): { id: string; ids: string[] };
  /** v9s.53：主角骨架根节点（造型验收要按名字 / 世界坐标遍历 mesh）。 */
  heroGroup(): THREE.Object3D;
  /**
   * v9s.154：步态可视化的开关与读数（逻辑朝向 / 腰部 hip 补偿 / 双脚步态轮）。
   * 关掉时每帧零开销（不取骨骼世界坐标、不更新矩阵）。
   */
  setGaitVizEnabled(v: boolean): void;
  gaitVizEnabled(): boolean;
  toggleGaitViz(): boolean;
  /** v0.9.305：落脚点标记（右脚橙 / 左脚青）单独一档 */
  setGaitFeetEnabled(v: boolean): void;
  gaitFeetEnabled(): boolean;
  toggleGaitFeet(): boolean;
  /** 轮子半径 / 角速度 / 逻辑朝向与下盘朝向的夹角（验收「滚而不滑」直接读这个） */
  gaitVizDebug(): GaitVizDebug;
  /** v9s.155：动画逐层快照（哪一层改了哪根骨头 / 只跑到某一层） */
  setAnimStages(v: boolean): void;
  animStageReport(): Array<{ id: string; ms: number; changed: Array<{ node: string; dp: number; da: number }> }>;
  soloAnimStage(id: string | null): void;
  restoreAnimStage(id: string): boolean;
  /** 屏幕坐标 → 被点中的假人 id（0 = 没点中）。表现层做射线拾取，Core 只收 id。 */
  pickDummy(clientX: number, clientY: number): number;
  /**
   * v9s.61：装备展示（底部抽屉）开合时下移**主场景相机**，让主场景角色上移到上半区，
   * 不被抽屉遮挡。装备面板自己的转台相机不受影响、角色仍按正常大小显示。
   */
  setWardrobeLift(open: boolean): void;
  /**
   * v9s.43：当前已建好的假人渲染对象数。测试按钮动态生成 / 清除单位后，
   * 它应与 `world.dummies.length` 严格相等 —— 用来断言「Core 有状态、画面也真的多出人」。
   */
  dummyRenderCount(): number;
  /**
   * v9s.63：显隐主角。
   *
   * 相机跟玩家走，而主角块头大 —— 拍「被砍倒的假人 / 可破坏物」时他就贴在
   * 画面正中挡住主体。验收脚本里关掉他，构图才对得上。**只影响可见性**，
   * 位置 / 碰撞 / 相机锚点全部照旧。
   */
  setHeroVisible(v: boolean): void;
  /**
   * v9s.62：GPU / 场景资源读数 —— 诊断移动端「隔一段时间卡几秒」。
   *
   * `geometries` / `textures` / `programs` 是 Three 的累计计数，只增不减就是资源没释放；
   * `objects` / `meshes` 是遍历场景的存活数，和 dummies / fragments 一起看能判断
   * 「是不是越砍越多」。`heapMB` 只有 Chromium 系有（JS 堆，不含 GPU）。
   */
  gpuDebug(): {
    geometries: number; textures: number; programs: number;
    calls: number; triangles: number;
    objects: number; meshes: number;
    heapMB: number | null; contextLost: boolean;
    /** 0 = 配置档；1 = 因反复丢上下文已降档 */
    tier: number;
    /** 本次会话累计丢上下文次数（微信里这个数在涨就是元凶） */
    lostCount: number;
    /** 实际生效的像素比 / 阴影贴图边长 / 是否开了 MSAA（验收质量档用） */
    dpr: number; shadowSize: number; antialias: boolean;
  };
  /**
   * 几何归属审计：按「最近的有名字祖先 | 几何类型」统计场景里挂着的几何体。
   *
   * `renderer.info.memory.geometries` 只给总数，看不出是谁 —— 排查「玩久了越来越卡」
   * 时必须能分辨「泄漏在特效池还是角色 rig」。`attached` 与 `geometries` 的差值
   * 就是**已经脱离场景却仍占着显存的孤儿几何**（典型的『换了 geometry 没 dispose』）。
   */
  geoAudit(): {
    total: number; attached: number;
    groups: Array<{ key: string; n: number }>;
    /** 两次调用之间「换过 geometry 的 mesh」—— 换一次就留下一个没 dispose 的孤儿 */
    swaps: Array<{ name: string; n: number }>;
  };
  /** 世界坐标 → 屏幕像素坐标，供自动化验收精确定位假人。 */
  projectToScreen(x: number, y: number, z: number): { x: number; y: number };
  /** v9s.37：击地尘环读数（spawns = 累计生成次数，live = 当前活跃环） */
  slamDebug(): {
    spawns: number;
    lastId: number;
    live: Array<{ life: number; scale: number; opacity: number; visible: boolean }>;
  };
  /** v9s.35：朝向平滑读数（target = 插值后的 bodyYaw，shown = 实际渲染的根节点 yaw） */
  yawDebug(): { target: number; shown: number; tauMs: number };
  /** v9s.39：草块渲染读数（实例数 / draw call / 本帧 dirty / 压弯 / 割断 / 碎片） */
  grassDebug(): GrassDebug;
  /** v9s.x：本帧刀刃与可破坏物件的 3D 相交候选，组装层把它塞进 Intents */
  breakHits(): BreakHit[];
  /** v9s.x：可破坏物件渲染读数（数量 / 已断 / 断面 / draw call） */
  destructibleDebug(): DestructibleDebug;
  /** v9s.x（白泽/baize）：体积雾读数（步数 / 扰动球数 / 深度 pass 耗时） */
  fogDebug(): import('./fog-layer').FogDebug;
  /** 体积雾开关（面板 / URL 共用；关掉时连深度 pre-pass 一起停） */
  setFogEnabled(v: boolean): void;
  fogEnabled(): boolean;
  /** v9s.x（白泽/baize）：启用前 n 个体（1..total），用于「雾体数量」切换与性能对比 */
  setFogBodyLimit(n: number): void;
  fogBodyLimit(): number;
  fogBodyTotal(): number;
  /** v9s.x（玄武/xuanwu）：雪层读数（格数 / 本帧刷雪体积 / 是否上传纹理） */
  snowDebug(): import('./snow-layer').SnowDebug;
  /** 雪层开关（面板 / URL 共用）：关掉时每帧不取脚位、不上传纹理 */
  setSnowEnabled(v: boolean): void;
  snowEnabled(): boolean;
  /** 改基准雪厚（米）：会重建高度场，已有脚印一并清空 */
  setSnowDepth(m: number): void;
  /** 清空所有脚印（截图 / 复测前用） */
  snowReset(): void;
  /** 读某点的雪面高度（米，相对地面）：验收脚本用它证明「真的挖下去了」 */
  snowHeightAt(x: number, z: number): number;
  /** 有雪面积占比（0..1）：0 = 全是空地，1 = 满铺。会重烘焙基准层 */
  setSnowCover(v: number): void;
  snowCover(): number;
  /** 下雪强度（m/s）：0 = 停；持续积雪会把 rest 抬高（有上限） */
  setSnowFall(v: number): void;
  snowFallRate(): number;
  /** 风积雪强度（米）：障碍迎风侧的堆高，0 = 关 */
  setSnowDrift(v: number): void;
  snowDrift(): number;
  /** 障碍脚下对称雪坡环高度（米）：比顶面宽一圈、可踩真脚印，0 = 关 */
  setSnowRing(v: number): void;
  snowRing(): number;
  /** 读某点的**基准**厚度（米）：空地 ≈ 0，障碍迎风侧明显更厚 */
  snowRestAt(x: number, z: number): number;
  /** 顶面积雪：盖了几块 / 最厚一块（米）/ 是否开启 */
  snowCaps(): { count: number; peak: number; enabled: boolean };
  /** 开关顶面积雪（台阶 / 障碍 / 墙头） */
  setSnowCaps(on: boolean): void;
  /** v9s.x（白泽/baize）：甲虫群渲染读数（实例 / 活 / 死 / 碎块 / draw call） */
  beetleDebug(): {
    instances: number; alive: number; dead: number; debris: number; drawCalls: number;
    /** 本帧死亡跳起的最高离地高度（米）与已翻到仰面的死虫数（验收「跳起翻身」） */
    maxJump: number; flipped: number;
    /** 本帧空中的虫数（随机张翅飞行）；后翅批次 count 应等于它 */
    flying: number;
  };
  /** v9s.40：持械陪练的步态读数（简化假人没有腿骨架 → null） */
  dummyRigDebug(id: number): FighterGaitDebug | null;
  /** v9s.56：飙血特效读数（喷发次数 / 活跃血珠 / 活跃血迹 / 已播到的 seq） */
  bloodDebug(): { bursts: number; drops: number; stains: number; lastSeq: number };
  /**
   * v9s.56：假人死亡的渲染读数（倒地角 / 下沉量 / 是否已沉入地面）。
   * 验收「打死后是不是真躺下了、重生是不是从地里升起来」直接读这里，不靠肉眼猜。
   */
  deathDebug(id: number): {
    dead: boolean; fall: number; sink: number; rise: number; y: number;
    /** v9s.60：倒杆物理（倾角 / 角速度 / 是否已关掉 / 倒向 / 滑行距离）+ 断肢部位与残块数 */
    angle: number; angVel: number; settled: boolean;
    dirX: number; dirZ: number; slide: number;
    sever: string | null; pieces: number;
    pieceY: number | null;
    /** v9s.116：尸体最低点（世界 y，负数 = 陷进地面）/ 头中心高度 / 支点抬升量 */
    bodyMinY: number | null;
    bodyMinPart: string;
    headCenterY: number | null;
    /** 头子树的世界包围盒（min / max / size）：验「头是不是压进地面」 */
    headBox: { min: number; max: number; size: [number, number, number] } | null;
    /** 自适应贴地的内部量：身体抬升量 / 头额外抬升量 / [身体件数, 头件数] */
    groundFix: number;
    headLift: number;
    meshCount: [number, number] | null;
    headParts: { name: string; min: number; max: number }[] | null;
    lift: number;
  } | null;
  /**
   * v9s.116：某个假人的外观读数（体型池抽到了谁 / 比例 / 体态偏移 / 重生代数）。
   * 验收「一批人是不是真的长得不一样」「死后重生有没有换一副」直接读这里。
   */
  dummyLookDebug(id: number): {
    bodyType: string; gen: number;
    sx: number; sy: number; sz: number;
    pitch: number; yaw: number; armOut: number;
  } | null;
  /**
   * v9s.116：按名字读某个假人的关节（世界位置 / 局部位移 / 旋转）。
   * 验「头到底绕着哪儿转」时，`headPivot.position` 与 `getWorldPosition` 两行数字
   * 比十张截图都直接。
   */
  dummyNodeDebug(id: number, name: string): {
    x: number; y: number; z: number;
    localX: number; localY: number; localZ: number;
    rx: number; ry: number; rz: number;
    /** 骨架根节点的世界位置 / 四元数 / 缩放（验「根变换到底被谁改了」） */
    rootY: number;
    rootQ: [number, number, number, number];
    rootS: [number, number, number];
  } | null;
  /** v9s.57：头顶血条读数（总条数 / 当前可见条数）。 */
  healthBarDebug(): { total: number; shown: number };
  /** v9s.61：两种残影的实时读数（ghost 池 / RT 反馈）。rt.occlusion 供「墙后不透视」验收。 */
  afterimageDebug(): { ghost: AfterimageDebug; rt: AfterimageDebug };
  /**
   * v9s.38：特效层级读数（发布自检用）。
   * `boxOpaque` = 地块是否走不透明通道（旧版透明地面会盖掉刀光）；
   * `orders` = 关键特效实际写入的 renderOrder，用来确认「贴地层 < 身体层」确实生效。
   */
  fxDebug(): {
    boxOpaque: boolean;
    boxCount: number;
    orders: { ring: number; groundFx: number; trail: number; projectile: number };
  };
  /** v9n：停步收相 / 侧移偏转 / 双腿姿态的实时读数（纯观测）；v9o 追加胸偏转与速度，
   *  v9p 追加停步惯性的前脚前伸量与身体前移量，v9q 追加含击退冲量的步态速度，
   *  v9r 追加骨盆惯性下沉量。 */
  /** v9s.33：动态平衡读数（COM / 捕获点 / 支撑余量） */
  balanceDebug(): import('./balance').BalanceResult | null;
  /** v9s.33：脊柱分段读数（腰 / 胸 / 颈） */
  spineDebug(): {
    enabled: boolean; segments: number; waistYaw: number; midYaw: number;
    chestYaw: number; totalYaw: number; totalPitch: number; totalLean: number;
    neckPitch: number; leak: number;
    /** 动画层的意图（`AnimPose.torso`）—— 与上面三个 `total*` 对账，恒等是设计约束 */
    intent: { x: number; y: number; z: number; waist: number };
    /** 来源账本（`trace` 未打开时为空数组，不是 null —— 两者语义不同） */
    trace: { tag: string; x: number; y: number; z: number; w: number }[];
  } | null;
  /** v9s.64：基础体态读数；没有 posture 的体型返回 null */
  postureDebug(): {
    enabled: boolean; pitch: number; waist: number;
    hipY: number; headY: number; headZ: number; footY: number;
    reachR: number; reachL: number; headLowY: number;
  } | null;
  /** v9s.x：体态随速度读数（所有体型可读）；v9s.93 增世界空间平滑矢量分量 */
  speedPostureDebug(): {
    enabled: boolean; speedRatio: number; signedRatio: number; smooth: number;
    dir: number; weight: number; backScale: number;
    keep: number; room: number; wanted: number; pitch: number; clipped: boolean;
    /** v0.9.383：与朝向无关的幅度、身体两轴分量、写进 `torso.z` 的侧向那一笔 */
    mag: number; alongRatio: number; latRatio: number; side: number;
    worldVx: number; worldVz: number;
  };
  /**
   * v0.9.374：脚离地这条链上的一次性读数（踝 / 髋 / 脚底 / 锚点 / 真实腿长）。
   * 蜘蛛没有双足骨架 → null。纯诊断，不进 `gaitDebug()` 的逐帧哈希。
   */
  legHeightDebug(): {
    tipYR: number; tipYL: number;
    hipYR: number; hipYL: number;
    footMinYR: number; footMinYL: number;
    anchorYR: number; anchorYL: number;
    fkYR: number; fkYL: number;
    ikYR: number; ikYL: number;
    settleUR: number; settleUL: number;
    targetYR: number; targetYL: number;
    legLen: number;
  } | null;
  gaitDebug(): {
    stopT: number; hipYaw: number; chestYaw: number; speed: number; gaitSpeed: number;
    stopStep: number; stopShift: number; stopDip: number;
    legRPitch: number; legRRoll: number; legLPitch: number; legLRoll: number;
    /** v9s.42：本帧喂给 solveGait 的相位（rad，未归一化），手感面板画 sin 曲线用 */
    phase: number;
    /** v9s.43 / v9s.44 / v9s.45：换向驱动符号、下盘偏转目标、转身闸门状态 */
    dirF: number; dirR: number; hipYawTarget: number; spin: number;
    /** v9s.55：待机斜跨站姿权重 / 前脚左右 / 下沉 / 重心侧移 */
    idleW?: number; idleFrontLeft?: boolean; idleSink?: number; idleShift?: number;
    /** v0.9.305：落脚 IK 本帧是否接管（落脚点标记只在 true 时画） */
    footPlant?: boolean;
    /**
     * v0.9.305：逐脚落脚点快照（索引 0 = 右、1 = 左）。
     * 只在这里声明**可视化要用的字段**，完整结构在 `foot-plant.ts` 的 `FootDbg`。
     */
    footDbg?: Array<{
      anchorX: number; anchorZ: number;
      targetX: number; targetZ: number;
      stepX: number; stepZ: number; stepU: number;
      stance: boolean; weight: number;
    }>;
  };
  /**
   * v9s.50：多足骨架专有读数（8 条腿的伸展比 / 夹取数 / 步相）。
   * 人形骨架返回 null —— 这套骨架没有「哪条腿够不到」这个概念。
   */
  spiderDebug(): { maxReach: number; clamped: number; phase: number } | null;
  /** 表现层诊断读数：惯性倾斜、弓/箭世界前向、冲刺视觉、下盘偏航、智能相机，纯观测用。 */
  diagnostics(): SceneDiagnostics;
  /** v9s.15：整层测试工位标识（地面盘 + 标牌）显隐，纯表现开关 */
  setLabVisible(v: boolean): void;
  /** v9s.15：只关浮动标牌，保留地面盘 */
  setLabLabelsVisible(v: boolean): void;
  /** v9s.22：挥击拖尾读数；v9s.63 增加副手刀光与曲线细分点数 */
  trailDebug(): {
    count: number; visible: boolean; pulse?: number;
    offCount?: number; offVisible?: boolean; points?: number;
  };
  /** v9s.63：伤害跳数字读数（池容量 / 存活数 / 累计播放 / 最近一次伤害） */
  damageNumberDebug(): { total: number; shown: number; played: number; lastDamage: number };
  /** v9s.63：每固定步转发一条 Core 事件给伤害数字层（掉帧补算不漏） */
  damageNumberEvent(
    e: { type: string; x: number; y: number; z: number; damage?: number },
    height: number,
    fatal: boolean,
  ): void;
  /** v9s.x：技能脚底指示器描述（范围 / 形状 / 朝向），验收「数据驱动自动适配」直接读这里。 */
  skillIndicatorDebug(): SkillIndicatorSpec[];
  /** v9s.x：指示器进出过渡系数，验收「淡入 / 淡出」直接读这里。 */
  skillIndicatorFade(): { id: string; alpha: number }[];
  /** v9s.22：角色本帧四肢形变读数（1 = 原长） */
  stretchDebug(): { arm: number; leg: number; torso: number; impact: number };
  /** v9s.24：腕部滞后读数（武器相对手的自由度），验收「剑不再焊在手上」 */
  /** v9s.171：tipLagDeg = 本帧武器末端滞后角（度） */
  /** v9s.218：smearLen = 本帧刀身背风面最大拉伸量（m） */
  weaponDebug(): { wristPitch: number; wristTwist: number; tipLagDeg: number; smearLen: number };
  /** v9s.24：副手握持读数（握持权重 / 实际握点 / 到肩距离） */
  gripDebug(): { active: boolean; dist: number; gy: number; pitch: number; joint: number; grip: number };
  /** v9s.23：本帧挥击姿态（段号 / 段类型 / 躯干三轴 / 整体转体 / 两肩位置），供验收与真机诊断 */
  swingDebug(): {
    seg: number; kind: string; lead: 'R' | 'L'; yaw: number; pitch: number; roll: number; strike: number;
    rootYaw: number; spinYaw: number; rootTurn: number;
    shoulderR: { x: number; y: number; z: number };
    shoulderL: { x: number; y: number; z: number };
  };
  /** v9s.93：武器收纳读数（0 = 在手 / 1 = 挂上）与武器原点的局部位置 */
  sheathDebug(): {
    enabled: boolean;
    w: number;
    hasAnchor: boolean;
    /** v9s.94：抓握权重（0 = 手臂全 FK / 1 = 手钉在武器握点上） */
    grab: number;
    /** v9s.94：手到武器握点的世界距离（米）—— 抓握是否真的「抓住了」看这个 */
    gap: number;
    local: { x: number; y: number; z: number };
  };
  /** v9s.32：当前武器的持械待机姿态读数（权重 / 双臂偏移 / 躯干扭转 / 刀身仰角） */
  stanceDebug(): {
    weapon: string;
    weight: number;
    armR: { pitch: number; yaw: number; roll: number; elbow: number };
    armL: { pitch: number; yaw: number; roll: number; elbow: number };
    torsoYaw: number;
    torsoPitch: number;
    bladePitchDeg: number;
    bladePitchOffDeg: number;
    armSwing: number;
  };
  /** v9s.26：刃身两端的世界坐标 —— 斜俯视截图会把「水平指向远方」看成「竖直」，
   *  验收横扫幅度 / 仰角必须读世界坐标，不能只看截图。纯观测。 */
  bladeWorld(): { base: { x: number; y: number; z: number }; tip: { x: number; y: number; z: number } } | null;
  /** clip 工具：左右手刃身同时给出（双持看两只手，避免「另一把去哪了」）。 */
  bladesWorld(): {
    right: { base: { x: number; y: number; z: number }; tip: { x: number; y: number; z: number } } | null;
    left: { base: { x: number; y: number; z: number }; tip: { x: number; y: number; z: number } } | null;
  };
  /** v9s.131：盾面法线世界读数（pitch 仰角 / yaw 相对角色朝向），验收「盾面朝前」读这里。 */
  shieldWorld(): {
    pos: { x: number; y: number; z: number };
    normal: { x: number; y: number; z: number };
    pitchDeg: number;
    yawDeg: number;
    mountX: number;
    chain: number;
    wBlend: number;
  } | null;
  /**
   * v9s.34：**渲染位姿**（不是 Core 状态）。
   * 定步长插值下两者会差最多一个模拟步，验收「画面是否连续」必须读这个而不是 `world.character`。
   */
  renderPose(): { x: number; y: number; z: number; bodyYaw: number };
  /** clip 工具：世界坐标 → 页面像素。截图标注刃身 / 扫角用，纯只读。 */
  projectPoint(x: number, y: number, z: number): { x: number; y: number };
  /** v9s.28：clip 工具专用，把剪辑时间轴钉到 t（null = 恢复 progress→swingCurve 映射）。 */
  setClipT(t: number | null): void;
  /**
   * 层权重的现场 A/B（v0.9.329 起真正有效）。
   *
   * 参数是层 id（`2.0 combat` / `2.7 land` …，见 `voxel-rig.ts` 的 `createLayerStack` 表）。
   * 0 = 该层当帧不跑，1 = 满额，中间值按 `pose-blender` 在语义姿态上掺。
   * 蜘蛛骨架没有层栈，调用是空操作。
   */
  setLayerWeight(id: string, w: number): void;
  /** 当前层权重（id → w）。调试面板与截图脚本用来断言「设进去了」。 */
  layerWeights(): Record<string, number>;
  /** v0.9.332 · 层分类（`stage` / `kind`）。面板据此只把 `anim` 层列成可调权重。 */
  layerStages(): Record<string, { stage: 'anim' | 'driver'; kind?: 'locomotion' | 'action' | 'overlay' }>;
  /**
   * v0.9.370 · 「只留朝向」：屏蔽动作剪辑与摆腿，只留 bodyYaw / headYaw / hipYaw
   * （含底盘 lag）/ lean。用途是看这几条逻辑层本身连不连续 —— 平时它们被摆臂、
   * 挥砍、收步盖住。蜘蛛骨架没有层栈，调用是空操作。
   */
  setPoseOnly(on: boolean): void;
  /** 开关当前状态（面板按钮回读用；没有层栈的骨架恒 false）。 */
  poseOnlyEnabled(): boolean;
  /**
   * v0.9.333 · 取走本帧跨过的剪辑标记（队列，取走即清空）。
   * 形状与 `VoxelRig.takeClipMarks` 一致：`{ track, t, name, value }`，只有数值和字符串。
   */
  takeClipMarks(): FiredMark[];
  /** v0.9.333 · 两条扫掠轨迹的诊断（没有层栈的骨架返回零值）。 */
  clipMarkDebug(): {
    combat: MarkSweepDebug;
    link: MarkSweepDebug;
    overflow: number;
  };
  /** v9s.15：传送后把相机跟随目标瞬移过去，避免跨场地滑行 */
  snapCamera(x: number, y: number, z: number): void;
  /**
   * v9s.77：**测试截图机位** —— 每帧接管相机，跟住某个角色 / 骨骼节点 / 世界点。
   * `eye` / `look` 是相对锚点的偏移，不是绝对坐标。返回实际生效的读数。
   * 详见 `shot-cam.ts` 顶部注释：为什么游戏相机拍不了特写。
   */
  shotTake(spec: ShotSpec): ShotInfo;
  /** 按包围盒自动取景（`dir` 是从目标指向相机的方向）。找不到节点返回 null。 */
  shotFit(node: string | null, dir: [number, number, number], pad?: number, fov?: number): ShotInfo | null;
  /** 交还游戏相机，并还原接管前的 fov。 */
  shotRelease(): void;
  /** 当前机位读数（未接管时为 null）。 */
  shotInfo(): ShotInfo | null;
  /** 法线着色验收视图：折角 / 穿插 / 入地在近黑材质上唯一看得清的办法。返回替换的 mesh 数。 */
  shotXray(node: string | null, on?: boolean): number;
  /**
   * v9s.233：渲染根节点当前的世界 y（**已过台阶高度低通**）。
   * 与 `world.character.position.y`（Core 权威值）对照，用来验收「上台阶不再陡然升高」：
   * 台阶那帧 Core 会一次跳 0.25m，这里的值应当只走 0.05m 左右。
   */
  shotHeroY(): number;
  dispose(): void;
};
