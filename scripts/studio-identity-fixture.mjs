// Silent excerpts, original orientation and playback speed.
import {execFileSync} from 'node:child_process';
const [suit,aisle,book,hall,shirt,out]=process.argv.slice(2);
if(!out) throw Error('Pass the two addresses, aisle, book, hall and output in README order');
const clips=[[suit,12,15],[aisle,0,60],[book,0,30],[hall,28,25],[shirt,12,15]];
const filter=clips.map(([, ,len],i)=>`[${i}:v]trim=duration=${len},setpts=PTS-STARTPTS,fps=25,scale=768:432:force_original_aspect_ratio=decrease,pad=768:432:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}];`).join('');
execFileSync('ffmpeg',['-nostdin','-v','error','-n',...clips.flatMap(([path,start])=>['-ss',String(start),'-i',path]),'-filter_complex',filter+'[v0][v1][v2][v3][v4]concat=n=5:v=1:a=0[out]','-map','[out]','-pix_fmt','yuv420p','-c:v','libx264','-preset','veryfast',out],{stdio:'inherit'});
