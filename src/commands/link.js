const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const store = require('../store');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('link')
    .setDescription('Link your Discord account to your iRacing profile')
    .addIntegerOption((opt) =>
      opt
        .setName('customer_number')
        .setDescription('Your iRacing customer number, shown on your iRacing account page')
        .setRequired(true)
        .setMinValue(1)
    ),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    try {
      const api = interaction.client.iracingAPI;
      const custId = interaction.options.getInteger('customer_number');

      const info = await api.getMemberInfo(custId);
      const driver = info?.members?.find((member) => member.cust_id === custId);

      if (!driver) {
        await interaction.editReply({
          content: `❌ No iRacing driver has customer number **${custId}**. Check the number and try again.`,
        });
        return;
      }

      if (store.isLinkedToSomeoneElse(interaction.user.id, custId)) {
        await interaction.editReply({
          content: `❌ Customer number **${custId}** is already linked to another member. If it's yours, ask a staff member for help.`,
        });
        return;
      }

      const displayName = driver.display_name;

      // Save the link
      store.link(interaction.user.id, custId, displayName);

      const embed = new EmbedBuilder()
        .setTitle('✅ Account Linked!')
        .setColor(0x2ecc71)
        .setDescription(`Your Discord account is now linked to **${displayName}** (ID: ${custId}).`)
        .addFields(
          { name: 'You can now use', value: '`/mystats` `/myrecent` `/myirating` `/mystreak`', inline: false },
          { name: 'Wrong account?', value: 'Run `/link` again with the correct number, or `/unlink` to remove.', inline: false }
        )
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      console.error('[/link]', error);
      await interaction.editReply({ content: '❌ Failed to link account.' });
    }
  },
};
