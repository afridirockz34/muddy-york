// Live weather for a saved spot → the inputs the alert scorer needs.
export async function fetchWeather(lat, lon) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=wind_speed_10m,pressure_msl,cloud_cover&daily=temperature_2m_max,temperature_2m_min,precipitation_sum` +
    `&past_days=5&forecast_days=1&timezone=America%2FToronto`;
  // A slow weather service shouldn't hang the request: 8 s per try, one retry.
  let d = null;
  for (let k = 0; k < 2 && !d; k++) {
    try { const r = await fetch(u, { signal: AbortSignal.timeout(8000) }); if (r.ok) d = await r.json(); } catch { /* retry */ }
  }
  if (!d) throw new Error("wx");
  const dm = d.daily, n = dm.time.length;
  let sum = 0, c = 0;
  for (let i = Math.max(0, n - 3); i < n; i++) { sum += (dm.temperature_2m_max[i] + dm.temperature_2m_min[i]) / 2; c++; }
  const airMean = c ? sum / c : 15;
  let days = null;
  for (let i = n - 1; i >= 0; i--) { if ((dm.precipitation_sum[i] || 0) > 2) { days = n - 1 - i; break; } }
  if (days == null) days = n + 1;
  const p48 = (dm.precipitation_sum[n - 1] || 0) + (dm.precipitation_sum[n - 2] || 0);
  const flow = p48 >= 35 ? "Blown out" : p48 >= 12 ? "High / stained" : days >= 6 ? "Low / clear" : "Normal";
  return { airMean, days, flow, p48, wind: d.current?.wind_speed_10m, cloud: d.current?.cloud_cover, pressureTrend: null };
}
