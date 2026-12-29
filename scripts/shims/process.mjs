export const process = { env: {}, platform: "browser", argv: [], cwd: () => "/", nextTick: (f, ...a) => Promise.resolve().then(() => f(...a)) };
