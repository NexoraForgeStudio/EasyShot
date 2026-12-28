import { test,expect } from '@playwright/test';
import { setup,finish,openRecorder,backToLibrary } from './annotation-fixture';

test('semantic lookup returns disjoint street scenes and reranks the same index', async()=>{
  test.skip(!process.env.EASYSHOT_SCENES,'Requires street, office, toys, street video and local qwen2.5vl');
  test.setTimeout(300000);
  const {app,page,root}=await setup();
  try {
    await backToLibrary(page);
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_SCENES!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error(JSON.stringify(result));
      return result.value.id;
    });
    await openRecorder(page,id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const panel=page.locator('.studio-assist');
    await panel.locator('select').selectOption('qwen2.5vl:7b');
    const search=async(query:string)=>{
      await panel.locator('textarea').fill(query);
      await panel.getByLabel('生成方案').click();
      await expect(panel.locator('.assist-shots,[role=alert]')).toBeVisible({timeout:150000});
      console.log(await panel.innerText());
      return panel.locator('.assist-shots button').evaluateAll(items=>items.map(item=>parseFloat(item.title.split(' · ').at(-1)!)));
    };
    const streets=await search('找到室外的道路');
    expect(streets.some(t=>t<3)).toBe(true);
    expect(streets.some(t=>t>=9)).toBe(true);
    expect(streets.every(t=>t<3||t>=9)).toBe(true);
    const desk=await search('搜索电脑');
    expect(desk.some(t=>t>=3&&t<6)).toBe(true);
  }finally{await finish(app,root);}
});
