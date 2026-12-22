// Pure JS A* Emergency Route Finder
// Computes the safest rescue/evacuation corridor around active fire hotspots & wind-driven smoke plumes

import { haversineKm } from './ai-model.js';

export function computeSafeRoute(start, end, hazards = [], windDirDeg = 245) {
  // Build a 22x22 tactical grid spanning start & end with padding
  const minLat = Math.min(start.lat, end.lat) - 0.06;
  const maxLat = Math.max(start.lat, end.lat) + 0.06;
  const minLng = Math.min(start.lng, end.lng) - 0.06;
  const maxLng = Math.max(start.lng, end.lng) + 0.06;
  const N = 22;

  const toCoord = (r, c) => ({
    lat: minLat + (r / (N - 1)) * (maxLat - minLat),
    lng: minLng + (c / (N - 1)) * (maxLng - minLng)
  });

  const toCell = (pt) => ({
    r: Math.max(0, Math.min(N - 1, Math.round(((pt.lat - minLat) / (maxLat - minLat)) * (N - 1)))),
    c: Math.max(0, Math.min(N - 1, Math.round(((pt.lng - minLng) / (maxLng - minLng)) * (N - 1))))
  });

  // Downwind vector (where smoke/fire blows TO)
  const rad = ((windDirDeg + 180) * Math.PI) / 180;
  const dLatWind = Math.cos(rad);
  const dLngWind = Math.sin(rad);

  const cellRisk = (r, c) => {
    const pt = toCoord(r, c);
    let penalty = 0;
    for (const h of hazards) {
      const dist = haversineKm(pt.lat, pt.lng, h.latitude, h.longitude);
      const radius = (h.radiusKm || 2.8) * (1 + (h.confidence || 85) / 250);
      if (dist < radius * 2.2) {
        penalty += Math.pow(Math.max(0, (radius * 2.2 - dist) / radius), 2) * 14;
      }
      // Downwind smoke/ember cone penalty
      const vLat = pt.lat - h.latitude;
      const vLng = pt.lng - h.longitude;
      const mag = Math.hypot(vLat, vLng) || 1;
      const dot = (vLat / mag) * dLatWind + (vLng / mag) * dLngWind;
      if (dot > 0.5 && dist < radius * 4.5) {
        penalty += dot * 6.5 * Math.max(0, 1 - dist / (radius * 4.5));
      }
    }
    return penalty;
  };

  const sCell = toCell(start);
  const eCell = toCell(end);
  const key = (r, c) => `${r},${c}`;

  const open = new Set([key(sCell.r, sCell.c)]);
  const cameFrom = {};
  const gScore = { [key(sCell.r, sCell.c)]: 0 };
  const fScore = {
    [key(sCell.r, sCell.c)]: Math.hypot(eCell.r - sCell.r, eCell.c - sCell.c)
  };
  const dirs = [
    [-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1],
    [-1, -1, 1.414], [-1, 1, 1.414], [1, -1, 1.414], [1, 1, 1.414]
  ];

  let iter = 0;
  while (open.size > 0 && iter++ < 2500) {
    let bestKey = null;
    let bestF = Infinity;
    for (const k of open) {
      if ((fScore[k] ?? Infinity) < bestF) {
        bestF = fScore[k];
        bestKey = k;
      }
    }
    if (!bestKey) break;
    const [cr, cc] = bestKey.split(',').map(Number);
    if (cr === eCell.r && cc === eCell.c) break;

    open.delete(bestKey);
    for (const [dr, dc, stepCost] of dirs) {
      const nr = cr + dr;
      const nc = cc + dc;
      if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
      const nk = key(nr, nc);
      const risk = cellRisk(nr, nc);
      const tentativeG = (gScore[bestKey] ?? Infinity) + stepCost + risk * 1.9;
      if (tentativeG < (gScore[nk] ?? Infinity)) {
        cameFrom[nk] = bestKey;
        gScore[nk] = tentativeG;
        fScore[nk] = tentativeG + Math.hypot(eCell.r - nr, eCell.c - nc);
        open.add(nk);
      }
    }
  }

  // Reconstruct path
  const rawPath = [];
  let curr = key(eCell.r, eCell.c);
  if (!cameFrom[curr] && curr !== key(sCell.r, sCell.c)) {
    rawPath.push([start.lat, start.lng], [end.lat, end.lng]);
  } else {
    while (curr) {
      const [r, c] = curr.split(',').map(Number);
      const pt = toCoord(r, c);
      rawPath.unshift([pt.lat, pt.lng]);
      curr = cameFrom[curr];
    }
    rawPath[0] = [start.lat, start.lng];
    rawPath[rawPath.length - 1] = [end.lat, end.lng];
  }

  // Compute safe path vs direct path metrics
  const measure = (pts) => {
    let distKm = 0;
    let maxRisk = 0;
    let sumRisk = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) distKm += haversineKm(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
      let ptRisk = 0;
      for (const h of hazards) {
        const d = haversineKm(pts[i][0], pts[i][1], h.latitude, h.longitude);
        if (d < 4.5) ptRisk += Math.max(0, (4.5 - d) / 4.5) * 80;
      }
      maxRisk = Math.max(maxRisk, ptRisk);
      sumRisk += ptRisk;
    }
    const avgRisk = Math.min(100, Math.round(sumRisk / Math.max(1, pts.length)));
    return { distKm: +distKm.toFixed(1), exposurePct: avgRisk, peakPct: Math.min(100, Math.round(maxRisk)) };
  };

  // Smooth direct line sampled for comparison
  const directSamples = Array.from({ length: 16 }, (_, i) => [
    start.lat + (end.lat - start.lat) * (i / 15),
    start.lng + (end.lng - start.lng) * (i / 15)
  ]);

  const safeStats = measure(rawPath);
  const directStats = measure(directSamples);
  const etaMin = Math.max(5, Math.round((safeStats.distKm / 34) * 60)); // ~34 km/h forest rescue vehicle avg

  return {
    safePath: rawPath,
    directPath: [[start.lat, start.lng], [end.lat, end.lng]],
    distanceKm: safeStats.distKm,
    directDistanceKm: directStats.distKm,
    etaMin,
    riskExposurePct: safeStats.exposurePct,
    directExposurePct: directStats.exposurePct,
    riskReductionPct: Math.max(0, directStats.exposurePct - safeStats.exposurePct),
    avoidedCount: hazards.filter((h) => {
      const midLat = (start.lat + end.lat) / 2;
      const midLng = (start.lng + end.lng) / 2;
      return haversineKm(midLat, midLng, h.latitude, h.longitude) <= Math.max(6, directStats.distKm * 0.7);
    }).length
  };
}
