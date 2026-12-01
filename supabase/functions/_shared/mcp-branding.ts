/**
 * Tusky brand icons for MCP clients (serverInfo.icons, tool icons, metadata).
 *
 * The PNG/SVG/ICO files live in web/mcp-connect/ and are served by the public
 * Worker at https://mcp.studiosouroboros.com/<file>. The 128px data URI is
 * listed first so clients get an icon even before / without those URLs.
 * Generated from apps/mobile/assets/images/icon.png (white elephant on #256f4c).
 */

export const TUSKY_ICON_ORIGIN = 'https://mcp.studiosouroboros.com';

/** 128x128 PNG (32-colour palette) of the app icon. */
export const TUSKY_ICON_128_DATA_URI =
  'data:image/png;base64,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';

export type McpIcon = { src: string; mimeType?: string; sizes?: string[]; theme?: 'light' | 'dark' };

/** MCP 2025-11-25 `Icon[]` for serverInfo. */
export function serverIcons(): McpIcon[] {
  return [
    { src: TUSKY_ICON_128_DATA_URI, mimeType: 'image/png', sizes: ['128x128'] },
    { src: `${TUSKY_ICON_ORIGIN}/icon-512.png`, mimeType: 'image/png', sizes: ['512x512'] },
    { src: `${TUSKY_ICON_ORIGIN}/icon-192.png`, mimeType: 'image/png', sizes: ['192x192'] },
    { src: `${TUSKY_ICON_ORIGIN}/icon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
  ];
}

/** Per-tool icons (ChatGPT resolves tool icons before server icons). URL only to keep tools/list small. */
export function toolIcons(): McpIcon[] {
  return [{ src: `${TUSKY_ICON_ORIGIN}/icon-192.png`, mimeType: 'image/png', sizes: ['192x192'] }];
}

/** Logo URL for OAuth metadata (non-standard `logo_uri` extension, as some clients read it). */
export const TUSKY_LOGO_URI = `${TUSKY_ICON_ORIGIN}/icon-512.png`;
