import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('director scores and narrates two real street clips', async()=>{
  test.skip(!process.env.EASYSHOT_MIX_DIR,'Requires es-city-0.mp4 and es-city-48.mp4 and local qwen2.5vl');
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
    const ids=[await load(process.env.EASYSHOT_MIX_DIR+'/es-city-0.mp4'),await load(process.env.EASYSHOT_MIX_DIR+'/es-city-48.mp4')];
    await openRecorder(page,ids[0]);
    // Import a test tone as authorized narration.
    await app.evaluate(({dialog},file)=>{
      const original=dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox=async (parent:any,options?:any)=>{
        if(options?.message==='选择旁白来源') return {response:0,checkboxChecked:false};
        return original(parent,options);
      };
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
    },(await import('node:path')).resolve('tests/fixtures/music-tone.mp3'));
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('柔和电影感');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary')).toContainText('柔和');
    await panel.getByLabel('添加素材',{exact:true}).click();
    await panel.locator('.assist-clip-list input').check();
    await panel.getByText('确认选择',{exact:true}).click();
    await panel.locator('textarea').fill('剪成8秒的街景宣传片，按顺序保留镜头1和2，智能运镜，自动配乐，旁白“清晨，街道渐渐苏醒。”');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:130000});
    console.log(await panel.innerText());
    await expect(panel.locator('.assist-summary')).toContainText('A/V Δ');
    await expect(panel.locator('.assist-summary')).toContainText('旁白');
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/mix.png'});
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
      if(tl.texts?.length) throw Error('Unrequested title');
      if(!tl.audio.music||!tl.audio.voiceover||!tl.composition?.zooms.length) throw Error('Missing layers');
      return tl.segments;
    },id);
    expect(clip).toHaveLength(2);
    const {execFileSync}=await import('node:child_process');
    const bytes=execFileSync('ffmpeg',['-v','error','-i',file,'-ac','1','-ar','16000','-f','s16le','-']);
    const pcm=new Int16Array(bytes.buffer,bytes.byteOffset,bytes.length/2);
    const power=(a:number,b:number)=>pcm.slice(a*16000,b*16000).reduce((n,v)=>n+v*v,0)/((b-a)*16000);
    expect(power(4,6)).toBeGreaterThan(100);
    expect(power(.5,2)).toBeGreaterThan(power(4,6));
    if(process.env.EASYSHOT_CAPTURE_DIR) await (await import('node:fs/promises')).copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/street-mix.mp4');
    await (await import('node:fs/promises')).rm(file);
  }finally{await finish(app,root);}
});
