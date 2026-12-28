import {test,expect} from '@playwright/test';
import {readFile,rm,copyFile} from 'node:fs/promises';
import {setup,finish,openRecorder} from './annotation-fixture';

test('silent video with two spoken phrases uses added voice for captions and pause removal',async()=>{
  test.skip(!process.env.EASYSHOT_TEST_SILENT_VIDEO||!process.env.EASYSHOT_TEST_SPOKEN_WAV,'Requires a 12s silent demo and a two-phrase recording with a long gap');
  test.setTimeout(160000);
  const {app,page,root}=await setup();
  const output=root+'-voice.mp4';
  try{
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]?.setContentSize(1400,1060));
    const clip=await page.evaluate(async bytes=>{
      const begin=await window.easyshot.beginRecordingProject({width:1280,height:720,fps:15,effects:{camera:false,cameraCorner:'right',clicks:false,shortcuts:false,zoom:false}});
      if(!begin.ok)throw Error(begin.error);
      for(const role of ['master','screen'] as const)await window.easyshot.appendRecordingAsset(begin.value,role,new Uint8Array(bytes));
      const end=await window.easyshot.finishRecordingProject(begin.value,12000,[]);
      if(!end.ok)throw Error(end.error);
      return end.value;
    },Array.from(await readFile(process.env.EASYSHOT_TEST_SILENT_VIDEO!)));
    await app.evaluate(({dialog},paths)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[paths.input]});
      dialog.showSaveDialog=async()=>({canceled:false,filePath:paths.output});
    },{input:process.env.EASYSHOT_TEST_SPOKEN_WAV!,output});
    await openRecorder(page,clip.id);
    await page.locator('[data-studio-tab=voice]').click();
    await page.getByRole('button',{name:'导入录音',exact:true}).click();
    await expect(page.locator('.studio-audio-track.voiceover')).toBeVisible();
    await page.locator('[data-studio-tab=audio]').click();
    const kit=page.locator('.studio-kit');
    await expect(kit.getByLabel('分析音轨')).toHaveValue('voiceover');
    await kit.getByText('检测所选音轨停顿').click();
    await expect(kit.getByLabel('删除区间1')).toBeChecked();
    await kit.getByText('删除所选静音',{exact:false}).click();
    await expect(page.locator('.studio-audio-track.voiceover .studio-audio-clip')).toHaveCount(2);
    await page.getByLabel('撤销编辑',{exact:true}).click();
    await expect(page.locator('.studio-audio-track.voiceover .studio-audio-clip')).toHaveCount(1);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const dock=page.locator('.studio-assist');
    await expect(dock.getByLabel('分析音轨')).toHaveValue('voiceover');
    await dock.getByRole('button',{name:/精简停顿/}).click();
    await expect(dock.locator('.assist-summary,[role=alert],.assist-note')).toBeVisible({timeout:10000});
    await expect(dock.locator('.assist-summary')).toContainText('精简停顿');
    await dock.getByLabel('剪辑指令').fill('根据旁白生成字幕');
    await dock.getByLabel('生成方案').click();
    await expect(dock.locator('.assist-script,[role=alert]')).toBeVisible({timeout:70000});
    const lines=await dock.locator('.assist-script input').evaluateAll(items=>items.map(el=>(el as HTMLInputElement).value));
    expect(lines).toHaveLength(2);
    expect(lines.join(' ')).toMatch(/welcome/i);
    expect(lines.join(' ')).toMatch(/thank/i);
    if(process.env.EASYSHOT_CAPTURE_DIR)await dock.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/speech-draft.png'});
    await dock.getByText('应用方案',{exact:true}).click();
    await expect(page.locator('.studio-audio-track.voiceover .studio-audio-clip')).toHaveCount(2);
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const info=await page.evaluate(async id=>{
      const result=await window.easyshot.recordingProject(id);
      if(!result.ok||!result.value)throw Error();
      const timeline=result.value.edit.timeline!;
      const out=await window.easyshot.exportRecordingTimeline(id,timeline,result.value.revision,'mp4');
      if(!out.ok)throw Error(out.error);
      return {segments:timeline.segments,parts:timeline.audio!.voiceoverParts,texts:timeline.texts?.map(l=>[l.start,l.end,l.text])};
    },clip.id);
    expect(info.texts).toHaveLength(2);
    expect(info.segments).toHaveLength(2);
    expect(info.parts?.[1].start).toBe(info.segments[0].end);
    expect(Number(info.texts![1][0])).toBeGreaterThanOrEqual(info.parts![1].start);
    expect(info.segments[1].start-info.segments[0].end).toBeGreaterThan(1800);
    if(process.env.EASYSHOT_CAPTURE_DIR)await copyFile(output,process.env.EASYSHOT_CAPTURE_DIR+'/speech-export.mp4');
  }finally{await finish(app,root);await rm(output,{force:true});}
});

test('changing analysis source transcribes only the chosen track',async()=>{
  test.skip(!process.env.EASYSHOT_TEST_RAIL_VIDEO||!process.env.EASYSHOT_TEST_SPOKEN_WAV);
  test.setTimeout(150000);
  const {app,page,root}=await setup();
  try{
    const clip=await page.evaluate(async bytes=>{
      const begin=await window.easyshot.beginRecordingProject({width:1280,height:720,fps:15,effects:{camera:false,cameraCorner:'right',clicks:false,shortcuts:false,zoom:false}});
      if(!begin.ok)throw Error(begin.error);
      for(const role of ['master','screen'] as const)await window.easyshot.appendRecordingAsset(begin.value,role,new Uint8Array(bytes));
      const end=await window.easyshot.finishRecordingProject(begin.value,12000,[]);
      if(!end.ok)throw Error(end.error);
      return end.value;
    },Array.from(await readFile(process.env.EASYSHOT_TEST_RAIL_VIDEO!)));
    await app.evaluate(({dialog},input)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[input]});},process.env.EASYSHOT_TEST_SPOKEN_WAV!);
    await openRecorder(page,clip.id);
    await page.locator('[data-studio-tab=voice]').click();
    await page.getByRole('button',{name:'导入录音',exact:true}).click();
    await expect(page.locator('.studio-audio-track.voiceover')).toBeVisible();
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const dock=page.locator('.studio-assist');
    const selector=dock.getByLabel('分析音轨');
    await expect(selector).toHaveValue('original');
    for(const lane of ['original','voiceover']){
      await selector.selectOption(lane);
      await dock.getByRole('button',{name:/字幕.*Whisper/}).click({timeout:5000});
      await expect(dock.locator('.assist-script input').first()).toBeVisible({timeout:50000});
      const script=await dock.locator('.assist-script input').evaluateAll(items=>items.map(el=>(el as HTMLInputElement).value).join(' '));
      console.log(lane,script);
      expect(script).toMatch(lane==='original'?/station/i:/welcome/i);
      expect(script).not.toMatch(lane==='original'?/welcome/i:/station/i);
      await dock.getByText('新指令',{exact:true}).click();
    }
  }finally{await finish(app,root);}
});
