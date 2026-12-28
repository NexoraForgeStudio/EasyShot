import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { z } from 'zod/v4';
import { runMediaProcess } from './media-process.ts';

// The model and interpreter must already exist. Never install packages from an IPC request.
const script = `
import json, wave, sys, numpy as np, whisper, torch
torch.set_num_threads(4)
with wave.open(sys.argv[1], 'rb') as f:
    samples = np.frombuffer(f.readframes(f.getnframes()), np.int16).astype(np.float32)/32768
model = whisper.load_model(sys.argv[2], device="cpu")
result = model.transcribe(samples, fp16=False, word_timestamps=True, verbose=None, temperature=0, condition_on_previous_text=False)
print(json.dumps([dict(start=round(w["start"]*1000),end=round(w["end"]*1000),text=w["word"]) for s in result["segments"] for w in s["words"]],ensure_ascii=True))
`;
export async function recognizeSpeech(engine:string, source:string, duration:number, signal?:AbortSignal) {
  const home = homedir();
  const python = process.env.EASYSHOT_WHISPER_PYTHON || join(home,'.local/share/easyshot/whisper',process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const model = process.env.EASYSHOT_WHISPER_MODEL || join(home,'.cache/whisper/base.pt');
  await Promise.all([access(python),access(model)]).catch(()=>{ throw Error('Whisper setup required'); });
  const dir = await mkdtemp(join(tmpdir(),'easyshot-speech-')), wav = join(dir,'source.wav');
  let stop: (()=>void)|undefined;
  const control = { cancelled:()=>!!signal?.aborted, terminate:(fn?:()=>void)=>{stop=fn;} };
  const abort = ()=>stop?.();
  signal?.addEventListener('abort',abort);
  try {
    await runMediaProcess(engine,['-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',source,'-map','0:a:0','-t',String(duration/1000),'-ac','1','-ar','16000','-c:a','pcm_s16le',wav],control);
    const json = await runMediaProcess(python,['-I','-c',script,wav,model],control);
    const words = z.array(z.object({start:z.number().int(),end:z.number().int(),text:z.string().max(200)})).parse(JSON.parse(json));
    return words.map(w=>({...w,start:Math.max(0,w.start),end:Math.min(duration,w.end)})).filter(w=>w.end>w.start && w.text.trim());
  } finally { signal?.removeEventListener('abort',abort);await rm(dir,{recursive:true,force:true}); }
}
