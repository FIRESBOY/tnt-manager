import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  StringSelectMenuBuilder,
} from 'discord.js';
import {
  COLORS,
  DIVIDER,
  MOTTO,
  bullet,
  card,
  hasMarker,
  note,
  pill,
  quote,
  tntEmbed,
  tntPayload,
  updatePanelMessage,
} from './theme.js';
import { staffPanelRows, staffOpsRows } from './staff.js';
import { autoModPanelPayload } from './automod.js';
import { trapPanelPayload, ensureTrapChannel, isTrapChannel } from './trap.js';
import { getVerification, DEFAULT_VERIFY } from './roles.js';

/**
 * The TNT info panels (welcome, rules, verify, apply, ...).
 * Each panel is one clean dark card in the "FireMC" style:
 * emoji heading, blockquote callouts, emoji bullets, a "Make a selection"
 * dropdown menu and link buttons.
 * The bot re-syncs them on start. Dashboard overrides still apply.
 */

const INFO_CATEGORY = 'information';
const RECRUIT_CATEGORY = 'recruitment';
const MEMBERS_CATEGORY = 'official-members';
const STAFF_CATEGORY = 'staff-operations';

function isText(channel) {
  return Boolean(
    channel && (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement),
  );
}

function findChannel(guild, name, categoryPart) {
  return (
    guild.channels.cache.find(
      (channel) =>
        isText(channel) &&
        channel.name === name &&
        (!categoryPart || guild.channels.cache.get(channel.parentId)?.name.includes(categoryPart)),
    ) ?? null
  );
}

function channelRef(guild, name, categoryPart, fallback) {
  const channel = findChannel(guild, name, categoryPart);
  return channel ? `<#${channel.id}>` : fallback;
}

/** One row of link buttons that jump to the other TNT panels. */
const LINK_TARGETS = {
  info: ['📘・team-information', '📘 Team Info'],
  rules: ['📜・rules-and-requirements', '📜 Rules'],
  verify: ['✅・verify-here', '✅ Verify'],
  apply: ['📝・apply-for-tnt', '📝 Apply'],
  reapply: ['🔁・reapply-information', '🔁 Reapply'],
};

function linksRow(guild, keys) {
  const buttons = keys
    .map((key) => {
      const target = LINK_TARGETS[key];
      const channel = target ? findChannel(guild, target[0]) : null;
      if (!channel) return null;
      return new ButtonBuilder()
        .setLabel(target[1])
        .setStyle(ButtonStyle.Link)
        .setURL(`https://discord.com/channels/${guild.id}/${channel.id}`);
    })
    .filter(Boolean);
  return buttons.length ? new ActionRowBuilder().addComponents(...buttons) : null;
}

/** Drops empty rows (for example when a channel is missing). */
function rows(...list) {
  return list.filter(Boolean);
}

/** Clean content card for a panel. */
function panelEmbed({ key, color = COLORS.dark }) {
  return tntEmbed({ key, color });
}

/** Message payload: one container with text on top and buttons below. */
function panelPayload(embed, components) {
  return tntPayload(embed, { components });
}

/** "Make a selection" dropdown, shared by the info panels. */
function infoSelectRow() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('tnt:info')
      .setPlaceholder('Make a selection')
      .addOptions(
        {
          label: 'How To Join TNT?',
          description: 'Learn how to verify, apply and get a tryout.',
          value: 'join',
          emoji: '📝',
        },
        {
          label: 'Learn About Gamemodes',
          description: 'See the PvP and economy modes TNT plays.',
          value: 'gamemodes',
          emoji: '🎮',
        },
        {
          label: 'Recruitment Process',
          description: 'Every step from application to final result.',
          value: 'process',
          emoji: '🛡️',
        },
        {
          label: 'Rules & Requirements',
          description: 'Read the rules before you apply.',
          value: 'rules',
          emoji: '📜',
        },
      ),
  );
}

/**
 * Private card shown when a member picks something in the "Make a selection"
 * menu. Only the member who picked it can see it.
 */
