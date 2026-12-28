/**
 * New channel names in the "emoji・name" style, like 🪤・anti-raid.
 * The bot renames the old channels (⌁・name, 🔊・Name, ━━━ 01・NAME ━━━) one
 * time at startup, so the code and the Discord server always match.
 */
export const CHANNEL_RENAMES = {
  // Categories
  '━━━ 01・INFORMATION ━━━': '📢・information',
  '━━━ 02・RECRUITMENT ━━━': '📝・recruitment',
  '━━━ 03・APPLICANT LOUNGE ━━━': '💬・applicant-lounge',
  '━━━ 04・TRYOUT ZONE ━━━': '⚔️・tryout-zone',
  '━━━ 05・OFFICIAL MEMBERS ━━━': '🏆・official-members',
  '━━━ 07・STAFF OPERATIONS ━━━': '🛠️・staff-operations',
  '━━━ 09・VOICE ZONE ━━━': '🔊・voice-zone',

  // 01 Information
  '⌁・welcome': '👋・welcome',
  '⌁・team-information': '📘・team-information',
  '⌁・rules-and-requirements': '📜・rules-and-requirements',
  '⌁・verify-here': '✅・verify-here',
  '⌁・team-announcements': '📣・team-announcements',
  '🪤・anti-raid': '🪤・anti-raid',

  // 02 Recruitment
  '⌁・apply-for-tnt': '📝・apply-for-tnt',
  '⌁・application-status': '📋・application-status',
  '⌁・tryout-queue': '⏳・tryout-queue',
  '⌁・tryout-schedule': '🗓️・tryout-schedule',
  '⌁・tryout-results': '🏆・tryout-results',
  '⌁・reapply-information': '🔁・reapply-information',

  // 03 Applicant lounge
  '⌁・applicant-chat': '💬・applicant-chat',
  '⌁・tryout-questions': '❓・tryout-questions',
  '⌁・tryout-updates': '📰・tryout-updates',

  // 04 Tryout zone
  '🔊・Tryout Waiting Room': '🔊・tryout-waiting-room',
  '🔊・Private Test Room': '🔒・private-test-room',

  // 05 Official members
  '⌁・team-chat': '💬・team-chat',
  '⌁・team-roster': '🎖️・team-roster',
  '⌁・team-perks': '🎁・team-perks',
  '⌁・team-discussion': '🗣️・team-discussion',
  '⌁・team-media': '🖼️・team-media',
  '⌁・team-events': '🎉・team-events',
  '⌁・team-goals': '🎯・team-goals',
  '⌁・team-achievements': '🏅・team-achievements',
  '⌁・team-suggestions': '💡・team-suggestions',

  // 07 Staff operations
  '⌁・staff-announcements': '📢・staff-announcements',
  '⌁・staff-chat': '💬・staff-chat',
  '⌁・application-review': '🔍・application-review',
  '⌁・staff-panel': '🛠️・staff-panel',
  '⌁・tryout-evaluations': '📊・tryout-evaluations',
  '⌁・rejected-applicants': '🚫・rejected-applicants',
  '⌁・member-reports': '🚨・member-reports',
  '⌁・staff-logs': '📁・staff-logs',
  '⌁・staff-meetings': '📅・staff-meetings',

  // 09 Voice zone
  '🔊・TNT Main': '🔊・tnt-main',
  '🔊・Squad Room 01': '🔊・squad-room-01',
  '🔊・Squad Room 02': '🔊・squad-room-02',
  '🔊・Training Room': '🎯・training-room',
  '🔊・Staff Room': '🛡️・staff-room',
  '🔊・AFK': '💤・afk',
};

/** Application ticket channels use the same style. */
export const TICKET_PREFIX_OLD = '⌁・app-';
export const TICKET_PREFIX_NEW = '🎫・app-';

/** New name for one channel, or null when nothing must change. */
export function newChannelName(name) {
  const current = String(name ?? '');
  if (current.startsWith(TICKET_PREFIX_OLD)) return `${TICKET_PREFIX_NEW}${current.slice(TICKET_PREFIX_OLD.length)}`;
  const mapped = CHANNEL_RENAMES[current];
  if (!mapped || mapped === current) return null;
  return mapped;
}

/**
 * Renames every old-style channel to the new "emoji・name" style.
 * Safe to run on every start: channels already renamed are skipped.
 * Returns a list of result lines, for example "renamed ⌁・welcome -> 👋・welcome".
 */
export async function restyleChannelNames(client) {
  const results = [];
  for (const guild of client.guilds.cache.values()) {
    let channels;
    try {
      channels = await guild.channels.fetch();
    } catch (error) {
      results.push(`error ${guild.name}: ${error.message}`);
      continue;
    }
    for (const channel of channels.values()) {
      if (!channel) continue;
      const before = channel.name;
      const target = newChannelName(before);
      if (!target) continue;
      try {
        await channel.setName(target, 'TNT restyle: emoji channel names');
        results.push(`renamed ${before} -> ${target}`);
      } catch (error) {
        results.push(`skip ${before}: ${error.message}`);
      }
    }
  }
  return results;
}
