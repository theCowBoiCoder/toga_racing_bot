const { MessageFlags, SlashCommandBuilder, escapeMarkdown } = require('discord.js');
const lapRecords = require('../lapRecords');
const { PRACTICE_PREFIX, RANKING_PREFIX, buildRankingEmbed, formatTime } = require('../utils/lapRecordEmbeds');

const MAX_DESCRIPTION = 3900; // Discord allows 4096

const logo = (interaction) => interaction.client.user?.displayAvatarURL({ extension: 'png', size: 256 });
const privately = (interaction, message) => interaction.reply({ ...message, flags: MessageFlags.Ephemeral });

module.exports = {
  data: new SlashCommandBuilder()
    .setName('records')
    .setDescription('TOGA team fastest laps, by track and class')
    .addStringOption((option) => option.setName('search').setDescription('Part of a track or class name, such as spa or gt3').setMaxLength(50))
    .addStringOption((option) => option.setName('laps').setDescription('Which laps to show. Official races if left out')
      .addChoices({ name: 'Official races', value: 'race' }, { name: 'Practice and qualifying', value: 'practice' })),

  async execute(interaction) {
    const search = interaction.options.getString('search') ?? '';
    const practice = interaction.options.getString('laps') === 'practice';
    const records = practice ? lapRecords.practice : lapRecords;
    const kind = practice ? 'practice or qualifying laps' : 'team lap records';
    const boards = records.search(search);
    if (boards.length === 0) {
      await privately(interaction, { content: search ? `No ${kind} match that.` : `There are no ${kind} yet.` });
      return;
    }
    if (boards.length === 1) {
      await privately(interaction, { embeds: [buildRankingEmbed(boards[0], records.ranking(boards[0].key), logo(interaction), practice)] });
      return;
    }

    let description = '';
    let shown = 0;
    for (const board of boards) {
      const [best] = records.ranking(board.key);
      const line = `**${escapeMarkdown(board.track)}** • ${escapeMarkdown(board.className)}\n\`${formatTime(best.time)}\` – ${escapeMarkdown(best.driver)}\n`;
      if (description.length + line.length > MAX_DESCRIPTION) break;
      description += line;
      shown += 1;
    }
    if (shown < boards.length) description += `-# …and ${boards.length - shown} more. Add a search to narrow it down.`;
    await privately(interaction, { embeds: [{ color: 0x1a0b4c, title: `${practice ? '⏱️ Fastest practice and qualifying laps' : '🏆 Team lap records'} (${boards.length})`, description }] });
  },

  /** The "View ranking" button on record posts, which works however old the post is. */
  handlesButton: (customId) => customId.startsWith(RANKING_PREFIX) || customId.startsWith(PRACTICE_PREFIX),

  async button(interaction) {
    const practice = interaction.customId.startsWith(PRACTICE_PREFIX);
    const records = practice ? lapRecords.practice : lapRecords;
    const key = interaction.customId.slice((practice ? PRACTICE_PREFIX : RANKING_PREFIX).length);
    const board = records.data.boards[key];
    const drivers = records.ranking(key);
    await privately(interaction, drivers.length > 0
      ? { embeds: [buildRankingEmbed(board, drivers, logo(interaction), practice)] }
      : { content: 'No linked driver has a lap on that ranking any more.' });
  },
};
