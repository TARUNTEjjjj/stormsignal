import { useEffect, useRef, useState } from 'react';
import type { Place } from '../types';
import type { WarningOutline } from '../globe';
import type { LandCamera } from '../land';
import type { LandMap } from '../land-map';
import './LandView.css';

interface Props {
  place: Place;
  camera: LandCamera;
  motion: boolean;
  outlines: WarningOutline[];
  outlineKey: string;
  count: number;
  onSelect(place: Place): void;
  onBack(): void;
}

export default function LandView(props: Props) {
  const { place, motion, camera, count, outlineKey } = props;
  const current = useRef(props);
  current.current = props;
  const holder = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const map = useRef<LandMap | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState({ message: 'Loading street map…', failed: false });
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
    let active = true;
    const update = (message: string, failed: boolean) => {
      if (active) setStatus({ message, failed });
    };
    import('../land-map')
      .then(({ createLandMap }) => {
        if (!active || !holder.current || !panel.current) return;
        map.current = createLandMap(holder.current, panel.current, camera, current.current, {
          update,
          back: () => current.current.onBack(),
          picked: (p) => current.current.onSelect(p),
        });
      })
      .catch(() => update('The 3D street map could not start.', true));
    return () => {
      active = false;
      map.current?.destroy();
      map.current = null;
    };
  }, [camera, attempt]);
  useEffect(
    () => map.current?.update(current.current),
    [place.latitude, place.longitude, motion, outlineKey],
  );
  return (
    <div
      className="land-panel"
      ref={panel}
      role="region"
      aria-label="Street and building detail"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !document.fullscreenElement) props.onBack();
      }}
    >
      <div className="land-tools">
        <button ref={back} type="button" onClick={props.onBack}>
          ← Globe
        </button>
        <strong>{place.name}</strong>
        <button type="button" onClick={() => map.current?.locate()}>
          Recenter
        </button>
        <button type="button" onClick={() => map.current?.overhead()}>
          Top view
        </button>
        <button type="button" className="land-primary" onClick={() => map.current?.buildings()}>
          3D buildings
        </button>
      </div>
      <div ref={holder} className="land-surface" />
      <div className="land-caption">
        <span role="status">{status.message}</span>{' '}
        {status.failed && (
          <button
            type="button"
            onClick={() => {
              setStatus({ message: 'Loading street map…', failed: false });
              setAttempt((value) => value + 1);
            }}
          >
            Retry
          </button>
        )}
        {Math.abs(place.latitude) > 85 && (
          <span> Street coverage ends at 85° latitude. The selected point is outside the map.</span>
        )}
        <p>
          Tap to select a forecast point. Coverage varies and heights may be estimated.{' '}
          <a
            href="#alerts"
            onClick={() => {
              if (document.fullscreenElement === panel.current)
                void document.exitFullscreen().catch(() => {});
            }}
          >
            {count ? `${count} active warning${count === 1 ? '' : 's'}` : 'Check warnings'}
          </a>
          {count > 0 && ' · Dashed lines show supplied outlines only.'}
        </p>
      </div>
    </div>
  );
}
