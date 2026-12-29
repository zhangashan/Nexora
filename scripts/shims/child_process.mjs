const no = () => { throw new Error("浏览器环境不支持子进程，请通过 host 调用"); };
export const spawn = no, exec = no, execFile = no, spawnSync = no, execSync = no, fork = no;
export default { spawn, exec, execFile, spawnSync, execSync, fork };
