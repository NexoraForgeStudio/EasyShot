import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('story director builds a three-act sequence from real scenes', async()=>{
  test.skip(!process.env.EASYSHOT_SCENES,'Requires street, office, toys, street video and local qwen2.5vl');
  test.setTimeout(300000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_SCENES!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('剪成6秒的叙事短片，开场是户外街道，中间是电脑前的男人，结尾是桌面玩具。三个镜头，不加字。');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:240000});
    console.log(await panel.innerText());
    await expect(panel.locator('.assist-summary')).toContainText('AI 导演');
    const frames=await panel.locator('.assist-shots button').evaluateAll(items=>items.map(item=>parseFloat(item.title.split(' · ').at(-1)!)));
    const order=[...(await panel.locator('.assist-summary').innerText()).matchAll(/#(\d+)/g)].map(m=>frames[Number(m[1])-1]);
    expect(order).toHaveLength(3);
    await panel.locator('.assist-library summary').click();
    await expect(panel.locator('.assist-library li')).toHaveCount(3);
    expect(order[0]<3||order[0]>=9).toBe(true);
    expect(order.some(t=>t>=3&&t<6)).toBe(true);
    expect(order.at(-1)).toBeGreaterThanOrEqual(6);
    expect(order.at(-1)).toBeLessThan(9);
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/story-plan.png'});
  }finally{await finish(app,root);}
});

test('director selects distinct scenes and preserves them when a follow-up adds text', async()=>{
  test.skip(!process.env.EASYSHOT_SCENES,'Requires street, office, toys, street video and local qwen2.5vl');
  test.setTimeout(300000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_SCENES!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('从素材中自动挑选两个内容不同的镜头，剪成4秒精彩集锦，不加字。');
    await panel.getByRole('button',{name:'AI 导演',exact:true}).click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:240000});
    await expect(panel.locator('.assist-summary')).toContainText('AI 导演');
    const frames=await panel.locator('.assist-shots button').evaluateAll(items=>items.map(item=>parseFloat(item.title.split(' · ').at(-1)!)));
    const order=[...(await panel.locator('.assist-summary').innerText()).matchAll(/#(\d+)/g)].map(m=>frames[Number(m[1])-1]);
    await panel.locator('textarea').fill('在播放头添加文字「午后」');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:90000});
    await expect(panel.locator('.assist-summary')).toContainText('午后');
    await panel.locator('.assist-thread summary').click();
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/followup.png'});
    await panel.getByText('应用方案').click();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},root+'-followup.mp4');
    const saved=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      if(!r.ok||!r.value?.edit.timeline) throw Error('missing');
      const tl=r.value.edit.timeline;
      const result=await window.easyshot.exportRecordingTimeline(id,tl,r.value.revision,'mp4');
      if(!result.ok) throw Error(result.error);
      return {starts:tl.segments.map(segment=>segment.start),titles:tl.texts?.map(layer=>layer.text)};
    },id);
    expect(saved.titles).toContain('午后');
    expect(saved.starts.map(t=>Math.floor(t/3000))).toEqual(order.map(t=>Math.floor(t/3)));
    expect(order).toHaveLength(2);
    expect(new Set(order.map(t=>Math.floor(t/3) % 3)).size).toBe(2);
  }finally{
    await finish(app,root);
    await (await import('node:fs/promises')).rm(root+'-followup.mp4',{force:true});
  }
});
