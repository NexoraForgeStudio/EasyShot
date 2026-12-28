import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test('API is opt-in, sends text only and returns an editable plan',async()=>{
  const {app,page,root}=await setup();
  const requests:string[]=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req) body+=chunk;
    requests.push(req.url+' '+req.headers.authorization+' '+body);
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({actions:[{kind:'speed',speed:1.5}]})}}]}));
  });
  try{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const address=server.address();
    if(!address||typeof address==='string') throw Error();
    const clip=await seedTimelineRecording(page,{audio:false});
    await openRecorder(page,clip.id);
    await page.getByRole('button',{name:'AI 剪辑',exact:true}).click();
    const tool=page.locator('.studio-assist');
    await tool.getByLabel('本地模型').click();
    await tool.getByText('剪辑指令 API',{exact:true}).click();
    await tool.getByLabel('Base URL').fill('http://127.0.0.1:'+address.port+'/v1');
    await tool.getByLabel('模型 ID').fill('test-model');
    await tool.getByLabel('API Key').fill('dummy');
    await tool.getByText('保存本次配置').click();
    await tool.getByLabel('本地模型').click();
    expect(requests).toHaveLength(0);
    await tool.getByLabel('剪辑模型').selectOption('@api');
    await tool.locator('textarea').fill('加速到1.5倍');
    await tool.getByLabel('生成方案').click();
    await expect(tool.locator('.assist-summary')).toContainText('1.5×');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('/v1/chat/completions Bearer dummy');
    expect(requests[0]).toContain('加速到1.5倍');
    expect(requests[0]).not.toContain(clip.id);
  } finally {server.close();await finish(app,root);}
});

test('voice and clone controls are visible without a model installation',async()=>{
  const {app,page,root}=await setup();
  try {
    const clip=await seedTimelineRecording(page,{audio:false});
    await openRecorder(page,clip.id);
    await page.locator('[data-studio-tab=audio]').click();
    await page.getByText('文字转语音与离线克隆',{exact:true}).click();
    const panel=page.locator('.studio-panel');
    await expect(panel.getByLabel('选择音色')).toBeVisible();
    const languages=panel.getByLabel('语言和地区');
    const voice=panel.getByLabel('选择音色');
    await languages.selectOption('en-US');
    await voice.selectOption('en-US-GuyNeural');
    await languages.selectOption('ja-JP');
    await expect(voice).toHaveValue(/^ja-JP-/);
    await languages.selectOption('en-US');
    await expect(voice).toHaveValue('en-US-GuyNeural');
    await expect(panel.getByText(/按字幕配音/)).toHaveCount(0);
    await panel.getByText('其他语音服务').click();
    await expect(panel.getByLabel('配音来源')).not.toContainText('导入');
    await panel.getByText('其他语音服务').click();
    await app.evaluate(({dialog})=>{
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]});
      dialog.showMessageBox=async()=>({response:0,checkboxChecked:false});
    });
    await panel.getByRole('button',{name:'导入录音'}).click();
    await panel.getByText('试听音色').click();
    await expect(panel.getByText('试听音色')).toBeEnabled();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await panel.getByRole('button',{name:'离线克隆',exact:true}).click();
    await expect(panel.getByLabel('参考录音原文')).toBeVisible();
    await expect(panel).not.toContainText('系统语音');
    if(process.env.EASYSHOT_CAPTURE_DIR)await panel.screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/clone.png'});
  }finally{await finish(app,root);}
});

test('download link reaches the browser boundary and rejects invalid schemes',async()=>{
  const {app,page,root}=await setup();
  try {
    await app.evaluate(({shell})=>{
      shell.openExternal=async url=>{if(url!=='https://ollama.com/download') throw Error('Unexpected link');};
    });
    const results=await page.evaluate(async()=>[
      (await window.easyshot.openExternal('https://ollama.com/download')).ok,
      (await window.easyshot.openExternal('file:///tmp')).ok,
    ]);
    expect(results).toEqual([true,false]);
  }finally{await finish(app,root);}
});
