// The stylesheet of the panels is bundled as text (esbuild loader "text") and injected once.
declare module '*.css' {
  const text: string;
  export default text;
}
