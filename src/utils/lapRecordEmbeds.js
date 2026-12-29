const { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown } = require('discord.js');
const { weatherLine } = require('./weather');

const TOGA_PURPLE = 0x1a0b4c;
const RANKING_PREFIX = 'laprank:';
const PRACTICE_PREFIX = 'lappractice:';
const RANKING_SIZE = 20;
const medals = ['🥇', '🥈', '🥉'];

function formatTime(ms) {
  const minutes = String(Math.floor(ms / 60000)).padStart(2, '0');
  return `${minutes}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
}

const seconds = (ms) => (ms / 1000).toFixed(3);
const resultUrl = (id) => `https://members-ng.iracing.com/web/racing/results-stats/results?subsessionid=${id}`;
const header = (logoUrl, practice) => ({
  color: TOGA_PURPLE,
  author: { name: `TOGA Racing • ${practice ? 'Practice & Qualifying Laps' : 'Lap Records'}`, icon_url: logoUrl },
  thumbnail: logoUrl ? { url: logoUrl } : undefined,
});

/** The channel message for a new or beaten team record, or for the fastest practice or qualifying lap. */
function buildRecordMessage({ key, board, previous, record }, logoUrl, { role, practice = false, driverId, beatenId } = {}) {
  const title = practice
    ? (previous ? '⏱️ Fastest team lap beaten!' : '⏱️ New fastest team lap!')
    : (previous ? '🏆 Improved team lap record!' : '🏆 New team lap record!');
  const weather = weatherLine(record.weather);
  const line = (lap, gain = '') => `\`${formatTime(lap.time)}\`${gain} – **${escapeMarkdown(lap.driver)}**`;
  const embed = {
    ...header(logoUrl, practice),
    title,
    url: resultUrl(record.subsessionId),
    description: [
      `🛣️ **Track:** ${escapeMarkdown(board.track)}`,
      `🏷️ **Class:** ${escapeMarkdown(board.className)}`,
      `🏎️ **Car:** ${escapeMarkdown(record.car)}`,
      weather ? `🌡️ **Weather:** ${weather}` : null,
      '',
      previous ? `**Old:** ${line(previous)}` : null,
      `**New:** ${line(record, previous ? ` (-${seconds(previous.time - record.time)}s)` : '')}`,
      role ? `\n<@&${role.roleId}> now belongs to <@${role.holder}>` : null,
      `-# ${practice ? `Set in ${record.session} • session` : 'Race'} started <t:${Math.floor(Date.parse(record.date) / 1000)}:f>`,
    ].filter((text) => text !== null).join('\n'),
  };
  const button = new ButtonBuilder()
    .setCustomId((practice ? PRACTICE_PREFIX : RANKING_PREFIX) + key).setLabel('View ranking').setEmoji('📊').setStyle(ButtonStyle.Secondary);
  // Tags only notify people from the message text, not from inside the embed
  const beaten = beatenId && beatenId !== driverId ? beatenId : null;
  return {
    content: driverId ? `<@${driverId}>${beaten ? ` just beat <@${beaten}>'s time!` : ''}` : undefined,
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(button)],
    allowedMentions: { users: [driverId, beaten].filter(Boolean) },
  };
}

function buildRankingEmbed(board, drivers, logoUrl, practice = false) {
  const lines = drivers.slice(0, RANKING_SIZE).map((lap, i) => {
    const gap = i === 0 ? '' : ` +${seconds(lap.time - drivers[0].time)}s`;
    const details = [escapeMarkdown(lap.car), practice ? lap.session : null, weatherLine(lap.weather, { short: true })];
    return `${medals[i] ?? `**${i + 1}.**`} \`${formatTime(lap.time)}\`${gap} – **${escapeMarkdown(lap.driver)}**\n-# ${details.filter(Boolean).join(' • ')}`;
  });
  return {
    ...header(logoUrl, practice),
    title: `📊 ${escapeMarkdown(board.track)}`.slice(0, 256),
    description: [`**${escapeMarkdown(board.className)}**`, '', ...lines].join('\n'),
  };
}

module.exports = { PRACTICE_PREFIX, RANKING_PREFIX, buildRankingEmbed, buildRecordMessage, formatTime };
