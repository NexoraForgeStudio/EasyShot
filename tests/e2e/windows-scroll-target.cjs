// Separate owned process so the real helper's foreign-window guard is retained.
const { app, BrowserWindow, screen } = require('electron');
app.setPath('userData', process.env.EASYSHOT_SCROLL_TARGET_DATA);
app.whenReady().then(async () => {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(640, area.width - 80), height = Math.min(480, area.height - 80);
  const window = new BrowserWindow({ x: area.x + 40, y: area.y + 40, width, height, frame: false, hasShadow: false,
    title: 'EasyShot owned native scroll acceptance', resizable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  globalThis.ownedScrollWindow = window;
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>html,body{margin:0;background:white;color:#222;font:20px Arial}section{height:80px;box-sizing:border-box;padding:16px;border-bottom:1px solid #ccc;background:#edf6ff}section:nth-child(even){background:#d7eaff}</style>
${Array.from({ length: 80 }, (_, index) => `<section>OWNED TEST CONTENT ${index} — NO DESKTOP CAPTURE</section>`).join('')}
<script>globalThis.nativeWheelStats={count:0,deltas:[]};addEventListener('wheel',event=>{nativeWheelStats.count++;nativeWheelStats.deltas.push(event.deltaY)});</script>`;
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  window.show(); window.focus();
});
app.on('window-all-closed', () => app.quit());