export function infoMenuPayload(guild, value) {
  const refs = {
    info: channelRef(guild, '📘・team-information', INFO_CATEGORY, '📘・team-information'),
    rules: channelRef(guild, '📜・rules-and-requirements', INFO_CATEGORY, '📜・rules-and-requirements'),
    verify: channelRef(guild, '✅・verify-here', INFO_CATEGORY, '✅・verify-here'),
    apply: channelRef(guild, '📝・apply-for-tnt', RECRUIT_CATEGORY, '📝・apply-for-tnt'),
    reapply: channelRef(guild, '🔁・reapply-information', RECRUIT_CATEGORY, '🔁・reapply-information'),
  };

  let title = '✨ TNT Information';
  let description = '';
  let color = COLORS.blue;

  if (value === 'join') {
    title = '📝 How To Join TNT?';
    description = [
      '> 🔥 Ready to start your journey with **TNT**? Follow these steps and you will be in the team in no time.',
      '',
      bullet('01', `Verify in ${refs.verify} and press **Verify**. You get the **TNT・Applicant** role.`),
      bullet('02', `Read ${refs.rules} and ${refs.info}.`),
      bullet('03', `Apply in ${refs.apply}. Answer both forms with care.`),
      bullet('04', 'Wait for staff to review your application in your private ticket.'),
      bullet('05', 'Approved? You get the **TNT・Testing** role and a tryout with our testers.'),
      bullet('06', 'Passed? Welcome to **TNT**! You get the **TNT・Trial** role.'),
      '',
      '> 🛡️ We look for **skill**, **good behaviour** and a **good personality**. No toxicity.',
      '> ⏳ Not passed? Read the 7-day cooldown rules in ' + refs.reapply + '.',
    ].join('\n');
    color = COLORS.green;
  } else if (value === 'gamemodes') {
    title = '🎮 TNT Gamemodes';
    description = [
      '> ⚔️ **TNT** plays competitive **Minecraft PvP** and **economy** servers.',
      '',
      '## ⚔️ PvP Modes',
      bullet('💎', '**Crystal PvP** — fast fights with end crystals and anchors.'),
      bullet('🗡️', '**Sword PvP** — classic 1v1 and team fights.'),
      bullet('🪓', '**Axe & Mace PvP** — heavy hits, shields and timing.'),
      bullet('🧪', '**Pot PvP** — healing, debuffs and long fights.'),
      bullet('🏹', '**Archer & Other Modes** — more modes on request.'),
      '',
      '## 💰 Economy',
      bullet('📈', '**Baltop** — grind, trade and push for the top of the leaderboard.'),
      bullet('🏦', '**Grinding & Trading** — build your money and your base.'),
      bullet('🎉', '**Team Events** — events, scrims and training sessions.'),
      '',
      '> 🎯 Tryouts cover the mode you pick in your application. Train your best mode and be ready.',
    ].join('\n');
    color = COLORS.purple;
  } else if (value === 'process') {
    title = '🛡️ Recruitment Process';
    description = [
      '> 📋 Every application follows the same fair process. Staff review and tester decisions are final.',
      '',
      `- ${pill('01')}  **Apply** — submit your application in ${refs.apply}.`,
      `- ${pill('02')}  **Review** — a recruiter reads your answers in your private ticket.`,
      `- ${pill('03')}  **Approved for tryout** — you get the **TNT・Testing** role.`,
      `- ${pill('04')}  **Schedule** — a tester posts your tryout time in the schedule channel.`,
      `- ${pill('05')}  **Tryout** — play your mode in the Tryout Zone while a tester watches.`,
      `- ${pill('06')}  **Result** — **Passed**, **Pending** or **Not Passed**.`,
      '',
      '> 🏆 **Passed:** you join as **TNT・Trial** and unlock the official member area.',
      '> ⏳ **Not passed:** you get a 7-day cooldown before you can apply again.',
      '> 💬 Questions? Ask in **❓・tryout-questions**.',
    ].join('\n');
    color = COLORS.blue;
  } else if (value === 'rules') {
    title = '📜 Rules & Requirements';
    description = [
      '> ⚠️ By applying to **TNT**, you agree to all rules. Breaking them can end your application.',
      '',
      '## 📋 Requirements',
      bullet('✅', 'Own a Minecraft account (Java or Bedrock).'),
      bullet('🎮', 'Play at least one PvP mode or economy mode (for example baltop).'),
      bullet('🧿', 'Show **good behaviour** and a **good personality**. No toxicity.'),
      bullet('🗓️', 'Be available for a tryout when a tester schedules it.'),
      bullet('⚖️', 'Play fair: no cheats, hacks or unfair advantages.'),
      bullet('💬', 'Speak English or communicate clearly with testers.'),
      '',
      '## ⚖️ Main Rules',
      bullet('🤝', 'Respect all team members and staff.'),
      bullet('🚫', 'No harassment, toxicity or discrimination.'),
      bullet('🔒', 'No cheating, impersonation or leaking team information.'),
      bullet('📢', 'No spam or advertising.'),
      bullet('🕊️', 'Accept staff decisions respectfully.'),
      '',
      `> 📜 Read the full list in ${refs.rules}.`,
    ].join('\n');
    color = COLORS.red;
  } else {
    title = '✨ TNT Information';
    description = `> 📘 Read ${refs.info} for more about **TNT**.`;
  }

  const embed = tntEmbed({ key: 'info', color }).setTitle(title).setDescription(description);
  return tntPayload(embed, {
    dismiss: true,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

const VERIFY_BUTTON_STYLES = {
  green: ButtonStyle.Success,
  blue: ButtonStyle.Primary,
  grey: ButtonStyle.Secondary,
  red: ButtonStyle.Danger,
};

/**
 * Verify panel built from the Verification tab settings. Empty title and
 * description fall back to the clean default verify card.
 */
function verifyPanelPayload(guild, store) {
  const cfg = getVerification(store, guild.id);
  const buttons = [];
  try {
    const builder = new ButtonBuilder()
      .setCustomId('tnt:verify')
      .setLabel(String(cfg.buttonLabel || 'Verify').slice(0, 80))
      .setStyle(VERIFY_BUTTON_STYLES[cfg.buttonStyle] ?? ButtonStyle.Success);
    if (cfg.buttonEmoji) builder.setEmoji(String(cfg.buttonEmoji).slice(0, 32));
    buttons.push(builder);
  } catch {
    // Bad emoji saved by hand: keep a plain button.
    buttons.push(new ButtonBuilder().setCustomId('tnt:verify').setLabel('Verify').setStyle(ButtonStyle.Success));
  }
  for (const link of (cfg.linkButtons || []).slice(0, 4)) {
    if (!link || !String(link.label || '').trim() || !/^https?:\/\//i.test(String(link.url || ''))) continue;
    try {
      const builder = new ButtonBuilder()
        .setLabel(String(link.label).trim().slice(0, 80))
        .setStyle(ButtonStyle.Link)
        .setURL(String(link.url).trim());
      if (link.emoji) builder.setEmoji(String(link.emoji).trim().slice(0, 32));
      buttons.push(builder);
    } catch {
      // Bad link button. Skip it.
    }
  }
  const actionRows = [];
  for (let i = 0; i < buttons.length && actionRows.length < 5; i += 5) {
    actionRows.push(new ActionRowBuilder().addComponents(...buttons.slice(i, i + 5)));
  }
  const title = cfg.title.trim() || DEFAULT_VERIFY.title;
  const description = cfg.description.trim() || DEFAULT_VERIFY.description;
  const embed = panelEmbed({ key: 'verify', color: parseColor(cfg.color, COLORS.dark) });
  embed.setTitle(title.slice(0, 250));
  embed.setDescription(description.slice(0, 4000));
  return panelPayload(embed, actionRows);
}

/** Returns the panel list for one guild. Channel ids are filled in per guild. */
export function buildPanels(guild, store) {
  const verifyRef = channelRef(guild, '✅・verify-here', INFO_CATEGORY, '✅・verify-here');
  const applyRef = channelRef(guild, '📝・apply-for-tnt', RECRUIT_CATEGORY, '📝・apply-for-tnt');
  const infoRef = channelRef(guild, '📘・team-information', INFO_CATEGORY, '📘・team-information');
  const rulesRef = channelRef(guild, '📜・rules-and-requirements', INFO_CATEGORY, '📜・rules-and-requirements');
  const reapplyRef = channelRef(guild, '🔁・reapply-information', RECRUIT_CATEGORY, '🔁・reapply-information');

  const base = [
    {
      key: 'welcome',
      channel: '👋・welcome',
      category: '📢・information',
      payload: panelPayload(
        panelEmbed({ key: 'welcome', color: COLORS.green })
          .setTitle('🎉 Welcome to TNT')
          .setDescription(
            [
              '> 🔥 **Welcome to the official home of team TNT!**',
              '> Led by **Silent** — we play **Minecraft PvP** and **economy** servers and we aim to dominate every server we play.',
              '',
              '> 🧿 **TNT** is a competitive Minecraft team. Here you will find team updates, rules, verification, recruitment and tryout information.',
              '',
              '> 🎮 Whether you want to grind, trade, win PvP fights or join the team, TNT has a place for you.',
              '',
              '## 🧭 Start Here',
              bullet('📘', `Read ${infoRef}`),
              bullet('📜', `Read ${rulesRef}`),
              bullet('✅', `Verify in ${verifyRef}`),
              bullet('📝', `Apply in ${applyRef}`),
              bullet('🛡️', 'Complete your tryout with our testers'),
              bullet('🏆', 'Get your final result'),
              '',
              '> 🧿 We look for **skill**, **good behaviour** and a **good personality**. No toxicity.',
              '',
              '## 📌 Team Snapshot',
              note('Only serious applicants should apply. Use the menu below to learn more.'),
            ].join('\n'),
          )
          .addFields(
            card('📢 Recruitment', '**Open**', true),
            card('⏳ Cooldown', '**7 days**', true),
            card('⚔️ Focus', '**PvP • Economy**', true),
          ),
        rows(
          infoSelectRow(),
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('tnt:verify').setLabel('Verify').setEmoji('✅').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('tnt:apply').setLabel('Apply for TNT').setEmoji('📝').setStyle(ButtonStyle.Primary),
          ),
          linksRow(guild, ['info', 'rules']),
        ),
      ),
    },
    {
      key: 'info',
      channel: '📘・team-information',
      category: '📢・information',
      payload: panelPayload(
        panelEmbed({ key: 'info', color: COLORS.blue })
          .setTitle('📘 About TNT')
          .setDescription(
            [
              '> 🧿 **TNT** is the Minecraft team led by **Silent**. We dominate every server we play.',
              '',
              '> ⚔️ We play **PvP** and **economy** servers. We do not stop at PvP — we also grind, trade and push for the top, like **baltop**.',
              '',
              '> 🏠 This official server is only for TNT recruitment and team operations. It is separate from the public TNT community server.',
              '',
              '## 💎 At A Glance',
              bullet('📝', 'Applicants apply and complete a tryout.'),
              bullet('🏆', 'Accepted players become **Trial** or **Member** and unlock private team areas.'),
              bullet('🧿', 'Skill alone is not enough. We also want **good behaviour** and a **good personality**. No toxicity.'),
              bullet('⏳', `Rejected players get a **7-day cooldown** before they can apply again.`),
              '',
              '## 🎮 What We Play',
              bullet('⚔️', '**Minecraft PvP:** Crystal, Sword, Axe, Pot, Mace, Archer and other modes.'),
              bullet('💰', '**Economy:** baltop, grinding, trading and team events.'),
              bullet('🏋️', 'Training, scrims, events and competitive matches.'),
              '',
              '## 🛡️ Recruitment Process',
              `${pill('01')}  Verify → get **TNT・Applicant**`,
              `${pill('02')}  Apply in the application panel`,
              `${pill('03')}  Staff reviews your application`,
              `${pill('04')}  Approved players get **TNT・Testing** and a tryout`,
              `${pill('05')}  Tester evaluates you in the Tryout Zone`,
              `${pill('06')}  Final decision: **Passed**, **Pending** or **Not Passed**`,
              '',
              '## 🎁 After You Are Accepted',
              '> 🏆 You get the **TNT・Trial** role, unlock the Official Members and Competitive categories, and appear in the team roster.',
              '',
              note('Use the menu below to check how to join and more.'),
            ].join('\n'),
          )
          .addFields(
            card('🧿 Team', '**TNT**', true),
            card('👑 Founder', '**Silent**', true),
            card('⚔️ Focus', '**PvP • Economy**', true),
            card('🏆 Motto', `**${MOTTO}**`),
          ),
        rows(
          infoSelectRow(),
          linksRow(guild, ['rules', 'verify', 'apply']),
        ),
      ),
    },
    {
      key: 'rules',
      channel: '📜・rules-and-requirements',
      category: '📢・information',
      payload: panelPayload(
        panelEmbed({ key: 'rules', color: COLORS.red })
          .setTitle('📜 Rules & Requirements')
          .setDescription(
            [
              '> ⚠️ Read everything before you apply. By applying, you agree to these rules.',
              '> 🧿 Skill alone is not enough. Good behaviour and a good personality matter here.',
              '',
              '## 📋 Requirements',
              bullet('✅', 'Own a Minecraft account (Java or Bedrock).'),
              bullet('🎮', 'Play at least one PvP mode or economy mode (for example baltop).'),
              bullet('🧿', 'Show **good behaviour** and a **good personality**. We do not want toxicity.'),
              bullet('🗓️', 'Be available for a tryout when a tester schedules it.'),
              bullet('⚖️', 'Play fair: no cheats, hacks or unfair advantages.'),
              bullet('💬', 'Speak English or communicate clearly with testers.'),
              '',
              '## ⚖️ Server Rules',
              `${pill('01')}  Respect all team members and staff.`,
              `${pill('02')}  No harassment, toxicity or discrimination.`,
              `${pill('03')}  No cheating, hacking or unfair advantages during tryouts.`,
              `${pill('04')}  No impersonation of TNT staff or members.`,
              `${pill('05')}  No spam or advertising.`,
              `${pill('06')}  No exploiting application or cooldown systems.`,
              `${pill('07')}  No leaking confidential team information.`,
              `${pill('08')}  Follow tester instructions during tryouts.`,
              `${pill('09')}  Do not interfere with other players' tryouts.`,
              `${pill('10')}  Accept staff decisions respectfully.`,
              `${pill('11')}  Do not create alternate accounts to bypass rejection or cooldown.`,
              `${pill('12')}  Staff abuse and unfair testing can be reported to leadership.`,
              '',
              '## 🎯 Tryout Policies',
              bullet('⏳', 'Wait in the Tryout Waiting Room until a tester moves you.'),
              bullet('🚪', 'Do not join test rooms without a tester.'),
              bullet('📝', 'Testers record scores and notes privately in staff channels.'),
              bullet('🛡️', 'Only authorized staff make the final decision.'),
              bullet('🔁', 'Failed tryouts get a 7-day cooldown before the next application.'),
              '',
              note('Use the menu below to read the short version.'),
            ].join('\n'),
          ),
        rows(
          infoSelectRow(),
          linksRow(guild, ['info', 'verify', 'apply']),
        ),
      ),
    },
    {
      key: 'verify',
      channel: '✅・verify-here',
      category: '📢・information',
      payload: verifyPanelPayload(guild, store),
    },
    {
      key: 'announce',
      channel: '📣・team-announcements',
      category: '📢・information',
      payload: panelPayload(
        panelEmbed({ key: 'announce', color: COLORS.gold })
          .setTitle('📣 Recruitment Is Open')
          .setDescription(
            [
              `> 🏆 **${MOTTO}**`,
              '',
              '> 🔥 Team **TNT**, led by **Silent**, is looking for new Minecraft players.',
              '',
              '> ⚔️ We play **PvP** and **economy** servers, including baltop. If you want to win, this is your team.',
              '',
              `## 📝 How To Join`,
              bullet('✅', `Verify in ${verifyRef}`),
              bullet('📝', `Apply in ${applyRef}`),
              bullet('🛡️', 'Meet our testers for a tryout'),
              '',
              '> 🧿 Skill alone is not enough. We also look for **good behaviour** and a **good personality**.',
            ].join('\n'),
          )
          .addFields(
            card('🎮 What We Play', 'Crystal PvP • Sword PvP • Axe PvP • Pot PvP • Mace PvP • Archer • Economy (baltop)'),
            card('🎒 Be Ready With', 'Your Minecraft IGN, your best game modes and your available times.'),
            card('🧿 We Look For', 'Skill, good behaviour and a good personality. No toxicity.'),
          ),
        rows(linksRow(guild, ['verify', 'apply'])),
      ),
    },
    {
      key: 'apply',
      channel: '📝・apply-for-tnt',
      category: '📝・recruitment',
      payload: panelPayload(
        panelEmbed({ key: 'apply', color: COLORS.blue })
          .setTitle('📝 TNT Recruitment')
          .setDescription(
            [
              `> 🔥 Welcome to **${guild.name || 'TNT'}**! Want to become part of TNT?`,
              '> Submit your application and get the chance to prove your skills.',
              '',
              '## 📋 How It Works',
              `${pill('01')}  Submit your application.`,
              `${pill('02')}  Wait for staff review.`,
              `${pill('03')}  Get your tryout scheduled.`,
              `${pill('04')}  Complete your tryout with our testers.`,
              `${pill('05')}  Receive your final result.`,
              '',
              '> 🧿 We look for **skill**, **good behaviour** and a **good personality**.',
              '',
              '## ✅ Before You Apply',
              bullet('🛡️', `You must be verified in ${verifyRef}.`),
              bullet('🔁', `Read ${reapplyRef} for the 7-day cooldown.`),
              bullet('💬', 'Ask questions in **❓・tryout-questions**.'),
              '',
              note('Only serious applicants should apply. Press the button below to start.'),
            ].join('\n'),
          ),
        rows(
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('tnt:apply').setLabel('Apply for TNT').setEmoji('📝').setStyle(ButtonStyle.Primary),
          ),
          linksRow(guild, ['verify', 'reapply']),
        ),
      ),
    },
    {
      key: 'status',
      channel: '📋・application-status',
      category: '📝・recruitment',
      payload: panelPayload(
        panelEmbed({ key: 'status', color: COLORS.blue })
          .setTitle('📋 Application Status')
          .setDescription(
            [
              '> 🎫 Every application has a private ticket channel: `🎫・app-yourname`.',
              '> 📌 Your status is posted here and updated by staff.',
              '',
              '## 📄 Application Statuses',
              `${pill('pending review')}  Your application is waiting for a recruiter.`,
              `${pill('approved for tryout')}  You got the **TNT・Testing** role. A tester will schedule your tryout.`,
              `${pill('more info needed')}  Staff asked a question in your ticket. Please answer there.`,
              `${pill('rejected')}  Your application was not accepted. Check the reason in your ticket.`,
              '',
              '## 🏆 Tryout Results',
              `${pill('accepted')}  Welcome to TNT! You get the **TNT・Trial** role.`,
              `${pill('pending')}  The testers need more tests.`,
              `${pill('not passed')}  You get a 7-day cooldown before you can apply again.`,
            ].join('\n'),
          ),
      ),
    },
    {
      key: 'queue',
      channel: '⏳・tryout-queue',
      category: '📝・recruitment',
      payload: panelPayload(
        panelEmbed({ key: 'queue', color: COLORS.purple })
          .setTitle('⏳ Tryout Queue')
          .setDescription(
            [
              '> 📋 Approved applicants appear here in the queue.',
              '',
              '## 🎯 When You Are In The Queue',
              `${pill('01')}  Wait in the **Tryout Waiting Room** in the ⚔️・tryout-zone category.`,
              `${pill('02')}  A tester will contact you in your application ticket.`,
              `${pill('03')}  Be ready for your selected game mode.`,
              '',
              note('The queue is updated by staff and the bot.'),
            ].join('\n'),
          ),
      ),
    },
    {
      key: 'schedule',
      channel: '🗓️・tryout-schedule',
      category: '📝・recruitment',
      payload: panelPayload(
        panelEmbed({ key: 'schedule', color: COLORS.cyan })
          .setTitle('🗓️ Tryout Schedule')
          .setDescription(
            [
              '> 📅 Post the tryout details here in this format.',
              '',
              '```',
              'Applicant: @name (IGN)',
              'Tryout date:  DD / MM / YYYY',
              'Tryout time:  HH:MM (timezone)',
              'Game mode:    Crystal / Sword / Axe / Pot / Mace / Archer',
              'Server IP:    play.example.net',
              'Tester:       @tester',
              'Notes:        special requirements',
              '```',
              '',
              '> ⏰ Applicants: check your application ticket and arrive on time.',
            ].join('\n'),
          ),
      ),
    },
    {
      key: 'results',
      channel: '🏆・tryout-results',
      category: '📝・recruitment',
      payload: panelPayload(
        panelEmbed({ key: 'results', color: COLORS.gold })
          .setTitle('🏆 Tryout Results')
          .setDescription(
            [
              '> 🏆 Final tryout results are announced here.',
              '',
              `${pill('passed')}  The player joins TNT as **TNT・Trial**.`,
              `${pill('pending')}  The testers need more evaluation.`,
              `${pill('not passed')}  The player gets a 7-day cooldown before the next application.`,
              '',
              '## 🔒 Good To Know',
              '> 📝 Private evaluation notes stay in staff channels. They are never posted here.',
            ].join('\n'),
          ),
      ),
    },
    {
      key: 'reapply',
      channel: '🔁・reapply-information',
      category: '📝・recruitment',
      payload: panelPayload(
        panelEmbed({ key: 'reapply', color: COLORS.orange })
          .setTitle('🔁 Reapplication & 7-Day Cooldown')
          .setDescription(
            [
              '> ⏳ If you do not pass your tryout, you must wait **7 full days** before you can apply again.',
            ].join('\n'),
          )
          .addFields(
            card(
              '⏳ How The Cooldown Works',
              [
                bullet('🚫', 'You get the **TNT・Cooldown** role when you are rejected.'),
                bullet('💾', 'The bot saves your rejection date and your cooldown end time.'),
                bullet('🔒', 'During cooldown you cannot submit another application.'),
                bullet('💬', 'You can still read this channel and talk to staff in your ticket.'),
                bullet('✅', 'When the 7 days end, the bot removes the cooldown role and gives back **TNT・Applicant**.'),
                bullet('📝', `Then you can apply again in ${applyRef}.`),
              ].join('\n'),
            ),
            card('🗓️ Example', 'Rejected on **24 December, 18:00** → you can apply again on **31 December, 18:00**.'),
            card(
              '⚖️ Rules',
              [
                bullet('🚫', 'Do not use alternate accounts to skip your cooldown.'),
                bullet('🎫', 'Do not open tickets to bypass the cooldown.'),
                bullet('🛠️', 'Staff can correct mistakes by hand if needed.'),
              ].join('\n'),
            ),
          ),
        rows(linksRow(guild, ['apply'])),
      ),
    },
    {
      key: 'roster',
      channel: '🎖️・team-roster',
      category: '🏆・official-members',
      payload: panelPayload(
        panelEmbed({ key: 'roster', color: COLORS.gold })
          .setTitle('🎖️ Team Roster')
          .setDescription(
            '> 🏆 No official members yet. Passed applicants appear here automatically.',
          ),
      ),
    },
    {
      key: 'perks',
      channel: '🎁・team-perks',
      category: '🏆・official-members',
      payload: panelPayload(
        panelEmbed({ key: 'perks', color: COLORS.green })
          .setTitle('🎁 TNT Member Perks')
          .setDescription('> 🏆 What you get when you become an official TNT member.')
          .addFields(
            card('🔒 Private Team Access', 'Official Members and Competitive channels, team chat, media and suggestions.'),
            card('⚔️ Competitive Opportunities', 'Scrims, tournaments, training sessions and team events.'),
            card('🧠 Team Strategy', 'Learn strategies, review match results and improve with the team.'),
            card('🏅 Recognition', 'Your name in the team roster, achievements and player highlights.'),
          ),
      ),
    },
    {
      key: 'staff',
      channel: '🛠️・staff-panel',
      category: '🛠️・staff-operations',
      payload: panelPayload(
        panelEmbed({ key: 'staff', color: COLORS.purple })
          .setTitle('🛠️ Staff Panel')
          .setDescription(
            [
              '> 🛠️ One place for TNT staff actions. Click a button, then pick the member.',
              '',
              '> 📁 Every action is saved in **📁・staff-logs**.',
              '',
              '## 🧰 Tools',
              `${pill('cooldown')}  Remove a cooldown so a player can apply again.`,
              `${pill('timeout')}  Remove a timeout or give a new timeout.`,
              `${pill('moderation')}  Kick a member, ban a member or unban a user.`,
              `${pill('warn')}  Send a warning to a member.`,
              `${pill('list')}  View all active cooldowns.`,
              '',
              note('Only TNT staff can use these buttons.'),
            ].join('\n'),
          ),
        staffPanelRows(),
      ),
    },
    {
      key: 'staff-automod',
      channel: '🛠️・staff-panel',
      category: '🛠️・staff-operations',
      payload: autoModPanelPayload(store, guild, { ephemeral: false }),
    },
    {
      key: 'staff-ops',
      channel: '🛠️・staff-panel',
      category: '🛠️・staff-operations',
      payload: panelPayload(
        panelEmbed({ key: 'staff-ops', color: COLORS.blue })
          .setTitle('⚙️ Staff Operations')
          .setDescription(
            [
              '> 📊 Scheduling, analytics, attendance and achievements.',
              '',
              note('Only TNT staff can use these buttons.'),
            ].join('\n'),
          ),
        staffOpsRows(),
      ),
    },
    {
      key: 'trap',
      channel: '🪤・anti-raid',
      category: 'information',
      payload: trapPanelPayload(store, guild),
    },
    {
      key: 'faq',
      channel: '📘・team-information',
      category: '📢・information',
      payload: panelPayload(
        panelEmbed({ key: 'faq', color: COLORS.blue })
          .setTitle('❓ Frequently Asked Questions')
          .setDescription(
            [
              '> 💬 Common questions about TNT.',
              '',
              `**Q: How do I join TNT?**`,
              `A: Verify in ${verifyRef}, then apply in ${applyRef}. Staff reviews your application.`,
              '',
              '**Q: What is the cooldown after rejection?**',
              'A: 7 days before you can apply again.',
              '',
              '**Q: What do you play?**',
              'A: Minecraft PvP and economy servers, including baltop.',
              '',
              '**Q: Is there an age requirement?**',
              'A: No strict age limit, but you must communicate clearly and follow rules.',
              '',
              '**Q: How do I report a staff member?**',
              'A: Contact a Founder or Leader in **🛠️・staff-panel** or DM.',
              '',
              note('Ask in **💬・team-chat** if your question is not listed.'),
            ].join('\n'),
          ),
      ),
    },
  ];

  // Dashboard overrides for built-in panels: title, description, color, channel.
  const overrides = store?.data?.panelOverrides?.[guild.id] || {};
  const verifyCfg = getVerification(store, guild.id);
  const verifyChannelId = verifyCfg.channelId && guild.channels.cache.get(verifyCfg.channelId) ? verifyCfg.channelId : null;
  const finalPanels = base.map((item) => {
    const override = overrides[item.key] || null;
    const fallback = item.key === 'trap'
      ? ([...guild.channels.cache.values()].find((c) => isTrapChannel(c))?.id ?? null)
      : (item.key === 'verify' ? (verifyChannelId ?? findChannel(guild, item.channel, item.category)?.id ?? null) : (findChannel(guild, item.channel, item.category)?.id ?? null));
    const resolved = override?.channelId && guild.channels.cache.get(override.channelId) ? override.channelId : fallback;
    return {
      ...item,
      builtin: true,
      payload: applyPanelOverride(item.payload, override),
      override,
      channelId: resolved,
    };
  });

  // Extra panels made in the web dashboard.
  for (const custom of store?.data?.customPanels?.[guild.id] || []) {
    finalPanels.push(customPanelItem(custom));
  }
  return finalPanels;
}

/** Marker key for a custom panel made in the dashboard. */
export function customPanelKey(id) {
  return `custom-${id}`;
}

/** Color from a dashboard form value (#rrggbb or a number). */
function parseColor(value, fallback = COLORS.dark) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = String(value ?? '').trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return Number.parseInt(text.slice(1), 16);
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    const short = text.slice(1);
    return Number.parseInt(short[0] + short[0] + short[1] + short[1] + short[2] + short[2], 16);
  }
  return fallback ?? COLORS.dark;
}

