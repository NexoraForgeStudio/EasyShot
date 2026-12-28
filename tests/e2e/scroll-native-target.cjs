const { app, BrowserWindow, screen } = require('electron');

app.setPath('userData', process.env.EASYSHOT_PROBE_DATA);
app.whenReady().then(async () => {
  const area = screen.getPrimaryDisplay().workArea;
  const window = new BrowserWindow({
    x: area.x + 40, y: area.y + 40, width: 640, height: 480,
    frame: false, hasShadow: false, resizable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.setAlwaysOnTop(true, 'floating');
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:white}canvas{display:block;image-rendering:pixelated}</style></head><body><canvas></canvas></body></html>'));
});
app.on('window-all-closed', () => app.quit());
