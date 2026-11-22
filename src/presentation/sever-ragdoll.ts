import * as THREE from 'three';
import type { DummySeverViewConfig, DummyState, SeverPart, World } from '../core';
import type { AnyDummyRig } from './dummy-rig-factory';
import { bakeSkinSegment, setSkinSegmentHidden } from './skin-merge';

/**
 * 断肢残块 + 简化 ragdoll（两粒子 PBD）子系统。
 *
 * ## 为什么单独成文件
 * `three-scene.ts` 的 `createSceneView` 是表现层组合根。断肢这一簇是**自成一体的物理步进**：
 * 只在「某具尸体出现 `sever.part`」时触发建块，之后每帧做两粒子积分 + 距离约束 + 落地
 * 回弹，与骨架动画 / 相机 / 主循环互不影响。它依赖的闭包变量只有四个（scene / slots /
 * 断肢配置 / 地形高度），却占了组合根约 300 行 —— 典型「该被搬走的一块」。
 *
 * ## 越界约定
 * 本模块只碰残块自己的 mesh（scene 上、不在 rig 里）与 `DummySlot.sever` 记录，
 * 不读 Core 状态、不参与拾取、不写 `SceneView`。所有依赖经 `SeverRagdollContext`
 * 显式传入，让「残块物理到底依赖什么」一眼可见（此前埋在 2500 行闭包里看不出来）。
 *
 * ## 行为
 * 从 `three-scene.ts` 原样搬出，物理步进逐字节不变（见 `tests/sever-ragdoll.test.ts`
 * 对两粒子约束 / 落地 / 踢开的直接验证）。
 */
/**
 * 残块 = **两个粒子 + 一段刚体几何**。
 *
 * 为什么不再 clone 骨架节点：v9s.95 把身体合批成一个 SkinnedMesh 之后，原节点的材质
 * 全换成了 `visible: false`，clone 出来的东西一个像素都不画；`node.visible = false`
 * 也止不住合并网格继续画那一块。断肢因此改成「按段把蒙皮顶点权重清零（藏起来）+ 按当前
 * 姿态烘一份静态几何（残块）」，两个 API 都在 `skin-merge.ts`。
 *
 * 为什么是两粒子：单刚体（一个位置 + 一个角速度）看起来像一块木板在飞，落地后整块一起停。
 * 两个粒子各自积分、中间加一条距离约束就是「简化 ragdoll」：断口端被甩出去、末端因惯性
 * 滞后，落地后一端先停、另一端继续滑，自己就摆平了。每块每帧 = 2 次积分 + 2 次约束投影
 * （约 60 次浮点），12 具尸体同屏也进不了 0.01ms。
 */
export type SeverPiece = {
  mesh: THREE.Mesh;
  /** 断口端 / 末端（世界坐标） */
  p0: THREE.Vector3;
  p1: THREE.Vector3;
  v0: THREE.Vector3;
  v1: THREE.Vector3;
  /** 静止长度（两粒子间距）；ragdoll 关掉时为 0（两端锁死 = 单刚体） */
  len: number;
  /** 落地半径：段的最短边一半，决定它「趴」在多高 */
  r: number;
  /** 烘出来时的长轴方向（世界），用来把几何摆到当前轴上 */
  axis0: THREE.Vector3;
  /** 绕长轴的自转（纯视觉翻滚，不影响落点） */
  roll: number;
  rollV: number;
  t: number;
  settled: boolean;
  /** v9s.113：距离上一次被玩家踢开的冷却（秒），防止一脚连踢 */
  kickCd: number;
};
export type SeverRec = { part: SeverPart | null; tag: string | null; pieces: SeverPiece[] };

/** 逐假人槽里，断肢只关心这两个字段（结构化传入，避免依赖 `DummySlot` 私有类型）。 */
export type SeverSlot = { rig: AnyDummyRig; sever: SeverRec | null };

