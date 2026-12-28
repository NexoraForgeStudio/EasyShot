const { app, BrowserWindow, screen } = require('electron');
app.setPath('userData', process.env.EASYSHOT_COMPLEX_TARGET_DATA);
app.whenReady().then(async () => {
  const area = screen.getPrimaryDisplay().workArea;
  const window = new BrowserWindow({ show: false, width: 640, height: 480, frame: false, hasShadow: false,
    title: 'EasyShot owned embedded scroll acceptance',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  globalThis.ownedComplexWindow = window;
  window.setBounds({ x: area.x + 40, y: area.y + 40, width: 640, height: 480 });
  window.setAlwaysOnTop(true, 'floating');
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#17304b}
header,footer,aside{position:fixed;color:white;font:18px Arial;padding:12px}
header{left:0;right:0;top:0;height:64px}footer{left:0;right:0;bottom:0;height:56px}
aside{left:0;top:64px;bottom:56px;width:96px}main{position:fixed;left:96px;right:64px;top:64px;bottom:56px;overflow:auto}
::-webkit-scrollbar{display:none}canvas{display:block;width:100%;height:1800px}</style>
<header>OWNED FIXED HEADER</header><aside>Fixed<br>Side<br>Bar</aside><footer>OWNED FIXED FOOTER</footer><main><canvas></canvas></main>
<script>
const canvas=document.querySelector('canvas'),panel=document.querySelector('main'),ratio=devicePixelRatio;
canvas.width=Math.round(panel.clientWidth*ratio);canvas.height=Math.round(1800*ratio);
const c=canvas.getContext('2d');for(let y=0;y<canvas.height;y+=6)for(let x=0;x<canvas.width;x+=6){
const seed=Math.imul(Math.floor(y/6)+13,2654435761)^Math.imul(Math.floor(x/6)+11,1597334677);
c.fillStyle='rgb('+(30+(seed>>>8)%190)+','+(30+(seed>>>16)%190)+','+(30+(seed>>>24)%190)+')';c.fillRect(x,y,6,6)}
panel.scrollTop=200;
globalThis.complexReference=()=>({dataUrl:canvas.toDataURL('image/png'),width:canvas.width,height:canvas.height,ratio,
viewport:{x:panel.offsetLeft,y:panel.offsetTop,width:panel.clientWidth,height:panel.clientHeight},scroll:panel.scrollTop,bodyScroll:scrollY});
</script>`;
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  window.show(); window.focus();
});
app.on('window-all-closed', () => app.quit());
