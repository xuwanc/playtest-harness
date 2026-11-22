/**
 * v9s.74 · 动画层的**声明表**：每一层允许写哪些通道、用哪种语义。
 *
 * 这张表不控制执行顺序（顺序仍是 `update()` 里的代码顺序），它控制的是**归属**：
 *
 * - 写了表里没有的通道 → `overreach`（越权）；
 * - 两个 `override` 层同帧写同一通道 → `conflicts`（静默覆盖）。
 *
 * 表的来源是探针实测（`tests/v9s74-channel-guard.test.ts` 会跑六个场景：
 * 待机 / 行走转身 / 跳跃落地 / 三武器连打 / 受击 / 深体态），
 * 再由 `matrixMarkdown()` 导出成文档矩阵。**改代码就要改这张表**，不同步会红。
 *
 * 通道名 = `<节点>.<属性>`，节点集见 `voxel-rig.ts` 的 `probeNodes`：
 * `root / pelvis / lower / upper / chest / ankleR / ankleL`。
 * 手臂 / 肩 / 腕 / 剑身不在监控集 —— 它们按设计就是「整层覆盖」，
 * 多层写是约定不是 bug（v9s.73 的 YXZ 翻支解释了为什么不能改成增量）。
 *
 * 语义速查：
 * - `add`：`+=`，同通道允许多层叠加；
 * - `override`：整体替换（`=` 或「先归零再写」），同帧只允许一个；
 * - `reset`：每帧开头的统一归零，与所有 override 天然同通道，不参与冲突判定。
 */
import type { ChannelKind, LayerSpec } from './anim-probe';
import { RESET_ONLY_CHANNELS } from './rig-base';

/**
 * **容器通道**：不挂在骨骼上的受控通道（目前只有躯干总角）。
 *
 * 它们与骨骼通道走同一套探针 / 声明机制，但**不进 `BASE_POSE`** —— 那张表是
 * 「站着时每根骨头该是多少」，而躯干容器没有骨骼可对。复位由 `resetPose` 负责。
 *
 * 单独列出来是因为有两条守卫要按它过滤：「声明了 add 的通道基准表里必须有」
 * 与「`1.0 reset` 的声明 === `RESET_ONLY_CHANNELS`」。两条都在问「这根骨头会不会
 * 只加不复位」，对容器不成立 —— 硬编码 `startsWith('torso.')` 会让「将来加第二个
 * 容器」时集体失效，所以清单只留这一份。
 */
export const CONTAINER_CHANNELS: readonly string[] = ['torso.rx', 'torso.ry', 'torso.rz'];