/** Container JSON of a panel payload. */
function containerJson(payload) {
  const first = payload?.components?.[0];
  if (!first) return null;
  try {
    const json = typeof first.toJSON === 'function' ? first.toJSON() : first;
    return JSON.parse(JSON.stringify(json));
  } catch {
    return null;
  }
}

/** Reads the title, description and accent color out of a panel payload. */
export function panelText(payload) {
  const container = containerJson(payload);
  if (!container) return { title: '', description: '', color: null };
  const texts = (container.components || []).filter((c) => c.type === 10).map((c) => String(c.content ?? ''));
  const titleIndex = texts.findIndex((t) => t.startsWith('## '));
  return {
    title: titleIndex === -1 ? '' : texts[titleIndex].slice(3),
    description: titleIndex === -1 ? '' : (texts[titleIndex + 1] ?? ''),
    color: container.accent_color ?? null,
  };
}

function textIndexAfter(children, index) {
  for (let i = index + 1; i < children.length; i++) if (children[i].type === 10) return i;
  return -1;
}

function insertTextBeforeActions(children, content, afterIndex = -1) {
  for (let i = afterIndex + 1; i < children.length; i++) {
    if (children[i].type === 1) {
      children.splice(i, 0, { type: 10, content });
      return i;
    }
  }
  children.push({ type: 10, content });
  return children.length - 1;
}

