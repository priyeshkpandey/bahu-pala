export interface UaInfo {
  device_class: 'mobile' | 'tablet' | 'desktop' | 'bot' | 'unknown';
  browser: string;
  os: string;
}

/** Deliberately tiny user-agent classifier (coarse buckets only; the raw UA is never stored). */
export function parseUa(ua: string | undefined): UaInfo {
  if (!ua) return { device_class: 'unknown', browser: 'unknown', os: 'unknown' };
  const bot = /bot|crawl|spider|headless|lighthouse|curl|wget|python-requests/i.test(ua);
  const device_class = bot
    ? 'bot'
    : /ipad|tablet/i.test(ua)
      ? 'tablet'
      : /mobi|iphone|android/i.test(ua)
        ? 'mobile'
        : 'desktop';
  const browser = /edg\//i.test(ua)
    ? 'edge'
    : /firefox|fxios/i.test(ua)
      ? 'firefox'
      : /chrome|crios/i.test(ua)
        ? 'chrome'
        : /safari/i.test(ua)
          ? 'safari'
          : 'other';
  const os = /iphone|ipad|ios/i.test(ua)
    ? 'ios'
    : /android/i.test(ua)
      ? 'android'
      : /mac os/i.test(ua)
        ? 'macos'
        : /windows/i.test(ua)
          ? 'windows'
          : /linux|cros/i.test(ua)
            ? 'linux'
            : 'other';
  return { device_class, browser, os };
}
