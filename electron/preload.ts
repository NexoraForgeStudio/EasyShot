import { contextBridge, ipcRenderer } from 'electron';
import type { AppearanceState, DesktopAPI, HistoryPanelAction, LocaleState } from '../src/shared/model.js';
import type { UpdateState } from '../src/shared/updates.js';

// Pack both candidates in each image. Some local multimodal templates
// silently drop the second attachment. Reverse sides for the second vote.
async function comparisonSheets(frames:string[]){
  if(frames.length!==2||frames.some(f=>f.length>250000)) throw Error('Invalid review images');
  const images=await Promise.all(frames.map(async data=>{
    const image=new Image();
    image.src='data:image/jpeg;base64,'+data;
    await image.decode();
    return image;
  }));
  const canvas=document.createElement('canvas');
  const width=480,height=Math.min(1080,Math.round(width*images[0].height/images[0].width));
  canvas.width=2*width+12;canvas.height=height;
  const ctx=canvas.getContext('2d')!;
  return [0,1].map(i=>{
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,height);
    ctx.drawImage(images[i],0,0,width,height);
    ctx.drawImage(images[1-i],width+12,0,width,height);
    for(const quality of [.85,.65,.45,.25]){
      const jpeg=canvas.toDataURL('image/jpeg',quality).split(',')[1];
      if(jpeg.length<=250000) return jpeg;
    }
    throw Error('Comparison image too large');
  });
}

