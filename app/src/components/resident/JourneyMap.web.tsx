// Web map of home and the destination. The view is fitted only when the destination changes.
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text } from 'react-native';
import 'leaflet/dist/leaflet.css';
import type { JourneyMapProps } from './JourneyMap';
import { useDash } from './parts';
import { createTextElement } from './safeMap';

export default function JourneyMap({ origin, destination }: JourneyMapProps) {
  const { c, s } = useDash();
  const element = useRef<HTMLDivElement>(null);
  const map = useRef<import('leaflet').Map | null>(null);
  const layer = useRef<import('leaflet').LayerGroup | null>(null);
  const tiles = useRef<import('leaflet').TileLayer | null>(null);
  const lib = useRef<typeof import('leaflet') | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    void import('leaflet').then((L) => {
      if (!live || !element.current) return;
      lib.current = L;
      map.current = L.map(element.current, { scrollWheelZoom: false, zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false });
      tiles.current = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap' })
        .on('tileerror', () => { if (live) setFailed(true); })
        .addTo(map.current);
      layer.current = L.layerGroup().addTo(map.current);
      setReady(true);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; map.current?.remove(); map.current = null; tiles.current = null; };
  }, []);

  useEffect(() => {
    if (!ready || !map.current) return;
    map.current.fitBounds([[origin.lat, origin.lng], [destination.lat, destination.lng]], { padding: [40, 40], maxZoom: 14, animate: false });
  }, [ready, destination.lat, destination.lng, origin.lat, origin.lng]);

  // Panes stay mounted while hidden, and tabs/windows can resize the container.
  useEffect(() => {
    if (!ready || !map.current) return;
    const container = element.current;
    const invalidate = () => { map.current?.invalidateSize(); };
    let observer: ResizeObserver | null = null;
    if (container && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(invalidate);
      observer.observe(container);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', invalidate);
    }
    const timer = setTimeout(invalidate, 0);
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', invalidate);
      }
    };
  }, [ready]);

  useEffect(() => {
    const L = lib.current;
    if (!ready || !L || !layer.current) return;
    layer.current.clearLayers();
    const dot = (lat: number, lng: number, fill: string, label: string) =>
      L.circleMarker([lat, lng], { radius: 9, color: '#FFFFFF', weight: 3, fillColor: fill, fillOpacity: 1 })
        .bindTooltip(createTextElement(document, label), { direction: 'top' })
        .addTo(layer.current!);
    dot(origin.lat, origin.lng, c.ink, 'Home area');
    dot(destination.lat, destination.lng, c.green, destination.name);
  }, [ready, origin.lat, origin.lng, destination.lat, destination.lng, destination.name, c]);

  const retry = () => {
    setFailed(false);
    map.current?.invalidateSize();
    tiles.current?.redraw();
  };

  return (
    <>
      <div ref={element} role="region" aria-label={`Map of your home area and ${destination.name}. Distance is described below.`}
        style={{ height: 240, width: '100%', borderRadius: 12, overflow: 'hidden', border: `1px solid ${c.border}`, background: c.cream, zIndex: 0 }} />
      {failed && (
        <>
          <Text style={s.secondary}>Map tiles could not load. The distance is described below.</Text>
          <Pressable accessibilityRole="button" onPress={retry} style={({ pressed }) => [{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }, pressed && { opacity: 0.7 }]}>
            <Text style={{ fontFamily: 'IBMPlexSans_500Medium', fontSize: 15, color: c.green, textDecorationLine: 'underline' }}>Try loading the map again</Text>
          </Pressable>
        </>
      )}
    </>
  );
}
