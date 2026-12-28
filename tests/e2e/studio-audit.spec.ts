import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('audit catches a single black frame and measures audio timing', async()=>{
  test.skip(!process.env.EASYSHOT_AUDIT_FIXTURE,'Requires 6s video with one black frame and sound and local qwen2.5vl');
  test.setTimeout(150000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_AUDIT_FIXTURE!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('审片');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:120000});
    const report=await panel.innerText();
    console.log(report);
    expect(report).toMatch(/180 帧/);
    expect(report).toContain('疑似黑帧 1.50s × 1');
    expect(report).toMatch(/A\/V Δ [0-9]{1,2}ms/);
    await panel.getByText('应用方案').click();
    const file=root+'.mp4';
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      if(!r.ok||!r.value?.edit.timeline) throw Error('Missing timeline');
      const out=await window.easyshot.exportRecordingTimeline(id,r.value.edit.timeline,r.value.revision,'mp4');
      if(!out.ok) throw Error(out.error);
    },id);
    const {execFileSync}=await import('node:child_process');
    const pixels=execFileSync('ffmpeg',['-v','error','-i',file,'-vf','scale=1:1','-pix_fmt','gray','-f','rawvideo','-']);
    const sound=execFileSync('ffmpeg',['-v','error','-i',file,'-ac','1','-ar','48000','-f','s16le','-']);
    let onset=0;
    while(onset<sound.length&&Math.abs(sound.readInt16LE(onset))<3000) onset+=2;
    const flash=pixels.findIndex(p=>p>240);
    expect(flash).toBe(60);
    expect(Math.abs(flash/30-onset/96000)).toBeLessThan(1/30);
    await (await import('node:fs/promises')).rm(file);
  }finally{await finish(app,root);}
});
