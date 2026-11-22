import { createClock } from './adapters/clock';
import { createInput } from './adapters/input';
import type { InputFrame } from './adapters/input';
import { clampZoom } from './adapters/pinch';
import { createRecorder } from './adapters/telemetry';
import {
  EMPTY_INTENTS, WEAPON_ORDER, createWorld,
} from './core';
import type { Intents, WeaponId } from './core';
import { AO_LAB, CORE_CONFIG, SCENE_CONFIG, VIEW_CONFIG, PLOTS, PLOT_ASSEMBLY } from './config';
import type { DebugState } from './presentation/debug-panel';
import { createPanels } from './app-panels';
import { createHurtLabel } from './presentation/hurt-label';
import { createMotionDebug } from './presentation/motion-debug';
import { createHud } from './presentation/hud';
import { createButtonStatusView } from './presentation/button-status';
import { createActionPromptView } from './presentation/action-prompt';
import { createPerfMeter } from './presentation/perf-meter';
import { createPanelRow } from './presentation/overlay-fold';
import { createSceneView } from './presentation/three-scene';
import { createAppState } from './app-state';
import { createHarness } from './app-harness';
import { updateGaitTarget } from './presentation/gait-target';
import { createTelemetryPanel } from './presentation/telemetry-panel';
import { createWardrobeView } from './presentation/wardrobe';
import { traitsTable } from './core/weapon-traits';
import { createAudio } from './presentation/audio';
import { isBladeLab, bladeLabFrame, createBladeLabHud, BLADE_LAB_TUNING } from './presentation/blade-lab';
import { applyStartWeapon } from './start-weapon';

const EMPTY_FRAME: InputFrame = {
  intents: { ...EMPTY_INTENTS },
  stickX: 0,
  stickY: 0,
  stickRawX: 0,
  stickRawY: 0,
  stickHeld: false,
  stickId: null,
  stickOriginX: 0,
  stickOriginY: 0,
  stickPxX: 0,
  stickPxY: 0,
  stickBad: 0,
  stickScreenOk: false,
  stickOriginSX: 0,
  stickOriginSY: 0,
  stickScreenX: 0,
  stickScreenY: 0,
  stickScale: 1,
  stickVpTop: 0, stickVpAge: -1,
  aimDX: 0,
  aimDY: 0,
  source: 'idle',
  tap: null,
  zoomScale: 1,
  gestures: [],
  lastGesture: null,
};

