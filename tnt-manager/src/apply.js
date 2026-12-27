import { runAction } from './actions.js';

/** Actions that wait for a Confirm click in Discord before they run. */
export const RISKY_TYPES = new Set([
  'delete_channel',
  'delete_role',
  'kick_member',
  'ban_member',
  'delete_messages',
]);

export function isRiskyAction(action) {
  return RISKY_TYPES.has(action?.type);
}

/** Runs each action in the plan in order and returns one result line per action. */
export async function applyActions({ guild, currentChannel, member, plan, store, client }) {
  const results = [];
  for (const action of plan.actions) {
    try {
      const result = await runAction({ action, guild, currentChannel, member, store, client });
      results.push(`${result.ok ? '✅' : '⚠️'} ${result.message}`);
    } catch (error) {
      console.error(`Action ${action.type} failed:`, error);
      results.push(`⚠️ ${action.type} failed: ${error.message}`);
    }
  }
  return results;
}
