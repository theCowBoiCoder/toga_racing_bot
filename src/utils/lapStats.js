const incidentTypes = {
  'car contact': '🚗 Car contact',
  contact: '🧱 Contact',
  'lost control': '🌀 Lost control',
  'off track': '🌱 Off track',
};
// Laps like these say nothing about race pace
const slowEvents = ['pitted', 'tow', 'car reset', 'discontinuity'];

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const has = (lap, events) => (lap?.lap_events ?? []).some((event) => events.includes(event));

function grade(percent) {
  if (percent <= 1) return 'Excellent 🎯';
  if (percent <= 2) return 'Consistent ✅';
  if (percent <= 3) return 'Fair 👍';
  return 'Inconsistent ⚠️';
}

/** Full racing laps: not the first lap, a pit stop, or the lap out of the pits. */
function racingLaps(laps) {
  const byNumber = new Map(laps.map((lap) => [lap.lap_number, lap]));
  return laps.filter((lap) => lap.lap_number > 1 && lap.lap_time > 0
    && !has(lap, slowEvents) && !has(byNumber.get(lap.lap_number - 1), slowEvents));
}

/** Average time and starting lap of the fastest three racing laps in a row. */
function bestThree(laps) {
  let best = null;
  for (let i = 0; i + 2 < laps.length; i++) {
    const run = laps.slice(i, i + 3);
    if (run[2].lap_number - run[0].lap_number !== 2) continue;
    const average = mean(run.map((lap) => lap.lap_time));
    if (!best || average < best.average) best = { average, from: run[0].lap_number };
  }
  return best;
}

/** Works out pace and consistency, or null for either when there are too few laps. */
function lapStats(allLaps) {
  const laps = [...allLaps].sort((a, b) => a.lap_number - b.lap_number);
  const racing = racingLaps(laps);
  const times = racing.map((lap) => lap.lap_time);
  const pace = times.length ? mean(times) : null;

  let consistency = null;
  if (times.length >= 3) {
    const variation = Math.sqrt(times.reduce((sum, time) => sum + (time - pace) ** 2, 0) / (times.length - 1));
    const percent = (variation / pace) * 100;
    consistency = { laps: times.length, variation, percent, grade: grade(percent), bestThree: bestThree(racing) };
  }

  const incidents = Object.entries(incidentTypes)
    .map(([event, label]) => ({ label, laps: laps.filter((lap) => has(lap, [event])).map((lap) => `L${lap.lap_number}`) }))
    .filter((incident) => incident.laps.length);

  return { pace, consistency, incidents };
}

module.exports = { lapStats };
