import { chmod } from 'node:fs/promises';
import { join } from 'node:path';

// A refused write reports the platform's own errno for the same denial: POSIX permissions answer EACCES, the Windows
// read-only attribute answers EPERM.
export const writeFault = process.platform === 'win32' ? 'EPERM' : 'EACCES';
/** Taking the project directory's write bit is how POSIX refuses the atomic save. Windows ignores that — a
 *  0o500 directory still accepts new files and renames — so the same refusal comes from the read-only attribute on
 *  the project.json the save's rename would replace. Both leave the existing bytes untouched. */
export async function refuseProjectWrite(path: string) {
  await chmod(process.platform === 'win32' ? join(path, 'project.json') : path, process.platform === 'win32' ? 0o444 : 0o500);
}
export async function allowProjectWrite(path: string) {
  await chmod(process.platform === 'win32' ? join(path, 'project.json') : path, 0o700);
}
