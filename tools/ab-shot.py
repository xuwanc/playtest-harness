#!/usr/bin/env python3
"""A/B 截图：把同一剪辑定格在同一进度，用于对比两种挂点链口径的剑身姿态。

    python3 tools/ab-shot.py quad     # 当前 build 是什么口径就出什么图
    python3 tools/ab-shot.py euler

只做一件事：preview + screenshot，不推进 Core。输出 `shots/ab/<tag>/`。
"""
import sys
from pathlib import Path

ROOT = Path('/workspace/playtest-harness')
sys.path.insert(0, str(ROOT / 'tools' / 'clip-lab'))
import clip_lab as C  # noqa: E402

SHOTS = [
    ('greatsword', 1, 0.20, 'gs1-20'),
    ('greatsword', 1, 0.50, 'gs1-50'),
    ('greatsword', 1, 0.80, 'gs1-80'),
    ('greatsword', 2, 0.50, 'gs2-50'),
    ('dual-swords', 1, 0.50, 'ds1-50'),
    ('dual-swords', 2, 0.50, 'ds2-50'),
]


def main(tag: str) -> int:
    out = ROOT / 'shots' / 'ab' / tag
    out.mkdir(parents=True, exist_ok=True)
    with C.StaticServer() as srv:
        pw, browser, page, errors = C.launch(width=640, height=640)
        C.open_game(page, srv.url)
        page.evaluate("""() => {
          const h = window.__harness;
          h.clipLab.release();
          const c = h.world.character;
          c.position.x = 0; c.position.z = -7.5; c.position.y = 0;
          c.velocity.x = 0; c.velocity.z = 0; c.bodyYaw = 0; c.facing = 0;
          (h.world.dummies || []).forEach((d, i) => {
            d.position.x = 60 + i * 3; d.position.z = 60;
            d.homeX = d.position.x; d.homeZ = d.position.z;
          });
          h.viewConfig.camera.pitchDeg = 22;
          h.viewConfig.camera.yawDeg = -28;
          h.viewConfig.camera.distance = 4.0;
          h.clipLab.zoom(1);
          h.view.snapCamera(0, c.position.y, c.position.z);
        }""")
        page.wait_for_timeout(700)
        for weapon, seg, t, name in SHOTS:
            info = page.evaluate("""(o) => {
              const h = window.__harness;
              const r = h.clipLab.preview({ weapon: o.w, comboIndex: o.s, progress: o.t, warm: 20, t: o.t });
              h.view.render(h.world, 1 / 60);
              const b = r.blades && r.blades.right;
              return { blade: b, dbg: h.view.bladeSolveDebug ? h.view.bladeSolveDebug() : null };
            }""", {'w': weapon, 's': seg, 't': t})
            page.wait_for_timeout(120)
            page.screenshot(path=str(out / f'{name}.png'))
            b = info.get('blade') or {}
            tip = b.get('tip') or {}
            print(f'{name:9s} tip=({tip.get("x",0):.3f},{tip.get("y",0):.3f},{tip.get("z",0):.3f})')
        if errors:
            print('PAGE ERRORS:', errors)
            browser.close()
            return 1
        browser.close()
    print('ok ->', out)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else 'quad'))
