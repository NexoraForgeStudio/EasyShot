import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test('assistant previews a draft and applies it as one undoable edit', async () => {
  const {app,page,root} = await setup();
  try {
    const clip = await seedTimelineRecording(page,{audio:true});
    await openRecorder(page,clip.id);
    const tool = page.locator('.studio-assist');
    const undo = page.getByLabel('撤销编辑',{exact:true});
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    if (process.env.EASYSHOT_TEST_MODEL) {
      await tool.locator('select').selectOption(process.env.EASYSHOT_TEST_MODEL);
      await tool.locator('textarea').fill('帮我把整段视频加速到1.5倍，并把原声静音');
      await tool.getByLabel('生成方案').click();
      await expect(tool.locator('.assist-summary')).toContainText('静音',{timeout:40000});
    } else await tool.getByText('1.5×').click();
    await expect(tool.locator('.assist-summary')).toContainText('1.5×');
    if (process.env.EASYSHOT_CAPTURE_DIR) await tool.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/assistant.png'});
    await expect(undo).toBeDisabled();
    await tool.getByText('预览',{exact:true}).click();
    await page.getByLabel('关闭时间线预览',{exact:true}).click();
    await tool.getByText('应用方案').click();
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect(undo).toBeDisabled();
  } finally {await finish(app,root);}
});

