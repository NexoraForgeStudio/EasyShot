import {test,expect} from '@playwright/test';
import {setup,finish,openRecorder} from './annotation-fixture';
import {seedTimelineRecording} from './recording-timeline-fixture';

for(const scenario of ['missing','continuous','pause'] as const){
  test('AI trim pauses: '+scenario,async()=>{
    const {app,page,root}=await setup();
    try {
      if(scenario==='missing') await seedTimelineRecording(page,{audio:false});
      const clip=await seedTimelineRecording(page,{audio:scenario!=='missing',pauseAudio:scenario==='pause'});
      await openRecorder(page,clip.id);
      await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
      const dock=page.locator('.studio-assist');
      const trim=dock.getByRole('button',{name:/精简停顿/});
      const capture=async(name:string)=>{
        if(process.env.EASYSHOT_CAPTURE_DIR)await dock.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/'+name+'.png'});
      };
      await expect(dock.locator('.assist-clip-list')).toHaveCount(0);
      if(scenario==='missing'){
        await expect(trim).toBeDisabled();
        await expect(trim).toContainText('这段视频没有原声音轨');
        await capture('missing');
        await dock.getByRole('button',{name:'添加素材'}).click({timeout:5000});
        await expect(dock.locator('.assist-clip-list input').first()).toBeVisible();
        await dock.locator('.assist-clip-list input').first().check();
        await capture('picker');
        await dock.getByText('确认选择').click();
        await expect(dock.locator('.assist-clip-picker')).toHaveCount(0);
        await dock.locator('.assist-attach').click();
        await expect(dock.locator('.assist-clip-list input').first()).toBeChecked();
        await page.keyboard.press('Escape');
        await expect(dock.locator('.assist-clip-picker')).toHaveCount(0);
        await expect(dock).toBeVisible();
      }else{
        await expect(trim).toBeEnabled();
        await trim.click();
        if(scenario==='pause')await expect(dock.locator('.assist-summary')).toContainText('精简停顿');
        else await expect(dock.locator('.assist-note')).toContainText('0.8');
        await capture(scenario);
        if(scenario==='pause'){
          await dock.getByText('应用方案',{exact:true}).click();
          await expect(page.locator('.studio-filmstrip .studio-clip-time')).toHaveCount(2);
          await page.getByRole('button',{name:'撤销编辑'}).click();
          await expect(page.locator('.studio-filmstrip .studio-clip-time')).toHaveCount(1);
        }
      }
      await expect(dock.getByRole('alert')).toHaveCount(0);
    }finally{await finish(app,root);}
  });
}
