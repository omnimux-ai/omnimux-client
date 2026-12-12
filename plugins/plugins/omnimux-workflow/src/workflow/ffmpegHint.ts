/** Platform-aware FFmpeg installation guidance (pure module safe for both canvas and host bundles). */
export function formatFfmpegInstallHint(platform?: string): string {
  const proc = (globalThis as { process?: { platform?: string } }).process;
  const resolved = platform ?? proc?.platform ?? 'linux';
  if (resolved === 'win32') {
    return '本机缺少 FFmpeg/FFprobe，安装后重试（winget install Gyan.FFmpeg），或在 OmniMux 设置「FFmpeg 路径」指定本机 ffmpeg.exe';
  }
  if (resolved === 'darwin') {
    return '本机缺少 FFmpeg/FFprobe，安装后重试（brew install ffmpeg），或在 OmniMux 设置「FFmpeg 路径」指定本机 ffmpeg';
  }
  return '本机缺少 FFmpeg/FFprobe，安装后重试（apt install ffmpeg），或在 OmniMux 设置「FFmpeg 路径」指定本机 ffmpeg';
}
