/** Fake players for tests, the simulator and rehearsal rooms. No real data lives in the repo. */
const FIRST = ['Alex', 'Blake', 'Casey', 'Drew', 'Eli', 'Finn', 'Gus', 'Hank', 'Ike', 'Jules', 'Kai', 'Leo', 'Max', 'Nico', 'Owen', 'Pete', 'Quinn', 'Ray', 'Sam', 'Tom'];

export function fakePlayers(n = 20) {
  return FIRST.slice(0, n).map((name, i) => ({
    id: `${name.toLowerCase()}-demo`,
    name: `${name} Demo`,
    nickname: i % 3 === 0 ? `The ${name}` : undefined,
    photo: `demo/${name.toLowerCase()}.jpg`,
    isCaptain: i < 2,
    handicapIndex: Math.round((4 + ((i * 7) % 22) + i / 10) * 10) / 10,
    ghin: `00${1000 + i}`, showGhin: false,
    hometown: 'Demo City', strengths: ['Driver'], weakness: 'Putting',
    ratings: { driving: 50 + ((i * 11) % 45), irons: 55 + ((i * 5) % 40), short: 40 + ((i * 13) % 50), putting: 45 + ((i * 3) % 50), clutch: 50 + ((i * 17) % 45), vibes: 60 + ((i * 7) % 39) },
  }));
}

/** The first two players are the captains, the other 18 are the pool. */
export function fakeSetup(n = 20) {
  const players = fakePlayers(n);
  return { players, captains: { blue: players[0].id, green: players[1].id }, poolIds: players.slice(2).map((p) => p.id) };
}
