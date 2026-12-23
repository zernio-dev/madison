/**
 * Whether the address of a storage request of the sandbox names its object plainly. Each
 * key starts with the workspace's own folder (`ws/<id>/brain/`), and a part `.` or `..` behind it could name another place.
 * No file of a brain has such a part (packages/core/madison/brain/store/paths.ts), so a request with one is refused before it is signed.
 */
export function plainStoragePath(url: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return false;
  }
  return !path.split(/[/\\]/).some((part) => part === '.' || part === '..');
}