export function startApp(): void {
  const container = document.getElementById('app');
  const hudEl = document.getElementById('hud');
  const perfEl = document.getElementById('perf-meter');
  if (!container || !hudEl || !perfEl) throw new Error('缺少 #app / #hud / #perf-meter 容器');

  // 组装层是唯一同时认识 Core 与 Web 的地方；换平台时只重写这一层。
  const world = createWorld(CORE_CONFIG, SCENE_CONFIG);

  applyStartWeapon(world.combat, location.search, WEAPON_ORDER); // v9s.222 ?weapon=

  // v9s.218 · 实验链接（?bladeLab=1）只在带参数时生效：正常玩法走 game.json 正式参数，
  // 带参数则把幅度放大到肉眼可见、配一键 A/B；改的是运行时配置深拷贝，不写回 game.json。
  const bladeLabOn = isBladeLab(location.search);
  if (bladeLabOn) {
    // Core 自带的合法 A/B 开关：readiness=false → armed 恒 true → 武器永远握在手上，
    // sheathW 归 0，applyTipLag 不再跳过（这正是正常玩法里看不到滞后的根因）。
    world.config.combat.readiness = false;
    world.combat.weapon = 'greatsword';
    world.combat.armed = true;
    // 拉近相机、关掉会糊住剑身的灰色贴身残影。
    VIEW_CONFIG.camera.distance = BLADE_LAB_TUNING.cameraDistance;
    VIEW_CONFIG.camera.pitchDeg = BLADE_LAB_TUNING.cameraPitchDeg;
    VIEW_CONFIG.camera.yawDeg = BLADE_LAB_TUNING.cameraYawDeg;
    VIEW_CONFIG.afterimage.enabled = false;
    VIEW_CONFIG.afterimage.alwaysOn = false;
    // v9s.218：只演示「背风面抹开」这一件事。旧的末端滞后是刚体转动，同时开会让剑
    // 既转又变形，A/B 对比里说不清是哪个在起作用 —— 直接关掉（0°）。
    const tl = VIEW_CONFIG.weaponMount.tipLag;
    if (tl) tl.maxDeg = BLADE_LAB_TUNING.tipLagMaxDeg;
    // 把逐顶点形变调到肉眼可见：0.86 m 的尖楔在 7.5 m 近景下不可能看不见。
    const sm = VIEW_CONFIG.weaponMount.bladeSmear;
    if (sm) {
      sm.enabled = true;
      sm.maxLen = BLADE_LAB_TUNING.smear.maxLen;
      sm.speedRef = BLADE_LAB_TUNING.smear.speedRef;
      sm.tau = BLADE_LAB_TUNING.smear.tau;
      sm.releaseTau = BLADE_LAB_TUNING.smear.releaseTau;
      sm.alongExp = BLADE_LAB_TUNING.smear.alongExp;
      sm.backExp = BLADE_LAB_TUNING.smear.backExp;
      sm.baseRatio = BLADE_LAB_TUNING.smear.baseRatio;
      sm.fade = BLADE_LAB_TUNING.smear.fade;
    }
  }
  const view = createSceneView(
    container, world, VIEW_CONFIG, SCENE_CONFIG.stations, SCENE_CONFIG.slabs,
    location.search, // v9s.266：只供 AO 管线读 `?ao=` / `?aoView=`
  );

  // 实验 HUD：实时拉伸读数 + 一键 A/B。开关直接改运行时 bladeSmear.enabled，
  // 按一下刀身立刻恢复原形、再按一下又被抹开，使用者可以自己确认差异。
  const bladeLabHud = bladeLabOn
    ? createBladeLabHud(document, (on) => {
      const s = VIEW_CONFIG.weaponMount.bladeSmear;
      if (s) s.enabled = on;
    })
    : null;
  const clock = createClock(world);
  const hud = createHud(hudEl);
  // v9s.x：常驻性能条（帧率 / 帧时间 / 慢帧 / sparkline）。独立于 HUD 折叠，
  // 任何面板收起时都能看到是否掉帧；纯观测，不进 Core / 快照。
  const perfMeter = createPerfMeter(perfEl);
  /**
   * 性能条第三行：体积雾的现场开销（关了就空）。
   * 「多雾体 + 性能平衡」要能当场对照 —— 体数 / 步数 / 覆盖率 / 降档比例全在一行里。
   */
  const fogNote = (): string => {
    const f = view.fogDebug();
    if (!f.enabled) return '';
    const vis = f.bodies.filter((b) => b.visible);
    const steps = vis.length > 0 ? Math.max(...vis.map((b) => b.steps)) : 0;
    const down = f.quality < 0.995 ? ` 降档${Math.round(f.quality * 100)}%` : '';
    const res = f.res < 0.995 ? ` ${f.res === 0.5 ? '½' : f.res.toFixed(2)}res` : '';
    return `雾 ${vis.length}/${f.bodies.length}体 ${steps}步 ${Math.round(f.screenPct * 100)}%屏${res}${down}`;
  };
  // v9s.x：操作按钮状态层（冷却 / 蓄力 / 引导 / 冲刺 / 空中）。只读 World，
  // 每帧按需写 DOM，不碰 Core 确定性。
  const buttonStatus = createButtonStatusView();
  // v9s.x：情景动作提示 —— 现在按攻击键会出哪招。只读 World，判据与 Core 门控同源。
  const actionPrompt = createActionPromptView();
  // v9s.63：程序化音效。浏览器要求用户手势后才能出声，首次触摸 / 点击 / 按键自动解锁；
  // 未解锁期间的事件静默丢弃，不会在解锁瞬间爆出一串补播。
  const audio = createAudio(VIEW_CONFIG.audio);
  const unlockAudio = (): void => audio.unlock();
  // v9s.x · FOLEY：拔刀 / 收刀音效的状态基准。combat.armed 是 Core 状态、没有对应事件，
  // 只能在每个固定步末尾读边沿；首帧只记基准（开局持械不凭空响一声拔刀）。
  // 纯表现层：虚拟 notify 只喂 audio，不进 world.events / recorder / 快照。
  let prevArmed: boolean | null = null;
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  window.addEventListener('touchstart', unlockAudio, { passive: true });
  window.addEventListener('keydown', unlockAudio);
  // v9r：状态 / 手感 / 调试收成一排胶囊，默认全部收起；v9s：点画布不再自动收起，
  //      展开后持续显示，方便边移动边看读数 / 速度曲线
  const fold = createPanelRow(hudEl);
  // v9e：左下角版本徽标（构建期注入，重新构建才会变）—— 一眼确认线上跑的是哪一版
  const badge = document.getElementById('version-badge');
  if (badge) badge.textContent = `${__APP_VERSION__} · ${__BUILD_TIME__} · 诊断`;

  // v9f：发布端飞行记录仪。真机出问题时点徽标 →「复制摘要」，不必开控制台。
  // 只读 World、纯内存环形缓冲、默认不上传；详见 adapters/telemetry.ts。
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const opened = new Date();
  const recorder = createRecorder({
    meta: {
      version: __APP_VERSION__,
      buildTime: __BUILD_TIME__,
      startedAt: `${pad2(opened.getMonth() + 1)}-${pad2(opened.getDate())} ${pad2(opened.getHours())}:${pad2(opened.getMinutes())}`,
      ua: navigator.userAgent.slice(0, 90),
      screen: `${window.innerWidth}×${window.innerHeight}`,
      dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
      orientation: window.innerHeight > window.innerWidth ? 'portrait' : 'landscape',
      cores: navigator.hardwareConcurrency || 0,
    },
  });
  const diagPanel = createTelemetryPanel(recorder, badge);

  // v9s.x：装备 / 外观展示界面。纯表现层、惰性创建独立 WebGL 转台，
  // 不写 World、不进主循环 / 确定性快照；入口胶囊挂在顶部 #panel-row。
  // v9s.69：getCharacterConfig 实时读当前体型，让展示界面匹配主场景所选角色。
  const wardrobe = createWardrobeView({
    view: VIEW_CONFIG,
    moveSpeed: world.config.moveSpeed,
    traits: traitsTable(world.config.combat),
    toggleButton: document.getElementById('wardrobe-toggle'),
    getCharacterConfig: () => {
      const id = view.bodyTypes().id;
      const bt = VIEW_CONFIG.bodyTypes?.[id];
      if (!bt) return { id, name: id, voxel: VIEW_CONFIG.voxel, colors: VIEW_CONFIG.colors };
      return {
        id,
        name: bt.name ?? id,
        voxel: bt.voxel ?? VIEW_CONFIG.voxel,
        colors: bt.colors ? { ...VIEW_CONFIG.colors, ...bt.colors } : VIEW_CONFIG.colors,
      };
    },
    // v9s.61：抽屉打开时下移主场景相机，让场景里的角色上移到不被面板遮挡的上半区；
    // 面板内转台角色仍按正常大小显示（两者互不影响）。
    onOpenChange: (open) => view.setWardrobeLift(open),
  });

  // v9r：手感调试面板 = 实际位移速度曲线 + 方向罗盘；胶囊与容器由统一胶囊行提供，
  // 纯观测层只读 World / InputFrame；默认收起，点「手感」胶囊或按 V 展开。
  const motionDebug = createMotionDebug({
    deadZone: () => VIEW_CONFIG.joystick.deadZone,
    container: document.getElementById('motiondbg') ?? undefined,
    toggle: document.getElementById('motiondbg-toggle') ?? undefined,
    // v9s.42：相位取「真正喂给 solveGait 的那个」，攻击段由等效跨步驱动在走，
    // Core 的 gaitPhase 在这段时间是冻住的，拿它画曲线会是一条平线。
    phaseSource: () => view.gaitDebug().phase,
    // v9s.154：面板里的「步态圈」按钮 —— 画逻辑朝向 / 腰部 hip 补偿 / 双脚步态轮
    gaitViz: {
      toggle: () => view.toggleGaitViz(),
      enabled: () => view.gaitVizEnabled(),
      // v0.9.305：落脚点标记（右脚橙 / 左脚青）—— 与步态圈独立
      toggleFeet: () => view.toggleGaitFeet(),
      feetEnabled: () => view.gaitFeetEnabled(),
    },
    // v0.9.370：只留朝向 —— 屏蔽动作 / 摆腿，看 bodyYaw / headYaw / hipYaw(+lag) / lean
    // 本身连不连续。状态源在骨架，面板只转发（见 motion-debug.ts 的 `poseOnly` 注释）。
    poseOnly: {
      toggle: () => {
        const on = !view.poseOnlyEnabled();
        view.setPoseOnly(on);
        showToast(on ? '只留朝向：开（动作已屏蔽）' : '只留朝向：关');
        return on;
      },
      enabled: () => view.poseOnlyEnabled(),
    },
  });
  // 切后台回来时不要把它当成「单帧 300ms」的掉帧异常
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) recorder.suspend(800);
  });

  const debug: DebugState = {
    timeScale: 1,
    paused: false,
    showColliders: VIEW_CONFIG.showColliders,
    showGrid: VIEW_CONFIG.showGrid,
    showHitDotGrid: true,
    showLab: VIEW_CONFIG.lab.enabled,
    showLabLabels: VIEW_CONFIG.lab.showLabels,
  };
  // v9s.x：点阵默认开（与视图内部默认一致），这里显式同步一次，保证面板与画面同态
  view.setHitDotGridEnabled(debug.showHitDotGrid);

  // 纯表现层可变状态（缩放倍率 / 锁画面 / 插值档位 / 上一帧输入）收到一只盒子里，
  // 主循环与调试钩子共用；详见 app-state.ts。不进 Core / 快照。
  const state = createAppState(EMPTY_FRAME);

  const input = createInput({
    maxRadiusPx: () => VIEW_CONFIG.joystick.maxRadiusPx,
    deadZone: VIEW_CONFIG.joystick.deadZone,
    getBasis: () => view.getGroundBasis(),
    zoom: () => VIEW_CONFIG.zoom,
    combatGesture: () => VIEW_CONFIG.combatGesture,
  });

  // 武器按钮高亮以 Core 状态为准（键盘、屏幕按钮、调试面板三种入口都能同步）
  const weaponButtons = Array.from(document.querySelectorAll<HTMLElement>('.wp[data-weapon]'));
  let lastWeapon: WeaponId = world.combat.weapon;
  function syncWeaponButtons(weapon: WeaponId): void {
    if (weapon === lastWeapon) return;
    lastWeapon = weapon;
    const slot = WEAPON_ORDER.indexOf(weapon) + 1;
    for (const el of weaponButtons) {
      el.classList.toggle('is-active', Number(el.dataset.weapon) === slot);
    }
    panel.refreshWeapon();
  }

  // v9s.208：实验链接自动演示的半程编号（仅 bladeLab 使用，正常链接恒为 -1）
  let bladeLabFiredHalf = -1;
  // 点击沿事件必须喂进一个 step 才算消费；暂停 / 低帧率时暂存到下一帧，避免丢输入
  let pendingDummyClick = 0;

  // v9s.x：toast 容器 + showToast —— 提到面板构造之前，因为 createPanels 要把它当参数传入
  // （body / wind 处理器也用它，所以留在 app.ts 而非 app-panels.ts）。
  const toast = document.createElement('div');
  toast.style.cssText = [
    'position:fixed', 'left:50%', 'top:14px', 'transform:translateX(-50%)',
    'padding:6px 14px', 'border-radius:999px', 'font:600 13px/1.4 system-ui,sans-serif',
    'color:#0b1620', 'background:#8fd0ff', 'box-shadow:0 4px 16px rgba(0,0,0,.35)',
    'opacity:0', 'transition:opacity .18s', 'pointer-events:none', 'z-index:99',
  ].join(';');
  document.body.appendChild(toast);
  let toastTimer = 0;
  const showToast = (text: string): void => {
    toast.textContent = text;
    toast.style.opacity = '1';
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.style.opacity = '0'; }, 1600);
  };

  // v9s.x · 氢气球：拿起 / 放下。状态源只有 SceneView 一份，情景按钮（hub 工位）与全局 H 键共用
  // 同一份实现，不进 Intents / 快照（纯表现层）；传入 createPanels 供 hub 工位按钮调用。
  const toggleBalloon = (): void => {
    const next = !view.balloonHeld();
    view.setBalloonHeld(next);
    showToast(next ? '气球拿在手里了，会慢慢飘起来（H 切换）' : '气球松手了，会缓缓落回地面定住（H 切换）');
  };

  // v9s.x · 面板装配（第二刀）：调试面板 / 测试工位面板 / 情景工位操作条全部由 createPanels
  // 构造，app.ts 只保留装配顺序与帧循环里对 panel / lab / stationActions 的消费。
  const panels = createPanels({
    world, view, config: VIEW_CONFIG, debug, clock, state,
    stations: PLOT_ASSEMBLY.stations, plots: PLOTS,
    qrRuntime: view.quantumRippleConfig(),
    showToast, toggleBalloon,
  });
  const { panel, lab, stationActions, getSweepGate } = panels;

  // v9s.268：`?aoLab=1` 打开就站在试验场里。地块按 id 字典序排在最后，不传送的话
  // 玩家出生在「中央 8 向」，四周都是深色默认工位 —— 看上去就像试验场根本没装配。
  if (AO_LAB) lab.goto('zz-ao-lab');

  // v9s.x：受击测试标注（进度弧工位）。仅在进入 `meter` 工位时显示，实时读出最近一次受击的假人状态。
  const hurtLabel = createHurtLabel();

  // v9r：把两个后创建的面板控制钩子交给胶囊行，显隐 / 文案只有这一份状态源
  fold.register({ motion: motionDebug, debug: panel.gui });

  window.addEventListener('resize', () => view.resize());

  // 玩法实验台的调试钩子：浏览器控制台 / 自动化验收可直接读状态、投影坐标，
  // 以及热改表现层配置（相机、特效时长等），无需重编译
  // v9s.30：体型切换。放在 window 上而不是 InputFrame 里 —— 体型是纯表现层
  // 选项，不该进 Core 的 intents / 快照；切换时只重建骨架，角色位置与状态都不动。
  // v9s.32：补上 UI 入口（顶部「体型」胶囊），不再只靠 B 键；点击与快捷键共用
  // 同一个循环函数，且每次都从 view 的真实 id 取下一项，控制台改过也不会错位。
  const bodyIds = view.bodyTypes().ids;
  const bodyBtn = document.getElementById('body-toggle');
  const bodyName = (id: string): string => VIEW_CONFIG.bodyTypes?.[id]?.name ?? id;
  const syncBodyLabel = (): void => {
    if (!bodyBtn) return;
    const id = view.bodyTypes().id;
    bodyBtn.textContent = `体型 ${bodyName(id)}`;
    bodyBtn.setAttribute('aria-label', `切换体型（当前：${bodyName(id)}，快捷键 B）`);
  };
  const cycleBody = (): void => {
    if (bodyIds.length < 2) {
      showToast('只有一个体型预设');
      return;
    }
    const cur = view.bodyTypes().id;
    const i = Math.max(0, bodyIds.indexOf(cur));
    const next = view.setBodyType(bodyIds[(i + 1) % bodyIds.length]);
    syncBodyLabel();
    showToast(`体型：${bodyName(next)}（B / 顶部胶囊切换）`);
  };
  syncBodyLabel();
  bodyBtn?.addEventListener('click', cycleBody);

  // v9s.42：风吹麦浪开关，默认开。此前只有独立演示页有按钮，主场景真机测试时
  // 用户「找不到开启按钮」——这里补一枚顶部胶囊 + W 键，与体型切换同一套交互。
  // 风开关是表现层参数：直接改 world.config.grass.wind.enabled，grass-layer 每帧
  // 从同一处读 uWindOn uniform，切换即时生效；不进 Core 的 intents / 快照，
  // 因此确定性回放不受影响（关闭时 windAdvance 也不再推进时间，重开会接着走）。
  const windBtn = document.getElementById('wind-toggle');
  const windCfg = () => world.config.grass?.wind;
  const syncWindLabel = (): void => {
    if (!windBtn) return;
    const on = !!windCfg()?.enabled;
    windBtn.textContent = `风：${on ? '开' : '关'}`;
    windBtn.classList.toggle('is-off', !on);
    windBtn.setAttribute('aria-label', `${on ? '关闭' : '开启'}风吹麦浪（当前${on ? '开启' : '关闭'}，快捷键 G）`);
  };
  const toggleWind = (): void => {
    const wc = windCfg();
    if (!wc) { showToast('本场景未启用草块'); return; }
    wc.enabled = !wc.enabled;
    syncWindLabel();
    showToast(`风吹麦浪：${wc.enabled ? '开' : '关'}（G 切换）`);
  };
  syncWindLabel();
  windBtn?.addEventListener('click', toggleWind);
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === 'KeyB') cycleBody();
    // W/A/S/D 是移动键，V 是手感面板，B 是体型；风开关只能用没被占用的 G。
    else if (e.code === 'KeyG') toggleWind();
    // H 空闲：全局拿起 / 放下氢气球（离开中央工位后也能操作）
    else if (e.code === 'KeyH') toggleBalloon();
  });

  (window as unknown as { __harness?: unknown }).__harness = createHarness({
    world, view, clock, input, debug, recorder, motionDebug, wardrobe, buttonStatus,
    perfMeter, audio, lab, state, windCfg, syncWindLabel, syncBodyLabel,
  });

  let last = performance.now();
  let fps = 60;
  let lastDiagTick = 0;

  // v9s.156：侧后方步态工位（gait）的自动注视目标。进入 gait 时在「真实 world」上挂一个
  // 站桩的 follow 假人，让角色身体转向它（威胁注视激活），便于看侧后方步态；走出地块即移除，
  // 不影响其它工位的 gaze。详见 src/presentation/gait-target.ts（纯决策 + 改真实 world）。
  let gaitTargetId: number | null = null;

  // ---- v9s.62：`?diag=1` 现场读数 ----
  // 移动端「隔一段时间卡几秒」在桌面上复现不出来，只能让真机自己报数：
  // fps / 近 5s 最坏帧 / 丢上下文次数 / 几何数与对象数 / 当前质量档。
  // 默认不建节点（不改正式画面），加 ?diag=1 才出现，方便对着微信截图定位。
  const diagOn = /(?:^|[?&])diag=1(?:&|$)/.test(location.search);
  const diagEl: HTMLDivElement | null = diagOn ? document.createElement('div') : null;
  const diagFrames: number[] = [];
  let diagAt = 0;
  if (diagEl) {
    diagEl.id = 'diag-badge';
    diagEl.setAttribute('aria-hidden', 'true');
    diagEl.style.cssText = [
      'position:fixed', 'top:6px', 'right:6px', 'z-index:99',
      'font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace',
      'color:#d6e2f2', 'background:rgba(12,16,22,.72)', 'padding:4px 7px',
      'border-radius:6px', 'pointer-events:none', 'white-space:pre',
    ].join(';');
    document.body.appendChild(diagEl);
  }

  /**
   * v0.9.322：渲染用**真实步状态**。
   *
   * 骨架已改由固定步推进（`view.advance`），渲染层必须与它同源 —— 根节点位置取
   * 插值值、骨架取真实值时，脚在世界里会错开半步（走路 1.5 m/s ≈ 25mm，读作滑）。
   *
   * v9s.34 的 Core 姿态插值在这里停用：它的作用是「60Hz 逻辑、高刷屏」的位置平滑，
   * 而现在位置与姿态都锁在同一个固定步上，插值反而制造错位。`state.interp*` 字段
   * 保留给 HUD 显示当前策略（`fixedstep`），不是死字段。
   */
  function renderWorld(): typeof world {
    state.interpApplied = false;
    state.interpSkip = 'fixedstep';
    state.interpAlpha = 1;
    return world;
  }

  function frame(now: number): void {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (dt > 0) fps = fps * 0.9 + (1 / dt) * 0.1;

    const sampled = input.sample();
    // v8e：把本帧捏合 / 滚轮 / 快捷键比例累乘到用户倍率并限幅；复位归 1。
    // 缩放是纯表现层状态，不喂进 Intents，也不影响 Core 的确定性 / 快照。
    if (sampled.intents.resetPressed) state.userZoom = 1;
    state.userZoom = clampZoom(state.userZoom, sampled.zoomScale, VIEW_CONFIG.zoom.min, VIEW_CONFIG.zoom.max);
    view.setZoom(state.userZoom);

    let clickId = sampled.intents.dummyClickId;
    if (sampled.tap) {
      const picked = view.pickDummy(sampled.tap.x, sampled.tap.y);
      if (picked > 0) clickId = picked;
    }
    if (clickId > 0) pendingDummyClick = clickId;

    // v9s.208：实验链接自动演示（往返走动 + 周期横扫），无需手动操作就能看到剑尖拖后。
    // 只在 ?bladeLab=1 时计算；正常链接这一行完全不参与，输入逐帧原样。
    const labStep = bladeLabOn ? bladeLabFrame(world.tick, bladeLabFiredHalf) : null;
    if (labStep) bladeLabFiredHalf = labStep.half;
    state.lastFrame = {
      ...sampled,
      intents: {
        ...sampled.intents,
        ...(labStep ? labStep.intents : {}),
        dummyClickId: pendingDummyClick,
        // v9s.x：表现层算出的 3D 刀刃相交候选，Core 消费并按本帧刀风裁决。
        breakHits: view.breakHits(),
      } as Intents,
    };
    // v9f：逐步收集事件（掉帧补算多步时只有最后一步的留在 world.events 里）
    const steps = clock.frame(dt, state.lastFrame.intents, debug.timeScale, debug.paused, () => {
      // v9s.x · FOLEY：combat.armed 边沿 → 拔刀 / 收刀音。用虚拟 notify 走 audio 的
      // name 分发，不必为音效扩 Core 的 EventType；故意不写进 world.events，
      // 所以 recorder / 确定性快照完全看不到这一步。
      const armed = world.combat.armed;
      if (prevArmed === null) prevArmed = armed;
      else if (armed !== prevArmed) {
        const p = world.character.position;
        audio.handleEvent({
          type: 'notify', name: armed ? 'weapon-draw' : 'weapon-sheathe',
          tick: world.tick, x: p.x, y: p.y, z: p.z, value: 0,
        });
        prevArmed = armed;
      }
      const list = world.events;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        recorder.event(e, world.time);
        audio.handleEvent(e);   // v9s.63：每个固定步逐条喂，掉帧补算也不漏音
        // v9s.63：hit 事件带 Core 结算的精确伤害，逐条转发给跳数字层（木桩也跳）
        view.damageNumberEvent(e, world.config.dummies.height,
          e.type === 'hit' && world.hitMarks.some((m) => m.id === e.value && m.fatal));
      }
      // v0.9.322：骨架推进跟着固定步走 —— 掉帧一帧两步时骨架也推两次，
      // 离散状态（落脚状态机 / 计时器 / latch）与 60fps 逐步相同。
      view.advance(world, world.config.fixedDt);
      // v0.9.348 · 剪辑标记的第一个消费方：音效。
      //
      // 通道（`clip-marks` → `takeClipMarks`）从 v0.9.333 就通了，只是没有认领方 ——
      // 队列一直靠调试面板 / 截图脚本顺手取走，谁没取就攒到 64 条溢出。这里每个固定步
      // 取一次，只认 `sfx.<事件名>` 这一域：标记名是词汇表内的字符串，音效按它分发，
      // 不认识的名字本来就走 `default` 静音，所以「数据里写了个没人懂的标记」不会响。
      //
      // 为什么不塞进 `world.events`：标记是**表现层**的离散事实（剪辑播到哪），
      // 不是 Core 的规则事件；进了事件队列就会进 recorder 与确定性快照。
      const marks = view.takeClipMarks();
      for (let i = 0; i < marks.length; i++) {
        const m = marks[i];
        if (!m.name.startsWith('sfx.')) continue;
        const p = world.character.position;
        audio.handleEvent({
          type: 'notify', name: m.name.slice(4),
          tick: world.tick, x: p.x, y: p.y, z: p.z, value: m.value,
        });
      }
    });
    if (steps > 0) pendingDummyClick = 0;
    /**
     * v0.9.376 · **渲染时间与逻辑时间同源**。
     *
     * 骨架 / 位置由固定步推进（`view.advance`，每步 `fixedDt`），而相机、粒子、拖尾、
     * 高度/朝向低通全是按**真实帧** `dt` 推进的。两者只有在「渲染帧率 = 逻辑步频的
     * 整数倍」时才一致：
     *
     *  · 120/144Hz：3 帧才走 1 步。相机平滑已经吃掉 20.8ms，角色位置只走了 16.7ms ——
     *    读作「角色被画面甩下半拍」；`stepSmoother` 更明显，它会在 0 步的帧里继续
     *    逼近目标高度，脚已经落地、身体还在往下沉。
     *  · 掉帧（30fps）：一帧跑 2 步，反过来「角色冲出画面」，相机的 33ms 与逻辑的
     *    33.3ms 差一点，长跑会累积成漂移。
     *
     * 改成「本帧实际推进的逻辑时间」：0 步的帧所有平滑都停住（画面内容本来也没变），
     * 2 步的帧一次走完两帧的量。`dt` 仍按真实帧时长喂 recorder（那是观测，不是驱动）。
     *
     * v0.9.399 试过在 `debug.paused` 时退回真实 `dt`（想让暂停期间纯视觉过渡继续走），
     * 撤回：smoke 里多个用例把 `debug.paused` 当「时间冻结」用，退回真实 dt 后
     * 量子涟漪 / 指示器淡入的采样点全部错位（73/75 → 72/75）。要区分「诊断暂停」与
     * 「本帧 0 步」得先给 smoke 一个显式的 frozen 语义，不在这一轮做。
     */
    const renderDt = steps * world.config.fixedDt;
    // v9s.156：在真实 world 上维护 gait 自动注视目标（render 之前，确保本帧快照能带上它）
    gaitTargetId = updateGaitTarget(world, PLOT_ASSEMBLY.stations, gaitTargetId);
    recorder.sample(world, state.lastFrame, dt * 1000, steps);
    perfMeter.update(dt * 1000, steps, fogNote);
    for (const g of state.lastFrame.gestures) recorder.gesture(g);
    if (now - lastDiagTick > 250) {
      lastDiagTick = now;
      diagPanel.tick();
    }

    syncWeaponButtons(world.combat.weapon);
    // v9s.218：实验链接的实时最大拉伸量读数（仅 bladeLab 时存在，零成本）
    if (bladeLabHud) bladeLabHud.setLen(view.weaponDebug().smearLen);
    buttonStatus.update(world);
    actionPrompt.update(world);
    // v9s.x：拖拽瞄准方向喂给技能指示器（纯表现，不进 Intents 的确定性路径之外）
    const aimDir = state.lastFrame.intents.aimActive
      ? { x: state.lastFrame.intents.aimX, z: state.lastFrame.intents.aimZ }
      : undefined;
    if (!state.clipHold) view.render(renderWorld(), renderDt, aimDir);
    lab.tick();
    stationActions.tick(world);
    // v9s.x：受击测试标注 —— 仅进度弧工位显示，读出最近一次受击的假人状态（类型 / 部位 / 来向 / 击退 / 扭转）。
    hurtLabel.setVisible(stationActions.currentStationId() === 'meter');
    hurtLabel.update(world);
    // v9s.x：扫掠门只在「命中落点工位」内才生效；离开工位（其它区域）强制关闭，
    // 由每帧的这条约束兜底，无论之前开关态如何，走出工位立刻收起门显示。
    view.setSweepGateEnabled(stationActions.currentStationId() === 'z-hit-dots' && getSweepGate());
    motionDebug.update(world, state.lastFrame, view.getGroundBasis());
    const diag = view.diagnostics();
    hud.update(world, fps, steps, state.lastFrame, debug, {
      attackBlend: diag.attackBlend,
      attackWeights: diag.attackWeights,
      landing: diag.landing,
      hurt: diag.hurt,
      ik: diag.ik,
      zoom: diag.camera.zoom,
    }, fold.hudCompact());

    // v9s.62：诊断角标每 500ms 刷一次（读取 renderer.info 有成本，不做每帧）
    if (diagEl) {
      diagFrames.push(dt * 1000);
      if (diagFrames.length > 300) diagFrames.shift();
      if (now - diagAt > 500) {
        diagAt = now;
        const g = view.gpuDebug();
        let worst = 0;
        for (const v of diagFrames) if (v > worst) worst = v;
        diagEl.textContent =
          `fps ${fps.toFixed(0)}  最坏 ${worst.toFixed(0)}ms\n`
          + `lost ${g.lostCount}${g.contextLost ? ' (丢中)' : ''}  tier ${g.tier}\n`
          + `geo ${g.geometries}  obj ${g.objects}  calls ${g.calls}\n`
          + `tri ${(g.triangles / 1000).toFixed(1)}k  heap ${g.heapMB ?? '-'}MB`;
      }
    }
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
