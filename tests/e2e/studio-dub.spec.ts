import { test, expect } from '@playwright/test';
import { ffmpeg } from '../fixtures/media-engine';
import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test('voice library and AI dub captions with a gap, ignoring titles',async()=>{
  test.setTimeout(120000);
  test.skip(!process.env.EASYSHOT_TEST_EDGE,'Requires the optional Edge runtime and network');
  const {app,page,root}=await setup();
  const file=root+'-caption.mp4';
  try {
    const clip=await seedTimelineRecording(page,{audio:false});
    await page.evaluate(async id=>{
      const result=await window.easyshot.recordingProject(id);
      if(!result.ok || !result.value) throw Error('No project');
      const project=result.value;
      const style={x:.5,y:.85,font:'sans' as const,size:16,opacity:100,italic:false,weight:'bold' as const,align:'center' as const,color:'#ffffff',background:'#000000'};
      const texts=[{...style,id:'asr_0',text:'你好',start:0,end:900},{...style,id:'asr_1',text:'再见',start:1400,end:2400},{...style,id:'title',text:'Title',start:900,end:1400}];
      const timeline={source:'master' as const,segments:[{start:0,end:project.durationMs}],camera:{visible:false,x:0,y:0,width:.2,height:.2},cursor:{visible:false,clicks:false,size:20,color:'#ffffff'},texts};
      const saved=await window.easyshot.saveRecordingEdit(id,{...project.edit,timeline},project.revision);
      if(!saved.ok) throw Error(saved.error);
    },clip.id);
    await openRecorder(page,clip.id);
    await app.evaluate(({dialog},path)=>{
      dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});
      dialog.showSaveDialog=async()=>({canceled:false,filePath:path});
    },file);
    await page.locator('[data-studio-tab=voice]').click();
    await expect(page.getByText('声音库',{exact:true})).toBeVisible();
    const library=page.locator('.studio-kit .voice-library');

    await library.getByLabel('选择音色').selectOption('zh-CN-XiaoxiaoNeural');
    await library.getByLabel('语速').fill('1.1');
    await library.getByLabel('朗读文本').fill('你好');
    await library.getByText('试听音色').click();
    await expect(library.getByText('停止试听')).toBeVisible({timeout:30000});
    await library.getByText('停止试听').click();
    await expect(library.getByRole('alert')).toHaveCount(0);
    if(process.env.EASYSHOT_CAPTURE_DIR)await page.locator('.studio-panel').screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/library.png'});
    await library.getByText(/按字幕配音/).click();
    const clips=page.locator('.studio-audio-track.voiceover .studio-audio-clip');
    await expect(clips).toHaveCount(2,{timeout:30000});
    await page.getByLabel('撤销编辑',{exact:true}).click();
    await expect(clips).toHaveCount(0);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const tool=page.locator('.studio-assist');
    await tool.locator('textarea').fill('用云希'+'按字幕配音，语速1.2倍');
    await tool.getByLabel('生成方案').click();
    await expect(tool.locator('.assist-summary')).toContainText('按字幕配音',{timeout:30000});
    await tool.getByLabel('剪辑指令').fill('语速改成1.1倍');
    await tool.getByLabel('生成方案').click();
    await expect(tool.locator('.assist-summary')).toContainText('1.1×',{timeout:30000});
    await tool.getByText('应用方案',{exact:true}).click();
    await expect(clips).toHaveCount(2);
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const parts=await page.evaluate(async id=>{
      const result=await window.easyshot.recordingProject(id);
      if(!result.ok||!result.value)throw Error();
      const timeline=result.value.edit.timeline!;
      const out=await window.easyshot.exportRecordingTimeline(id,timeline,result.value.revision,'mp4');
      if(!out.ok) throw Error(out.error);
      return timeline.audio!.voiceoverParts!;
    },clip.id);
    expect(parts.map(p=>[p.start,p.duration,p.offset])).toEqual([[0,900,0],[1400,1000,900]]);
    const wav=execFileSync(ffmpeg,['-v','error','-i',file,'-vn','-ac','1','-ar','24000','-c:a','pcm_s16le','-f','wav','pipe:1']);
    const start=wav.indexOf('data')+8;
    function peak(a:number,b:number){
      let max=0;
      for(let i=start+a*48;i<start+b*48;i+=2) max=Math.max(max,Math.abs(wav.readInt16LE(i)));
      return max;
    }
    expect(peak(0,900)).toBeGreaterThan(200);
    expect(peak(950,1350)).toBeLessThan(100);
    expect(peak(1400,2400)).toBeGreaterThan(200);
    if(process.env.EASYSHOT_CAPTURE_DIR)await (await import('node:fs/promises')).copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/dub.mp4');
  }finally{await finish(app,root);await rm(file,{force:true});}
});

test('AI opens offline clone controls, accepts a synthetic reference and previews locally',async()=>{
  test.skip(!process.env.EASYSHOT_TEST_REFERENCE);
  test.setTimeout(150000);
  const {app,page,root}=await setup();
  try{
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});});
    const clip=await seedTimelineRecording(page,{audio:false});
    await openRecorder(page,clip.id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const tool=page.locator('.studio-assist');
    await tool.getByLabel('剪辑指令').fill('克隆声音');
    await tool.getByLabel('生成方案').click();
    await tool.getByLabel('选择参考录音').setInputFiles(process.env.EASYSHOT_TEST_REFERENCE!);
    await expect(tool.getByText(/清除录音/)).toBeVisible();
    await tool.getByLabel('参考录音原文').fill('啊啊啊啊啊啊');
    await tool.getByLabel('剪辑指令').fill('试听克隆声音“你好，欢迎使用。”');
    await tool.getByLabel('生成方案').click();
    await expect(tool.getByLabel('剪辑指令')).toHaveValue('',{timeout:100000});
    await expect(tool.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('.studio-audio-track.voiceover')).toHaveCount(0);
  }finally{await finish(app,root);}
});
