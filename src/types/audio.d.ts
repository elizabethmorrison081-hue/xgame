// Importing an .mp3 gives its URL (the `*.mp3` asset rule in next.config.ts).
declare module '*.mp3' {
  const src: string;
  export default src;
}
