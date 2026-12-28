const { app, BrowserWindow, screen } = require('electron');
app.setPath('userData', process.env.EASYSHOT_STITCH_TARGET_DATA);
app.whenReady().then(async () => {
  const area = screen.getPrimaryDisplay().workArea;
  const window = new BrowserWindow({ show: false, width: 640, height: 480, frame: false, hasShadow: false,
    title: 'EasyShot owned window stitching target',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  globalThis.ownedStitchWindow = window;
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.setBounds({ x: area.x + 40, y: area.y + 40, width: 640, height: 480 });
  window.setAlwaysOnTop(true, 'floating');
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>html,body{margin:0;background:white}::-webkit-scrollbar{display:none}canvas{display:block;width:100%;height:1440px}</style><canvas></canvas>
<script>
const canvas=document.querySelector('canvas'),ratio=devicePixelRatio;canvas.width=Math.round(innerWidth*ratio);canvas.height=Math.round(1440*ratio);
const c=canvas.getContext('2d');
for(let y=0;y<canvas.height;y+=6)for(let x=0;x<canvas.width;x+=6){
const seed=Math.imul(Math.floor(y/6)+13,2654435761)^Math.imul(Math.floor(x/6)+11,1597334677);
c.fillStyle='rgb('+(30+(seed>>>8)%190)+','+(30+(seed>>>16)%190)+','+(30+(seed>>>24)%190)+')';c.fillRect(x,y,6,6)}
globalThis.nativeWheelStats={count:0};addEventListener('wheel',()=>nativeWheelStats.count++);
globalThis.documentReference=()=>({dataUrl:canvas.toDataURL('image/png'),width:canvas.width,height:canvas.height,ratio,viewportHeight:innerHeight});
</script>`;
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  window.show(); window.focus();
});
app.on('window-all-closed', () => app.quit());
