export const proposalLimit = 16 * 1024 * 1024;
export function formatSize(bytes: number) {
  return (Math.ceil(bytes / 1024 / 1024 * 100) / 100) + "MB";
}
