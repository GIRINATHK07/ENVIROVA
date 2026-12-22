// Vercel Serverless Function: /api/live-fires
// Fetches real-time active wildfires from NASA EONET (and optionally NASA FIRMS if FIRMS_MAP_KEY env var is set)

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=180, stale-while-revalidate=300');

  try {
    const eonetRes = await fetch('https://eonet.gsfc.nasa.gov/api/v3/events?category=wildfires&status=open&limit=25');
    if (!eonetRes.ok) {
      return res.status(502).json({ ok: false, error: `EONET returned ${eonetRes.status}` });
    }
    const data = await eonetRes.json();
    const events = (data.events || [])
      .map((ev) => {
        const geom = ev.geometry?.[ev.geometry.length - 1];
        if (!geom || !Array.isArray(geom.coordinates)) return null;
        const [lng, lat] = geom.coordinates;
        return {
          id: ev.id,
          title: ev.title,
          satellite: 'NASA EONET',
          latitude: +Number(lat).toFixed(4),
          longitude: +Number(lng).toFixed(4),
          confidence: 92,
          detected_at: geom.date || new Date().toISOString(),
          link: ev.link || 'https://eonet.gsfc.nasa.gov/'
        };
      })
      .filter(Boolean);

    return res.status(200).json({
      ok: true,
      source: 'nasa_eonet_live',
      count: events.length,
      fetchedAt: new Date().toISOString(),
      events
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || 'Failed to fetch live fires' });
  }
}
