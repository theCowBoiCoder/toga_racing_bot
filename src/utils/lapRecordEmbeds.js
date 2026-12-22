const { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown } = require('discord.js');

const TOGA_PURPLE = 0x1a0b4c;
const RANKING_PREFIX = 'laprank:';
const RANKING_SIZE = 20;
const medals = ['🥇', '🥈', '🥉'];

function formatTime(ms) {
  const minutes = String(Math.floor(ms / 60000)).padStart(2, '0');
  return `${minutes}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
}

const seconds = (ms) => (ms / 1000).toFixed(3);
const resultUrl = (id) => `https://members-ng.iracing.com/web/racing/results-stats/results?subsessionid=${id}`;
const header = (logoUrl) => ({
  color: TOGA_PURPLE,
  author: { name: 'TOGA Racing • Lap Records', icon_url: logoUrl },
  thumbnail: logoUrl ? { url: logoUrl } : undefined,
});

/** The channel message for a new or beaten team record. */
function buildRecordMessage({ key, board, previous, record }, logoUrl, role) {
  const line = (lap, gain = '') => `\`${formatTime(lap.time)}\`${gain} – **${escapeMarkdown(lap.driver)}**`;
  const embed = {
    ...header(logoUrl),
    title: previous ? '🏆 Improved team lap record!' : '🏆 New team lap record!',
    url: resultUrl(record.subsessionId),
    description: [
      `🛣️ **Track:** ${escapeMarkdown(board.track)}`,
      `🏷️ **Class:** ${escapeMarkdown(board.className)}`,
      `🏎️ **Car:** ${escapeMarkdown(record.car)}`,
      '',
      previous ? `**Old:** ${line(previous)}` : null,
      `**New:** ${line(record, previous ? ` (-${seconds(previous.time - record.time)}s)` : '')}`,
      role ? `\n<@&${role.roleId}> now belongs to <@${role.holder}>` : null,
      `-# Set in ${record.session} • <t:${Math.floor(Date.parse(record.date) / 1000)}:f>`,
    ].filter((text) => text !== null).join('\n'),
  };
  const button = new ButtonBuilder()
    .setCustomId(RANKING_PREFIX + key).setLabel('View ranking').setEmoji('📊').setStyle(ButtonStyle.Secondary);
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)], allowedMentions: { parse: [] } };
}

function buildRankingEmbed(board, drivers, logoUrl) {
  const lines = drivers.slice(0, RANKING_SIZE).map((lap, i) => {
    const gap = i === 0 ? '' : ` +${seconds(lap.time - drivers[0].time)}s`;
    return `${medals[i] ?? `**${i + 1}.**`} \`${formatTime(lap.time)}\`${gap} – **${escapeMarkdown(lap.driver)}**\n-# ${escapeMarkdown(lap.car)} • ${lap.session}`;
  });
  return {
    ...header(logoUrl),
    title: `📊 ${escapeMarkdown(board.track)}`.slice(0, 256),
    description: [`**${escapeMarkdown(board.className)}**`, '', ...lines].join('\n'),
  };
}

module.exports = { RANKING_PREFIX, buildRankingEmbed, buildRecordMessage, formatTime };
