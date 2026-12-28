import { Events, ChannelType } from 'discord.js';
import { config } from './config.js';

const SERVER_BLUEPRINT =
  'TNT Community is the public Discord server for Minecraft players. TNT Official Team is a separate server for recruitment testing and accepted members.\n' +
  'Categories and channels:\n' +
  '01 WELCOME: welcome, rules, announcements, server-information, updates\n' +
  '02 GET STARTED: verify-here, select-servers (pick server roles to unlock categories), ping-roles, join-tnt-team, commands\n' +
  '03 COMMUNITY: general-chat, media, clips, off-topic, suggestions, polls, giveaways, boosts, bot-commands\n' +
  '04 INVITATIONS: invite-tracker, invite-rewards, leaderboard\n' +
  '05 MARKETPLACE: market-information, coin-market, item-market, trade-requests, middleman-information, completed-trades, market-support\n' +
  '06 SUPPORT: support-information, create-ticket, report-a-member, appeals, faq\n' +
  '07 TNT RECRUITMENT: team-information, team-requirements, apply-for-tnt, recruitment-announcements, tryout-information, recruitment-faq\n' +
  '08 SERVER NETWORK: FireMC, BlockFun, AppleMC, BananaSMP, AndHacks. Each has info, announcements, chat, media, schematics, farms, builds, support.\n' +
  '09 VOICE LOUNGE: General VC, Gaming Room 01/02, Minecraft VC, Music Room, AFK\n' +
  '10 STAFF OPERATIONS: staff-announcements, staff-chat, staff-discussion, member-reports, mod-logs, invite-logs, ticket-logs, anti-raid-logs, Staff VC\n' +
  'Server roles: FireMC, BlockFun, AppleMC, BananaSMP, AndHacks (unlock server categories). Notification roles: Announcements, Giveaways, Events, Updates.\n' +
  'To get hack client access: go to select-servers channel, pick the AndHacks role. This reveals the hacks category with hacks-info, hacks-chat, hacks-support, etc.\n' +
  'To join TNT team: go to join-tnt-team channel, then join TNT Official Team server. In main server: verify in verify-here, apply in apply-for-tnt. Staff reviews. 7-day cooldown after rejection.\n' +
  'To trade safely: use middleman ticket in create-ticket. Never trust unverified trades.\n' +
  'To get help: ask in general-chat or open a ticket in create-ticket.';

const GREETINGS = [
  [/^good\s*morning/i, 'Good morning! How can I help you?'],
  [/^good\s*evening/i, 'Good evening! How can I help you?'],
  [/^good\s*afternoon/i, 'Good afternoon! How can I help you?'],
  [/^good\s*night/i, 'Good night! How can I help you?'],
  [/^hi\b/i, 'Hi! How can I help you?'],
  [/^hello\b/i, 'Hello! How can I help you?'],
  [/^hey\b/i, 'Hey! How can I help you?'],
  [/^sup\b/i, 'Hey! How can I help you?'],
  [/^yo\b/i, 'Hey! How can I help you?'],
];

const KEYWORD_ANSWERS = [
  [/hack/i, 'To get hack client access: go to <#1576146307389857863> (select-servers) and pick the AndHacks role. This unlocks the hacks category with hacks-info, hacks-chat, hacks-support, and more.'],
  [/join.*team|join.*tnt|apply/i, 'To join TNT: go to <#1583143083841687602> (join-tnt-team), then join the TNT Official Team server. In the main server, verify in the verify channel, then apply in the apply channel. Staff reviews your application. 7-day cooldown after rejection.'],
  [/select.*server|unlock|category|role/i, 'Go to <#1576146307389857863> (select-servers) and pick a server role. This unlocks that server\'s category. You can pick multiple roles.'],
  [/trade|middleman|market/i, 'For safe trading: read market-information, then open a ticket in <#1576171856707330079> (create-ticket). Never trust unverified trades.'],
  [/ticket|help|support/i, 'Open a ticket in <#1576171856707330079> (create-ticket). Staff will help you.'],
  [/cooldown|reject/i, 'There is a 7-day cooldown after a rejection before you can apply again.'],
  [/play|game|server/i, 'We play Minecraft on FireMC, BlockFun, AppleMC, BananaSMP, and AndHacks. Select your server in <#1576146307389857863>.'],
  [/age/i, 'No strict age limit, but you must communicate clearly and follow the rules.'],
  [/report/i, 'Contact a Founder or Leader to report a staff member. Open a ticket if needed.'],
  [/main.*server|official/i, 'The main TNT server is TNT OFFICIAL TEAM. Join it after reading <#1583143083841687602> (join-tnt-team).'],
];

