const { EmbedBuilder, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, escapeMarkdown } = require('discord.js');
const store = require('../store');

const TOGA_PURPLE = 0x1a0b4c;
const MEMBERS_PER_MESSAGE = 25;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('linked')
    .setDescription('Staff: see which members have linked their iRacing account')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  async execute(interaction) {
    // Discord hides the command from others, but server settings can override that
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({ content: '❌ Only staff can use this.', flags: MessageFlags.Ephemeral });
      return;
    }

    const members = Object.entries(store.getAllLinks())
      .sort(([, a], [, b]) => String(a.display_name).localeCompare(String(b.display_name)));
    if (members.length === 0) {
      await interaction.reply({ content: 'Nobody has linked their iRacing account yet.', flags: MessageFlags.Ephemeral });
      return;
    }

    const lines = members.map(([discordId, link]) => {
      const linkedAt = Math.floor(Date.parse(link.linked_at) / 1000);
      return `<@${discordId}> • **${escapeMarkdown(String(link.display_name))}** • \`${link.cust_id}\`${linkedAt ? ` • <t:${linkedAt}:d>` : ''}`;
    });

    for (let i = 0; i < lines.length; i += MEMBERS_PER_MESSAGE) {
      const embed = new EmbedBuilder()
        .setColor(TOGA_PURPLE)
        .setTitle(i === 0 ? `🔗 Linked members (${members.length})` : '🔗 Linked members, continued')
        .setDescription(lines.slice(i, i + MEMBERS_PER_MESSAGE).join('\n'));
      const message = { embeds: [embed], flags: MessageFlags.Ephemeral };
      await (i === 0 ? interaction.reply(message) : interaction.followUp(message));
    }
  },
};
