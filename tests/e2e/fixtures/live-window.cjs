const { app, BrowserWindow } = require('electron');

app.whenReady().then(() => {
  const window = new BrowserWindow({
    title: process.argv.at(-1),
    width: 800,
    height: 600,
    backgroundColor: '#ef4444',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><style>html,body{margin:0;width:100%;height:100%;background:#ef4444}#surface{width:100%;height:100%;background:#ef4444}</style><div id="surface"></div>')}`);
});
