import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('local face track follows a moving subject in the saved and exported film', async()=>{
  test.skip(!process.env.EASYSHOT_PERSON,'Requires moving subject and local qwen2.5vl');
  test.setTimeout(150000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_PERSON!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('跟踪人物');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary')).toContainText('人物跟踪',{timeout:120000});
    await panel.getByText('应用方案').click();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const file=root+'.mp4';
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    const path=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      if(!r.ok||!r.value?.edit.timeline) throw Error('missing project');
      const tl=r.value.edit.timeline;
      const out=await window.easyshot.exportRecordingTimeline(id,tl,r.value.revision,'mp4');
      if(!out.ok) throw Error(out.error);
      return tl.composition!.zooms[0].subject!;
    },id);
    expect(path.length).toBeGreaterThan(15);
    expect(path[0].x).toBeLessThan(.4);
    expect(path.some(p=>p.x>.55)).toBe(true);
    const fs=await import('node:fs/promises');
    const {faceDetector}=await import('../../src/shared/studio-track');
    const detect=faceDetector(await fs.readFile('src/assets/pico/facefinder.bin'));
    const {execFileSync}=await import('node:child_process');
    const positions=(input:string)=>{
      const data=execFileSync('ffmpeg',['-v','error','-i',input,'-vf','fps=2,scale=256:192','-pix_fmt','gray','-f','rawvideo','-']);
      const n=256*192;
      return Array.from({length:20},(_,i)=>detect(data.subarray(i*n,(i+1)*n),256,192)?.x);
    };
    const original=positions(process.env.EASYSHOT_PERSON!),output=positions(file);
    const distance=(values:(number|undefined)[])=>values.filter(x=>x!==undefined).map(x=>Math.abs(x!-.5)).reduce((a,b)=>a+b,0)/values.filter(x=>x!==undefined).length;
    console.log('Mean horizontal error',distance(original),distance(output));
    expect(output.filter(Boolean).length).toBeGreaterThan(8);
    expect(distance(output)).toBeLessThan(distance(original));
    if(process.env.EASYSHOT_CAPTURE_DIR) await fs.copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/tracking.mp4');
    await fs.rm(file);
  }finally{await finish(app,root);}
});
