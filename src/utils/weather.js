const SKIES = ['☀️ Clear', '🌤️ Partly cloudy', '⛅ Mostly cloudy', '🌥️ Overcast'];
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/**
 * The weather for one part of a session, or for the whole event if iRacing gives no more detail.
 * precip_time_pct is ignored, as iRacing can send 100 for a dry session.
 */
function describeWeather(session, event) {
  const own = session?.weather_result;
  const from = own
    ? { sky: own.avg_skies, temp: own.avg_temp, wind: own.avg_wind_speed, dir: own.avg_wind_dir, rain: own.precip_mm }
    : event && { sky: event.skies, temp: event.temp_value, wind: event.wind_value, dir: event.wind_dir, rain: event.precip_mm_final_session };
  if (!from || !Number.isFinite(from.temp)) return null;
  const units = own ?? event;

  return {
    sky: SKIES[from.sky] ?? null,
    temp: `${Math.round(from.temp)} °${units.temp_units === 1 ? 'C' : 'F'}`,
    rain: from.rain > 0 ? '🌧️ Rain' : null,
    wind: Number.isFinite(from.wind)
      ? `Wind ${Math.round(from.wind)} ${units.wind_units === 1 ? 'km/h' : 'mph'} ${COMPASS[from.dir] ?? ''}`.trim()
      : null,
  };
}

/** One line of text, or an empty string when the weather isn't known. */
function weatherLine(weather, { short = false } = {}) {
  if (!weather) return '';
  return [weather.sky, weather.temp, weather.rain, short ? null : weather.wind].filter(Boolean).join(' • ');
}

module.exports = { describeWeather, weatherLine };
