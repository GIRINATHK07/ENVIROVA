// Envirova Data Visualizations (Chart.js)

const chartInstances = {};

function destroyChart(id) {
  if (chartInstances[id]) {
    chartInstances[id].destroy();
    delete chartInstances[id];
  }
}

export function renderHourlyTempChart(canvasId, hourly24 = [], unit = 'C') {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart || !hourly24.length) return;
  destroyChart(canvasId);

  const conv = (c) => (unit === 'F' ? +((c * 9) / 5 + 32).toFixed(1) : c);
  const labels = hourly24.map((h) => h.time);
  const temps = hourly24.map((h) => conv(h.tempC));
  const hums = hourly24.map((h) => h.humidityPct);

  chartInstances[canvasId] = new window.Chart(el, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: `Temp (°${unit})`,
          data: temps,
          borderColor: '#f97316',
          backgroundColor: 'rgba(249, 115, 22, 0.14)',
          borderWidth: 2.5,
          pointRadius: 2.5,
          tension: 0.36,
          fill: true,
          yAxisID: 'yTemp'
        },
        {
          label: 'Humidity (%)',
          data: hums,
          borderColor: '#38bdf8',
          backgroundColor: 'rgba(56, 189, 248, 0.08)',
          borderWidth: 2,
          borderDash: [4, 3],
          pointRadius: 2,
          tension: 0.36,
          fill: false,
          yAxisID: 'yHum'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#cbd5e1', font: { family: 'Inter', size: 11 } } }
      },
      scales: {
        x: { ticks: { color: '#94a3b8', maxTicksLimit: 8 }, grid: { color: 'rgba(148,163,184,0.06)' } },
        yTemp: {
          position: 'left',
          title: { display: true, text: `°${unit}`, color: '#f97316' },
          ticks: { color: '#94a3b8' },
          grid: { color: 'rgba(148,163,184,0.08)' }
        },
        yHum: {
          position: 'right',
          min: 0,
          max: 100,
          title: { display: true, text: 'RH %', color: '#38bdf8' },
          ticks: { color: '#94a3b8' },
          grid: { drawOnChartArea: false }
        }
      }
    }
  });
}

export function renderRainfallChart(canvasId, forecast = []) {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  destroyChart(canvasId);

  const labels = forecast.map((d) => d.label);
  const rain = forecast.map((d) => d.rainMm);
  const risk = forecast.map((d) => d.riskScore);

  chartInstances[canvasId] = new window.Chart(el, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Rainfall (mm)',
          data: rain,
          backgroundColor: 'rgba(56, 189, 248, 0.55)',
          borderColor: '#38bdf8',
          borderWidth: 1.5,
          borderRadius: 6,
          yAxisID: 'yRain'
        },
        {
          label: 'Projected Fire Risk (%)',
          data: risk,
          type: 'line',
          borderColor: '#f97316',
          backgroundColor: 'rgba(249, 115, 22, 0.14)',
          borderWidth: 2.5,
          pointRadius: 4,
          pointBackgroundColor: risk.map((s) => (s > 80 ? '#ef4444' : '#f97316')),
          tension: 0.35,
          fill: true,
          yAxisID: 'yRisk'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#cbd5e1', font: { family: 'Inter', size: 12 } } }
      },
      scales: {
        x: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.08)' } },
        yRain: {
          position: 'left',
          beginAtZero: true,
          title: { display: true, text: 'Rainfall (mm)', color: '#38bdf8' },
          ticks: { color: '#94a3b8' },
          grid: { color: 'rgba(148,163,184,0.08)' }
        },
        yRisk: {
          position: 'right',
          min: 0,
          max: 100,
          title: { display: true, text: 'Fire Risk %', color: '#f97316' },
          ticks: { color: '#94a3b8' },
          grid: { drawOnChartArea: false }
        }
      }
    }
  });
}

export function renderHistoricalYearChart(canvasId, records = []) {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  destroyChart(canvasId);

  const byYear = {};
  records.forEach((r) => {
    byYear[r.year] = (byYear[r.year] || 0) + Number(r.burned_ha || 0);
  });
  const years = Object.keys(byYear).sort();
  const values = years.map((y) => Math.round(byYear[y]));

  chartInstances[canvasId] = new window.Chart(el, {
    type: 'bar',
    data: {
      labels: years,
      datasets: [{
        label: 'Burned Area (ha)',
        data: values,
        backgroundColor: 'rgba(239, 68, 68, 0.58)',
        borderColor: '#ef4444',
        borderWidth: 1.5,
        borderRadius: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: '#cbd5e1' } } },
      scales: {
        x: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.08)' } },
        y: { beginAtZero: true, ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.08)' } }
      }
    }
  });
}

export function renderHistoricalCauseChart(canvasId, records = []) {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  destroyChart(canvasId);

  const counts = {};
  records.forEach((r) => {
    counts[r.cause] = (counts[r.cause] || 0) + 1;
  });
  const labels = Object.keys(counts);
  const values = labels.map((l) => counts[l]);
  const palette = ['#ef4444', '#f97316', '#f59e0b', '#a855f7', '#38bdf8', '#10b981'];

  chartInstances[canvasId] = new window.Chart(el, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{
        data: values,
        backgroundColor: palette.slice(0, labels.length),
        borderColor: '#0c1311',
        borderWidth: 2
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { color: '#cbd5e1', padding: 12, font: { size: 11 } } }
      },
      cutout: '62%'
    }
  });
}
