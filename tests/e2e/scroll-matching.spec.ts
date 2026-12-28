import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findScrollOffset } from '../../src/shared/scroll';

for (const kind of ['article', 'chrome', 'nested', 'dark'] as const) {
  test(`real rendered ${kind} content matches exact scroll offsets`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'easyshot-rendered-scroll-'));
    const app = await electron.launch({ args: ['.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    try {
      const frames = await app.evaluate(async ({ BrowserWindow }, kind) => {
        const chrome = kind !== 'article';
        const paragraphs = Array.from({ length: 90 }, (_, i) => `<p><strong>Section ${i + 1}</strong> Review ${i * 17 + 3}: capture document rows, check alignment, and preserve the original content. Reference ${(Math.imul(i + 11, 2654435761) >>> 0).toString(16)}.</p>`).join('');
        const html = `<html><head><style>
          *{box-sizing:border-box}body{margin:0;background:white;color:#263238;font:15px/25px Arial,sans-serif}
          main{width:480px;margin-left:${chrome ? 210 : 70}px;padding:72px 20px 40px}p{margin:0 0 19px}
          header{position:fixed;inset:0 0 auto;height:56px;background:#22384b;color:white;padding:14px 24px;z-index:2}
          aside{position:fixed;inset:56px auto 0 0;width:180px;background:#e4ebf2;padding:20px}
          aside div{padding:12px 0;border-bottom:1px solid #a6b5c3}
          ${kind === 'nested' ? 'main{position:fixed;top:56px;bottom:28px;left:180px;right:0;width:auto;margin:0;padding:16px 24px;overflow-y:auto}footer{position:fixed;inset:auto 0 0;height:28px;background:#22384b;color:white;padding:2px 24px}.animation{position:fixed;right:16px;top:80px;width:96px;height:64px;background:repeating-linear-gradient(45deg,#789 0 5px,#def 5px 9px)}' : ''}
          ${kind === 'dark' ? 'body{background:#101820;color:#d2e0ec;font:13px/22px monospace}aside{background:#283340;color:#d2e0ec}' : ''}
        </style></head><body>${chrome ? `<header>Workspace · Documents · Search · Settings</header><aside>${Array.from({ length: 12 }, (_, i) => `<div>Navigation item ${i + 1}</div>`).join('')}</aside>` : ''}<main>${paragraphs}</main>${kind === 'nested' ? '<footer>Document status · Ready</footer><div class="animation"></div>' : ''}</body></html>`;
        const fixture = new BrowserWindow({ width: 800, height: 600, useContentSize: true, show: false, webPreferences: { backgroundThrottling: false } });
        try {
          await fixture.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
          const frames = [];
          for (const offset of [0, 1, 7, 73, 249, 699]) {
            const metrics = await fixture.webContents.executeJavaScript(`(async () => {
              const target = ${kind === 'nested' ? "document.querySelector('main')" : 'window'};
              target.scrollTo(0, ${offset});
              const animation = document.querySelector('.animation'); if (animation) animation.style.backgroundPosition = '${offset % 13}px 0';
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              return { y: target === window ? scrollY : target.scrollTop, height: innerHeight };
            })()`);
            const image = await fixture.webContents.capturePage();
            frames.push({ ...image.getSize(), bitmap: image.toBitmap().toString('base64'), y: metrics.y, viewportHeight: metrics.height });
          }
          return frames;
        } finally { fixture.destroy(); }
      }, kind);
      const timings: number[] = [];
      for (let i = 1; i < frames.length; i++) {
        const previous = frames[i - 1], next = frames[i];
        const expected = Math.round((next.y - previous.y) * next.height / next.viewportHeight);
        const started = performance.now();
        const match = findScrollOffset(
          { ...previous, data: new Uint8ClampedArray(Buffer.from(previous.bitmap, 'base64')) },
          { ...next, data: new Uint8ClampedArray(Buffer.from(next.bitmap, 'base64')) },
        );
        timings.push(performance.now() - started);
        expect(match.offset).toBe(expected);
      }
      console.log(`${kind}: ${timings.length} exact offsets; maximum matching time ${Math.round(Math.max(...timings))} ms`);
    } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
  });
}
