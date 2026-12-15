export const isMacPlatform = (platform: string) => /Mac|iPhone|iPad/.test(platform);
export const isWindowsPlatform = (platform: string) => /Win/.test(platform);

export function resolveEventKeys(event: Pick<KeyboardEvent, "code" | "key">) {
  const keys = new Set([event.key.toLowerCase()]);
  if (/^Key[A-Z]$/.test(event.code) && !/^[a-z]$/i.test(event.key)) keys.add(event.code.slice(-1).toLowerCase());
  return keys;
}

export function observeResize(element: HTMLElement, fit: () => void) {
  const observer = new ResizeObserver(fit);
  observer.observe(element);
  return () => observer.disconnect();
}