/** Applies a dashboard override to a panel payload (plain JSON result). */
function applyPanelOverride(payload, override) {
  if (!override) return payload;
  const container = containerJson(payload);
  if (!container) return payload;
  if (override.color !== undefined && override.color !== null && override.color !== '') {
    container.accent_color = parseColor(override.color, container.accent_color);
  }
  const children = container.components || [];
  let titleIndex = children.findIndex((c) => c.type === 10 && String(c.content ?? '').startsWith('## '));
  let descIndex = titleIndex === -1 ? -1 : textIndexAfter(children, titleIndex);

  if (override.title !== undefined && override.title !== null && String(override.title).trim() !== '') {
    const content = `## ${String(override.title).trim().slice(0, 240)}`;
    if (titleIndex !== -1) children[titleIndex].content = content;
    else {
      titleIndex = insertTextBeforeActions(children, content);
      descIndex = -1;
    }
  }
  if (override.description !== undefined && override.description !== null) {
    const content = String(override.description).slice(0, 4000);
    if (descIndex !== -1 && children[descIndex]?.type === 10) children[descIndex].content = content;
    else {
      const at = insertTextBeforeActions(children, content, titleIndex);
      if (titleIndex !== -1) descIndex = at;
    }
  }
  container.components = children;
  return { ...payload, components: [container] };
}

