// Supply a local, silent street scene (the tests use OpenCV samples/data/vtest.avi).
// This creates a private test folder and never downloads or commits media.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const source=process.argv[2];
if(!source) throw Error('Pass a local video of at least 80 seconds');
const dir=mkdtempSync(join(tmpdir(),'easyshot-street-'));
const make=(name,args)=>execFileSync('ffmpeg',['-v','error','-nostdin',...args,join(dir,name)],{stdio:'inherit'});
make('street.mp4',['-i',source,'-an','-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast']);
const street=join(dir,'street.mp4');
make('long.mp4',['-stream_loop','1','-i',street,'-c','copy']);
for(const at of [0,48]) make('es-city-'+at+'.mp4',['-ss',String(at),'-i',street,'-t','4','-vf','fps=30','-c:v','libx264','-preset','veryfast']);
make('sync.mp4',['-i',street,'-f','lavfi','-i',
  'aevalsrc=if(between(t\\,1.6\\,1.68)\\,0.5*sin(440*2*PI*t)\\,0):s=48000:d=5.6',
  '-af','asetpts=PTS+0.4/TB','-vf',"fps=30,drawbox=color=black:t=fill:enable='eq(n,45)',drawbox=color=white:t=fill:enable='eq(n,60)'",
  '-t','6','-c:v','libx264','-c:a','aac']);
const [, , ,person,toys]=process.argv;
if(person&&toys){
  make('person.mp4',['-i',person,'-t','10','-vf','fps=24','-an','-pix_fmt','yuv420p','-c:v','libx264','-preset','ultrafast']);
  const filters=[0,1,2,3].map(i=>
    `[${i}:v]trim=duration=3,setpts=PTS-STARTPTS,fps=30,scale=640:360,setsar=1,format=yuv420p[v${i}];`).join('');
  make('scenes.mp4',['-i',street,'-i',person,'-i',toys,'-ss','45','-i',street,'-filter_complex',
    filters+'[v0][v1][v2][v3]concat=n=4:v=1:a=0[out]','-map','[out]','-c:v','libx264','-preset','veryfast']);
}
console.log(dir);
