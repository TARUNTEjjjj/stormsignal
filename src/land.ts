import type { StyleSpecification } from 'maplibre-gl';
import type { LatLon, WarningOutline } from './globe';

export const BUILDING_ZOOM = 16.7;
export const LAND_MIN_ZOOM = 2;
export const BUILDING_LAYER = 'building-3d';

export interface LandCamera {
  centre: LatLon;
  zoom: number;
}

/** Match ground metres per pixel at the centre of the perspective camera to a 512px vector tile. */
export function landCamera(
  centre: LatLon,
  height: number,
  distance: number,
  fov: number,
): LandCamera {
  const span = 2 * (distance - 1) * Math.tan((fov * Math.PI) / 360);
  const pixels = (2 * Math.PI * Math.cos((centre.latitude * Math.PI) / 180) * height) / span;
  return { centre, zoom: Math.max(LAND_MIN_ZOOM + 1, Math.min(9, Math.log2(pixels / 512))) };
}

export function groundPoint({ latitude, longitude }: LatLon): [number, number] {
  return [longitude, Math.max(-85, Math.min(85, latitude))];
}

export function warningData(outlines: WarningOutline[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: outlines.map(({ outline }) => ({
      type: 'Feature',
      properties: {},
      geometry: outline,
    })),
  };
}

/** Keep the basemap's own street labels, attribution, building parts and hide_3d exclusions. */
export function groundStyle(style: StyleSpecification): StyleSpecification {
  for (const layer of style.layers) {
    if (layer.type === 'background')
      layer.paint = { ...layer.paint, 'background-color': '#e5e9ed' };
    if (layer.type === 'fill') {
      const colors: Record<string, string> = {
        water: '#78c2ed',
        park: '#a9d5aa',
        landcover_wood: '#95c895',
        landcover_grass: '#b7dfb9',
        landuse_residential: '#dbe2e9',
      };
      if (colors[layer.id]) layer.paint = { ...layer.paint, 'fill-color': colors[layer.id] };
    }
  }
  const buildings = style.layers.find((layer) => layer.id === BUILDING_LAYER);
  if (buildings?.type === 'fill-extrusion') {
    buildings.paint = {
      ...buildings.paint,
      'fill-extrusion-color': [
        'interpolate',
        ['linear'],
        ['coalesce', ['get', 'render_height'], 0],
        0,
        '#ffffff',
        25,
        '#e6ecf4',
        90,
        '#ccdef0',
        250,
        '#a6cbe2',
      ],
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 3],
      'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      'fill-extrusion-vertical-gradient': true,
      'fill-extrusion-opacity': 1,
    };
  }
  style.light = { anchor: 'viewport', color: '#f7fbff', intensity: 0.47, position: [1.5, 215, 40] };
  style.sources.warnings = { type: 'geojson', data: warningData([]) };
  style.layers.push({
    id: 'active-warnings',
    type: 'line',
    source: 'warnings',
    paint: { 'line-color': '#b71244', 'line-width': 3, 'line-dasharray': [3, 2] },
  });
  return style;
}