export interface SeverRagdollContext {
  scene: THREE.Scene;
  /** 逐假人槽（原地增删，引用保持稳定） */
  slots: SeverSlot[];
  /** 断肢视图配置（`view.dummies.sever`） */
  cfg: DummySeverViewConfig | undefined;
  world: World;
  /** 贴地高度查询（复用组合根的 `groundFxY`，与电环 / 血泊同一套地形采样） */
  groundFxY: (x: number, z: number, fromY: number) => number;
}

export type SeverRagdoll = {
  /** 每帧推进某具假人的断肢（含死亡瞬间的建块） */
  applySever(i: number, s: DummyState, frameDt: number): void;
  /** 清掉某具假人的全部残块（重生 / 换死法 / 缩容） */
  clearSeverPieces(rec: SeverRec): void;
};

export function createSeverRagdoll(ctx: SeverRagdollContext): SeverRagdoll {
  const { scene, slots, cfg, world, groundFxY } = ctx;

  // ---- v9s.60：断肢（v9s.112 重写：合批后按段隐藏 + 简化 ragdoll）----
  // 段标签与骨架节点名一致；腰斩取 upper 整块（上半身连着胳膊和头一起掉）。
  const SEVER_TAG: Record<SeverPart, string> = {
    head: 'headPivot',
    armL: 'shoulderL',
    armR: 'shoulderR',
    legL: 'hipL',
    legR: 'hipR',
    waist: 'upper',
  };

  // v9s.117：逐假人的残块记录存在 `DummySlot.sever`（懒建），不再单列平行数组。

  /** 残块共用一个材质：颜色全在顶点色里（合批时烘进去的），一块一个纯属浪费。 */
  const severMat = new THREE.MeshLambertMaterial({ vertexColors: true });

  /** 清掉某个假人的全部残块（重生 / 换死法 / 缩容）。几何是每块新烘的，必须 dispose。 */
  function clearSeverPieces(rec: SeverRec): void {
    for (const pc of rec.pieces) {
      pc.mesh.removeFromParent();
      pc.mesh.geometry.dispose();
    }
    rec.pieces.length = 0;
  }

  // 每帧复用的临时量（不分配）
  const UP = new THREE.Vector3(0, 1, 0);
  const _pPrev0 = new THREE.Vector3();
  const _pPrev1 = new THREE.Vector3();
  const _pDir = new THREE.Vector3();
  const _pMid = new THREE.Vector3();
  const _pAxis = new THREE.Vector3();
  const _qAxis = new THREE.Quaternion();
  const _qRoll = new THREE.Quaternion();
  const _pBody = new THREE.Vector3();

  /**
   * 断肢：先按当前姿态烘出这一段的静态几何，再把该段的蒙皮顶点藏起来。
   *
   * 「先烘后藏」不是随意的：烘几何读的是骨骼 matrixWorld（与权重无关），而权重一清零
   * 那一段就没了 —— 顺序反了会烘出一段正确但身体已经缺口的画面，中间帧穿帮。
   */
  function applySever(i: number, s: DummyState, frameDt: number): void {
    // v0.9.376：渲染时间与逻辑步同源之后，高刷屏的「0 步帧」会传进来 `dt = 0`，
    // 而下面的残块步进用 `位移 / dt` 反推速度 —— 除以 0 会把速度写成 NaN/Inf，
    // 残块直接飞走。这里钳到 0.1ms：0 步的帧残块几乎不动（本来也没该动的东西）。
    frameDt = Math.max(1e-4, frameDt);
    let rec = slots[i].sever;
    if (!rec) rec = slots[i].sever = { part: null, tag: null, pieces: [] };
    const h = s.health;
    const want = cfg?.enabled === false ? null : (h.sever?.part ?? null);
    const rig = slots[i].rig;
    const skin = rig.skin;

    if (want !== rec.part) {
      clearSeverPieces(rec);
      // 上一轮的段恢复原样（重生 / 换成别的死法）
      if (rec.tag && skin) setSkinSegmentHidden(skin, rec.tag, false);
      rec.part = want;
      rec.tag = null;
      if (want && h.sever && skin) {
        const tag = SEVER_TAG[want];
        // 骨骼矩阵必须是这一帧的：残块几何直接读骨骼 matrixWorld
        rig.group.updateMatrixWorld(true);
        const baked = bakeSkinSegment(skin, tag);
        if (baked) {
          setSkinSegmentHidden(skin, tag, true);
          const mesh = new THREE.Mesh(baked.geometry, severMat);
          mesh.castShadow = true;
          mesh.receiveShadow = false;
          // 残块不再参与拾取（点尸体不该点到一块飞出去的胳膊）
          mesh.userData.dummyId = 0;
          scene.add(mesh);

          const sev = h.sever;
          const k = (cfg?.kickBase ?? 1.4) + (cfg?.kick ?? 1.5) * sev.power;
          // v9s.113：竖直初速单独给 —— 之前固定 1.1，残块几乎贴地滑出去，看不出被"削飞"。
          // 现在按力度抛起 0.2~0.7m，落地的冲击交给 ragdoll 接（一端先着地、另一端继续翻）。
          const lift = (cfg?.lift ?? 1.6) + (cfg?.liftPower ?? 1.3) * sev.power;
          const tumble = Math.max(0, cfg?.tumble ?? 1);
          // 长轴定符号：离躯干更远的那端是「末端」，它被甩得更开
          const axis = baked.axis.clone();
          _pBody.set(s.position.x, s.position.y + 0.8, s.position.z);
          const half = axis.clone().multiplyScalar(baked.length / 2);
          const e0 = baked.center.clone().sub(half);
          const e1 = baked.center.clone().add(half);
          if (e0.distanceToSquared(_pBody) < e1.distanceToSquared(_pBody)) axis.negate();

          const len = cfg?.ragdoll?.enabled === false
            ? 0
            : Math.max(0.05, baked.length);
          const p0 = baked.center.clone().addScaledVector(axis, -len / 2);
          const p1 = baked.center.clone().addScaledVector(axis, len / 2);
          const baseV = new THREE.Vector3(sev.dx * k, lift, sev.dz * k);
          rec.pieces.push({
            mesh,
            p0, p1,
            v0: baseV.clone(),
            // 末端多给一点速度 + 一点额外升力：被削飞的那一端总是甩在前面，且比断口飞得高
            // —— 这两个差值是"空中翻起来"的唯一来源（两粒子模型没有角动量守恒）。
            v1: baseV.clone()
              .addScaledVector(axis, tumble * (0.9 + sev.power * 0.8) * (len > 0 ? 1 : 0))
              .addScaledVector(UP, lift * 0.18 * (len > 0 ? 1 : 0)),
            len,
            // 落地半径用「顶点到长轴的中位距离」，不是包围盒短边：武器挂在手下面
            // 会把包围盒撑大，用短边会让残块悬空十几厘米。
            r: Math.max(0.04, Math.min(0.24, baked.radius)),
            axis0: axis.clone(),
            roll: 0,
            rollV: (sev.dx >= 0 ? 1 : -1) * (2.2 + sev.power * 2.4) * tumble,
            t: 0,
            settled: false,
            kickCd: 0,
          });
          rec.tag = tag;
        }
      }
      return;
    }

    if (rec.pieces.length === 0) return;
    const dt = Math.min(0.05, Math.max(0, frameDt));
    if (dt <= 0) return;
    const g = cfg?.gravity ?? 11;
    const bounce = cfg?.bounce ?? 0.3;
    const fric = cfg?.friction ?? 0.86;
    const life = cfg?.lifeSec ?? 2.5;
    const iters = Math.max(1, Math.min(4, Math.round(cfg?.ragdoll?.iterations ?? 2)));
    const drag = Math.max(0, cfg?.ragdoll?.drag ?? 0.6);

    // v9s.113 · 玩家把残块踢开。不做碰撞体（残块不是 Core 实体），只在「走近 + 有速度」
    // 时给它一次性速度：踢出去的方向 = 玩家速度方向 6 成 + 离心方向 4 成。
    // 用速度而不是直接位移，是因为残块本来就有 ragdoll —— 被踢之后会自己滚两圈停下。
    const kickCfg = cfg?.shove;
    const kickOn = kickCfg?.enabled !== false;
    const kickScale = kickCfg?.scale ?? 0.9;
    const kickMin = kickCfg?.minSpeed ?? 0.8;
    const kickCd = Math.max(0, kickCfg?.cooldown ?? 0.25);
    const cp = world.character.position;
    const cvx = world.character.velocity.x;
    const cvz = world.character.velocity.z;
    const cpr = world.config.characterRadius;

    for (const pc of rec.pieces) {
      if (pc.kickCd > 0) pc.kickCd = Math.max(0, pc.kickCd - dt);

      // 踢开检测放在 settled 之前：已经躺平的残块也要能被踢动（否则走过去纯穿模）
      if (kickOn && pc.kickCd <= 0) {
        // 只踢脚下的：飞在半空中的残块不挡路，不碰
        const low = Math.min(pc.p0.y, pc.p1.y);
        if (low < 1.0) {
          const kdx = pc.mesh.position.x - cp.x;
          const kdz = pc.mesh.position.z - cp.z;
          const kd = Math.hypot(kdx, kdz);
          if (kd < cpr + pc.r * 1.6) {
            const sp = Math.hypot(cvx, cvz);
            if (sp >= kickMin) {
              // 玩家速度方向（玩家原地转身不算：sp 已过门槛）+ 离心方向
              let nx: number;
              let nz: number;
              if (kd > 1e-4) { nx = kdx / kd; nz = kdz / kd; }
              else { nx = Math.sin(s.bodyYaw); nz = Math.cos(s.bodyYaw); }
              let dirX = (cvx / sp) * 0.6 + nx * 0.4;
              let dirZ = (cvz / sp) * 0.6 + nz * 0.4;
              const dl = Math.hypot(dirX, dirZ) || 1;
              dirX /= dl; dirZ /= dl;
              const speed = Math.min(3.2, sp * kickScale + 0.6);
              pc.v0.x = dirX * speed;
              pc.v0.z = dirZ * speed;
              // 末端甩得比断口快 → 被踢的残块会翻，而不是整块平移
              pc.v1.x = dirX * speed * 1.2;
              pc.v1.z = dirZ * speed * 1.2;
              pc.v0.y = Math.max(pc.v0.y, 1.0);
              pc.v1.y = Math.max(pc.v1.y, 1.3);
              pc.settled = false;
              pc.t = 0;                 // 重新给一段寿命，别刚踢出去就冻结
              pc.kickCd = kickCd;
            }
          }
        }
      }

      if (pc.settled) continue;
      pc.t += dt;

      _pPrev0.copy(pc.p0);
      _pPrev1.copy(pc.p1);
      // 1) 半隐式积分 + 空气阻尼
      const damp = Math.exp(-drag * dt);
      pc.v0.y -= g * dt;
      pc.v1.y -= g * dt;
      pc.v0.multiplyScalar(damp);
      pc.v1.multiplyScalar(damp);
      pc.p0.addScaledVector(pc.v0, dt);
      pc.p1.addScaledVector(pc.v1, dt);

      // 2) 距离约束（PBD 投影，两点各承担一半）
      for (let it = 0; it < iters && pc.len > 0; it++) {
        _pDir.subVectors(pc.p1, pc.p0);
        const l = _pDir.length();
        if (l < 1e-5) break;
        const corr = ((l - pc.len) / l) * 0.5;
        pc.p0.addScaledVector(_pDir, corr);
        pc.p1.addScaledVector(_pDir, -corr);
      }
      if (pc.len <= 0) pc.p1.copy(pc.p0);

      // 3) 地面：两个端点各自落地 → 自然形成「一端支着、一端趴下」
      let touched = 0;
      const gy0 = groundFxY(pc.p0.x, pc.p0.z, pc.p0.y) + pc.r;
      const gy1 = groundFxY(pc.p1.x, pc.p1.z, pc.p1.y) + pc.r;
      if (pc.p0.y <= gy0) { pc.p0.y = gy0; touched++; }
      if (pc.p1.y <= gy1) { pc.p1.y = gy1; touched++; }

      // 4) 速度由位移反推（约束改过位置，沿用旧速度会抖），再按接触修正
      const vy0 = (pc.p0.y - _pPrev0.y) / dt;
      const vy1 = (pc.p1.y - _pPrev1.y) / dt;
      pc.v0.subVectors(pc.p0, _pPrev0).divideScalar(dt);
      pc.v1.subVectors(pc.p1, _pPrev1).divideScalar(dt);
      if (touched > 0) {
        const impact = Math.min(vy0, vy1);
        if (touched === 2 && impact < -0.7) {
          // 两端同时着地且够快：回弹（按 bounce 比例）
          pc.v0.y = -pc.v0.y * bounce;
          pc.v1.y = -pc.v1.y * bounce;
        } else {
          // 一端着地：只压住贴地那端，另一端继续往前滑 —— 这才是 ragdoll 该有的样子
          if (pc.p0.y <= gy0 + 1e-4) pc.v0.y = Math.max(0, -pc.v0.y * bounce);
          if (pc.p1.y <= gy1 + 1e-4) pc.v1.y = Math.max(0, -pc.v1.y * bounce);
        }
        pc.v0.x *= fric; pc.v0.z *= fric;
        pc.v1.x *= fric; pc.v1.z *= fric;
        pc.rollV *= fric;
        // 长轴倾角：settle 判据要求它躺平（竖着「站住」是这套两粒子模型的稳定解，
        // 不判的话腰斩的上半身会像一根柱子钉在地上）
        _pAxis.subVectors(pc.p1, pc.p0);
        const axisLen = _pAxis.length();
        const upright = axisLen > 1e-5 ? Math.abs(_pAxis.y / axisLen) : 0;
        // 站着的残块给一点确定性倾倒冲量：贴地那端当支点，**高的一端往外倒**。
        // 两个坑：① 不加这一步，竖直残块精确停在平衡点上永远不会倒；
        // ② 推错端（推了贴地那端）只会让它在地上滑，看起来像被拖走。
        if (upright > 0.6) {
          const hiTop = pc.p0.y >= pc.p1.y;
          const top = hiTop ? pc.p0 : pc.p1;
          const base = hiTop ? pc.p1 : pc.p0;
          let dx = top.x - base.x;
          let dz = top.z - base.z;
          const hl = Math.hypot(dx, dz);
          if (hl < 0.02) {
            // 两端水平位置几乎重合：按自转方向挑一个确定性朝向，别用随机数（确定性契约）
            const s = pc.rollV >= 0 ? 1 : -1;
            dx = s * 0.86; dz = s * 0.5;
          } else {
            dx /= hl; dz /= hl;
          }
          const push = (upright - 0.55) * 12 * dt;
          if (hiTop) { pc.v0.x += dx * push; pc.v0.z += dz * push; }
          else { pc.v1.x += dx * push; pc.v1.z += dz * push; }
        }
        const slow = Math.max(pc.v0.length(), pc.v1.length());
        if (touched === 2 && slow < 0.35 && upright < 0.55) pc.settled = true;
      }

      // 5) 姿态：长轴跟着两粒子走，绕轴自转单独积分
      pc.roll += pc.rollV * dt;
      _pAxis.subVectors(pc.p1, pc.p0);
      if (_pAxis.lengthSq() < 1e-8) _pAxis.copy(pc.axis0);
      else _pAxis.normalize();
      _qAxis.setFromUnitVectors(pc.axis0, _pAxis);
      _qRoll.setFromAxisAngle(_pAxis, pc.roll);
      pc.mesh.quaternion.copy(_qRoll).multiply(_qAxis);
      _pMid.addVectors(pc.p0, pc.p1).multiplyScalar(0.5);
      pc.mesh.position.copy(_pMid);

      // 兜底：到寿命就冻结，不留一块永远在抖的残肢
      if (pc.t >= life) pc.settled = true;
    }
  }

  return { applySever, clearSeverPieces };
}
