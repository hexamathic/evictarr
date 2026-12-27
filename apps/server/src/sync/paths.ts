const segments = (p: string) =>
  p
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s.length > 0);

/** Directory part of a file path ("/a/b/c.mkv" -> "/a/b"). */
export function dirname(p: string): string {
  const s = p.replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i <= 0 ? s : s.slice(0, i);
}

/**
 * Number of trailing path segments two paths share. Plex and the arr apps usually see the same
 * files through different Docker mounts ("/data/media/movies/X" vs "/movies/X"), so the
 * common suffix is a robust way to tell which instance owns a file.
 */
export function commonSuffixSegments(a: string, b: string): number {
  const sa = segments(a);
  const sb = segments(b);
  let n = 0;
  while (n < sa.length && n < sb.length && sa[sa.length - 1 - n] === sb[sb.length - 1 - n]) n++;
  return n;
}