const api: DesktopAPI = {
  appearanceSnapshot: () => ipcRenderer.sendSync('easyshot:appearance-snapshot'),
  appearance: () => ipcRenderer.invoke('easyshot:appearance'),
  setAppearance: value => ipcRenderer.invoke('easyshot:appearance-save', value),
  onAppearanceChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppearanceState) => listener(state);
    ipcRenderer.on('easyshot:appearance-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:appearance-changed', handler);
  },
  localeSnapshot: () => ipcRenderer.sendSync('easyshot:locale-snapshot'),
  locale: () => ipcRenderer.invoke('easyshot:locale'),
  setLocale: value => ipcRenderer.invoke('easyshot:locale-save', value),
  onLocaleChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, state: LocaleState) => listener(state);
    ipcRenderer.on('easyshot:locale-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:locale-changed', handler);
  },
  sources: () => ipcRenderer.invoke('easyshot:sources'),
  openScreenPermissionSettings: () => ipcRenderer.invoke('easyshot:screen-permission-settings'),
  openInputPermissionSettings: () => ipcRenderer.invoke('easyshot:input-permission-settings'),
  openAccessibilityPermissionSettings: () => ipcRenderer.invoke('easyshot:accessibility-permission-settings'),
  openMediaPermissionSettings: permission => ipcRenderer.invoke('easyshot:media-permission-settings', permission),
  permissionReport: () => ipcRenderer.invoke('easyshot:permission-status'),
  openStorageFolder: () => ipcRenderer.invoke('easyshot:storage-open'),
  capture: (id, options) => ipcRenderer.invoke('easyshot:capture', id, options),
  captureFullscreen: options => ipcRenderer.invoke('easyshot:capture-fullscreen', options),
  captureActiveWindow: options => ipcRenderer.invoke('easyshot:capture-active-window', options),
  importImage: () => ipcRenderer.invoke('easyshot:import'),
  importImages: () => ipcRenderer.invoke('easyshot:import-images'),
  replaceImage: () => ipcRenderer.invoke('easyshot:replace'),
  history: () => ipcRenderer.invoke('easyshot:history'),
  historyStorage: () => ipcRenderer.invoke('easyshot:history-storage'),
  clearHistory: () => ipcRenderer.invoke('easyshot:history-clear'),
  appPreferences: () => ipcRenderer.invoke('easyshot:app-preferences'),
  setAppPreferences: value => ipcRenderer.invoke('easyshot:app-preferences-set', value),
  onAppPreferencesChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:app-preferences-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:app-preferences-changed', handler);
  },
  diagnostics: () => ipcRenderer.invoke('easyshot:diagnostics'),
  saveDiagnosticReport: () => ipcRenderer.invoke('easyshot:diagnostics-save'),
  openLogsFolder: () => ipcRenderer.invoke('easyshot:logs-open'),
  updateState: () => ipcRenderer.invoke('easyshot:update-state'),
  checkForUpdates: () => ipcRenderer.invoke('easyshot:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('easyshot:update-download'),
  installUpdate: () => ipcRenderer.invoke('easyshot:update-install'),
  setUpdatePreferences: value => ipcRenderer.invoke('easyshot:update-preferences-set', value),
  onUpdateState: listener => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on('easyshot:update-state', handler);
    return () => ipcRenderer.removeListener('easyshot:update-state', handler);
  },
  exportSettings: () => ipcRenderer.invoke('easyshot:settings-export'),
  importSettings: () => ipcRenderer.invoke('easyshot:settings-import'),
  resetSettings: () => ipcRenderer.invoke('easyshot:settings-reset'),
  capturePreferences: () => ipcRenderer.invoke('easyshot:capture-preferences'),
  previewCapturePreferences: value => ipcRenderer.invoke('easyshot:capture-preferences-preview', value),
  saveCapturePreferences: (value, token) => ipcRenderer.invoke('easyshot:capture-preferences-save', value, token),
  maintainHistory: () => ipcRenderer.invoke('easyshot:history-maintain'),
  historyStatus: () => ipcRenderer.invoke('easyshot:history-status'),
  onHistoryChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, warning?: string) => listener(warning);
    ipcRenderer.on('easyshot:history-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:history-changed', handler);
  },
  openCapture: id => ipcRenderer.invoke('easyshot:open', id),
  deleteCapture: id => ipcRenderer.invoke('easyshot:delete', id),
  saveImage: (dataUrl, options) => ipcRenderer.invoke('easyshot:save', dataUrl, options),
  copyImage: dataUrl => ipcRenderer.invoke('easyshot:copy', dataUrl),
  startImageDrag: dataUrl => {
    const result = ipcRenderer.sendSync('easyshot:start-image-drag', dataUrl) as { ok: boolean; error?: string };
    if (!result.ok) throw new Error(result.error ?? '无法开始拖拽');
  },
  startHistoryDrag: items => {
    const result = ipcRenderer.sendSync('easyshot:start-history-drag', items) as { ok: boolean; error?: string };
    if (!result.ok) throw new Error(result.error ?? '无法开始拖拽');
  },
  startHistoryPanelDrag: items => {
    const result = ipcRenderer.sendSync('easyshot:history-panel-drag', items) as { ok: boolean; error?: string };
    if (!result.ok) throw new Error(result.error ?? '无法开始拖拽');
  },
  removeHistoryItems: cards => ipcRenderer.invoke('easyshot:history-remove', cards),
  openProject: () => ipcRenderer.invoke('easyshot:project-open'),
  saveProject: project => ipcRenderer.invoke('easyshot:project-save', project),
  importBackground: () => ipcRenderer.invoke('easyshot:background-import'),
  framePresets: () => ipcRenderer.invoke('easyshot:frame-presets'),
  textPresets: () => ipcRenderer.invoke('easyshot:text-presets'),
  saveTextPreset: (name, style) => ipcRenderer.invoke('easyshot:text-preset-save', name, style),
  deleteTextPreset: id => ipcRenderer.invoke('easyshot:text-preset-delete', id),
  saveFramePreset: (name, frame) => ipcRenderer.invoke('easyshot:frame-preset-save', name, frame),
  deleteFramePreset: id => ipcRenderer.invoke('easyshot:frame-preset-delete', id),
  colorPalette: () => ipcRenderer.invoke('easyshot:color-palette'),
  saveFavoriteColor: color => ipcRenderer.invoke('easyshot:color-palette-save', color),
  deleteFavoriteColor: color => ipcRenderer.invoke('easyshot:color-palette-delete', color),
  captureFrame: (id, scrollPreview) => ipcRenderer.invoke('easyshot:frame', id, scrollPreview),
  startScrollTarget: () => ipcRenderer.invoke('easyshot:scroll-target'),
  startManualScroll: (id, region, size) => ipcRenderer.invoke('easyshot:manual-start', id, region, size),
  startAutoScroll: (id, region, size) => ipcRenderer.invoke('easyshot:auto-start', id, region, size),
  stepAutoScroll: () => ipcRenderer.invoke('easyshot:auto-step'),
  autoScrollFrame: () => ipcRenderer.invoke('easyshot:auto-frame'),
  stopAutoScroll: () => ipcRenderer.invoke('easyshot:auto-stop'),
  updateAutoScroll: progress => ipcRenderer.invoke('easyshot:auto-progress', progress),
  scrollTrace: trace => ipcRenderer.invoke('easyshot:scroll-trace', trace),
  onAutoScrollControl: listener => {
    const handler = (_event: Electron.IpcRendererEvent, action: Parameters<typeof listener>[0]) => listener(action);
    ipcRenderer.on('easyshot:auto-control', handler);
    return () => ipcRenderer.removeListener('easyshot:auto-control', handler);
  },
  onAutoScrollProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) => listener(progress);
    ipcRenderer.on('easyshot:auto-progress', handler);
    return () => ipcRenderer.removeListener('easyshot:auto-progress', handler);
  },
  onScrollLive: listener => {
    const handler = (_event: Electron.IpcRendererEvent, frame: Parameters<typeof listener>[0]) => listener(frame);
    ipcRenderer.on('easyshot:scroll-live', handler);
    return () => ipcRenderer.removeListener('easyshot:scroll-live', handler);
  },
  scrollMonitorAction: action => ipcRenderer.invoke('easyshot:scroll-control', action),
  scrollReveal: () => ipcRenderer.invoke('easyshot:scroll-reveal'),
  retainImage: (dataUrl, name, scrollCapture) => ipcRenderer.invoke('easyshot:retain', dataUrl, name, scrollCapture),
  createWhiteboard: () => ipcRenderer.invoke('easyshot:whiteboard'),
  captureWeb: url => ipcRenderer.invoke('easyshot:web', url),
  cancelWebCapture: () => ipcRenderer.invoke('easyshot:web-cancel'),
  recognitionPreferences: () => ipcRenderer.invoke('easyshot:recognition-preferences'),
  setRecognitionPreferences: value => ipcRenderer.invoke('easyshot:recognition-preferences-save', value),
  shortcutPreferences: () => ipcRenderer.invoke('easyshot:shortcuts'),
  setShortcutPreferences: value => ipcRenderer.invoke('easyshot:shortcuts-save', value),
  recognizeText: (dataUrl, languages, layout) => ipcRenderer.invoke('easyshot:ocr', dataUrl, languages, layout),
  cancelOcr: () => ipcRenderer.invoke('easyshot:ocr-cancel'),
  onOcrProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:ocr-progress', handler);
    return () => ipcRenderer.removeListener('easyshot:ocr-progress', handler);
  },
  openRecognitionViewer: (kind, dataUrl) => ipcRenderer.invoke('easyshot:recognition-viewer-open', kind, dataUrl),
  getRecognitionJob: uuid => ipcRenderer.invoke('easyshot:recognition-viewer-data', uuid),
  setRecognitionViewerPinned: pinned => ipcRenderer.invoke('easyshot:recognition-viewer-pin', pinned),
  viewerCopyText: text => ipcRenderer.invoke('easyshot:viewer-copy', text),
  copyText: text => ipcRenderer.invoke('easyshot:text-copy', text),
  audioCapabilities: () => ipcRenderer.invoke('easyshot:audio-capabilities'),
  startInputCapture: sourceId => ipcRenderer.invoke('easyshot:input-start', sourceId),
  stopInputCapture: () => ipcRenderer.invoke('easyshot:input-stop'),
  onRecordingInput: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:record-input', handler);
    return () => ipcRenderer.removeListener('easyshot:record-input', handler);
  },
  prepareRecording: options => ipcRenderer.invoke('easyshot:record-prepare', options),
  beginRecordingScreen: (sourceId, fps, cursorFree) => ipcRenderer.invoke('easyshot:record-screen-start', sourceId, fps, cursorFree),
  nextRecordingScreenFrame: () => ipcRenderer.invoke('easyshot:record-screen-next'),
  onRecordingScreenFrame: listener => {
    const handler = (_event: Electron.IpcRendererEvent, bytes: Uint8Array) => listener(bytes);
    ipcRenderer.on('easyshot:record-screen-frame', handler);
    return () => ipcRenderer.removeListener('easyshot:record-screen-frame', handler);
  },
  showRecordingCamera: (corner, ratio) => ipcRenderer.invoke('easyshot:record-camera-show', corner, ratio),
  updateRecordingCamera: bytes => ipcRenderer.invoke('easyshot:record-camera-update', bytes),
  onRecordingCameraFrame: listener => {
    const handler = (_event: Electron.IpcRendererEvent, url: string) => listener(url);
    ipcRenderer.on('easyshot:record-camera-frame', handler);
    return () => ipcRenderer.removeListener('easyshot:record-camera-frame', handler);
  },
  selectRecordingTarget: mode => ipcRenderer.invoke('easyshot:record-target', mode),
  openRecordingToolbar: error => ipcRenderer.invoke('easyshot:record-toolbar', error),
  selectRecordBarTarget: mode => ipcRenderer.invoke('easyshot:record-bar-target', mode),
  recordBarWindows: () => ipcRenderer.invoke('easyshot:record-bar-windows'),
  recordBarPickWindow: id => ipcRenderer.invoke('easyshot:record-bar-window', id),
  recordBarAction: (action, session) => ipcRenderer.invoke('easyshot:record-bar-action', action, session),
  resizeRecordBar: height => ipcRenderer.invoke('easyshot:record-bar-resize', height),
  recordBarPreferences: () => ipcRenderer.invoke('easyshot:record-bar-preferences'),
  saveRecordBarPreferences: value => ipcRenderer.invoke('easyshot:record-bar-preferences-save', value),
  recordBarAudioCapabilities: () => ipcRenderer.invoke('easyshot:record-bar-audio-capabilities'),
  recordBarPreview: () => ipcRenderer.invoke('easyshot:record-bar-preview'),
  setRecordBarCameraPreview: enabled => ipcRenderer.invoke('easyshot:record-bar-camera-preview', enabled),
  revealMainWindow: () => ipcRenderer.invoke('easyshot:window-reveal'),
  beginRecordingDesktop: (sourceId, annotations, dimOutsideSelection) => ipcRenderer.invoke('easyshot:record-desktop-start', sourceId, annotations, dimOutsideSelection),
  updateRecordingDesktop: progress => ipcRenderer.invoke('easyshot:record-desktop-progress', progress),
  endRecordingDesktop: () => ipcRenderer.invoke('easyshot:record-desktop-end'),
  recordingControl: action => ipcRenderer.invoke('easyshot:record-control', action),
  onRecordingControl: listener => {
    const handler = (_event: Electron.IpcRendererEvent, action: Parameters<typeof listener>[0]) => listener(action);
    ipcRenderer.on('easyshot:record-control', handler);
    return () => ipcRenderer.removeListener('easyshot:record-control', handler);
  },
  onRecordingProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) => listener(progress);
    ipcRenderer.on('easyshot:record-progress', handler);
    return () => ipcRenderer.removeListener('easyshot:record-progress', handler);
  },
  recordAnnotationInput: input => ipcRenderer.invoke('easyshot:record-annotation-input', input),
  setRecordingDrawingSettings: settings => ipcRenderer.invoke('easyshot:record-drawing-settings', settings),
  onRecordingDrawingSettings: listener => {
    const handler = (_event: Electron.IpcRendererEvent, settings: Parameters<typeof listener>[0]) => listener(settings);
    ipcRenderer.on('easyshot:record-drawing-settings', handler);
    return () => ipcRenderer.removeListener('easyshot:record-drawing-settings', handler);
  },
  onRecordingAnnotation: listener => {
    const handler = (_event: Electron.IpcRendererEvent, input: Parameters<typeof listener>[0]) => listener(input);
    ipcRenderer.on('easyshot:record-annotation', handler);
    return () => ipcRenderer.removeListener('easyshot:record-annotation', handler);
  },
  onRecordingAnnotationClear: listener => {
    const handler = () => listener();
    ipcRenderer.on('easyshot:record-annotation-clear', handler);
    return () => ipcRenderer.removeListener('easyshot:record-annotation-clear', handler);
  },
  selectRecordingRegion: sourceId => ipcRenderer.invoke('easyshot:record-region', sourceId),
  endRecordingCapture: () => ipcRenderer.invoke('easyshot:record-end'),
  beginRecording: () => ipcRenderer.invoke('easyshot:record-begin'),
  beginRecordingProject: setup => ipcRenderer.invoke('easyshot:record-project-begin', setup),
  appendRecordingAsset: (id, asset, chunk) => ipcRenderer.invoke('easyshot:record-asset-append', id, asset, chunk),
  finishRecordingProject: (id, durationMs, events) => ipcRenderer.invoke('easyshot:record-project-finish', id, durationMs, events),
  createRecordingGif: (id, quality) => ipcRenderer.invoke('easyshot:record-gif-create', id, quality),
  recordingProject: id => ipcRenderer.invoke('easyshot:record-project-open', id),
  importRecordingProject: () => ipcRenderer.invoke('easyshot:record-project-import'),
  adoptRecordingProject: id => ipcRenderer.invoke('easyshot:record-project-adopt', id),
  saveRecordingEdit: (id, edit, revision) => ipcRenderer.invoke('easyshot:record-project-save', id, edit, revision),
  mergeRecordingProjects: ids => ipcRenderer.invoke('easyshot:record-project-merge', ids),
  studioSpeech: (id,track) => ipcRenderer.invoke('easyshot:studio-speech', id,track),
  startOllama:()=>ipcRenderer.invoke('easyshot:ollama-start'),
  modelStatus:()=>ipcRenderer.invoke('easyshot:model-status'),
  installModel:name=>ipcRenderer.invoke('easyshot:model-install',name),
  stopModel:()=>ipcRenderer.invoke('easyshot:model-stop'),
  studioRewrite:(model,input)=>ipcRenderer.invoke('easyshot:studio-rewrite',model,input),
  studioDirection:(model,prompt,labels)=>ipcRenderer.invoke('easyshot:studio-direction',model,prompt,labels),
  studioIdentity:(id,ranges,mode,source)=>ipcRenderer.invoke('easyshot:studio-identity',id,ranges,mode,source),
  studioBeats:(id,hash,offset)=>ipcRenderer.invoke('easyshot:studio-beats',id,hash,offset),
  studioDub:(id,input,preview)=>ipcRenderer.invoke('easyshot:studio-dub',id,input,preview),
  studioTTS:(id,input)=>ipcRenderer.invoke('easyshot:studio-tts',id,input),
  studioSound:(id,text)=>ipcRenderer.invoke('easyshot:studio-sound',id,text),
  studioCompare:async(model,frames,prompt)=>{
    try{return await ipcRenderer.invoke('easyshot:studio-compare',model,await comparisonSheets(frames),prompt);}
    catch{return {ok:false,error:'Comparison unavailable'};}
  },
  studioReview:(model,frames,prompt)=>ipcRenderer.invoke('easyshot:studio-review',model,frames,prompt),
  studioVision: (model,frames,prompt)=>ipcRenderer.invoke('easyshot:studio-vision',model,frames,prompt),
  studioModels: () => ipcRenderer.invoke('easyshot:studio-models'),
  studioPlan: (model, prompt, context, api) => ipcRenderer.invoke('easyshot:studio-plan', model, prompt, context, api),
  recordingSourceAudio:id=>ipcRenderer.invoke('easyshot:record-source-audio',id),
  analyzeRecording: (id, db, minimum,track) => ipcRenderer.invoke('easyshot:record-analyze', id, db, minimum,track),
  importRecordingMusic: id => ipcRenderer.invoke('easyshot:record-music-import', id),
  importRecordingVideoOverlay: id => ipcRenderer.invoke('easyshot:record-video-overlay-import', id),
  pendingRecordingDeletions: () => ipcRenderer.invoke('easyshot:record-project-pending-delete'),
  cleanupRecordingDeletions: () => ipcRenderer.invoke('easyshot:record-project-cleanup'),
  previewRecordingTimeline: (id, timeline, revision) => ipcRenderer.invoke('easyshot:record-timeline-preview', id, timeline, revision),
  releaseRecordingPreview: token => ipcRenderer.invoke('easyshot:record-preview-release', token),
  exportRecordingTimeline: (id, timeline, revision, format) => ipcRenderer.invoke('easyshot:record-timeline-export', id, timeline, revision, format),
  appendRecording: (id, chunk) => ipcRenderer.invoke('easyshot:record-append', id, chunk),
  finishRecording: (id, durationMs) => ipcRenderer.invoke('easyshot:record-finish', id, durationMs),
  discardRecording: id => ipcRenderer.invoke('easyshot:record-discard', id),
  interruptRecording: id => ipcRenderer.invoke('easyshot:record-interrupt', id),
  interruptedRecordings: () => ipcRenderer.invoke('easyshot:record-interrupted'),
  recordings: () => ipcRenderer.invoke('easyshot:record-list'),
  onRecordingsChanged: listener => {
    const handler = () => listener();
    ipcRenderer.on('easyshot:recordings-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:recordings-changed', handler);
  },
  saveRecording: id => ipcRenderer.invoke('easyshot:record-save', id),
  exportRecording: (id, options) => ipcRenderer.invoke('easyshot:record-export', id, options),
  cancelExport: () => ipcRenderer.invoke('easyshot:export-cancel'),
  onExportProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:export-progress', handler);
    return () => ipcRenderer.removeListener('easyshot:export-progress', handler);
  },
  deleteRecording: id => ipcRenderer.invoke('easyshot:record-delete', id),
  captureRegion: options => ipcRenderer.invoke('easyshot:region-start', undefined, options),
  repeatRegion: options => ipcRenderer.invoke('easyshot:region-repeat', options),
  hasRepeatRegion: () => ipcRenderer.invoke('easyshot:region-available'),
  captureRecognitionRegion: kind => ipcRenderer.invoke('easyshot:region-start', true, undefined, kind),
  pinImage: png => ipcRenderer.invoke('easyshot:pin', png),
  desktopStatus: () => ipcRenderer.invoke('easyshot:desktop-status'),
  onDesktopAction: listener => {
    const handler = (_event: Electron.IpcRendererEvent, action: Parameters<typeof listener>[0]) => listener(action);
    ipcRenderer.on('easyshot:desktop-action', handler);
    return () => ipcRenderer.removeListener('easyshot:desktop-action', handler);
  },
  toolWindowData: () => ipcRenderer.invoke('easyshot:tool-data'),
  selectRegion: (rect, aspect, windowId) => ipcRenderer.invoke('easyshot:region-select', rect, aspect, windowId),
  cancelRegion: () => ipcRenderer.invoke('easyshot:region-cancel'),
  pickColorAt: (x, y) => ipcRenderer.invoke('easyshot:color-pick', x, y),
  cancelColorPick: () => ipcRenderer.invoke('easyshot:color-cancel'),
  pinAction: (action, value) => ipcRenderer.invoke('easyshot:pin-action', action, value),
  onPinStateChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:pin-state-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:pin-state-changed', handler);
  },
  quickAccessEnabled: () => ipcRenderer.invoke('easyshot:quick-enabled'),
  desktopMaskStatus: () => ipcRenderer.invoke('easyshot:desktop-mask-status'),
  setDesktopMaskEnabled: enabled => ipcRenderer.invoke('easyshot:desktop-mask-set', enabled),
  setQuickAccessEnabled: enabled => ipcRenderer.invoke('easyshot:quick-enabled-set', enabled),
  recordingQuickAccessEnabled: () => ipcRenderer.invoke('easyshot:quick-record-enabled'),
  setRecordingQuickAccessEnabled: enabled => ipcRenderer.invoke('easyshot:quick-record-enabled-set', enabled),
  recordingPreferences: () => ipcRenderer.invoke('easyshot:recording-preferences'),
  setRecordingPreferences: value => ipcRenderer.invoke('easyshot:recording-preferences-save', value),
  sendRecordingQuickAccess: id => ipcRenderer.invoke('easyshot:quick-record-send', id),
  sendQuickAccess: (png, name, id) => ipcRenderer.invoke('easyshot:quick-send', png, name, id),
  quickAccessAction: (action, id) => ipcRenderer.invoke('easyshot:quick-action', action, id),
  quickAccessPreferences: () => ipcRenderer.invoke('easyshot:quick-preferences'),
  setQuickAccessPreferences: value => ipcRenderer.invoke('easyshot:quick-preferences-set', value),
  quickAccessRestoreCount: () => ipcRenderer.invoke('easyshot:quick-restore-count'),
  restoreQuickAccess: () => ipcRenderer.invoke('easyshot:quick-restore'),
  quickAccessActivity: (paused, resumeDrag) => ipcRenderer.invoke('easyshot:quick-activity', paused, resumeDrag),
  quickAccessResize: height => ipcRenderer.invoke('easyshot:quick-resize', height),
  quickAccessMove: (dx, dy) => ipcRenderer.invoke('easyshot:quick-move', dx, dy),
  historyPanel: ((action: HistoryPanelAction, value?: unknown) => ipcRenderer.invoke('easyshot:history-panel', action, value)) as DesktopAPI['historyPanel'],
  quickFlightMeasure: (token, rect) => ipcRenderer.invoke('easyshot:quick-flight-measure', token, rect),
  quickFlightReady: token => ipcRenderer.invoke('easyshot:quick-flight-ready', token),
  quickFlightFinished: token => ipcRenderer.invoke('easyshot:quick-flight-finished', token),
  onQuickFlightStart: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:quick-flight-start', handler);
    return () => ipcRenderer.removeListener('easyshot:quick-flight-start', handler);
  },
  onQuickFlightEnd: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:quick-flight-end', handler);
    return () => ipcRenderer.removeListener('easyshot:quick-flight-end', handler);
  },
  inboxPreferences: () => ipcRenderer.invoke('easyshot:inbox-preferences'),
  inboxSystemStatus: () => ipcRenderer.invoke('easyshot:inbox-system-status'),
  setInboxPreferences: value => ipcRenderer.invoke('easyshot:inbox-preferences-set', value),
  chooseInboxFolder: () => ipcRenderer.invoke('easyshot:inbox-folder'),
  onInboxChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:inbox-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:inbox-changed', handler);
  },
  onQuickAccessPreferencesChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('easyshot:quick-preferences-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:quick-preferences-changed', handler);
  },
  onQuickAccessRestoreChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: number) => listener(value);
    ipcRenderer.on('easyshot:quick-restore-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:quick-restore-changed', handler);
  },
  onQuickAccessChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, entries: Parameters<typeof listener>[0]) => listener(entries);
    ipcRenderer.on('easyshot:quick-changed', handler);
    return () => ipcRenderer.removeListener('easyshot:quick-changed', handler);
  },
  onQuickExpandRequest: listener => {
    const handler = () => listener();
    ipcRenderer.on('easyshot:quick-expand-request', handler);
    return () => ipcRenderer.removeListener('easyshot:quick-expand-request', handler);
  },
  openExternal: url => ipcRenderer.invoke('easyshot:open-external', url),
};
contextBridge.exposeInMainWorld('easyshot', api);
