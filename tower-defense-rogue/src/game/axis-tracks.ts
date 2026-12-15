import { mapCatalog, type Label } from './catalog';
import type { CoreAxisId } from './content';

type Branch<A extends CoreAxisId> = [id: `${A}_${string}`, ...Label];
type Track<A extends CoreAxisId> = {
  name: string;
  description: string;
  directive: [base: number, name: string, description: string, reward: string];
  technique: Label;
  focus: string;
  infusion: string;
  masteries: [Branch<A>, Branch<A>];
  keystones: [Branch<A>, Branch<A>];
  trial: { id: `${A}_${string}`; name: string; description: string; threat: number; reward: string };
  breakthroughs: [Label, Label, Label];
  protocols: [Label, Label, Label];
};

// Axis and branch order determine seeded choices. The two tier lists use
// different resources: run momentum for breakthroughs, saved rank for protocols.
export const tracks = {
  fieldcraft: {
    name: 'Fieldcraft',
    description: 'Improves painted terrain, reactions, and starting charge.',
    directive: [3, 'Shape the Field', 'Play field cards or trigger material reactions.', '+2 charge'],
    technique: ['Catalyze Front', 'Spend 3 momentum to ignite and expose the lead pack while seeding volatile terrain.'],
    focus: 'Seed volatile terrain and bank charge before the wave. Adds pressure to the next director plan.',
    infusion: 'Bank charge, seed the lane, and pulse active Fieldcraft protocol pressure through the front.',
    masteries: [
      ['fieldcraft_flowChannels', 'Flow Channels', 'Field cards paint wider and recover 1 charge when played.'],
      ['fieldcraft_combustionLens', 'Combustion Lens', 'Damaging terrain reactions hit 25% harder.'],
    ],
    keystones: [
      ['fieldcraft_reactionBloom', 'Reaction Bloom', 'Field cards trigger an extra reaction pulse and recover charge.'],
      ['fieldcraft_thermalSiphon', 'Thermal Siphon', 'Field cards can convert stored charge into planning energy.'],
    ],
    trial: {
      id: 'fieldcraft_volatileFront',
      name: 'Volatile Front',
      description: 'The route opens with burning oil and volatile bodies in the lane.',
      threat: 2,
      reward: '+2 Fieldcraft Momentum and a Fieldcraft Surge if cleared.',
    },
    breakthroughs: [
      ['Primer Mesh', 'Field cards paint wider and recover charge as the terrain network wakes up.'],
      ['Reaction Current', 'Terrain reactions hit harder and Catalyze Front becomes cheaper.'],
      ['Living Front', 'Field techniques and reactions seed stronger volatile zones.'],
    ],
    protocols: [
      ['Primer Lattice', 'Field cards recover charge and pulse exposed terrain pressure into nearby enemies.'],
      ['Reaction Relay', 'Field pulses slow and expose a wider pack when you paint the state-space field.'],
      ['Living Biome', 'Field pulses deal direct reaction damage and count as extra reaction work.'],
    ],
  },
  engineering: {
    name: 'Engineering',
    description: 'Improves starting scrap, towers, and machine economy.',
    directive: [2, 'Build the Line', 'Build, branch, tune, or install structures.', '+3 scrap and tower tune'],
    technique: ['Emergency Fabrication', 'Spend 3 momentum to tune towers, overclock the relay, and recover setup scrap.'],
    focus: 'Tune towers and recover setup scrap before the wave. Adds pressure to the next director plan.',
    infusion: 'Recover scrap, tune the tower line, and accelerate auto-assembly pressure.',
    masteries: [
      ['engineering_reinforcedPads', 'Reinforced Pads', 'Tower builds cost 1 less scrap and start 1 level higher.'],
      ['engineering_machineShop', 'Machine Shop', 'Aether machines produce twice as much scrap and charge after waves.'],
    ],
    keystones: [
      ['engineering_autoForge', 'Auto Forge', 'New towers start one level higher and branch work hits harder.'],
      ['engineering_millNetwork', 'Mill Network', 'Aether machines produce an extra scrap and charge cycle after waves.'],
    ],
    trial: {
      id: 'engineering_armoredColumn',
      name: 'Armored Column',
      description: 'Armored machines enter with extra plating and elite pressure.',
      threat: 2,
      reward: '+2 Engineering Momentum, 2 scrap, and an Engineering Surge if cleared.',
    },
    breakthroughs: [
      ['Fast Rigging', 'Towers gain more range and tempo from the axis lattice.'],
      ['Machine Rhythm', 'Machines produce extra income and fabrication becomes cheaper.'],
      ['Relay Foundry', 'Tower damage and emergency fabrication spike during hard waves.'],
    ],
    protocols: [
      ['Blueprint Ticks', 'Towers periodically tune themselves after sustained fire.'],
      ['Auto-Assembler', 'Blueprint ticks add tower levels and feed charge back into the relay.'],
      ['Adaptive Foundry', 'Blueprint ticks also grow the weakest tower branch during combat.'],
    ],
  },
  command: {
    name: 'Command',
    description: 'Improves heroes, route control, and relay durability.',
    directive: [3, 'Direct the Crew', 'Recruit heroes, issue commands, or take routes.', '+1 relay life'],
    technique: ['Rally Standard', 'Spend 3 momentum to rally heroes, recruit a ranger if needed, and brace relay life.'],
    focus: 'Brace the relay and ready heroes before the wave. Adds pressure to the next director plan.',
    infusion: 'Brace relay life, ready heroes, and muster a missing specialist when the protocol is mature.',
    masteries: [
      ['command_vanguardSignal', 'Vanguard Signal', 'Heroes gain extra cadence and damage while acting under command.'],
      ['command_relayGuard', 'Relay Guard', 'Raise base relay life and strengthen defensive command play.'],
    ],
    keystones: [
      ['command_battleStandard', 'Battle Standard', 'Command cards brace relay life and refresh hero attacks.'],
      ['command_heroCouncil', 'Hero Council', 'New recruits enter with a council vow and immediate action tempo.'],
    ],
    trial: {
      id: 'command_splitAssault',
      name: 'Split Assault',
      description: 'Fast enemies arrive in staggered packs that test hero coverage.',
      threat: 2,
      reward: '+2 Command Momentum, 1 relay life, and a Command Surge if cleared.',
    },
    breakthroughs: [
      ['Rally Cadence', 'Hero directives brace relay life and improve hero tempo.'],
      ['Vanguard Chain', 'Hero commands last longer and Rally Standard becomes cheaper.'],
      ['Dual Standard', 'Rallies can field a defensive bulwark and push heroes harder.'],
    ],
    protocols: [
      ['Standing Orders', 'New heroes enter ready and directives last longer.'],
      ['Veteran Muster', 'New heroes start with a role power that immediately sharpens their specialty.'],
      ['Dual Standard', 'Command cards can muster the missing specialist that matches the order.'],
    ],
  },
  archive: {
    name: 'Archive',
    description: 'Improves route scouting, reward depth, and planning energy.',
    directive: [2, 'Read the Pattern', 'Claim rewards and choose route nodes.', '+1 energy and relic-scout'],
    technique: ['Reindex Hand', 'Spend 3 momentum to draw cards, gain planning energy, and bias the next relic draft.'],
    focus: 'Index extra cards and bias relic scouting before the wave. Adds pressure to the next director plan.',
    infusion: 'Index the deck with scout tools and bias the next reward toward relic knowledge.',
    masteries: [
      ['archive_deepScry', 'Deep Scry', 'Reward drafts include one additional choice.'],
      ['archive_routeLedger', 'Route Ledger', 'Route drafts include one additional node and routes grant setup scrap.'],
    ],
    keystones: [
      ['archive_fateMarket', 'Fate Market', 'Reward drafts gain another choice and lean toward relic scouting.'],
      ['archive_deckScribe', 'Deck Scribe', 'Card rewards add a second copy into the run deck.'],
    ],
    trial: {
      id: 'archive_relicAudit',
      name: 'Relic Audit',
      description: 'Archive phantoms and relic eaters pressure your unlocked economy.',
      threat: 3,
      reward: '+2 Archive Momentum, relic scouting, and an Archive Surge if cleared.',
    },
    breakthroughs: [
      ['Route Index', 'Route drafts deepen and archive gains can prime relic scouting.'],
      ['Reward Loom', 'Reward drafts deepen and Reindex Hand becomes cheaper.'],
      ['Deep Ledger', 'Planning draws deeper and starts with extra energy.'],
    ],
    protocols: [
      ['Opening Index', 'Planning starts with a wider hand and route scouting deepens.'],
      ['Reward Table', 'Reward drafts gain another slot and keep more deck-building options visible.'],
      ['Deep Ledger', 'Planning starts with extra energy and reward drafts keep relic scouting live.'],
    ],
  },
} as const satisfies { [A in CoreAxisId]: Track<A> };

export type AxisTrack = (typeof tracks)[CoreAxisId];

export function byAxis<T>(define: (axis: CoreAxisId, track: AxisTrack) => T) {
  return mapCatalog<CoreAxisId, AxisTrack, T>(tracks, define);
}
