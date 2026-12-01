import type { AmapMap, AmapSdk } from "./amapLoader";

/** AMap owns the camera and gestures. This layer paints live imagery at AMap's current XYZ level. */
export function addCqAmapImagery(sdk: AmapSdk, map: AmapMap, endpoint: string, ready: () => void, alive: () => boolean) {
  if (!sdk.CustomLayer) return;
  const canvas = document.createElement("canvas");
  canvas.dataset.cqAmapImagery = "true";
  canvas.style.pointerEvents = "none";
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const images = new Map<string, HTMLImageElement>();
  const layer = new sdk.CustomLayer(canvas, { zooms: [7, 20], zIndex: -1 });
  let drawing = 0;
  let disposed = false;
  let announced = false;
  const schedule = () => {
    if (disposed || !alive() || drawing) return;
    drawing = requestAnimationFrame(draw);
  };
  function draw() {
    drawing = 0;
    const bounds = map.getBounds();
    const { width, height } = map.getSize();
    if (!bounds || !width || !height) return;
    const west = bounds.getSouthWest(), east = bounds.getNorthEast();
    const z = Math.min(19, Math.floor(map.getZoom()));
    if (z < 7) { ctx!.clearRect(0, 0, canvas.width, canvas.height); return; }
    const n = 2 ** z;
    const col = (lon: number) => Math.floor((lon + 180) / 360 * n);
    const row = (lat: number) => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * n / 2);
    const lon = (x: number) => x / n * 360 - 180;
    const lat = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx!.clearRect(0, 0, width, height);
    const left = Math.max(col(west.lng), col(104)), right = Math.min(col(east.lng), col(111));
    const top = Math.max(row(east.lat), row(33)), bottom = Math.min(row(west.lat), row(27));
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const key = `${z}/${x}/${y}`;
        let image = images.get(key);
        if (!image) {
          image = new Image();
          image.onload = schedule;
          image.src = endpoint + key;
          images.set(key, image);
        }
        if (image.complete && image.naturalWidth) {
          const a = map.lngLatToContainer([lon(x),lat(y)]);
          const b = map.lngLatToContainer([lon(x+1),lat(y+1)]);
          ctx!.drawImage(image, a.x, a.y, b.x-a.x+.5, b.y-a.y+.5);
          if (!announced) { announced = true; ready(); }
        }
      }
    }
    while (images.size > 192) images.delete(images.keys().next().value!);
  }
  layer.render = schedule;
  const events = ["mapmove","zoomchange","resize","complete"];
  events.forEach(event => map.on(event, schedule));
  map.add(layer);
  schedule();
  return () => {
    disposed = true;
    cancelAnimationFrame(drawing);
    if (!alive()) return;
    events.forEach(event => map.off(event, schedule));
    map.remove(layer);
  };
}
