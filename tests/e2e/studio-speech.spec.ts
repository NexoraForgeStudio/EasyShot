import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('Whisper transcribes a local spoken clip into editable timed captions',async()=>{
  test.skip(!process.env.EASYSHOT_SPEECH_FIXTURE,'Provide a narrated MP4 and install local Whisper');
  test.setTimeout(150000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_SPEECH_FIXTURE!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    if (process.env.EASYSHOT_TEST_MODEL) {
      await panel.locator('select').selectOption(process.env.EASYSHOT_TEST_MODEL);
      await panel.locator('textarea').fill('剪掉台词「this is a simple test」，自动生成字幕，加入智能运镜');
      await panel.getByLabel('生成方案').click();
    } else {
      await panel.locator('textarea').fill('添加字幕');
      await panel.getByLabel('生成方案').click();
    }
    await expect(panel.locator('.assist-summary, [role=alert]')).toBeVisible({timeout:120000});
    await expect(panel).toContainText('字幕 ×');
    if (process.env.EASYSHOT_TEST_MODEL) {
      await expect(panel.locator('.assist-summary')).toContainText('智能运镜');
      await expect(panel.locator('.assist-summary')).toContainText('this is a simple test');
      await panel.getByLabel('字幕 1',{exact:true}).fill('Opening');
    } else {
    await panel.getByLabel('字幕 1',{exact:true}).fill('Opening');
    await panel.getByLabel('剪掉此句 2',{exact:true}).click();
    await expect(panel.getByLabel('字幕 2',{exact:true})).toBeDisabled();
    }
    const textTrack=page.locator('.studio-overlay-track.text');
    await expect(textTrack).toHaveCount(0);
    await panel.getByText('预览',{exact:true}).click();
    await page.getByLabel('关闭时间线预览',{exact:true}).click();
    await panel.getByRole('button',{name:'应用方案',exact:true}).click();
    await expect(textTrack.first()).toContainText('Opening');
    await expect(page.locator('.studio-audio-track')).toHaveCount(0);
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect.poll(()=>page.evaluate(async id=>{
      const res=await window.easyshot.recordingProject(id);
      const tl=res.ok && res.value?.edit.timeline;
      return tl && tl.texts?.length;
    },id)).toBeGreaterThan(0);
    const count=await page.locator('.studio-overlay-track.text .studio-overlay-clip').count();
    await page.locator('.studio-close').click();
    await openRecorder(page,id);
    await expect(textTrack.first()).toContainText('Opening');
    await expect(page.locator('.studio-overlay-track.text .studio-overlay-clip')).toHaveCount(count);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.locator('.studio-timeline').screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/captions-track.png'});
    if (process.env.EASYSHOT_TEST_MODEL) {
      const file=root+'.mp4';
      await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
      const result=await page.evaluate(async id=>{
        const project=await window.easyshot.recordingProject(id);
        if(!project.ok || !project.value?.edit.timeline) throw Error('missing project');
        const {revision,edit,version}=project.value;
        const timeline=edit.timeline!;
        const output=await window.easyshot.exportRecordingTimeline(id,timeline,revision,'mp4');
        return {output,version,segments:timeline.segments,texts:timeline.texts};
      },id);
      expect(result.output.ok).toBe(true);
      expect(result.version).toBe(40);
      expect(result.texts?.[0].text).toBe('Opening');
      expect(result.segments).toHaveLength(2);
      expect(result.texts?.map(t=>t.text).join(' ')).not.toContain('simple test');
      const {decodedRecordingPixels}=await import('./recording-timeline-fixture');
      expect((await decodedRecordingPixels(page,file,.5,[[10,10]]))[0][2]).toBeGreaterThan(150);
      await (await import('node:fs/promises')).rm(file);
    }
  }finally{await finish(app,root);}
});
