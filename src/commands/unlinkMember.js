const { InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, escapeMarkdown } = require('discord.js');
const store = require('../store');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('unlink-member')
    .setDescription("Staff: remove a member's linked iRacing account")
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((option) => option.setName('member').setDescription('The member to remove'))
    .addIntegerOption((option) => option
      .setName('customer_number')
      .setDescription('Or their iRacing customer number from /linked, such as for someone who has left')
      .setMinValue(1)),

  async execute(interaction) {
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

    // Discord hides the command from others, but server settings can override that
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await reply('❌ Only staff can use this.');
      return;
    }

    const user = interaction.options.getUser('member');
    const custId = interaction.options.getInteger('customer_number');
    if (Boolean(user) === Boolean(custId)) {
      await reply('❌ Choose either a member or a customer number. `/linked` shows both.');
      return;
    }

    const discordId = user?.id ?? Object.entries(store.getAllLinks()).find(([, link]) => link.cust_id === custId)?.[0];
    const link = discordId && store.getLink(discordId);
    if (!link) {
      await reply(user ? `❌ <@${user.id}> has not linked an iRacing account.` : '❌ Nobody has linked that customer number.');
      return;
    }

    store.unlink(discordId);
    console.log(`[Staff] ${interaction.user.id} unlinked ${link.display_name} (${link.cust_id}) from ${discordId}`);
    await reply(`✅ Removed **${escapeMarkdown(String(link.display_name))}** (<@${discordId}>). They get no more race reports and are out of the lap records. Any record roles move within a few minutes.`);
  },
};
