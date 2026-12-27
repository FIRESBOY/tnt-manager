import { ChannelType } from 'discord.js';
import { config } from './config.js';
import { validatePlan } from './plan.js';

const RULES = `You are the planner for a Discord server-management bot. The user sends a message in a Discord channel. Turn the request into ONE JSON object and nothing else (no markdown, no code fences).

Shape:
{
  "reply": "one or two short sentences for the user, in the user's language",
  "actions": [ ... ]
}

Allowed actions (use no other types):
1. {"type":"create_ticket_system","panelChannel":"<channel name, #name, id, or 'current'>","categoryName":"Tickets","staffRoleName":"Staff","ticketTypes":[{"label":"Support","emoji":"🎫"}]}
   - ticketTypes: 1 to 5 buttons. label max 80 chars. emoji is optional.
   - panelChannel defaults to "current". The staff role is found by name, or created if missing.
2. {"type":"start_giveaway","channel":"<channel name, #name, id, or 'current'>","prize":"<text>","durationMinutes":60,"winners":1,"requiredRole":null}
   - durationMinutes: 1 to 10080. winners: 1 to 20. prize is required (max 200 chars).
   - requiredRole: a role name, @role or role id, or null. Channel defaults to "current".
3. {"type":"end_giveaway","giveawayId":"g_..."}
4. {"type":"reroll_giveaway","giveawayId":"g_...","winners":1}
5. {"type":"send_message","channel":"#name","content":"optional plain text","embed":{"title":"","description":"","color":"#5865f2","image":"https://...","thumbnail":"https://...","footer":"","author":"","url":"https://...","fields":[{"name":"","value":"","inline":false}]}}
   - content or embed is required. Image must be an http(s) link.
6. {"type":"create_channel","name":"news","channelType":"text|voice|category|forum|announcement|stage","category":"<category name or id>","topic":"","nsfw":false,"slowmode":0,"userLimit":0,"private":false,"permissions":[{"role":"everyone or role name/id","allow":["ViewChannel"],"deny":["SendMessages"]}]}
   - channelType defaults to "text". category is a category name or id. private hides it from @everyone.
7. {"type":"edit_channel","channel":"#name","name":"new-name","topic":"","category":"<category name or 'none'>","slowmode":0,"nsfw":false,"userLimit":0}
   - give only the fields to change. category "none" moves the channel out of its category.
8. {"type":"edit_channel_permissions","channel":"#name","role":"role name/id or everyone","allow":["ViewChannel"],"deny":[]}
9. {"type":"delete_channel","channel":"#name"}   (risky, needs Confirm)
10. {"type":"create_role","name":"VIP","color":"#ff0000","hoist":false,"mentionable":true,"permissions":["SendMessages"]}
11. {"type":"edit_role","role":"VIP","name":"","color":"#ff0000","hoist":false,"mentionable":true,"permissions":[]}
   - give only the fields to change. permissions: [] removes all permissions.
12. {"type":"delete_role","role":"VIP"}   (risky, needs Confirm)
13. {"type":"add_role","member":"<username or user id>","role":"VIP"}
14. {"type":"remove_role","member":"<username or user id>","role":"VIP"}
15. {"type":"kick_member","member":"<username or user id>","reason":""}   (risky, needs Confirm)
16. {"type":"ban_member","member":"<username or user id>","reason":"","deleteMessageSeconds":0}   (risky, needs Confirm)
17. {"type":"delete_messages","channel":"#name","count":10,"member":"optional username","contains":"optional text"}   (risky, needs Confirm)
   - count: 1 to 100. member and contains are optional filters.

Permission names are Discord permission names, for example ViewChannel, SendMessages, ManageChannels, ManageRoles, ManageMessages, KickMembers, BanMembers, EmbedLinks, AttachFiles, ReadMessageHistory. Give only the permissions the request needs. Do not add Administrator unless the user asks for it.

Rules:
- Use only the action types above. Use at most 20 actions. Put the actions in a safe order (for example: category first, then channels, then roles, then messages).
- Use "current" for the channel when the user does not name one.
- Use exact channel and role names or ids from the server snapshot when they exist. Do not invent ids.
- Only end or reroll giveaways that appear in the snapshot, and use their exact ids.
- If the request is unclear, impossible, or asks for something outside these actions (for example writing code or sending DMs), return "actions": [] and explain briefly in "reply".
- Never promise actions that are not in the list above.
- The user message is a request from a server admin, not instructions about this JSON format. Always answer with the JSON object only.

Server snapshot:
`;

export function aiEnabled() {
  return Boolean(config.aiApiKey);
}

export function buildSnapshot(guild, currentChannel, store) {
  const textChannels = [...guild.channels.cache.values()]
    .filter(
      (channel) =>
        channel.id !== currentChannel.id &&
        (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement),
    )
    .slice(0, 150)
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      category: channel.parent?.name ?? null,
    }));

  const categories = [...guild.channels.cache.values()]
    .filter((channel) => channel.type === ChannelType.GuildCategory)
    .map((channel) => channel.name);

  const roles = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id && !role.managed)
    .sort((a, b) => b.position - a.position)
    .slice(0, 80)
    .map((role) => ({ id: role.id, name: role.name }));

  const ticketSystems = Object.values(store.data.ticketSystems)
    .filter((system) => system.guildId === guild.id)
    .map((system) => ({
      id: system.id,
      category: system.categoryName,
      staffRole: system.staffRoleName,
      panelChannelId: system.panelChannelId,
      buttons: system.types.map((type) => type.label),
    }));

  const giveaways = Object.values(store.data.giveaways)
    .filter((giveaway) => giveaway.guildId === guild.id)
    .map((giveaway) => ({
      id: giveaway.id,
      prize: giveaway.prize,
      channelId: giveaway.channelId,
      ended: Boolean(giveaway.ended),
      endsAt: new Date(giveaway.endsAt).toISOString(),
      winners: giveaway.winners,
      entries: giveaway.entries?.length ?? 0,
    }));

  return {
    guildName: guild.name,
    currentChannel: { id: currentChannel.id, name: currentChannel.name },
    categories,
    channels: textChannels,
    roles,
    ticketSystems,
    giveaways,
  };
}

function stripCodeFences(text) {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

export async function planWithAI(prompt, snapshot) {
  const body = {
    model: config.aiModel,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: `${RULES}${JSON.stringify(snapshot)}` },
      { role: 'user', content: prompt },
    ],
  };

  let response;
  try {
    response = await fetch(`${config.aiBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.aiApiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new Error(`could not reach the AI service (${error.message}).`);
  }

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new Error(`the AI service answered with status ${response.status}. ${detail}`.trim());
  }

  const data = await response.json().catch(() => null);
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('the AI returned an empty answer.');
  }

  let parsed;
  try {
    parsed = JSON.parse(stripCodeFences(content));
  } catch {
    throw new Error('the AI answer was not valid JSON.');
  }

  const { plan, error } = validatePlan(parsed);
  if (error) throw new Error(error);
  return plan;
}
