declare module "*.vue" {
  // Minimal Vue SFC type shim so package-level tsc --noEmit passes without requiring vue in devDependencies
  const component: Record<string, unknown>;
  export default component;
}
