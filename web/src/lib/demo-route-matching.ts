export function matchesDemoRoute(pattern: RegExp | string, url: string): boolean {
  const pathname = new URL(url, 'http://localhost').pathname;
  return typeof pattern === 'string'
    ? pathname === pattern
    : pattern.test(pathname);
}
