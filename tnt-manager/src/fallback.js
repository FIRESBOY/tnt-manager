import { validatePlan } from './plan.js';

function channelRef(text) {
  const mention = text.match(/<#(\d+)>/);
  return mention ? mention[1] : 'current';
}

function roleRef(text) {
  const mention = text.match(/<@&(\d+)>/);
  return mention ? mention[1] : null;
}

function parseDurationMinutes(text) {
  const match = text.match(/(\d+)\s*(second|sec|minute|min|hour|hr|day|week)s?\b/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit.startsWith('sec')) return Math.max(1, Math.round(amount / 60));
  if (unit.startsWith('min')) return amount;
  if (unit.startsWith('h')) return amount * 60;
  if (unit.startsWith('day')) return amount * 1440;
  if (unit.startsWith('week')) return amount * 10080;
  return null;
}

function parseTicketTypes(text) {
  const fallback = [{ label: 'Support', emoji: '🎫' }];
  const match = text.match(/tickets?(?:\s+[\p{L}\p{N}]+){0,3}\s+(?:for|with)\s+(.+?)(?:[.!?]|$)/iu);
  if (!match) return fallback;
  const parts = match[1]
    .split(/,|\band\b|\//i)
    .map((part) =>
      part
        .replace(/\b(buttons?|types?|panels?)\b/gi, '')
        .replace(/["'`]/g, '')
        .trim(),
    )
    .filter((part) => part.length > 0 && part.length <= 60 && /^[\p{L}\p{N} _-]+$/u.test(part));
  if (parts.length === 0) return fallback;
  return parts.slice(0, 5).map((part) => ({
    label: part
      .split(/\s+/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' '),
  }));
}

function parsePrize(text) {
  const quoted = text.match(/["“]([^"”]{1,200})["”]/) || text.match(/'([^']{1,200})'/);
  if (quoted) return quoted[1].trim();
  const match = text.match(/giveaway\s+(?:for|of)\s+(.+)/i);
  if (!match) return null;
  return match[1]
    .replace(/\b(?:in|for)\s+\d+\s*(?:second|sec|minute|min|hour|hr|day|week)s?\b/gi, '')
    .replace(/\b\d+\s*(?:second|sec|minute|min|hour|hr|day|week)s?\b/gi, '')
    .replace(/\b(?:with\s+)?\d+\s+winners?\b/gi, '')
    .replace(/\bin\s+<#\d+>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim()
    .slice(0, 200);
}

/**
 * Small rule-based parser used when no AI key is set.
 * Understands simple ticket and giveaway requests. Returns null if it cannot help.
 */
export function planWithoutAI(prompt, snapshot) {
  const text = prompt.trim();
  if (!text) return null;

  if (/\btickets?\b/i.test(text) && /\b(set ?up|create|make|add|build|install|start)\b/i.test(text) && !/giveaway/i.test(text)) {
    const categoryMatch = text.match(/category\s+["']?([^"',.]{1,90})["']?/i);
    const staffMatch = text.match(/staff role\s+["']?([^"',.]{1,90})["']?/i);
    const raw = {
      reply: `Here is the ticket system plan for #${snapshot.currentChannel.name}.`,
      actions: [
        {
          type: 'create_ticket_system',
          panelChannel: channelRef(text),
          ticketTypes: parseTicketTypes(text),
          ...(categoryMatch ? { categoryName: categoryMatch[1].trim() } : {}),
          ...(staffMatch ? { staffRoleName: staffMatch[1].trim() } : {}),
        },
      ],
    };
    const { plan, error } = validatePlan(raw);
    return error ? null : plan;
  }

  if (/giveaway/i.test(text) && /\b(start|create|make|launch|run|do|host)\b/i.test(text) && !/\b(end|reroll)\b/i.test(text)) {
    const winnersMatch = text.match(/(\d+)\s+winner/i);
    const raw = {
      reply: `Here is the giveaway plan for #${snapshot.currentChannel.name}.`,
      actions: [
        {
          type: 'start_giveaway',
          channel: channelRef(text),
          prize: parsePrize(text) || 'Prize',
          durationMinutes: parseDurationMinutes(text) ?? 60,
          winners: winnersMatch ? Number(winnersMatch[1]) : 1,
          requiredRole: roleRef(text),
        },
      ],
    };
    const { plan, error } = validatePlan(raw);
    return error ? null : plan;
  }

  return null;
}
