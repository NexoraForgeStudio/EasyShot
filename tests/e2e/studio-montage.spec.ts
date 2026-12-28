import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('director reorders two independent sources', async()=>{
  test.skip(!process.env.EASYSHOT_MONTAGE_DIR,'Requires es-red.mp4 and es-blue.mp4 and local qwen2.5vl');
  test.setTimeout(150000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    async function load(file:string){
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
    return await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    }
    const ids=[await load(process.env.EASYSHOT_MONTAGE_DIR+'/es-red.mp4'),await load(process.env.EASYSHOT_MONTAGE_DIR+'/es-blue.mp4')];
    await openRecorder(page,ids[0]);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('柔和电影感');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary')).toContainText('柔和');
    await panel.getByLabel('添加素材',{exact:true}).click();
    await panel.locator('.assist-clip-list input').check();
    await panel.getByText('确认选择',{exact:true}).click();
    await panel.locator('textarea').fill('剪成2秒宣传片，先蓝色，再红色。按镜头2、1顺序，不加字');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-shots,[role=alert]')).toBeVisible({timeout:120000});
    expect(await panel.locator('.assist-shots span').allTextContents()).toEqual([expect.stringMatching(/红|red/i),expect.stringMatching(/蓝|blue/i)]);
    await expect(panel.locator('.assist-summary')).toContainText('#2 → #1',{timeout:110000});
    await expect(panel.locator('.assist-summary')).toContainText('审片');
    await expect(panel.locator('.assist-summary')).not.toContainText('未完成');
    await expect(panel.locator('.assist-summary')).not.toContainText('文字可能不清晰');
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/montage.png'});
    await panel.getByText('应用方案').click();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const id=await page.evaluate(async()=>{
      const list=await window.easyshot.recordings();
      if(!list.ok) throw Error(list.error);
      return list.value.find(c=>c.compound)!.id;
    });
    const file=root+'.mp4';
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    const clip=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      if(!r.ok||!r.value?.edit.timeline) throw Error('project missing');
      const tl=r.value.edit.timeline;
      const result=await window.easyshot.exportRecordingTimeline(id,tl,r.value.revision,'mp4');
      if(!result.ok) throw Error(result.error);
      if(!tl.adjust || !tl.audio?.fadeIn || !tl.segments[0].animation?.fadeIn) throw Error('Missing finish');
      return tl.segments;
    },id);
    expect(clip).toHaveLength(2);
    expect(clip[0].end-clip[0].start).toBe(1000);
    // Decode independently of Chromium's video compositor and verify the exported clock.
    const {execFileSync}=await import('node:child_process');
    const duration=execFileSync('ffprobe',['-v','error','-show_entries','stream=duration','-select_streams','v:0','-of','csv=p=0',file]);
    expect(Number(duration.toString())).toBeCloseTo(2,1);
    for(const at of ['0.5','1.5']){
      const pixel=execFileSync('ffmpeg',['-v','error','-i',file,'-ss',at,'-frames:v','1','-vf','crop=2:2:510:180','-pix_fmt','rgb24','-f','rawvideo','-']);
      expect((pixel[2]-pixel[0])*(at==='0.5'?1:-1)).toBeGreaterThan(120);
    }
    await (await import('node:fs/promises')).rm(file);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    await panel.locator('textarea').fill('找到蓝色');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-shots span')).toHaveText([/蓝色/],{timeout:60000});
    await panel.locator('.assist-shots button').click();
    await expect(panel.locator('.assist-summary')).toHaveCount(0);

  }finally{await finish(app,root);}
});