/** Builds one panel item from a custom panel saved in the dashboard. */
function customPanelItem(custom) {
  const key = customPanelKey(custom.id);
  const color = parseColor(custom.color, COLORS.dark);
  const embed = tntEmbed({ key, color }).setTitle(String(custom.title || 'Panel').slice(0, 250));
  if (custom.description) embed.setDescription(String(custom.description).slice(0, 4096));
  const fields = (custom.fields || [])
    .filter((field) => field && (String(field.name || '').trim() || String(field.value || '').trim()))
    .slice(0, 25);
  if (fields.length) {
    embed.addFields(
      ...fields.map((field) => ({
        name: String(field.name || 'Info').slice(0, 256),
        value: String(field.value || '—').slice(0, 1024),
        inline: Boolean(field.inline),
      })),
    );
  }

  const buttons = [];
  if (custom.actionButton === 'verify') {
    buttons.push(
      new ButtonBuilder().setCustomId('tnt:verify').setLabel('Verify').setEmoji('✅').setStyle(ButtonStyle.Success),
    );
  } else if (custom.actionButton === 'apply') {
    buttons.push(
      new ButtonBuilder().setCustomId('tnt:apply').setLabel('Apply for TNT').setEmoji('📝').setStyle(ButtonStyle.Primary),
    );
  }
  for (const button of (custom.buttons || []).slice(0, 5)) {
    if (!button || !String(button.label || '').trim() || !/^https?:\/\//i.test(String(button.url || ''))) continue;
    try {
      const builder = new ButtonBuilder()
        .setLabel(String(button.label).trim().slice(0, 80))
        .setStyle(ButtonStyle.Link)
        .setURL(String(button.url).trim());
      if (button.emoji) builder.setEmoji(String(button.emoji).trim().slice(0, 32));
      buttons.push(builder);
    } catch {
      // Bad link button. Skip it.
    }
  }
  const actionRows = [];
  for (let i = 0; i < buttons.length && actionRows.length < 5; i += 5) {
    actionRows.push(new ActionRowBuilder().addComponents(...buttons.slice(i, i + 5)));
  }
  return {
    key,
    builtin: false,
    customId: custom.id,
    channelId: custom.channelId,
    payload: tntPayload(embed, { components: actionRows }),
  };
}

/** Short fingerprint of a panel payload. Same hash = same panel content. */
export function hashPayload(payload) {
  let source;
  try {
    source = JSON.stringify({ flags: payload.flags ?? 0, components: payload.components ?? [] });
  } catch {
    source = Math.random().toString(36);
  }
  let hash = 5381;
  for (let i = 0; i < source.length; i++) hash = ((hash << 5) + hash + source.charCodeAt(i)) | 0;
  return `${(hash >>> 0).toString(16)}-${source.length}`;
}

let syncQueue = Promise.resolve();

/**
 * Updates the TNT panels in place. A restart never posts a panel again:
 * the bot remembers each panel message id and content hash in data/state.json.
 * A panel is posted only when it does not exist and postMissing is true
 * (dashboard "Post missing panels") or the bot just created its channel.
 * Two syncs never run at the same time.
 */
export async function syncTntPanels(client, store, options = {}) {
  const run = () => syncPanelsNow(client, store, options);
  syncQueue = syncQueue.then(run, run);
  return syncQueue;
}

async function syncPanelsNow(client, store, { guildId, postMissing = false, only = null } = {}) {
  const results = [];
  if (!store.data.panels) store.data.panels = {};
  for (const guild of client.guilds.cache.values()) {
    if (guildId && guild.id !== guildId) continue;
    let panels;
    try {
      panels = buildPanels(guild, store);
    } catch (error) {
      results.push(`error ${guild.name}: ${error.message}`);
      continue;
    }
    for (const item of panels) {
      if (only && !only.includes(item.key)) continue;
      let channel = null;
      let created = false;
      try {
        if (item.key === 'trap') {
          const trap = await ensureTrapChannel(guild);
          channel = trap.channel;
          created = trap.created;
        } else if (item.channelId) {
          channel = guild.channels.cache.get(item.channelId) ?? null;
        }
        if (!channel && item.builtin !== false) channel = findChannel(guild, item.channel, item.category);
      } catch (error) {
        results.push(`error ${item.key}: ${error.message}`);
        continue;
      }
      if (!channel) {
        results.push(`no channel ${item.key}`);
        continue;
      }

      const marker = `TNT • ${item.key}`;
      const hash = hashPayload(item.payload);
      const recordKey = `${guild.id}:${item.key}`;
      const record = store.data.panels[recordKey] || null;
      try {
        let old = null;
        let matches = [];
        if (record?.messageId && (!record.channelId || record.channelId === channel.id)) {
          const saved = await channel.messages.fetch(record.messageId).catch(() => null);
          if (saved && saved.author?.id === client.user.id && hasMarker(saved, marker)) {
            old = saved;
            matches = [saved];
          }
        }
        if (!old) {
          const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
          if (recent) {
            matches = [...recent.values()]
              .filter((msg) => msg.author.id === client.user.id && hasMarker(msg, marker))
              .sort((a, b) => b.createdTimestamp - a.createdTimestamp);
            old = matches[0] ?? null;
          }
        }

        if (old) {
          const unchanged =
            Boolean(record) && record.messageId === old.id && record.channelId === channel.id && record.hash === hash;
          if (!unchanged) {
            // Old panels were embed messages. Discord rejects legacy content and
            // embeds on a V2 message, so a legacy panel is replaced by a new one.
            const updated = await updatePanelMessage(
              old,
              { ...item.payload, allowedMentions: { parse: [] } },
              channel,
            );
            if (updated?.id) old = updated;
          }
          store.data.panels[recordKey] = { channelId: channel.id, messageId: old.id, hash };
          // Remove extra copies of the same panel left by older runs.
          for (const extra of matches) {
            if (extra.id !== old.id) await extra.delete().catch(() => {});
          }
          results.push(unchanged ? `unchanged ${item.key}` : `updated ${item.key}`);
        } else if (postMissing || created) {
          const sent = await channel.send({ ...item.payload, allowedMentions: { parse: [] } });
          store.data.panels[recordKey] = { channelId: channel.id, messageId: sent.id, hash };
          results.push(`posted ${item.key}`);
        } else {
          results.push(`absent ${item.key}`);
        }
      } catch (error) {
        results.push(`error ${item.key}: ${error.message}`);
      }
    }
    try {
      store.save();
    } catch (error) {
      console.warn('Could not save panel state:', error.message);
    }
  }
  return results;
}

export { DIVIDER };
