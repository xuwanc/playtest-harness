import * as THREE from 'three';
import type { World } from '../core';
import type { SceneView } from './three-scene';

/**
 * 场景调试读数子系统（observability leaf）。
 *
 * ## 为什么单独成文件
 * `three-scene.ts` 的 `createSceneView` 是表现层组合根（composition root），
 * 包揽 scene / renderer / 相机 / 几十个图层 / 渲染循环的装配，刻意外聚。
 * 但其中这一簇 **只读调试读数方法**（balance / spine / posture / 假人 / 残肢 /
 * 特效排序 / 投影 …… 共 ~30 个）是纯函数：只从捕获状态派生对象、不碰 scene /
 * renderer / 主循环。把它们抽到这里，让组合根瘦下来，又不破坏对外 `SceneView`
 * 接口——所有读数仍通过 `...createSceneDebug(ctx)` 摊平回 `SceneView`。
 *
 * ## 越界约定
 * 本模块**只读数、不写**，不引用 `createSceneView` 的任何装配逻辑，也不依赖渲染循环。
 * 捕获的闭包变量统一经 `SceneDebugContext` 显式传入（而非闭包），使依赖可见、可测。
 */

export interface SceneDebugContext {
  /**
   * 主角 voxel rig（含 balanceDebug / spineDebug / gaitDebug 等可选读数）。
   *
   * **必须是 getter，不能传实例**：`setBodyType`（B 键 / 顶部体型胶囊）整体替换骨架，
   * 旧实例之后不再 `update()`。构造 `SceneDebugMethods` 时把 `hero` 解构进闭包，
   * 切体型后所有读数就永远停在旧骨架上 —— 用户报的「调试面板相位显示，切角色就失灵」
   * 就是这一条：`gaitDebug().phase` 冻结在切换那一帧的值，曲线不再走。
   */
  getHero: () => any;
  skillIndicator: any;
  playerTrail: any;
  offTrail: any;
  damageNumbers: any;
  world: World;
  /** 逐假人渲染槽（rig / look / fall / sever 等） */
  slots: any[];
  burstFx: any;
  bloodFx: any;
  healthBars: any;
  grassLayer: any;
  pendingBreakHits: any[];
  destructibleLayer: any;
  materials: THREE.Material[];
  playerRing: any;
  arrowVisuals: any[];
  /** 朝向目标 —— 每帧由场景写，同样只能走 getter（传值会锁死在构造那一刻） */
  getYawTarget: () => number;
  yawSmoother: any;
  /** 输入配置（ViewConfig）；只读其 renderInterp.yawSmoothMs */
  view: { renderInterp?: { yawSmoothMs?: number } };
  playerRoot: THREE.Object3D;
  projectToScreen: (x: number, y: number, z: number) => { x: number; y: number };
}

/** 从 `SceneView` 中挑出的调试读数方法集（与抽离前逐字节一致，对调用方透明）。 */
export type SceneDebugMethods = Pick<SceneView,
  | 'balanceDebug' | 'spineDebug' | 'postureDebug' | 'speedPostureDebug'
  | 'spiderDebug' | 'gaitDebug' | 'skillIndicatorDebug' | 'skillIndicatorFade'
  | 'trailDebug' | 'damageNumberDebug' | 'damageNumberEvent' | 'stretchDebug'
  | 'swingDebug' | 'sheathDebug' | 'stanceDebug' | 'bladeWorld' | 'bladesWorld'
  | 'shieldWorld' | 'slamDebug' | 'bloodDebug' | 'healthBarDebug'
  | 'dummyNodeDebug' | 'dummyLookDebug' | 'deathDebug' | 'yawDebug'
  | 'grassDebug' | 'breakHits' | 'destructibleDebug' | 'fxDebug'
  | 'renderPose' | 'projectPoint' | 'setClipT' | 'setLayerWeight' | 'layerWeights'
  | 'layerStages' | 'setPoseOnly' | 'poseOnlyEnabled' | 'takeClipMarks' | 'clipMarkDebug'
  | 'weaponDebug' | 'gripDebug' | 'legHeightDebug'>;