export const ANIM_LAYERS: readonly LayerSpec[] = [
  {
    // 每帧复位：rotation 归零 + 骨盆回髋高。它是所有 override 层的「共同起点」。
    // v9s.156：**声明由 `rig-base.ts` 的 `BASE_POSE` 生成**，不再手抄一份 ——
    // 这里以前漏过 `upper.py` 与 `lower.rz`（代码顺手写了、表里没记），
    // 而漏记的后果是「没人知道这个通道该不该归零」，正是漂移 bug 的温床。
    id: '1.0 reset',
    writes: {
      ...Object.fromEntries(RESET_ONLY_CHANNELS.map((ch) => [ch, 'reset' as ChannelKind])),
      // 容器通道（躯干）：`BASE_POSE` 只描述**骨骼**，躯干不在其中，所以单独补。
      // 三条都是 `reset`（帧首 `resetPose` 清零），与其余 override 层天然同通道，
      // 不参与冲突判定。
      ...Object.fromEntries(CONTAINER_CHANNELS.map((ch) => [ch, 'reset' as ChannelKind])),
    },
  },
  {
    // 步态：腿的摆动写进髋 / 膝，骨盆吃起伏与侧倾（左右重心转移）。
    id: '1.2 gait',
    writes: { 'pelvis.px': 'add', 'pelvis.py': 'add', 'pelvis.rz': 'add' },
  },
  {
    // 停步惯性 / 待机斜跨：身体被惯性带走，脚由 IK 拉回；下沉单独补回 lower。
    id: '1.3 stop',
    writes: {
      'pelvis.px': 'add', 'pelvis.py': 'add', 'pelvis.pz': 'add',
      'lower.px': 'add', 'lower.py': 'add',
    },
  },
  {
    // 移动惯性倾斜：盆骨前后倾 / 侧倾 + 重心平移 + 跑动下沉。
    id: '1.5 inertia',
    writes: {
      'pelvis.px': 'add', 'pelvis.py': 'add', 'pelvis.pz': 'add',
      'pelvis.rx': 'add', 'pelvis.rz': 'add',
      'lower.py': 'add',
    },
  },
  {
    // 体态的骨盆升降 / 后坐（posture.pelvisLift / Drop / Back）。
    id: '1.7 posture-pelvis',
    writes: { 'pelvis.py': 'add', 'pelvis.pz': 'add', 'lower.py': 'add' },
  },
  {
    // 持械待机姿态：按武器给上半身扭转 / 前倾 / 侧倾与摆臂偏移。
    // v9s.86：`torso.rz` 是新增的侧倾通道（大剑端在身侧时重心压向持剑侧）。
    // 躯干在容器里，所以声明的是 `torso.*` —— 摆臂偏移写手臂，不在监控集内。
    id: '1.1 stance',
    writes: { 'torso.rx': 'add', 'torso.ry': 'add', 'torso.rz': 'add' },
  },
  {
    // 攻击剪辑：躯干走四元数增量（v9s.73 的公式，现在作用在容器上），
    // 骨盆位移与整圈旋转仍整体接管。
    // 三条 `torso.*` 是 `override`：攻击层说的是「这一帧躯干该是什么姿态」，
    // 不是「再加一点」—— 与 `2.95 facing` / `2.96 posture` 的 `add` 不构成冲突
    // （冲突判定只在两个以上 `override` 之间）。
    id: '2.0 combat',
    writes: {
      'torso.rx': 'override', 'torso.ry': 'override', 'torso.rz': 'override',
      'pelvis.px': 'override', 'pelvis.py': 'override', 'pelvis.pz': 'override',
      'root.ry': 'override',
    },
  },
  {
    // 法杖引导：躯干拧向侧前方（`=` 而不是 `+=`，引导时与近战互斥）。
    id: '2.05 channel',
    writes: { 'torso.ry': 'override' },
  },
  {
    // 派生招（举盾前撞）：前倾 + 骨盆前送。
    id: '2.06 link',
    writes: { 'torso.rx': 'add', 'pelvis.pz': 'add' },
  },
  {
    // 受击分层：上半身倾斜 / 屈膝 / 后坐 / 肩部扭转 / 侧移踉跄。
    // v9s.x：补 `lower.px` —— `voxel-rig` 的侧移踉跄一直写 lower.position.x，
    // 旧场景恰好正面命中（localRight=0 → stepX=0）没写入才没被探针抓到；
    // 轻击变体让 stepX 不再恒 0，声明表的这处遗漏就显形了。
    // 旋转三笔写 `torso.*`（容器），**不写 `upper.rotation`** —— 身体平移仍写
    // `upper.position`（那是「上半身相对骨盆挪了几厘米」，与躯干角是两件事）。
    id: '2.5 hurt',
    writes: {
      'torso.rx': 'add', 'torso.ry': 'add', 'torso.rz': 'add',
      'upper.px': 'add', 'upper.pz': 'add',
      'pelvis.px': 'add', 'pelvis.py': 'add', 'pelvis.pz': 'add',
      'lower.px': 'add', 'lower.py': 'add', 'lower.pz': 'add',
    },
  },
  {
    // 惯性倾斜（lean）：加速前倾 / 刹车后仰 / 绕圈侧倾，叠在攻击之上。
    id: '2.6 lean',
    writes: { 'torso.rx': 'add', 'torso.rz': 'add' },
  },
  {
    // 跳跃 / 落地缓冲：屈膝 + 重心下沉 + 上半身前倾。
    id: '2.7 land',
    writes: { 'torso.rx': 'add', 'pelvis.py': 'add', 'lower.py': 'add' },
  },
  {
    // 挥击跨步（lowerBodyWeight）：只在配置打开时跑，线上缺省 0（走等效步态）。
    id: '2.8 step',
    writes: { 'pelvis.px': 'add', 'pelvis.py': 'add', 'pelvis.rz': 'add' },
  },
  {
    // v9s.76 heel-toe roll：前掌折角。脚掌只有这一层写，每帧整体覆盖（含归零）。
    id: '2.82 heel-toe',
    writes: { 'ballR.rx': 'override', 'ballL.rx': 'override' },
  },
  {
    // 肩部（上臂根部）位移：写 shoulder.position，不在监控集内。
    id: '2.85 shoulder',
    writes: {},
  },
  {
    // 自动重心修正：把骨盆往质心偏的那一侧挪回几毫米。
    id: '2.88 balance',
    writes: { 'pelvis.px': 'add' },
  },
  {
    // 四肢 squash & stretch：只写 scale 与骨长，不动旋转。
    id: '2.9 stretch',
    writes: {},
  },
  {
    // 朝向三段分离：下盘偏航（覆盖骨骼）、头部目标、胸随下盘带转（`torso.ry`）。
    // 躯干写的是 `TorsoPose`（容器），**不碰骨骼** —— 所以 `upper.*` 一条都不声明。
    // `torso.rx` 也在这里：`bodyPitch`（朝向补偿，抵消下盘倾角）与 `hunch`（驼背）
    // 两笔都写在 `mark('2.95 facing')` 之前，按边界归属属于这一层。
    id: '2.95 facing',
    writes: { 'lower.ry': 'override', 'torso.ry': 'add', 'torso.rx': 'add' },
  },
  {
    // 基础体态：躯干前倾（`bodyPitch` / `hunch` / `posture` 三笔都进 `torso.rx`）
    // 与腰额外折（`torso.waist`）。`keep` 让它在攻击期间只保留一半。
    // 只写容器：`upper` 从此只在 `3.0 split` 里被绝对写入一次。
    //
    // `torso.waist` 不在探针的 6 个 prop 里（它没有对应的骨骼欧拉分量），
    // 所以这里声明了也收不到实测 —— 它由 `spineDebug().intent.waist` 对账。
    //
    // v0.9.383 补 `torso.rz`：轴统一之后这一层写的是**世界速度矢量在身体两轴上的投影**，
    // 前后与左右是同一个量的两个分量，不可能只写 rx。探针当场就报了「越权」。
    id: '2.96 posture',
    writes: { 'torso.rx': 'add', 'torso.rz': 'add' },
  },
  {
    // 躯干总角 → 每段骨骼，**一次算完**（`solveTorso`）：俯仰 / 侧倾按权重摊、
    // 偏航走锚在髋上的累计曲线、腰额外折只加第 0 段。
    // 语义是 `derive`（重分配）而不是 `override`：它必然改写容器里的总角，
    // 但那正是它的职责 —— 和「两个层都想独占躯干」是两回事。
    //
    // 上一版的 `3.01 yaw` / `3.05 waist` 两层已经并进来：它们原本是
    // 「split 之后往 `upper` 补一笔再重摊 / 再改守卫期望值」，现在摊分器
    // 同时知道偏航曲线与腰折，中间不存在「骨骼上是半成品」的窗口。
    id: '3.0 split',
    writes: {
      'upper.rx': 'derive', 'upper.ry': 'derive', 'upper.rz': 'derive',
      'chest.rx': 'derive', 'chest.ry': 'derive', 'chest.rz': 'derive',
    },
  },
  {
    // 手臂回正：写上臂（模型空间共轭），不在监控集内。
    id: '3.1 armDrop',
    writes: {},
  },
  {
    // 腕部滞后 / 剑身仰角反解 / 副手握持：都写手臂与武器挂点。
    id: '3.4 wrist',
    writes: {},
  },
  {
    id: '3.55 blade',
    writes: {},
  },
  {
    id: '3.5 grip',
    writes: {},
  },
  {
    // v9s.167：站桩转身的判定与目标生成（`turn-feet.ts` 的语义）。**不写任何监控通道** ——
    // 它只算出「脚该在哪、脚掌朝哪」，真正落笔在 `4.06`，重心那一笔在 `4.03`。
    //
    // 登记它的意义是**归属**：这一段读世界矩阵、改 `turnFeet` 状态机。不登记的话它夹在
    // `3.5 grip` 与 `4 ik` 之间，任何一次顺手写 `pelvis` / 踝都会被算到 `3.5 grip` 头上
    // （一个声明为不写通道的层），报出来的错名字是错的 —— 排查时白走一趟。
    id: '4.01 turn feet',
    writes: {},
  },
  {
    // v9s.x：抬脚时把重心压向支撑脚（`pelvis.position.x += shift`，`y -= sink`）。
    //
    // 必须在 `4 ik` **之前**：腿根跟着重心走、脚被 IK 钉在目标上，膝踝才弯得出承重感；
    // 放到 IK 之后整条腿已经被解算完，再挪骨盆只会把脚从目标上拽走。
    // 这是唯一在 `4 ik` 之前动骨盆的层（其余骨盆层都在 1.x / 2.x），登记为 `add`。
    id: '4.03 weight shift',
    writes: { 'pelvis.px': 'add', 'pelvis.py': 'add' },
  },
  {
    // 足部 IK：反解髋 / 膝，脚锁把踝的模型空间朝向拧回 IK 之前。
    //
    // v9s.x：**它现在也写 `pelvis.py`** —— 脚够不着时把身子沉下去（`ik.pelvisDropM`，
    // 默认 5cm）。以前这是「越权」（v9s.74 把 `pelvis.py` 记在动画层账上），所以那个开关
    // 只能默认关。用户 2026-11-15 拍板默认开，于是**改进契约而不是绕过守卫**：
    //
    //  · 骨盆高度是**驱动层**的量，不是动画层的。动画层负责「想要什么姿态」，驱动层负责
    //    「这个姿态在真实骨架 / 地面上能不能成立」。腿够不着 = 几何不成立，解法只能往下走，
    //    不能靠动画层提前把姿态摆小一点（那等于按 IK 的结果反推姿态）。
    //  · 登记为 `add`：它是在动画层算完的骨盆高度上**再往下挪**，不是取代。
    //    `4.03 weight shift` 也写 `pelvis.py`（同为 `add`），两者相加 —— 顺序即语义，
    //    `4 ik` 在它之后，读的就是已经落过重心的骨盆。
    //  · 这条登记让探针能审它：真要是哪天别的层也来写 `pelvis.py` 且声明 `override`，
    //    审计里会当场冲突，而不是靠人记着。
    id: '4 ik',
    writes: {
      'pelvis.py': 'add',
      'ankleR.rx': 'override', 'ankleR.ry': 'override', 'ankleR.rz': 'override',
      'ankleL.rx': 'override', 'ankleL.ry': 'override', 'ankleL.rz': 'override',
    },
  },
  {
    // v9s.76：蹬离时抬踝（给前掌下压让出地面）。**唯一**在 IK 之后写 position 的层，
    // 因为它补偿的是「IK 已经把踝钉死之后」才出现的穿地。
    // v9s.162：抬踝之后「膝 → 踝」比构造长短，同层还要按有效骨长重算小腿盒的高度
    // （`fitLowerLeg`）—— 那写的是 mesh 的 scale / position，不在监控集里，故不登记。
    id: '4.05 heel-toe lift',
    writes: { 'ankleR.py': 'add', 'ankleL.py': 'add' },
  },
  {
    // v9s.167：站桩转身时把脚掌朝向钉在世界里（`turn-feet.ts` 的语义）。
    //
    // 它是**最后一层**，故意压过 `4 ik` 的踝朝向：脚锁的基准是「父链当前朝向」，
    // 身体一转它就跟着转；要让脚不跟着转，只能在它之后整体改写踝的局部四元数。
    // 所以这里与 `4 ik` 同通道、同为 `override` —— 审计里会记一条 conflict，
    // 那是**设计如此**（顺序就是语义：4.06 在 4 ik 之后，读它写的结果再做增量）。
    // 只在站桩转身接管期间写（`tfActive`），走起来 / 攻击 / 腾空时这一层不落笔。
    id: '4.06 turn feet',
    after: ['4 ik'],
    writes: {
      'ankleR.rx': 'override', 'ankleR.ry': 'override', 'ankleR.rz': 'override',
      'ankleL.rx': 'override', 'ankleL.ry': 'override', 'ankleL.rz': 'override',
    },
  },
  {
    // 手的地面约束（`rig/hand-floor.ts`）：手的最低点低于地面时，把上臂 / 肘往上收。
    //
    // 手臂不在探针的监控集里（按设计：手臂是覆盖语义，多层写它是约定），所以声明空写入。
    // 登记它的意义是**归属**与**顺序**：它是帧尾最后一层，量的是「已经落定的那只手」——
    // 放在骨盆落盘之前量会少算 15cm（蛙人实测），约束直接失效。
    //
    // 它**不是** `hand.p`（语义目标点）：动画层没说话，是驱动层发现几何穿了地。
    // 意图与修正分家的理由见 `docs/systems/hand-reach-budget.md` §2。
    id: '4.9 hand floor',
    after: ['4.06 turn feet'],
    writes: {},
  },
];
