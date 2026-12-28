import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('reconstruct and preview three narratives of real unmirrored footage', async()=>{
  test.skip(!process.env.EASYSHOT_GENUINE,'Requires 145s identity fixture video and local qwen2.5vl');
  test.setTimeout(480000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    // The opt-in fixture is supplied specifically for local tracking tests.
    await app.evaluate(({dialog})=>{
      const original=dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox=async (parent:any,options?:any)=>{
        if(options?.message==='允许本次本地人物匹配？') return {response:1,checkboxChecked:false};
        return original(parent,options);
      };
    });
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_GENUINE!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('自主重构故事，生成不同叙事，剪成9秒连贯的电影级短片，三个镜头，换装后跟拍同一人，自动优化重剪对比，音乐卡点，不加字。');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:400000});
    console.log(await panel.innerText());
    await expect(panel.locator('.assist-summary')).toContainText('AI 导演');
    const frames=await panel.locator('.assist-shots button').evaluateAll(items=>items.map(item=>parseFloat(item.title.split(' · ').at(-1)!)));
    const order=[...(await panel.locator('.assist-summary').innerText()).matchAll(/#(\d+)/g)].map(m=>frames[Number(m[1])-1]);
    expect(order).toHaveLength(3);
    await panel.locator('.assist-library summary').click();
    await expect(panel.locator('.assist-library li')).toHaveCount(3);
    const choices=panel.locator('.assist-library button[data-shots]');
    const ids=await choices.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-shots')!.split(',').map(Number)));
    console.log('story orders',ids,await choices.allTextContents());
    console.log('scripts',await choices.evaluateAll(items=>items.map(item=>item.title)));
    expect(ids).toHaveLength(3);
    const [a,b,c]=ids;
    expect(a[0]).toBeLessThan(a[1]);
    expect(a[1]).toBeLessThan(a[2]);
    expect(b[0]).toBe(a[2]);
    expect(b[1]).toBe(a[0]);
    expect(c[1]).toBe(a[0]);
    expect(c[2]).toBe(a[2]);
    expect(new Set(ids.map(v=>v.join(','))).size).toBe(3);
    const summary=await panel.locator('.assist-summary').innerText();
    expect(summary).toContain('音乐卡点 × 2');
    expect(summary).toContain('人物跟踪 × 2');
    expect(summary).toMatch(/A [0-9]+ \/ (✓ )?B [0-9]+ \/ (✓ )?C [0-9]+/);
    expect(summary).toMatch(/✓ [ABC] [0-9]+/);
    expect(summary).not.toContain('未完成');
    expect(summary).toContain('A/V Δ');
    expect(summary).toContain('构图');
    expect(summary).toContain('叙事 ');
    const winner=summary.match(/✓ ([ABC]) /)![1].charCodeAt(0)-65;
    await expect(choices.nth(winner)).toHaveAttribute('data-selected','true');
    expect(order).toEqual(ids[winner].map(n=>frames[n-1]));
    expect(summary).toContain('连贯性');
    await expect(panel.locator('.assist-shots button').first()).toHaveAttribute('title',/\/100/);
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/plot.png'});
    for(let i=0;i<3;i++){
      await choices.nth(i).click();
      const video=page.locator('video.studio-output-preview');
      await expect(video).toBeVisible({timeout:90000});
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
        // All three renders should contain exactly two strong cuts. Detect
        // accidental lead-in footage at coarse scene boundaries independently.
        const {execFileSync}=await import('node:child_process');
        const pixels=execFileSync('ffmpeg',['-v','error','-i','pipe:0','-vf','scale=32:18,format=gray','-f','rawvideo','-'],{input:Buffer.from(bytes,'base64')});
        expect(pixels.length).toBe(270*576);
        let cuts=0;
        for(let j=576;j<pixels.length;j+=576){
          let delta=0;
          for(let k=j;k<j+576;k++) delta+=Math.abs(pixels[k]-pixels[k-576]);
          if(delta/576>55) cuts++;
        }
        expect(cuts).toBe(2);
        await (await import('node:fs/promises')).writeFile(process.env.EASYSHOT_CAPTURE_DIR+'/plot-'+i+'.mp4',Buffer.from(bytes,'base64'));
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
      if(!tl.audio?.music||!tl.composition?.zooms.some(z=>z.subject)) throw Error('missing tracks');
      const out=await window.easyshot.exportRecordingTimeline(id,tl,r.value.revision,'mp4');
      if(!out.ok) throw Error(out.error);
      let elapsed=0;
      return tl.segments.map(s=>elapsed+=s.end-s.start);
    },id);
    console.log('cuts',cuts);
    expect(cuts).toHaveLength(3);
    expect(cuts.at(-1)).toBe(9000);
    const {execFileSync}=await import('node:child_process');
    const streams=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_type,duration,nb_frames','-of','json',file],{encoding:'utf8'})).streams;
    expect(streams).toEqual(expect.arrayContaining([
      expect.objectContaining({codec_type:'video',nb_frames:'270',duration:'9.000000'}),
      expect.objectContaining({codec_type:'audio',duration:'9.000000'})
    ]));
    const fs=await import('node:fs/promises');
    if(process.env.EASYSHOT_CAPTURE_DIR) await fs.copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/plot.mp4');
    await fs.rm(file);
  }finally{await finish(app,root);}
});
