export function ffmpegSubtitleFilter(subtitleAbsolutePath: string): string {
  // Minimal escaping for ffmpeg filter path parsing.
  const escaped = subtitleAbsolutePath
    .replace(/\\/g, "/")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'");
  return `subtitles='${escaped}':force_style='Fontsize=28,PrimaryColour=&HFFFFFF&,Outline=1,Shadow=0,MarginV=72,Alignment=2'`;
}
