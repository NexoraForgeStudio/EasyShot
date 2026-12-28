import { test, expect } from '@playwright/test';
import { setup, finish } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';
import { resolve } from 'node:path';

test('matching defaults to cancel and narration only offers authorized audio import', async () => {
  const {app,page,root}=await setup();
  try {
    const clip=await seedTimelineRecording(page,{audio:false,camera:false,events:false,spatial:false});
    await app.evaluate(({dialog},file)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
      const responses=[0,1,0];
      dialog.showMessageBox=async(...args)=>{
        const options=args[args.length-1] as Electron.MessageBoxOptions;
        if(options.defaultId!==0 || options.cancelId!==(responses.length===3?0:1)) throw Error('Unexpected consent defaults');
        return {response:responses.shift()!,checkboxChecked:false};
      };
    },resolve('tests/fixtures/music-tone.mp3'));
    const denied=await page.evaluate(id=>window.easyshot.studioIdentity(id,[{member:0,start:0,end:800}],'auto','master'),clip.id);
    expect(denied).toMatchObject({ok:false,error:expect.stringContaining('已取消人物匹配')});
    const voice=()=>page.evaluate(id=>window.easyshot.studioSound(id,'Test'),clip.id);
    expect(await voice()).toMatchObject({ok:false,error:expect.stringContaining('已取消旁白')});
    expect(await voice()).toMatchObject({ok:true,value:{durationMs:expect.any(Number)}});
  } finally {await finish(app,root);}
});
