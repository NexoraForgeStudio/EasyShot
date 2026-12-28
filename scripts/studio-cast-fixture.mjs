// Local CC BY 4.0 Intel sample-videos and OpenCV vtest.avi. No downloads.
import {execFileSync} from 'node:child_process';
const [pair,hall,street,destination]=process.argv.slice(2);
if(!destination) throw Error('Pass pair, hallway, street and output paths');
const normalize='setpts=PTS-STARTPTS,fps=24,scale=640:360,setsar=1';
const filter=['[0:v]split[a][b]', '[a]trim=duration=36,'+normalize+'[x]',
  '[1:v]trim=duration=48,'+normalize+'[y]', '[2:v]trim=duration=24,'+normalize+'[z]',
  '[b]trim=start=24:duration=36,hflip,'+normalize+'[w]',
  '[x][y][z][w]concat=n=4:v=1:a=0[out]'].join(';');
execFileSync('ffmpeg',['-v','error','-nostdin','-n','-i',pair,'-i',hall,'-i',street,
  '-filter_complex',filter,'-map','[out]','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p',destination],{stdio:'inherit'});