async function getServerChannels(guild) {
  try {
    const channels = await guild.channels.fetch();
    const categories = [...channels.values()]
      .filter(c => c && c.type === ChannelType.GuildCategory)
      .sort((a, b) => a.position - b.position);
    const textChannels = [...channels.values()].filter(c => c && c.type === ChannelType.GuildText);
    let out = 'Current server channels:\n';
    for (const cat of categories) {
      out += '\n[' + cat.name + ']\n';
      const kids = textChannels.filter(c => c.parentId === cat.id).sort((a, b) => a.position - b.position);
      for (const ch of kids) out += '- #' + ch.name + ' (' + ch.id + ')\n';
    }
    const uncategorized = textChannels.filter(c => !c.parentId);
    if (uncategorized.length) {
      out += '\n[No category]\n';
      for (const ch of uncategorized) out += '- #' + ch.name + ' (' + ch.id + ')\n';
    }
    return out;
  } catch (e) {
    return '';
  }
}

async function getAnswer(question, guild) {
  for (const [re, reply] of GREETINGS) {
    if (re.test(question.trim())) return reply;
  }
  if (config.aiApiKey) {
    try {
      const serverChannels = await getServerChannels(guild);
      const response = await fetch(config.aiBaseUrl + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.aiApiKey },
        body: JSON.stringify({
          model: config.aiModel,
          temperature: 0.4,
          messages: [
            { role: 'system', content:
              'You are the FAQ helper for the TNT Community Discord server. ' +
              'Format your answers nicely with sections and emojis like this example:\n' +
              '# ❓ TNT FAQ\nQuick answers to the most common questions.\n\n' +
              '📌 **START HERE**\n> 🧨 **Join the team:** read the join-tnt-team channel, then apply in the main server\n' +
              '> 🎭 **Get roles:** pick yours in select-servers\n' +
              '> 🤝 **Safe trades:** open a middleman ticket in create-ticket\n' +
              '> 🆘 **Need help:** ask in general-chat or open a ticket\n\n' +
              'Still stuck? Open a ticket and staff will help.\n\n' +
              'Rules: Use Discord channel mentions like <#channel_id> for clickable links. ' +
              'Be helpful and organized. 1-4 short sentences per answer. ' +
              'If you do not know, say "I am not sure" and suggest opening a ticket. ' +
              'When someone asks about getting hack client access, point them to select-servers to pick the AndHacks role, which unlocks the hacks category. ' +
              'When someone asks about joining the team, give the full path: join-tnt-team channel, then TNT Official Team server, verify, apply. ' +
              'When someone asks about server structure or categories, list them from the data below.\n\n' +
              'Server blueprint:\n' + SERVER_BLUEPRINT + '\n\n' + serverChannels
            },
            { role: 'user', content: question },
          ],
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (response.ok) {
        const data = await response.json().catch(() => null);
        const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        if (typeof content === 'string' && content.trim()) return content.trim();
      }
    } catch (e) {}
  }
  const match = KEYWORD_ANSWERS.find(([re]) => re.test(question));
  return match ? match[1] : 'I am not sure. Please open a ticket in <#1576171856707330079> (create-ticket) and staff will help you.';
}

export function setupFaq(client) {
  client.on(Events.MessageCreate, async (message) => {
    try {
      if (!message.inGuild() || message.author.bot) return;
      if (config.guildId && message.guildId !== config.guildId) return;
      if (!message.channel || !message.channel.name || !message.channel.name.toLowerCase().includes('faq')) return;
      const question = (message.content || '').trim();
      if (!question) return;

      const answer = await getAnswer(question, message.guild);
      await message.reply({ content: answer, allowedMentions: { parse: [] } }).catch(() => {});
    } catch (error) {
      console.error('FAQ failed:', error.message);
    }
  });
}
