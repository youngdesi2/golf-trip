export const TEAMS = ['blue', 'green'];
export const other = (team) => (team === 'blue' ? 'green' : 'blue');

/**
 * Snake order. Round 1 is firstPickTeam then the other team, round 2 reverses, and so on.
 * 18 players = 9 rounds, 18 picks. The team that did NOT pick first owns the last pick.
 */
export function buildOrder(firstPickTeam, rounds = 9) {
  if (!TEAMS.includes(firstPickTeam)) throw new Error('firstPickTeam must be "blue" or "green"');
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error('rounds must be a positive integer');
  const order = [];
  let overall = 0;
  for (let round = 1; round <= rounds; round++) {
    const first = round % 2 === 1 ? firstPickTeam : other(firstPickTeam);
    for (const team of [first, other(first)]) order.push({ overall: ++overall, round, team });
  }
  return order;
}