test('model manager detects existing local weights, rejects unknown downloads and selects a model',async()=>{
  test.skip(!process.env.EASYSHOT_TEST_MODEL,'Requires local Ollama with Qwen and Whisper');
  const {app,page,root}=await setup();
  try{
    const clip=await seedTimelineRecording(page,{audio:false});
    await openRecorder(page,clip.id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const tool=page.locator('.studio-assist');
    await tool.getByLabel('本地模型').click();
    await expect(tool.getByLabel('whisper:base')).toBeVisible();
    if(process.env.EASYSHOT_CAPTURE_DIR) await tool.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/models.png'});
    await tool.getByLabel('qwen2.5:7b').click();
    await expect(tool.locator('select')).toHaveValue('qwen2.5:7b');
    const checks=await page.evaluate(async()=>[
      (await window.easyshot.installModel('unknown')).ok,
      (await window.easyshot.installModel('whisper:base')).ok,
      (await window.easyshot.installModel('qwen2.5:7b')).ok,
    ]);
    expect(checks).toEqual([false,true,true]);
  }finally{await finish(app,root);}
});

test('AI settings share the chosen local model with the editor', async () => {
  const {app,page,root}=await setup();
  try {
    const clip=await seedTimelineRecording(page,{audio:false});
    await page.keyboard.press(process.platform==='darwin'?'Meta+,':'Control+,');
    await page.getByRole('tab',{name:'AI 模型'}).click();
    await expect(page.locator('.studio-model-list > div')).toHaveCount(3);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.locator('.settings-dialog').screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/model-settings.png'});
    const selected = process.env.EASYSHOT_TEST_MODEL;
    if (selected) await page.getByLabel('默认剪辑模型').selectOption(selected);
    await page.getByRole('button',{name:'关闭设置', exact:true}).click();
    await openRecorder(page,clip.id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    if (selected) await expect(page.locator('.studio-assist select')).toHaveValue(selected);
    await page.getByRole('button',{name:'本地模型',exact:true}).click();
    await expect(page.locator('.studio-assist .studio-model-list > div')).toHaveCount(3);
  } finally {await finish(app,root);}
});

test('AI dock opens on demand and keeps local shortcuts working without Ollama', async () => {
  const {app,page,root}=await setup();
  try {
    await app.evaluate(({ipcMain})=>{
      ipcMain.removeHandler('easyshot:studio-models');
      ipcMain.handle('easyshot:studio-models',()=>({ok:true,value:[]}));
    });
    const clip=await seedTimelineRecording(page,{audio:false});
    await openRecorder(page,clip.id);
    const dock=page.locator('.studio-assist');
    const toggle=page.getByRole('button',{name:'AI 剪辑',exact:true});
    await expect(dock).toBeHidden();
    await toggle.click();
    await expect(dock.locator('.assist-offline')).toBeVisible();
    await expect(page.locator('.studio-panel')).toBeHidden();
    const stage=await page.locator('.studio-stage').boundingBox();
    expect((await dock.boundingBox())!.x).toBeGreaterThanOrEqual(stage!.x + stage!.width - 1);
    await expect(dock.getByText('分析画面',{exact:true})).toBeDisabled();
    await dock.locator('textarea').fill('测试');
    await expect(dock.getByLabel('生成方案')).toBeDisabled();
    await dock.getByRole('button',{name:'关闭',exact:true}).click();
    await expect(page.locator('.studio-panel')).toBeVisible();
    await toggle.click();
    await expect(dock.locator('textarea')).toHaveValue('测试');
    await dock.getByText('1.5×',{exact:true}).click();
    await expect(dock.locator('.assist-summary')).toContainText('1.5×');
    await dock.getByText('新指令',{exact:true}).click();
    await expect(dock.locator('textarea')).toHaveValue('');
  } finally { await finish(app,root); }
});

test('follow-ups revise the chosen version without committing intermediate edits',async()=>{
  test.setTimeout(180000);
  const {app,page,root}=await setup();
  try{
    const live=process.env.EASYSHOT_TEST_MODEL;
    if(!live) await app.evaluate(({ipcMain})=>{
      ipcMain.removeHandler('easyshot:studio-models');
      ipcMain.handle('easyshot:studio-models',()=>({ok:true,value:['local']}));
      ipcMain.removeHandler('easyshot:studio-plan');
      ipcMain.handle('easyshot:studio-plan',(_,model,text,context)=>{
        if(context.speed!==1.5 || !context.previous) return {ok:false,error:'missing context'};
        if(text.includes('静音')) return {ok:true,value:[{kind:'mute'}]};
        if(text.includes('2')) return {ok:true,value:[{kind:'speed',speed:2}]};
        return {ok:true,value:[{kind:'unsupported'}]};
      });
    });
    const clip=await seedTimelineRecording(page,{audio:true});
    await openRecorder(page,clip.id);
    const panel=page.locator('.studio-assist');
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    await panel.locator('select').selectOption(live || 'local');
    const submit=async(text:string)=>{
      await panel.locator('textarea').fill(text);
      await panel.getByLabel('生成方案').click();
      await expect(panel.locator('.assist-summary,[role=alert]')).toBeVisible({timeout:70000});
    };
    const version=(id:number)=>panel.getByRole('button',{name:'V'+id,exact:true});
    await panel.getByText('1.5×',{exact:true}).click();
    await expect(version(1)).toBeVisible();
    await submit('再把原声静音');
    await expect(panel.locator('.assist-summary')).toContainText('静音');
    await expect(panel.locator('footer')).toContainText('1.7s');
    await submit('把速度改为2倍');
    await expect(panel.locator('.assist-summary')).toContainText('2×');
    await expect(panel.locator('footer')).toContainText('1.3s');
    if (process.env.EASYSHOT_CAPTURE_DIR) await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/rounds.png'});
    const undo=page.getByLabel('撤销编辑',{exact:true});
    await expect(undo).toBeDisabled();
    await version(1).click();
    await submit('改为2倍速');
    await expect(panel.locator('.assist-base')).toContainText('V1');
    await expect(version(4)).toBeVisible();
    if(!live){
      await submit('不可用的指令');
      await expect(panel.getByRole('alert')).toBeVisible();
    }
    await version(3).click();
    await panel.getByText('应用方案',{exact:true}).click();
    await expect(undo).toBeEnabled();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const tl=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      return r.ok && r.value?.edit.timeline;
    },clip.id);
    expect(tl).toMatchObject({speed:2,track:{muted:true}});
  }finally{await finish(app,root);}
});

test('start local Ollama from the offline panel and generate an edit with cached weights',async()=>{
  test.skip(!process.env.EASYSHOT_TEST_START,'Requires a stopped local Ollama with Qwen');
  test.setTimeout(100000);
  const {app,page,root}=await setup();
  try {
    const clip=await seedTimelineRecording(page,{audio:true});
    await openRecorder(page,clip.id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const tool=page.locator('.studio-assist');
    await tool.getByLabel('本地模型').click();
    await tool.getByText('启动 Ollama',{exact:true}).click();
    await expect(tool.getByText('Ollama 已连接')).toBeVisible({timeout:15000});
    await expect(tool.getByLabel('qwen2.5vl:7b')).toBeVisible();
    await tool.getByLabel('qwen2.5:7b').click();
    await tool.locator('textarea').fill('帮我把整段视频加速到1.5倍，并把原声静音');
    await tool.getByLabel('生成方案').click();
    await expect(tool.locator('.assist-summary')).toContainText('静音',{timeout:65000});
    await expect(tool.locator('.assist-summary')).toContainText('1.5×');
  } finally {await finish(app,root);}
});