/**
 * 构造场景调试读数方法集。返回对象会被 `...createSceneDebug(ctx)` 摊平进 `SceneView`，
 * 对调用方完全透明（方法名 / 签名 / 返回形状均与抽离前逐字节一致）。
 */
export function createSceneDebug(ctx: SceneDebugContext): SceneDebugMethods {
  const { getHero, skillIndicator, playerTrail, offTrail, damageNumbers, world, slots,
    burstFx, bloodFx, healthBars, grassLayer, pendingBreakHits, destructibleLayer,
    materials, playerRing, arrowVisuals, getYawTarget, yawSmoother,
    view, playerRoot, projectToScreen } = ctx;
  /**
   * 每次读数都从 getter 取**当前**骨架。`setBodyType` 之后旧 rig 不再刷新，
   * 任何捕获实例的写法都会让读数静默冻结（相位曲线最先暴露）。
   */
  const hero = getHero;

  return {
    balanceDebug() {
      return hero().balanceDebug?.() ?? null;
    },
    spineDebug() {
      return hero().spineDebug?.() ?? null;
    },
    /** v9s.64：基础体态读数（头 / 髋 / 脚在 root 局部坐标里的高度与腿伸展比）。 */
    postureDebug() {
      return hero().postureDebug?.() ?? null;
    },
    /** v9s.x：体态随速度读数；简化骨架没有该层时返回全零对象。 */
    speedPostureDebug() {
      return hero().speedPostureDebug?.() ?? {
        enabled: false, speedRatio: 0, signedRatio: 0, smooth: 0, dir: 1,
        weight: 0, backScale: 0.5,
        keep: 1, room: 0, wanted: 0, pitch: 0, clipped: false,
        mag: 0, alongRatio: 0, latRatio: 0, side: 0,
        worldVx: 0, worldVz: 0,
      };
    },
    spiderDebug() {
      return hero().debug?.() ?? null;
    },
    /** v0.9.374：脚离地这条链上的四个数（踝 / 髋 / 脚底 / 锚点）。蜘蛛没有双足 → null。 */
    legHeightDebug() {
      return hero().legHeightDebug?.() ?? null;
    },
    gaitDebug() {
      // 蜘蛛没有双足步态链：读数全 0（`phase` 也归 0 —— 手感面板要画曲线时自行判断骨架种类）
      return hero().gaitDebug?.() ?? {
        stopT: 0, hipYaw: 0, chestYaw: 0, speed: 0, gaitSpeed: 0,
        stopStep: 0, stopShift: 0, stopDip: 0, stopYawFade: 0, turnStep: 0,
        legRPitch: 0, legRRoll: 0, legLPitch: 0, legLRoll: 0,
        legTakeover: 0, phase: 0, dirF: 0, dirR: 0, hipYawTarget: 0, spin: 0,
        // v0.9.305：蜘蛛没有落脚 IK，落脚点标记不画（`feet` 拿到空数组 → 不显示）
        footPlant: false, footDbg: [],
      };
    },
    skillIndicatorDebug() {
      return skillIndicator.debug();
    },
    skillIndicatorFade() {
      return skillIndicator.fadeDebug();
    },
    trailDebug() {
      const a = playerTrail.debug();
      const b = offTrail.debug();
      return { ...a, offCount: b.count, offVisible: b.visible };
    },
    damageNumberDebug() {
      return damageNumbers.debug();
    },
    damageNumberEvent(e: any, height: number, fatal: boolean) {
      damageNumbers.event(e, height, fatal);
    },
    stretchDebug() {
      // 蜘蛛没有 squash & stretch 层：返回中性长度（1 = 原长）比编造读数诚实
      const s = hero().stretch?.() ?? { arm: 1, leg: 1, torso: 1, impact: 0 };
      return { arm: s.arm, leg: s.leg, torso: s.torso, impact: s.impact };
    },
    swingDebug() {
      // 蜘蛛无持械挥击：不存在段号 / 肩位移，返回中性值而不是 null（保持 SceneView 类型不裂）
      return hero().swingDebug?.() ?? {
        seg: 0, kind: 'none', lead: 'R', yaw: 0, pitch: 0, roll: 0, strike: 0,
        rootYaw: 0, spinYaw: 0, rootTurn: 0,
        bladeTwist: 0, bladeTwistOff: 0, bladeYaw: 0, bladeYawOff: 0,
        shoulderR: { x: 0, y: 0, z: 0 }, shoulderL: { x: 0, y: 0, z: 0 },
      };
    },
    sheathDebug() {
      // 蜘蛛没有武器（`hero` 是蜘蛛形态时没有 sheathDebug），返回「未启用」而不是崩
      return hero().sheathDebug?.()
        ?? { enabled: false, w: 0, hasAnchor: false, grab: 0, gap: 0, local: { x: 0, y: 0, z: 0 } };
    },
    stanceDebug() {
      // 同上：持械待机姿态对蜘蛛不存在，权重 0 表示「没有生效」
      return hero().stanceDebug?.() ?? {
        weapon: world.combat.weapon, weight: 0,
        armR: { pitch: 0, yaw: 0, roll: 0, elbow: 0 },
        armL: { pitch: 0, yaw: 0, roll: 0, elbow: 0 },
        torsoYaw: 0, torsoPitch: 0, bladePitchDeg: 0, bladePitchOffDeg: 0, armSwing: 0,
      };
    },
    bladeWorld() {
      return hero().weaponBlade?.() ?? null;
    },
    bladesWorld() {
      // 蜘蛛无刃：两侧都为 null，命中判定自然落空（不会误伤可破坏物）
      return hero().bladesWorld?.() ?? { right: null, left: null };
    },
    shieldWorld() {
      // 无盾骨架（蜘蛛 / 已收刀）返回 null：调用方据此跳过断言，而不是读到 0 度蒙混
      return hero().shieldWorld?.() ?? null;
    },
    slamDebug() {
      return burstFx.slamDebug();
    },
    bloodDebug() {
      return bloodFx.debug();
    },
    healthBarDebug() {
      return healthBars.debug();
    },
    dummyNodeDebug(id: number, name: string) {
      const i = world.dummies.findIndex((d) => d.id === id);
      const rig = i >= 0 ? slots[i].rig : undefined;
      const node = rig?.group.getObjectByName(name);
      if (!node) return null;
      rig!.group.updateMatrixWorld(true);
      const p = node.getWorldPosition(new THREE.Vector3());
      return {
        x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3),
        localX: +node.position.x.toFixed(3),
        localY: +node.position.y.toFixed(3),
        localZ: +node.position.z.toFixed(3),
        rx: +node.rotation.x.toFixed(3),
        ry: +node.rotation.y.toFixed(3),
        rz: +node.rotation.z.toFixed(3),
        rootY: +rig!.group.position.y.toFixed(3),
        rootQ: [
          +rig!.group.quaternion.x.toFixed(3), +rig!.group.quaternion.y.toFixed(3),
          +rig!.group.quaternion.z.toFixed(3), +rig!.group.quaternion.w.toFixed(3),
        ],
        rootS: [
          +rig!.group.scale.x.toFixed(3), +rig!.group.scale.y.toFixed(3),
          +rig!.group.scale.z.toFixed(3),
        ],
      };
    },
    dummyLookDebug(id: number) {
      const i = world.dummies.findIndex((d) => d.id === id);
      const l = i >= 0 ? slots[i]?.look : undefined;
      if (!l) return null;
      return {
        bodyType: l.bodyType,
        gen: i >= 0 ? slots[i]?.lookGen ?? 0 : 0,
        sx: +l.scaleX.toFixed(3), sy: +l.scaleY.toFixed(3), sz: +l.scaleZ.toFixed(3),
        pitch: +l.pitch.toFixed(3), yaw: +l.yaw.toFixed(3),
        armOut: +l.armOut.toFixed(3),
      };
    },
    deathDebug(id: number) {
      const i = world.dummies.findIndex((d) => d.id === id);
      if (i < 0) return null;

      /**
       * v9s.116：尸体最低点。量**未合批的原始盒子**（还挂在关节上、跟着骨架走），
       * 跳过合并后的 `bodySkin` —— 那个 SkinnedMesh 的包围盒是绑定姿势（站着 1.2m），
       * 转过来看永远是「陷进地里 15cm」，只会误导。
       */
      const bodyStats = (() => {
        const rig = slots[i].rig;
        if (!rig) return { min: null as number | null, part: '' };
        rig.group.updateMatrixWorld(true);
        const corner = new THREE.Vector3();
        let min = Number.POSITIVE_INFINITY;
        let minPart = '';
        rig.group.traverse((o: THREE.Object3D) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || m.name === 'bodySkin' || !m.geometry) return;
          // 武器 / 盾牌不算「身体」：它们本来就伸得比人远，不计入穿地判定
          let p: THREE.Object3D | null = m;
          while (p) {
            if (p.userData.weaponPart) return;
            p = p.parent;
          }
          m.geometry.computeBoundingBox();
          const bb = m.geometry.boundingBox;
          if (!bb) return;
          for (let k = 0; k < 8; k++) {
            corner.set(
              k & 1 ? bb.max.x : bb.min.x,
              k & 2 ? bb.max.y : bb.min.y,
              k & 4 ? bb.max.z : bb.min.z,
            ).applyMatrix4(m.matrixWorld);
            if (corner.y < min) {
              min = corner.y;
              // 记下最低的是哪一块（验「穿地」时先知道该看谁）
              minPart = '';
              for (let q: THREE.Object3D | null = o, n = 0; q && n < 3; q = q.parent, n++) {
                if (q.name) minPart = minPart ? `${q.name}/${minPart}` : q.name;
              }
            }
          }
        });
        return { min: Number.isFinite(min) ? +min.toFixed(3) : null, part: minPart };
      })();
      const st = slots[i].fall;
      // v9s.117：残块提到局部 —— 下面十余个读数问的都是同一个「第一块残肢」，
      // 早先每行都重复一遍 `sever && sever.pieces.length > 0` 的四段式。
      const sf = slots[i].sever;
      const pc = sf && sf.pieces.length > 0 ? sf.pieces[0] : null;
      // `dead` 读 Core 的真值，不从缓存对象读 —— 缓存是「上一帧渲染时算的」，
      // 手动 step 不 render 时它会落后，调试时容易误判「还活着」。
      return {
        dead: world.dummies[i].health.dead,
        fall: st ? st.fall : 0,
        sink: st ? st.sink : 0,
        rise: st ? st.rise : 1,
        y: slots[i]?.rig.group.position.y ?? world.dummies[i].position.y,
        // v9s.60：倒杆物理读数（角度 / 角速度 / 是否已关掉物理）+ 断肢
        angle: st ? st.angle : 0,
        angVel: st ? st.angVel : 0,
        settled: st ? st.settled : true,
        dirX: st ? st.dirX : 0,
        dirZ: st ? st.dirZ : 1,
        slide: st ? Math.hypot(st.slideX, st.slideZ) : 0,
        sever: world.dummies[i].health.sever?.part ?? null,
        pieces: sf ? sf.pieces.length : 0,
        // 残块的世界高度（验收「有没有落地 / 是不是挂在天上」直接读，不靠肉眼）
        pieceY: pc ? pc.mesh.position.y : null,
        // 残块的水平位置（验收要看「掉在哪、有没有穿墙」；也用来给截图机位定焦）
        pieceX: pc ? pc.mesh.position.x : null,
        pieceZ: pc ? pc.mesh.position.z : null,
        // 残块长轴与水平面的夹角（度）＋ 是否已冻结：验「有没有躺平、会不会永远抖」
        pieceTilt: pc
          ? (() => {
            const ax = pc.p1.x - pc.p0.x;
            const ay = pc.p1.y - pc.p0.y;
            const az = pc.p1.z - pc.p0.z;
            const l = Math.hypot(ax, ay, az) || 1;
            return +(Math.asin(Math.min(1, Math.abs(ay) / l)) * 180 / Math.PI).toFixed(1);
          })()
          : null,
        pieceSettled: pc ? pc.settled : null,
        // 两粒子高度与落地半径：查「有没有浮在地面上」
        pieceY0: pc ? pc.p0.y : null,
        pieceY1: pc ? pc.p1.y : null,
        pieceR: pc ? pc.r : null,
        // v9s.116：尸体的最低点（世界 y，负数 = 陷进地面）。
        // 量的是**未合批的原始盒子**（还挂在关节上、跟着骨架走），跳过合并后的
        // `bodySkin` —— 那个 SkinnedMesh 的包围盒是绑定姿势（站着 1.2m），
        // 转过来看永远是「陷进地里 15cm」，只会误导。
        bodyMinY: bodyStats.min, bodyMinPart: bodyStats.part,
        // v9s.116：自适应贴地的两个内部量（验「为什么抬了 / 为什么没抬」）
        groundFix: st ? +st.groundFix.toFixed(3) : 0,
        headLift: st ? +st.headLift.toFixed(3) : 0,
        meshCount: slots[i]
          ? [slots[i].rig.bodyMeshes?.length ?? 0, slots[i].rig.headMeshes?.length ?? 0]
          : null,
        // 头子树的每一块：验「是哪一块把最低点拉下去的」（脖子柱？面罩？）
        headParts: slots[i]?.rig.headMeshes
          ? slots[i].rig.headMeshes.map((m: THREE.Mesh) => {
            const bb = m.geometry.boundingBox;
            if (!bb) return { name: m.name || '(mesh)', min: 0, max: 0 };
            let lo = Number.POSITIVE_INFINITY;
            let hi = Number.NEGATIVE_INFINITY;
            const v = new THREE.Vector3();
            for (let k = 0; k < 8; k++) {
              v.set(k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y,
                k & 4 ? bb.max.z : bb.min.z).applyMatrix4(m.matrixWorld);
              if (v.y < lo) lo = v.y;
              if (v.y > hi) hi = v.y;
            }
            return { name: m.name || '(mesh)', min: +lo.toFixed(3), max: +hi.toFixed(3) };
          })
          : null,
        // 头中心（世界 y）与头自身倾角：验「头是不是绕头中心转」
        headCenterY: (() => {
          const rig = slots[i].rig;
          if (!rig) return null;
          const head = rig.group.getObjectByName('headPivot');
          if (!head) return null;
          const b = new THREE.Box3().setFromObject(head);
          return b.isEmpty() ? null : +((b.min.y + b.max.y) / 2).toFixed(3);
        })(),
        // 头子树的**世界包围盒**：`headCenterY` 只给中心，验「头穿地」还得知道它多厚。
        // 注意这是 Box3.setFromObject（含躯干上端等挂在头下的件），所以比头方块本身大。
        headBox: (() => {
          const rig = slots[i].rig;
          if (!rig) return null;
          const head = rig.group.getObjectByName('headPivot');
          if (!head) return null;
          const b = new THREE.Box3().setFromObject(head);
          if (b.isEmpty()) return null;
          return {
            min: +b.min.y.toFixed(3), max: +b.max.y.toFixed(3),
            size: [+(b.max.x - b.min.x).toFixed(3), +(b.max.y - b.min.y).toFixed(3),
              +(b.max.z - b.min.z).toFixed(3)] as [number, number, number],
          };
        })(),
        lift: slots[i].fall?.y !== undefined
          ? +((slots[i].fall as { y: number }).y - world.dummies[i].position.y).toFixed(3)
          : 0,
      };
    },
    yawDebug() {
      return { target: getYawTarget(), shown: yawSmoother.value, tauMs: view.renderInterp?.yawSmoothMs ?? 0 };
    },
    grassDebug() {
      return grassLayer.debug();
    },
    breakHits() {
      return pendingBreakHits;
    },
    destructibleDebug() {
      return destructibleLayer.debug();
    },
    fxDebug() {
      return {
        // 任意一块「非调试线框」状态的地块都应该是 opaque；只要有一块透明就说明排序问题回来了
        boxOpaque: materials.every((m) => !m.transparent),
        boxCount: materials.length,
        orders: {
          ring: playerRing.mesh.renderOrder,
          groundFx: burstFx.groundOrder(),
          trail: playerTrail.object.renderOrder,
          projectile: arrowVisuals[0]?.group.children[0]?.renderOrder ?? -1,
        },
      };
    },
    renderPose() {
      return {
        x: playerRoot.position.x,
        y: playerRoot.position.y,
        z: playerRoot.position.z,
        bodyYaw: playerRoot.rotation.y,
      };
    },
    projectPoint(x: number, y: number, z: number) {
      return projectToScreen(x, y, z);
    },
    setClipT(t: number) {
      hero().setClipT?.(t);
    },
    /**
     * 层权重的现场 A/B（v0.9.329 起真正有效）。
     *
     * 之前 `blendFromSnapshot` 的结果会被下一层 `commitPose` 的覆盖写冲掉，
     * 权重实际只有 0 / >0 两档，调 0.5 与调 1 画面上完全一样 —— 那段时间里
     * 这个接口「能用但没用」。现在它调 0.5 就是半强度，可以放心拿来做验收。
     */
    setLayerWeight(id: string, w: number) {
      hero().setLayerWeight?.(id, w);
    },
    layerWeights(): Record<string, number> {
      return hero().layerWeights?.() ?? {};
    },
    /**
     * v0.9.370 · 「只留朝向」。转发到骨架，本模块不存状态 —— 状态源只有 rig 一份，
     * 面板 / harness / URL 三个入口读到的都是同一个布尔（否则会出现「以为开着」）。
     */
    setPoseOnly(on: boolean) {
      hero().setPoseOnly?.(on);
    },
    poseOnlyEnabled() {
      return hero().poseOnlyEnabled?.() ?? false;
    },
    /**
     * v0.9.333 · 这一帧跨过的剪辑标记（取走即清空）。
     *
     * app 侧目前还没有认领方 —— 先由工具 / 验收脚本取走，别让它堆在队列里溢出。
     */
    takeClipMarks() {
      return hero().takeClipMarks?.() ?? [];
    },
    clipMarkDebug() {
      return hero().clipMarkDebug?.() ?? {
        combat: { cursor: -1, fired: 0, dropped: 0, droppedNames: [], recent: [] },
        link: { cursor: -1, fired: 0, dropped: 0, droppedNames: [], recent: [] },
        overflow: 0,
      };
    },
    layerStages() {
      // 蜘蛛骨架没有层栈：返回空表而不是编一份，调用方据此跳过「按层过滤」的逻辑
      return hero().layerStages?.() ?? {};
    },
    weaponDebug() {
      return hero().weaponDebug?.() ?? { wristPitch: 0, wristTwist: 0, tipLagDeg: 0, smearLen: 0 };
    },
    gripDebug() {
      return hero().gripDebug?.() ?? { active: false, dist: 0, gy: 0, pitch: 0, joint: 0, grip: 0 };
    },
  };
}
