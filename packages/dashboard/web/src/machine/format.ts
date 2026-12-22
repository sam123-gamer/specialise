const GiB = 2 ** 30;
export const gib = (bytes: number): string => `${(bytes / GiB).toFixed(bytes < 10 * GiB ? 1 : 0)} GB`;
export const rate = (bytesPerSecond: number): string => {
  if (bytesPerSecond < 1000) return `${Math.round(bytesPerSecond)} B/s`;
  if (bytesPerSecond < 1e6) return `${(bytesPerSecond / 1e3).toFixed(0)} KB/s`;
  return `${(bytesPerSecond / 1e6).toFixed(1)} MB/s`;
};
export const percent = (n: number): string => `${Math.round(n)}%`;
