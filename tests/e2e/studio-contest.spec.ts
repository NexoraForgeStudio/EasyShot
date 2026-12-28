import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('render and compare three edits of real unmirrored footage', async()=>{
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
    await panel.locator('textarea').fill('按时间顺叙剪成9秒连贯的电影级短片，三个镜头，换装后跟拍同一人，自动优化重剪对比，音乐卡点，不加字。');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:400000});
    console.log(await panel.innerText());
    await expect(panel.locator('.assist-summary')).toContainText('AI 导演');
    const frames=await panel.locator('.assist-shots button').evaluateAll(items=>items.map(item=>parseFloat(item.title.split(' · ').at(-1)!)));
    const order=[...(await panel.locator('.assist-summary').innerText()).matchAll(/#(\d+)/g)].map(m=>frames[Number(m[1])-1]);
    expect(order).toHaveLength(3);
    await panel.locator('.assist-library summary').click();
    await expect(panel.locator('.assist-library li')).toHaveCount(3);
    expect(order[0]).toBeLessThan(15);
    expect(order[1]).toBeGreaterThanOrEqual(15);
    expect(order[1]).toBeLessThan(130);
    expect(order[2]).toBeGreaterThanOrEqual(130);
    const summary=await panel.locator('.assist-summary').innerText();
    expect(summary).toContain('音乐卡点 × 2');
    expect(summary).toContain('人物跟踪 × 2');
    expect(summary).toMatch(/A [0-9]+ \/ (✓ )?B [0-9]+ \/ (✓ )?C [0-9]+/);
    expect(summary).toMatch(/✓ [ABC] [0-9]+/);
    expect(summary).not.toContain('未完成');
    expect(summary).toContain('A/V Δ');
    expect(summary).toContain('构图');
    expect(summary).toContain('连贯性');
    await expect(panel.locator('.assist-shots button').first()).toHaveAttribute('title',/\/100/);
    if(process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/contest.png'});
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
    if(process.env.EASYSHOT_CAPTURE_DIR) await fs.copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/contest.mp4');
    await fs.rm(file);
  }finally{await finish(app,root);}
});
