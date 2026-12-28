import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('local vision locates the red, green and blue shots', async()=>{
  test.skip(!process.env.EASYSHOT_STORY_FIXTURE,'Requires three color scenes and local qwen2.5vl');
  test.setTimeout(150000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_STORY_FIXTURE!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('只保留蓝色方块，剪成2秒的活力宣传片');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-shots,[role=alert]')).toBeVisible({timeout:120000});
    expect(await panel.locator('.assist-shots span').allTextContents()).toEqual([expect.stringMatching(/红|red/i),expect.stringMatching(/绿|green/i),expect.stringMatching(/蓝|blue/i)]);
    await expect(panel.locator('.assist-summary')).toContainText('#3',{timeout:110000});
    await expect(panel.locator('.assist-summary')).toContainText('审片');
    await expect(panel.locator('.assist-summary')).not.toContainText('未完成');
    await panel.getByText('应用方案').click();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const file=root+'.mp4';
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    const clip=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      if(!r.ok||!r.value?.edit.timeline) throw Error('project missing');
      const tl=r.value.edit.timeline;
      const result=await window.easyshot.exportRecordingTimeline(id,tl,r.value.revision,'mp4');
      if(!result.ok) throw Error(result.error);
      return tl.segments;
    },id);
    expect(clip).toHaveLength(1);
    expect(clip[0].end-clip[0].start).toBe(2000);
    // Decode independently of Chromium's video compositor and verify the exported clock.
    const {execFileSync}=await import('node:child_process');
    const duration=execFileSync('ffprobe',['-v','error','-show_entries','stream=duration','-select_streams','v:0','-of','csv=p=0',file]);
    expect(Number(duration.toString())).toBeCloseTo(2,1);
    for(const at of ['0.5','1','1.5']){
      const pixel=execFileSync('ffmpeg',['-v','error','-i',file,'-ss',at,'-frames:v','1','-vf','crop=2:2:510:180','-pix_fmt','rgb24','-f','rawvideo','-']);
      expect(pixel[2]-pixel[0]).toBeGreaterThan(120);
    }
    await (await import('node:fs/promises')).rm(file);
  }finally{await finish(app,root);}
});
