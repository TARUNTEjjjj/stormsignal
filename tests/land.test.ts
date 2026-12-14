import assert from 'node:assert/strict';
import test from 'node:test';
import { groundPoint, groundStyle, landCamera, warningData, BUILDING_LAYER } from '../src/land';
import { FOV, MIN_DISTANCE } from '../src/globe-scene';
import { warningOutlines } from '../src/globe';
import type { WeatherAlert } from '../src/types';

test('the geographic handoff accounts for latitude, viewport and the projection limit', () => {
  const at = (latitude: number, height: number) =>
    landCamera({ latitude, longitude: 179 }, height, MIN_DISTANCE, FOV);
  const equator = at(0, 560);
  assert.ok(equator.zoom > 5 && equator.zoom < 5.5);
  assert.equal(at(0, 1120).zoom, equator.zoom + 1);
  assert.ok(Math.abs(at(60, 560).zoom - equator.zoom + 1) < 1e-9);
  assert.deepEqual(groundPoint(at(-90, 0).centre), [179, -85]);
});
test('extrusion style preserves hidden parts, data attribution and a separate warning layer', () => {
  const style = groundStyle({
    version: 8,
    sources: {
      tiles: { type: 'vector', url: 'https://example.invalid/', attribution: 'map credit' },
    },
    layers: [
      {
        type: 'fill-extrusion',
        source: 'tiles',
        'source-layer': 'building',
        id: BUILDING_LAYER,
        filter: ['!', ['has', 'hide_3d']],
      },
    ],
  });
  const layer = style.layers[0];
  assert.equal(layer.type, 'fill-extrusion');
  assert.deepEqual(layer.filter, ['!', ['has', 'hide_3d']]);
  assert.deepEqual(layer.paint?.['fill-extrusion-height'], [
    'coalesce',
    ['get', 'render_height'],
    3,
  ]);
  assert.match(JSON.stringify(style.sources.tiles), /map credit/);
  assert.equal(style.layers.at(-1)?.id, 'active-warnings');
});
test('street outline updates drop expired alerts and do not include private bulletin fields', () => {
  const geometry = {
    type: 'Polygon',
    coordinates: [
      [
        [80, 13],
        [80.1, 13],
        [80.1, 13.1],
        [80, 13],
      ],
    ],
  };
  const alerts = [{ geometry, expires: 200, description: 'private' }] as unknown as WeatherAlert[];
  const data = (now: number) => warningData(warningOutlines(alerts, 0, 80, now));
  assert.equal(data(100).features.length, 1);
  assert.deepEqual(data(100).features[0].properties, {});
  assert.deepEqual(data(200).features, []);
});
