import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('one brief selects, tracks, scores and exports three real scenes', async()=>{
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
    await panel.locator('textarea').fill('剪成6秒的叙事短片，开场是户外街道，中间是电脑前的男人，结尾是桌面玩具。三个镜头，不加字。跟踪人物，音乐卡点，旁白“路上，故事开始了。”');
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
    const summary=await panel.locator('.assist-summary').innerText();
    expect(summary).toContain('音乐卡点 × 2');
    expect(summary).toContain('人物跟踪 ×');
    expect(summary).toContain('A/V Δ');
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/scene-beats.png'});
    await panel.getByText('应用方案').click();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const file=root+'.mp4';
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    const cuts=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      if(!r.ok||!r.value?.edit.timeline) throw Error('missing project');
      const tl=r.value.edit.timeline;
      if(!tl.audio?.music||!tl.audio.voiceover||!tl.composition?.zooms.some(z=>z.subject)) throw Error('missing tracks');
      const out=await window.easyshot.exportRecordingTimeline(id,tl,r.value.revision,'mp4');
      if(!out.ok) throw Error(out.error);
      let elapsed=0;
      return tl.segments.map(s=>elapsed+=s.end-s.start);
    },id);
    const {execFileSync}=await import('node:child_process');
    const {detectBeats}=await import('../../src/shared/studio-rhythm');
    const audio=execFileSync('ffmpeg',['-v','error','-i','public/studio-score.mp3','-ar','12000','-ac','1','-f','f32le','-']);
    const beats=detectBeats(new Float32Array(audio.buffer,audio.byteOffset,audio.length/4),12000);
    console.log('Cuts',cuts);
    for(const cut of cuts.slice(0,-1)) expect(beats.some(b=>Math.abs(b-cut)<=20)).toBe(true);
    // Check the encoded picture independently of draft timings and the player.
    const pixels=execFileSync('ffmpeg',['-v','error','-i',file,'-vf','scale=32:18,format=gray','-f','rawvideo','-']);
    const size=32*18;
    expect(pixels.length).toBe(180*size);
    const changes=[];
    for(let i=size;i<pixels.length;i+=size){
      let delta=0;
      for(let j=i;j<i+size;j++) delta+=Math.abs(pixels[j]-pixels[j-size]);
      changes.push({at:i/size*1000/30,delta});
    }
    const actual=changes.sort((a,b)=>b.delta-a.delta).slice(0,2);
    for(const cut of cuts.slice(0,-1)) expect(actual.some(frame=>Math.abs(frame.at-cut)<=34)).toBe(true);
    const fs=await import('node:fs/promises');
    if(process.env.EASYSHOT_CAPTURE_DIR) await fs.copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/scene-beats.mp4');
    await fs.rm(file);
  }finally{await finish(app,root);}
});
