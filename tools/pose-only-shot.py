#!/usr/bin/env python3
"""v0.9.370 验收：「只留朝向」按钮（手感面板第三个按钮）。

它不是一个功能，是一台**没有动画的示波器**：动作剪辑层静音、腿的输入换成常量，
只剩 bodyYaw / headYaw / hipYaw（含底盘 lag）/ lean 四条叠加链在动。
所以这里验的不是画质，是两件事：

  1. 按钮真的接上了（DOM 路径 → 骨架状态 → 层权重），且关掉能还回去；
  2. 开着的时候腿真的一动不动，而腰还在修（读数 + 两张隔着 40 帧的图）。

    npm run build && python3 tools/pose-only-shot.py
"""
import json
import sys
from pathlib import Path

ROOT = Path('/workspace/playtest-harness')
sys.path.insert(0, str(ROOT / 'tools' / 'clip-lab'))
import clip_lab as C  # noqa: E402

OUT = ROOT / 'shots' / 'pose-only'


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    with C.StaticServer() as srv:
        pw, browser, page, errors = C.launch(width=900, height=640)
        C.open_game(page, srv.url)
        page.wait_for_timeout(600)

        # clip-lab 开局把所有 [data-ui-region] 藏起来（为了干净截图），先放出来
        page.evaluate("""() => {
          document.querySelectorAll('[data-ui-region]').forEach((e) => { e.style.display = ''; });
        }""")
        page.wait_for_timeout(200)
        # 展开手感面板（左上角胶囊）—— 按钮必须真的在「手感」里，不是调试面板里
        page.evaluate("""() => {
          const t = document.getElementById('motiondbg-toggle');
          if (t) t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }""")
        page.wait_for_timeout(350)
        page.screenshot(path=str(OUT / '00-panel-buttons.png'), timeout=60000)
        page.evaluate("""() => {
          document.querySelectorAll('[data-ui-region]').forEach((e) => { e.style.display = 'none'; });
        }""")

        page.evaluate("""() => {
          const h = window.__harness;
          h.clipLab.release(); h.debug.paused = true; h.holdRender(true);
          h.viewConfig.blood.enabled = false; h.viewConfig.damageNumbers.enabled = false;
          // 清掉陪练再挪到空地：默认出生点 2.4m 外就站着假人，一迈步就被挡住，
          // 量到的会是「停下来的姿态」而不是「在跑的姿态」。
          h.world.dummies.length = 0;
          const c = h.world.character; c.position.x = 0; c.position.z = 8;
        }""")

        def step(n, patch=None):
            # 骨架**不在 render 里推进**（v0.9.322）：`view.advance` 才是唯一入口，
            # 它由固定步回调驱动。手动步进时漏掉这一行，rig 会一直停在暂停那一刻 ——
            # 现象就是「Core 在跑、gaitDebug 的 gaitSpeed 恒 0、腿一动不动」。
            page.evaluate("""(a) => {
              const h = window.__harness;
              for (let i = 0; i < a.n; i++) {
                h.stepOnce(a.patch);
                h.view.advance(h.world, h.world.config.fixedDt);
                h.view.render(h.world, 1 / 60);
              }
            }""", {"n": n, "patch": patch or {}})

        def cam(eye, look, fov=44):
            page.evaluate("""(a) => {
              window.__harness.view.shotTake({ anchor: 'hero', eye: a.eye, look: a.look,
                                               world: true, fov: a.fov, light: 1.0 });
            }""", {"eye": eye, "look": look, "fov": fov})
            step(1)

        def shot(name):
            page.wait_for_timeout(180)
            page.screenshot(path=str(OUT / f'{name}.png'), timeout=90000)
            d = page.evaluate("""() => {
              const g = window.__harness.view.gaitDebug();
              return { hip: g.hipYaw, legR: g.legRPitch, legL: g.legLPitch,
                       off: g.chassisOff, held: g.chassisHeld, idleW: g.idleW };
            }""")
            print(f'{name}: hip={d["hip"]:+.4f} legR={d["legR"]:+.4f} legL={d["legL"]:+.4f} '
                  f'off={d["off"]:+.4f} held={d["held"]} idleW={d["idleW"]:.3f}')
            return d

        # ① 关着的时候：正常跑，腿在摆（对照组）
        page.evaluate("() => { window.__harness.world.modules.gaze = false; }")
        step(40, {"moveZ": -1})
        cam([3.1, 1.0, 0.15], [0, 0.5, 0], 38)
        off_a = shot('01-off-running-a')
        step(20, {"moveZ": -1})
        off_b = shot('02-off-running-b')
        print(f'  → 对照：腿角差 {abs(off_b["legR"] - off_a["legR"]):.4f} rad（应该明显不为 0）')

        # ② 点按钮（真实 DOM 路径）
        page.evaluate("""() => {
          const b = document.getElementById('motiondbg-poseonlybtn');
          b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }""")
        page.wait_for_timeout(120)
        on = page.evaluate("() => window.__harness.view.poseOnlyEnabled()")
        btn = page.evaluate("() => document.getElementById('motiondbg-poseonlybtn').textContent")
        print('poseOnly =', on, '｜按钮文案 =', btn)
        # 权重是 0.12s 渐变：点完立刻读只会读到起点（1），必须等它走完再读
        step(30, {"moveZ": -1})
        lw = page.evaluate("() => window.__harness.view.layerWeights()")
        print('  静音后权重：', {k: round(v, 3) for k, v in lw.items() if v < 0.999})

        # 收相扫完（从「走」回到「站」要扫一段相位）
        step(60, {"moveZ": -1})
        cam([3.1, 1.0, 0.15], [0, 0.5, 0], 38)
        on_a = shot('03-on-running-a')
        step(40, {"moveZ": -1})
        on_b = shot('04-on-running-b')
        print(f'  → 开着：腿角差 {abs(on_b["legR"] - on_a["legR"]):.4f} rad、'
              f'|legR| {abs(on_a["legR"]):.3f}（应该是 0 / 站姿量级）')

        # ③ 站着不动、身体慢慢转：底盘不动、落后量长出来（45° 夹住），腿仍不动
        series = page.evaluate("""() => {
          const h = window.__harness;
          const out = [];
          for (let i = 0; i < 90; i++) {
            h.stepOnce({});
            h.world.character.bodyYaw = i * Math.PI / 180;
            h.view.advance(h.world, h.world.config.fixedDt);
            h.view.render(h.world, 1 / 60);
            const g = h.view.gaitDebug();
            out.push([g.hipYaw, g.legRPitch, g.chassisOff]);
          }
          return out;
        }""")
        hips = [r[0] for r in series]
        legs = [r[1] for r in series]
        offs = [r[2] for r in series]
        span = lambda a: max(a) - min(a)
        print(f'  → 静止慢转 90°：hip 跨度 {span(hips)*57.2958:.1f}°，'
              f'腿跨度 {span(legs)*1000:.1f} mrad，底盘落后 {min(offs)*57.2958:.1f}° '
              f'→ {max(offs)*57.2958:.1f}°')
        cam([2.9, 1.0, -1.2], [0, 0.5, 0], 40)
        shot('05-on-static-turn')

        # ④ 关掉：权重回到进开关前的值，腿重新摆
        page.evaluate("""() => {
          const b = document.getElementById('motiondbg-poseonlybtn');
          b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }""")
        page.wait_for_timeout(120)
        off = page.evaluate("() => window.__harness.view.poseOnlyEnabled()")
        # 同理：0.18s 渐变，先跑够再读
        step(20, {"moveZ": -1})
        lw2 = page.evaluate("() => window.__harness.view.layerWeights()")
        print('关掉后 poseOnly =', off,
              '｜被静音过的那几层：', {k: round(v, 3) for k, v in lw2.items() if k != 'base'})
        # 换一段空地重新起步：刚才那一路已经跑到场景边界停住了（idleW 在爬），
        # 在那里看「腿恢复摆动」只会看到站姿过渡。
        page.evaluate("""() => {
          const c = window.__harness.world.character; c.position.x = 0; c.position.z = 8;
        }""")
        step(30, {"moveZ": -1})
        cam([3.1, 1.0, 0.15], [0, 0.5, 0], 38)
        r_a = shot('06-off-again-a')
        step(20, {"moveZ": -1})
        r_b = shot('07-off-again-b')
        print(f'  → 关掉后：摆幅 |legR| {abs(r_a["legR"]):.3f} rad（开着时只有 0.05 = 站姿），'
              f'两腿差 {max(abs(r_b["legR"] - r_a["legR"]), abs(r_b["legL"] - r_a["legL"])):.4f} rad')

        if errors:
            print('页面异常：', errors)
        browser.close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
