import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export function checkLinks(file, output) {
  const shared = '@loader_path/libmp3lame.0.dylib';
  const links = output.trimEnd().split('\n').slice(1).map(line => line.trim().split(' (compatibility version')[0]);
  for (const path of links) {
    if (path !== shared && !path.startsWith('/usr/lib/') && !path.startsWith('/System/Library/')) {
      throw new Error(`${file} depends on an external library: ${path}`);
    }
  }
  if (file !== 'ffprobe' && !links.includes(shared)) throw new Error(`${file} must load the packaged LAME library`);
}

export function verifyMacMedia(directory) {
  for (const name of ['ffmpeg', 'ffprobe', 'libmp3lame.0.dylib']) {
    const file = join(directory, name);
    checkLinks(name, execFileSync('otool', ['-L', file], { encoding: 'utf8' }));
    if (name !== 'libmp3lame.0.dylib') {
      execFileSync(file, ['-version'], { env: { PATH: '/usr/bin:/bin' }, timeout: 15000 });
    }
  }
}
