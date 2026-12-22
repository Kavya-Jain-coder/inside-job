import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

let ps: string | undefined;

/** Looked up and not fixed as `/bin/ps`, because a sandbox on macOS refuses that one and puts its own `ps` on PATH. */
export function findPs(): string {
  ps ??= findProgram('ps');
  return ps;
}

/**
 * The full path of a program. Folders in `path` that are not absolute, or that everybody may write to, are skipped:
 * anyone could have put a program of the same name there.
 */
export function findProgram(name: string, path = process.env['PATH'] ?? ''): string {
  const folders = path.split(delimiter).filter((folder) => isAbsolute(folder));
  const found = folders.find((folder) => isProgram(join(folder, name)) && !isOpenToAll(folder));
  if (found === undefined) throw new Error(`No safe folder of PATH holds the program ${name}.`);
  return join(found, name);
}

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function isOpenToAll(folder: string): boolean {
  const othersMayWrite = statSync(folder).mode & constants.S_IWOTH;
  return othersMayWrite !== 0;
}
