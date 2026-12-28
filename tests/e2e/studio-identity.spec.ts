import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

for(const crossing of [false,true]) test(crossing?'the editor follows the right shopper through the real crossing':'real occlusion, crossing and outfit change survive the desktop identity workflow', async()=>{
  test.skip(!process.env.EASYSHOT_GENUINE,'Requires moving subject and local qwen2.5vl');
  test.setTimeout(540000);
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
    let source=process.env.EASYSHOT_GENUINE!;
    if(crossing){
      const {execFileSync}=await import('node:child_process');
      const {join}=await import('node:path');
      const clip=join(root,'crossing.mp4');
      execFileSync('ffmpeg',['-v','error','-ss','35','-i',source,'-t','11','-an','-c:v','libx264','-preset','veryfast',clip]);
      source=clip;
    }
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},source);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    await panel.locator('textarea').fill(crossing?'交叉跟踪右侧背影':'跟拍同一人，换装后保持身份');
    await panel.getByLabel('生成方案').click();
    await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:400000});
    console.log(await panel.innerText());
    await expect(panel.locator('.assist-summary')).toContainText('人物跟踪');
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
      return tl.composition!.zooms.filter(z=>z.subject);
    },id);
    console.log(path.map(p=>[p.start,p.end]));
    const fs=await import('node:fs/promises');
    if(crossing){
      const points=path.flatMap(z=>z.subject!);
      expect(points.length).toBeGreaterThan(25);
      expect(points[0].x).toBeGreaterThan(.68);
      expect(points.at(-1)!.x).toBeLessThan(.56);
      if(process.env.EASYSHOT_CAPTURE_DIR) await fs.copyFile(file,process.env.EASYSHOT_CAPTURE_DIR+'/crossing.mp4');
      await fs.rm(file);
      return;
    }
    expect(path.some(p=>p.start<1500&&p.end>12000)).toBe(true);
    expect(path.some(p=>p.start>129000&&p.end>143000)).toBe(true);
    expect(path.every(p=>p.end<16000||p.start>129000)).toBe(true);

    await fs.rm(file);
    const get=async(start:number,end:number,mode:string)=>page.evaluate(async({id,start,end,mode})=>{
      const r=await window.easyshot.studioIdentity(id,[{member:0,start,end}],mode,'master');
      if(!r.ok) throw Error(r.error);
      return r.value[0];
    },{id,start,end,mode});
    const across=async(mode:string,clips:number[][])=>page.evaluate(async({id,mode,clips})=>{
      const r=await window.easyshot.studioIdentity(id,clips.map(([start,end])=>({member:0,start,end})),mode,'master');
      if(!r.ok) throw Error(r.error);
      return r.value;
    },{id,mode,clips});
    const [before,absent,afterCut]=await across('bodyright',[[35000,38000],[105000,108000],[42500,46000]]);
    console.log('rear reacquisition',before.length,absent.length,afterCut.length);
    expect(before.length).toBeGreaterThan(7);
    expect(absent).toHaveLength(0);
    expect(afterCut.length).toBeGreaterThan(6);
    expect(afterCut.every(([,x])=>x>.45&&x<.55)).toBe(true);
    const [suit,shop,shirt]=await across('hybridauto',[[0,3000],[35000,39000],[130000,134000]]);
    expect(suit.length).toBeGreaterThan(7);
    expect(shop).toHaveLength(0);
    expect(shirt.length).toBeGreaterThan(9);
    const body=await get(35000,46000,'bodyleft');
    const other=await get(35000,46000,'bodyright');
    // At 20s the yellow shirt is left of teal. At 28s teal has passed in front.
    expect(other[0][1]).toBeGreaterThan(body[0][1]+.09);
    const after=(path:number[][])=>path.find(([t])=>t>.68)![1];
    expect(after(other)).toBeLessThan(after(body)-.05);
    expect(body.some(([t])=>t>.37&&t<.52)).toBe(false);
    const book=await get(75000,105000,'auto');
    console.log('body',body.length,'book',book.length);
    expect(body.filter(([t])=>t<.25).length).toBeGreaterThan(5);
    expect(body.filter(([t])=>t>.7).length).toBeGreaterThan(5);
    expect(body.every(([,x])=>x>.49&&x<.67)).toBe(true);
    expect(book.filter(([t])=>t<.3).length).toBeGreaterThan(5);
    expect(book.filter(([t])=>t>.65).length).toBeGreaterThan(5);
    expect(book.some(([t])=>t>.52&&t<.68)).toBe(false);
    expect(book.every(([,x])=>x>.34&&x<.63)).toBe(true);
  }finally{await finish(app,root);}
});
