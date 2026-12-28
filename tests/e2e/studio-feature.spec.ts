import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('write and review a six-shot recap of the entire silent film', async()=>{
  const feature=process.env.EASYSHOT_GENERAL;
  const source=feature||process.env.EASYSHOT_PORTER;
  test.skip(!source,'Requires the complete public domain film and local qwen2.5vl');
  test.setTimeout(1800000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},source!);
    const {id,fps}=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      const project=await window.easyshot.recordingProject(result.value.id);
      if(!project.ok) throw Error(project.error);
      return {id:result.value.id,fps:project.value.video.fps};
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('自主重构故事，生成不同叙事，剪成24秒连贯的电影级短片，六个镜头，讲清整部默片的冲突与结局，自动优化重剪对比，音乐卡点，不加字。');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:1300000});
    console.log(await panel.innerText());
    await expect(panel.locator('.assist-summary')).toContainText('AI 导演');
    const frames=await panel.locator('.assist-shots button').evaluateAll(items=>items.map(item=>parseFloat(item.title.split(' · ').at(-1)!)));
    const order=[...(await panel.locator('.assist-summary').innerText()).matchAll(/#(\d+)/g)].map(m=>frames[Number(m[1])-1]);
    console.log(order,frames);
    expect(order).toHaveLength(6);
    await panel.locator('.assist-library summary').click();
    await expect(panel.locator('.assist-library li')).toHaveCount(6);
    const choices=panel.locator('.assist-library button[data-shots]');
    const ids=await choices.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-shots')!.split(',').map(Number)));
    console.log('story orders',ids,await choices.allTextContents());
    const scripts=await choices.evaluateAll(items=>items.map(item=>item.title));
    console.log('scripts',scripts);
    if(!feature){
      // Inspect the source index even if the cut omits the raised-hands scene.
      const gesture=frames.findIndex(t=>t>403&&t<408);
      expect(gesture).toBeGreaterThanOrEqual(0);
      const gestureLabel=await panel.locator('.assist-shots img').nth(gesture).getAttribute('alt');
      console.log('gesture evidence',gestureLabel);
      expect(gestureLabel).not.toMatch(/欢呼|喝彩|庆祝|投降|告别/);
      for(const script of scripts) expect(script).not.toMatch(/欢呼|喝彩|庆祝|投降|告别/);
    }
    expect(ids).toHaveLength(3);
    const [a,b,c]=ids;
    for(const version of ids){
      expect(version).toHaveLength(6);
      expect(new Set(version).size).toBe(6);
      expect(version.every(n=>Number.isInteger(n)&&n>=1&&n<=frames.length)).toBeTruthy();
    }
    expect(a).toEqual([...a].sort((x,y)=>x-y));
    expect(b[0]).toBe(a[5]);
    expect(b[1]).toBe(a[0]);
    expect(c[1]).toBe(a[0]);
    expect(c[5]).toBe(a[5]);
    expect(new Set(ids.map(v=>v.join(','))).size).toBe(3);
    const summary=await panel.locator('.assist-summary').innerText();
    expect(summary).toContain('音乐卡点 × 5');
    // Independent 15s contact sheet: station, train, escape, pursuit and shootout.
    const times=a.map(id=>frames[id-1]);
    console.log('chronological',times);
    if(feature){
      // Independent minute sheet: opening, outward journey, rescue and return.
      expect(frames.at(-1)).toBeGreaterThan(4300);
      expect(times[0]).toBeLessThan(1000);
      expect(times.some(t=>t>900&&t<2100)).toBeTruthy();
      expect(times.some(t=>t>2100&&t<3600)).toBeTruthy();
      expect(times[5]).toBeGreaterThan(3700);
    }else{
      expect(times[0]).toBeGreaterThan(35);
      expect(times[0]).toBeLessThan(125);
      expect(times.some(t=>t>=175&&t<460)).toBeTruthy();
      expect(times.some(t=>t>=460&&t<710)).toBeTruthy();
      expect(times[5]).toBeGreaterThan(710);
    }
    expect(summary).toMatch(/A [0-9]+ \/ (✓ )?B [0-9]+ \/ (✓ )?C [0-9]+/);
    expect(summary).toMatch(/✓ [ABC] [0-9]+/);
    expect(summary).not.toContain('未完成');
    expect(summary).toContain('A/V Δ');
    expect(summary).toContain('构图');
    expect(summary).toContain('叙事 ');
    const winner=summary.match(/✓ ([ABC]) /)![1].charCodeAt(0)-65;
    await expect(choices.nth(winner)).toHaveAttribute('data-selected','true');
    const lines=await panel.locator('.assist-library li').allTextContents();
    expect(lines.every(line=>line.trim().length>0)).toBeTruthy();
    expect(lines.join(' · ')).toEqual(scripts[winner]);
    expect(order).toEqual(ids[winner].map(n=>frames[n-1]));
    expect(summary).toContain('连贯性');
    await expect(panel.locator('.assist-shots button').first()).toHaveAttribute('title',/\/100/);
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/feature.png'});
    for(let i=0;i<3;i++){
      await choices.nth(i).click();
      const video=page.locator('video.studio-output-preview');
      await expect(video).toBeVisible({timeout:240000});
      if(process.env.EASYSHOT_CAPTURE_DIR){
        const bytes=await video.evaluate(async (v:HTMLVideoElement)=>{
          v.pause();
          const r=await fetch(v.src);
          const blob=await r.blob();
          return new Promise<string>((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(String(reader.result).split(',')[1]);
            reader.onerror=reject;
            reader.readAsDataURL(blob);
          });
        });
        const {execFileSync}=await import('node:child_process');
        const pixels=execFileSync('ffmpeg',['-v','error','-i','pipe:0','-vf','scale=32:18,format=gray','-f','rawvideo','-'],{input:Buffer.from(bytes,'base64')});
        expect(pixels.length).toBe(24*fps*576);
        await (await import('node:fs/promises')).writeFile(process.env.EASYSHOT_CAPTURE_DIR+'/feature-'+i+'.mp4',Buffer.from(bytes,'base64'));
      }
      await page.getByLabel('关闭时间线预览',{exact:true}).click();
    }
    await panel.getByText('应用方案').click();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const file=root+'.mp4';
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    const cuts=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      if(!r.ok||!r.value?.edit.timeline) throw Error('missing project');
      const tl=r.value.edit.timeline;
      if(!tl.audio?.music) throw Error('missing tracks');
      const out=await window.easyshot.exportRecordingTimeline(id,tl,r.value.revision,'mp4');
      if(!out.ok) throw Error(out.error);
      let elapsed=0;
      return tl.segments.map(s=>elapsed+=s.end-s.start);
    },id);
    console.log('cuts',cuts);
    expect(cuts).toHaveLength(6);
    expect(cuts.at(-1)).toBe(24000);
    const {execFileSync}=await import('node:child_process');
    const streams=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_type,duration,nb_frames','-of','json',file],{encoding:'utf8'})).streams;
    expect(streams).toEqual(expect.arrayContaining([
      expect.objectContaining({codec_type:'video',nb_frames:String(24*fps),duration:'24.000000'}),
      expect.objectContaining({codec_type:'audio',duration:'24.000000'})
    ]));
    const fs=await import('node:fs/promises');
    if(process.env.EASYSHOT_CAPTURE_DIR) await fs.copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/feature.mp4');
    await fs.rm(file);
  }finally{await finish(app,root);}
});
