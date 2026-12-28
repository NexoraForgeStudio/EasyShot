import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('long real footage contributes shots across the full duration', async()=>{
  test.skip(!process.env.EASYSHOT_LONG_FIXTURE,'Requires 160s of street video and local qwen2.5vl');
  test.setTimeout(300000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_LONG_FIXTURE!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('剪成12秒的街头行人纪录片宣传片，选择最精彩的片段');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:270000});
    expect(await panel.innerText()).toContain('AI 导演');
    const frames=panel.locator('.assist-shots button');
    expect(await frames.count()).toBeGreaterThan(6);
    const last=await frames.last().getAttribute('title');
    expect(parseFloat(last!.split(' · ').at(-1)!)).toBeGreaterThan(120);
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/long-film.png'});
  }finally{await finish(app,root);}
});
