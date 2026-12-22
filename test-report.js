/**
 * Post a linked member's latest official race to the report channel, marked as a test.
 * Run: npm run test-report -- <customer number>
 */
require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { CDN, REST, Routes } = require('discord.js');
const IracingAuth = require('./src/iracing/auth');
const IracingAPI = require('./src/iracing/api');
const { createRaceReport } = require('./src/utils/raceReport');

const LINKS_FILE = path.join(__dirname, 'data', 'linked-accounts.json');

async function main() {
  const custId = Number(process.argv[2]);
  // Read directly: the running bot owns this file, and loading the store can write to it
  const links = fs.existsSync(LINKS_FILE) ? JSON.parse(fs.readFileSync(LINKS_FILE, 'utf8')) : {};
  const discordId = Object.keys(links).find((id) => links[id].cust_id === custId);
  if (!discordId) throw new Error('Give the customer number of a linked member, for example: npm run test-report -- 123456');

  const channelId = process.env.RACE_REPORT_CHANNEL_ID || process.env.ALERT_CHANNEL_ID;
  const discord = new REST().setToken(process.env.DISCORD_TOKEN);
  await discord.get(Routes.channel(channelId)); // fail before using up an iRacing login
  const bot = await discord.get(Routes.user());
  const logo = bot.avatar ? new CDN().avatar(bot.id, bot.avatar, { extension: 'png', size: 256 }) : undefined;

  const api = new IracingAPI(new IracingAuth({
    username: process.env.IRACING_USERNAME,
    password: process.env.IRACING_PASSWORD,
    clientId: process.env.IRACING_CLIENT_ID,
    clientSecret: process.env.IRACING_CLIENT_SECRET,
  }));
  const { races = [] } = await api.getMemberRecentRacesLive(custId);
  races.sort((a, b) => Date.parse(b.session_start_time) - Date.parse(a.session_start_time));

  for (const race of races) {
    const embed = await createRaceReport(api, await api.getSubsessionResultLive(race.subsession_id), custId, discordId, logo);
    if (!embed) continue;
    await discord.post(Routes.channelMessages(channelId), {
      body: { content: '🧪 Test report from a past race', embeds: [embed], allowed_mentions: { parse: [] } },
    });
    console.log('✅ Posted your race from', race.session_start_time);
    return;
  }
  console.log('iRacing shows no recent official races for that number.');
}

main().catch((error) => {
  console.error('❌ Failed:', error.message);
  process.exitCode = 1;
});
