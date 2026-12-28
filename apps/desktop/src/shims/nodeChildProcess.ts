export function spawn(): never {
  throw new Error("child_process.spawn is unavailable in the renderer. Use Electron IPC toolchain channels.");
}

export default { spawn };
