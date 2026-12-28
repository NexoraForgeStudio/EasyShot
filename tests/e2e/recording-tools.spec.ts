import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { join } from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { decodedRecordingPixels, seedTimelineRecording } from './recording-timeline-fixture';

function wav() {
  const samples = 4 * 48000, bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length - 8, 4);bytes.write('WAVEfmt ', 8);bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);bytes.writeUInt16LE(1, 22);bytes.writeUInt32LE(48000, 24);bytes.writeUInt32LE(96000, 28);
  bytes.writeUInt16LE(2, 32);bytes.writeUInt16LE(16, 34);bytes.write('data', 36);bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) bytes.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 600 * i / 48000) * 6553), 44 + i * 2);
  return bytes;
}

test('studio tools add timed layers, save styles, copy a frame and analyze original audio', async () => {
  const { app, page, root } = await setup(), output = root + '.mp4';
  try {
    const clip = await seedTimelineRecording(page, { audio: true });
    await openRecorder(page, clip.id);
    await page.locator('[data-studio-tab=tools]').click();
    const tools = page.locator('.studio-kit');
    const click = (name: string) => tools.getByRole('button', { name, exact: true }).click();
    await expect.poll(() => page.locator('.studio-canvas video').first().evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(1);
    if (process.env.EASYSHOT_CAPTURE_DIR) await page.locator('.studio-panel').screenshot({ path: process.env.EASYSHOT_CAPTURE_DIR + '/kit.png' });
    await click('聚光灯');
    await expect(tools.locator('output')).toHaveText('已添加到元素轨道');
    await click('复制属性');
    await click('定格帧');
    await expect(tools.locator('output')).toHaveText('已添加到元素轨道');
    await click('粘贴属性');
    await expect(tools.locator('output')).toHaveText('已粘贴属性');
    await click('播放头截图');
    await expect(tools.locator('output')).toHaveText('已复制并存入截图库');
    await click('模板');
    await tools.getByPlaceholder('模板名称').fill('Demo');
    await click('保存');
    await click('Demo');
    await expect(tools.locator('output')).toHaveText('已应用模板');
    await page.locator('[data-studio-tab=audio]').click();
    await click('检测原声静音区间');
    await expect(tools.locator('output')).toHaveText('未检测到静音区间');
    const music = join(root, 'bed.wav');
    await writeFile(music, wav());
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, music);
    await expect(page.locator('.studio-audio-track')).toHaveCount(0);
    await page.getByRole('button',{name:'添加配乐'}).click();
    await expect(page.locator('.studio-audio-track.music')).toHaveCount(1);
    await page.getByLabel('撤销编辑',{exact:true}).click();
    await expect(page.locator('.studio-audio-track')).toHaveCount(0);
    await page.getByLabel('重做编辑',{exact:true}).click();
    await expect(page.locator('.studio-audio-track.music')).toHaveCount(1);
    await tools.getByLabel('配乐自动避让').click();
    await expect(tools.getByLabel('配乐自动避让')).toBeChecked();
    await page.getByLabel('保存时间线编辑', { exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    const rendered = await page.evaluate(async id => {
      const project = await window.easyshot.recordingProject(id);
      if (!project.ok || !project.value?.edit.timeline || project.value.version !== 39) throw Error('Missing v39 project');
      return window.easyshot.exportRecordingTimeline(id, project.value.edit.timeline, project.value.revision, 'mp4');
    }, clip.id);
    expect(rendered).toEqual({ ok: true, value: output });
    const decoded = await decodedRecordingPixels(page, output, 1.1, [[160,90]]);
    expect(decoded[0][0]).toBeGreaterThan(180);
  } finally { await finish(app, root); await rm(output, {force:true}); }
});

test('silence removal splits the main track and is undoable', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: true, pauseAudio: true });
    await openRecorder(page, clip.id);
    await page.locator('[data-studio-tab=tools]').click();
    const kit = page.locator('.studio-kit');
    await page.locator('[data-studio-tab=audio]').click();
    await kit.getByText('检测原声静音区间').click();
    await expect(kit.getByLabel('删除区间1')).toBeChecked();
    await kit.getByText('删除所选静音', { exact: false }).click();
    await expect(kit.getByLabel('删除区间1')).toHaveCount(0);
    await page.getByLabel('撤销编辑', { exact: true }).click();
    await expect(kit.getByLabel('删除区间1')).toBeChecked();
  } finally { await finish(app, root); }
});

test('restore a local draft after reload and undo it', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false });
    await openRecorder(page, clip.id);
    const reverse = page.getByRole('button', {name:'倒放主轨', exact:true});
    await reverse.click();
    await page.waitForFunction(id => !!localStorage.getItem('easyshot.timeline.' + id), clip.id);
    await app.evaluate(({dialog}) => { dialog.showMessageBoxSync = () => 1; });
    await page.reload();
    await page.locator('.home').waitFor();
    await openRecorder(page, clip.id);
    await page.getByText('恢复草稿', { exact: true }).click();
    await expect(reverse).toHaveAttribute('aria-pressed','true');
    await page.getByLabel('撤销编辑', {exact:true}).click();
    await expect(reverse).toHaveAttribute('aria-pressed','false');
    await reverse.click();
    await page.waitForFunction(id => !!localStorage.getItem('easyshot.timeline.' + id), clip.id);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name:'关闭编辑器', exact:true }).click();
    await expect(page.locator('.studio-shell')).toHaveCount(0);
    expect(await page.evaluate(id => localStorage.getItem('easyshot.timeline.' + id), clip.id)).toBeNull();
  } finally { await finish(app, root); }
});

test('studio assets persist local background, rasterized sticker and type',async()=>{
  const {app,page,root}=await setup();
  try {
    const clip=await seedTimelineRecording(page,{audio:false});
    await openRecorder(page,clip.id);
    await page.locator('[data-studio-tab=tools]').click();
    const tools=page.locator('.studio-kit');
    await tools.getByRole('button',{name:'素材',exact:true}).click();
    if(process.env.EASYSHOT_CAPTURE_DIR) await page.locator('.studio-panel').screenshot({path:process.env.EASYSHOT_CAPTURE_DIR+'/assets.png'});
    for(const name of ['背景 1','贴纸 3','mono']) await tools.getByRole('button',{name,exact:true}).click();
    await page.getByLabel('保存时间线编辑',{exact:true}).click();
    await expect(page.getByText(/时间线和图层设置已保存/)).toBeVisible();
    const tl=await page.evaluate(async id=>{
      const r=await window.easyshot.recordingProject(id);
      return r.ok&&r.value?.edit.timeline;
    },clip.id);
    expect(tl).toMatchObject({composition:{frame:{background:'gradient'}},elements:[{image:{name:'Phosphor 3'}}],texts:[{font:'mono'}]});
  }finally{await finish(app,root);}
});
