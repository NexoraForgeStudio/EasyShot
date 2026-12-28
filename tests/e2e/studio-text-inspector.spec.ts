import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test('caption styles sync independently of titles, undo in one step and export',async()=>{
  const {app,page,root}=await setup();
  const file=root+'-caption.mp4';
  try {
    const clip=await seedTimelineRecording(page,{audio:false});
    await page.evaluate(async id=>{
      const result=await window.easyshot.recordingProject(id);
      if(!result.ok || !result.value) throw Error('No project');
      const project=result.value;
      const style={x:.5,y:.85,font:'sans' as const,size:16,opacity:100,italic:false,weight:'bold' as const,align:'center' as const,color:'#ffffff',background:'#000000'};
      const texts=[{...style,id:'asr_0',text:'Morning',start:0,end:900},{...style,id:'asr_1',text:'Evening',start:900,end:1800},{...style,id:'title',text:'Title',start:1800,end:2400}];
      const timeline={source:'master' as const,segments:[{start:0,end:project.durationMs}],camera:{visible:false,x:0,y:0,width:.2,height:.2},cursor:{visible:false,clicks:false,size:20,color:'#ffffff'},texts};
      const saved=await window.easyshot.saveRecordingEdit(id,{...project.edit,timeline},project.revision);
      if(!saved.ok) throw Error(saved.error);
    },clip.id);
    await openRecorder(page,clip.id);
    const select=(id:string)=>page.locator('[data-layer-id="'+id+'"]').click({timeout:5000});
    await select('asr_0');
    const panel=page.locator('.studio-panel');
    const field=(name:string)=>panel.getByLabel(name,{exact:true});
    await field('图层字体').selectOption('serif');
    await field('图层字号').fill('22');
    await field('图层文字颜色').fill('#ffdb61');
    await field('描边').check();
    await field('描边颜色').fill('#42184b');
    await field('描边宽度').fill('2');
    await field('背景不透明度').fill('50');
    await panel.getByRole('button',{name:'正中',exact:true}).click();
    await panel.getByRole('button',{name:/应用到所有字幕/}).click();
    await select('asr_1');
    await expect(field('文字内容')).toHaveValue('Evening');
    await expect(field('图层字号')).toHaveValue('22');
    await page.getByLabel('撤销编辑',{exact:true}).click();
    await expect(field('图层字号')).toHaveValue('16');
    await page.getByLabel('重做编辑',{exact:true}).click();
    await expect(field('图层字号')).toHaveValue('22');
    await expect(field('描边宽度')).toHaveValue('2');
    await expect(field('位置 Y')).toHaveValue('50');
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    const texts=await page.evaluate(async id=>{
      const result=await window.easyshot.recordingProject(id);
      if(!result.ok || !result.value?.edit.timeline) throw Error('No timeline');
      const timeline=result.value.edit.timeline;
      const out=await window.easyshot.exportRecordingTimeline(id,timeline,result.value.revision,'mp4');
      if(!out.ok) throw Error(out.error);
      return timeline.texts!;
    },clip.id);
    for(const item of texts.slice(0,2)) expect(item).toMatchObject({font:'serif',size:22,outline:{width:2,color:'#42184b'},backgroundOpacity:50,y:.5,color:'#ffdb61'});
    expect(texts.map(({text,start,end})=>[text,start,end])).toEqual([['Morning',0,900],['Evening',900,1800],['Title',1800,2400]]);
    expect(texts[2]).toMatchObject({size:16,font:'sans',color:'#ffffff',y:.85});
    expect(texts[2].outline).toBeUndefined();
    if(process.env.EASYSHOT_CAPTURE_DIR){
      await page.mouse.move(10,20);
      await page.waitForTimeout(450);
      await page.locator('.studio-shell').screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/text-studio.png'});
      await (await import('node:fs/promises')).copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/text-export.mp4');
    }
  } finally { await finish(app,root);await rm(file,{force:true}); }
});
