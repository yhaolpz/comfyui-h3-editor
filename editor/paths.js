// The editor page sits one directory below the ComfyUI web root, including on a proxy.
export function serverURL(path) {
  const root = new URL("../", location.href);
  return new URL(path.replace(/^\/+/, ""), root).href;
}
