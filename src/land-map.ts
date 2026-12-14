import {
  Map as VectorMap,
  FullscreenControl,
  Marker,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  BUILDING_LAYER,
  BUILDING_ZOOM,
  LAND_MIN_ZOOM,
  groundPoint,
  groundStyle,
  warningData,
  type LandCamera,
} from './land';
import { pointPlace, type WarningOutline } from './globe';
import type { Place } from './types';

export interface LandState {
  place: Place;
  outlines: WarningOutline[];
  motion: boolean;
}
export interface LandEvents {
  update(message: string, failed: boolean): void;
  picked(place: Place): void;
  back(): void;
}
export type LandMap = ReturnType<typeof createLandMap>;

export function createLandMap(
  host: HTMLDivElement,
  panel: HTMLElement,
  camera: LandCamera,
  initial: LandState,
  events: LandEvents,
) {
  setWorkerUrl(workerUrl);
  const map = new VectorMap({
    container: host,
    style: import.meta.env.VITE_LAND_STYLE || 'https://tiles.openfreemap.org/styles/liberty',
    transformStyle: (_, style) => groundStyle(style),
    center: groundPoint(camera.centre),
    zoom: camera.zoom,
    minZoom: LAND_MIN_ZOOM,
    maxZoom: 20,
    pitch: camera.zoom >= 14 ? 55 : 0,
    bearing: camera.zoom >= 14 ? -22 : 0,
    maxPitch: 70,
    maxTileCacheSize: 96,
    cooperativeGestures: true,
    canvasContextAttributes: { antialias: true },
  });
  let active = true;
  let loaded = false;
  let failed = false;
  let state = initial;
  const fail = () => {
    if (!active) return;
    failed = true;
    events.update('Some street or building data could not load.', true);
  };
  const timeout = window.setTimeout(fail, 18000);
  const pin = document.createElement('span');
  pin.className = 'land-pin';
  pin.setAttribute('aria-hidden', 'true');
  const marker = new Marker({ element: pin });
  const showPlace = () => {
    if (Math.abs(state.place.latitude) > 85) marker.remove();
    else marker.setLngLat(groundPoint(state.place)).addTo(map);
  };
  const showWarnings = () => {
    if (loaded)
      void map
        .getSource<GeoJSONSource>('warnings')
        ?.setData(warningData(state.outlines))
        .catch(fail);
  };
  const duration = () => (state.motion ? 650 : 0);
  const buildings = () => {
    map.easeTo({ zoom: Math.max(BUILDING_ZOOM, map.getZoom()), pitch: 55, duration: duration() });
  };
  const size = new ResizeObserver(() => map.resize());
  const destroy = () => {
    active = false;
    window.clearTimeout(timeout);
    size.disconnect();
    marker.remove();
    map.remove();
  };
  try {
    map.on('error', (event) => {
      if ('sourceId' in event || !loaded) fail();
    });
    map.on('movestart', () => {
      if (loaded && map.getLayer(BUILDING_LAYER)) failed = false;
    });
    map.on('webglcontextlost', fail);
    map.on('load', () => {
      loaded = true;
      window.clearTimeout(timeout);
      showWarnings();
      if (!map.getLayer(BUILDING_LAYER)) fail();
    });
    map.on('idle', () => {
      if (!active || failed || !loaded) return;
      events.update(
        map.getZoom() < 14
          ? 'Zoom in for individual buildings.'
          : map.queryRenderedFeatures(undefined, { layers: [BUILDING_LAYER] }).length
            ? 'Mapped buildings in view.'
            : 'No building footprints visible here.',
        false,
      );
    });
    map.on('click', ({ lngLat }) => events.picked(pointPlace(lngLat.lat, lngLat.lng)));
    let streetLevel = camera.zoom >= 14;
    map.on('zoomend', () => {
      if (map.getZoom() <= LAND_MIN_ZOOM + 0.001) events.back();
      else if (map.getZoom() >= 14 && !streetLevel && map.getPitch() < 15) {
        streetLevel = true;
        map.easeTo({ pitch: 52, duration: duration() });
      } else {
        streetLevel = map.getZoom() >= 14;
        if (map.getZoom() < 10 && map.getPitch() > 0)
          map.easeTo({ pitch: 0, duration: duration() });
      }
    });
    map.addControl(new NavigationControl({ visualizePitch: true }));
    map.addControl(new FullscreenControl({ container: panel }));
    map.addControl(new ScaleControl({ unit: 'metric' }));
    showPlace();
    size.observe(host);
    map
      .getCanvas()
      .setAttribute(
        'aria-label',
        'Street map. Arrow keys pan, plus and minus zoom. Shift and arrows rotate or tilt.',
      );
  } catch (error) {
    destroy();
    throw error;
  }
  return {
    buildings,
    overhead: () => map.easeTo({ pitch: 0, bearing: 0, duration: duration() }),
    locate: () => map.easeTo({ center: groundPoint(state.place), duration: duration() }),
    update(next: LandState) {
      const changed =
        next.place.latitude !== state.place.latitude ||
        next.place.longitude !== state.place.longitude;
      const warningsChanged = next.outlines !== state.outlines;
      state = next;
      if (changed) {
        showPlace();
        map.jumpTo({ center: groundPoint(next.place) });
      }
      if (warningsChanged) showWarnings();
    },
    destroy,
  };
}
