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
    hometown: 'Demo City', homeCourse: 'Demo Pines', strengths: ['Driver'], weakness: 'Putting',
    knownFor: 'Placeholder fact', hotTake: 'Placeholder hot take.', walkUpSong: 'Placeholder Song, Demo Artist',
  }));
}

/** The first two players are the captains, the other 18 are the pool. */
export function fakeSetup(n = 20) {
  const players = fakePlayers(n);
  return { players, captains: { blue: players[0].id, green: players[1].id }, poolIds: players.slice(2).map((p) => p.id) };
}
