import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function packageTarget(args, host = process.platform) {
  const requested = args.find(arg => !arg.startsWith('-'));
  const platform = requested ?? ({ darwin: 'mac', win32: 'win' })[host];
  if (!['mac', 'win'].includes(platform)) throw new Error('Only macOS and Windows packaging are supported.');
  if ((platform === 'mac' ? 'darwin' : 'win32') !== host) {
    throw new Error(`Build ${platform} packages on a ${platform} host; native helpers cannot be cross-packaged.`);
  }
  if (args.some(arg => ![platform, '--dir'].includes(arg))) throw new Error('Unsupported packaging argument.');
  return { platform, directory: args.includes('--dir'), output: `release/${platform}` };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const target = packageTarget(process.argv.slice(2));
  const run = (script, args = []) => {
    const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', env: process.env });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  };
  const npmCli = existsSync('node_modules/npm/bin/npm-cli.js')
    ? resolve('node_modules/npm/bin/npm-cli.js')
    : process.env.npm_execpath;
  if (!npmCli) throw new Error('Run packaging through npm run package or npm run dist:win/mac.');
  // Use Node directly so Windows does not need cmd.exe shell quoting for paths with spaces.
  run(npmCli, ['run', 'build']);
  run(npmCli, ['run', 'build:icons']);
  run('node_modules/electron-builder/cli.js', [
    `--${target.platform}`, ...(target.directory ? ['--dir'] : [target.platform === 'mac' ? 'zip' : 'nsis']),
    '--publish', 'never',
    `--config.directories.output=${target.output}`,
  ]);
}
