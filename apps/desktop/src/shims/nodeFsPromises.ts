async function unsupported(name: string): Promise<never> {
  throw new Error(`Filesystem API "${name}" is unavailable in the renderer. Use Electron IPC.`);
}

export async function mkdir(..._args: unknown[]): Promise<void> {
  return undefined;
}
export async function readFile(..._args: unknown[]): Promise<string> {
  return unsupported("readFile");
}
export async function writeFile(..._args: unknown[]): Promise<void> {
  return undefined;
}
export async function access(..._args: unknown[]): Promise<void> {
  return unsupported("access");
}
export async function readdir(..._args: unknown[]): Promise<string[]> {
  return unsupported("readdir");
}
export async function rm(..._args: unknown[]): Promise<void> {
  return undefined;
}

export default { mkdir, readFile, writeFile, access, readdir, rm };
