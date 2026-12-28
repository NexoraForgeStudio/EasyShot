import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('review renders and repairs invisible footage before applying', async()=>{
  test.skip(!process.env.EASYSHOT_STORY_FIXTURE,'Requires three color scenes and local qwen2.5vl');
  test.setTimeout(150000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_STORY_FIXTURE!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await page.evaluate(async id=>{
      const project=await window.easyshot.recordingProject(id);
      if(!project.ok||!project.value) throw Error('missing fixture');
      const {edit,revision}=project.value;
      const saved=await window.easyshot.saveRecordingEdit(id,{...edit,timeline:{
        source:'master',segments:[edit.trim],camera:{visible:false,x:0,y:0,width:.2,height:.2},
        cursor:{visible:false,clicks:false,size:20,color:'#ffffff'},
        adjust:{opacity:0,brightness:0,contrast:0,saturation:0,hue:0}
      }},revision);
      if(!saved.ok) throw Error(saved.error);
    },id);
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill('审片');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary')).toContainText('已复检 · 恢复画面',{timeout:120000});
    await panel.getByText('应用方案').click();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const opacity=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      return r.ok?r.value?.edit.timeline?.adjust?.opacity:null;
    },id);
    expect(opacity).toBe(100);
  }finally{await finish(app,root);}
});
