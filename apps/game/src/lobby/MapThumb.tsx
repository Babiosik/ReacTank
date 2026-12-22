import { HULLS, MAP_THUMBS, MAPS, mapThumbnail, type MapData } from '@tanks/shared';

/** Locally drawn thumbnails (maps the server sent without one, e.g. built-ins offline), per map object. */
const drawn = new WeakMap<MapData, string>();

function drawThumb(map: MapData): string {
  const cached = drawn.get(map);
  if (cached !== undefined) return cached;
  let url = '';
  try {
    const t = mapThumbnail(map, HULLS);
    const c = document.createElement('canvas');
    c.width = t.width;
    c.height = t.height;
    const ctx = c.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(t.width, t.height);
      img.data.set(t.rgba);
      ctx.putImageData(img, 0, 0);
      url = c.toDataURL('image/png');
    }
  } catch {
    // no canvas (tests): no picture
  }
  drawn.set(map, url);
  return url;
}

/**
 * Top-view picture of a map (stage 13b): the PNG the admin made when it was
 * published, else drawn here from the map file.
 */
export function MapThumb({ mapId, className }: { mapId: string; className?: string }) {
  const map = MAPS[mapId];
  if (!map) return null;
  const src = MAP_THUMBS[mapId] ?? drawThumb(map);
  if (!src) return null;
  return <img className={`map-thumb ${className ?? ''}`} src={src} alt={map.name} title={map.name} width={map.width >= map.height ? 160 : undefined} />;
}
