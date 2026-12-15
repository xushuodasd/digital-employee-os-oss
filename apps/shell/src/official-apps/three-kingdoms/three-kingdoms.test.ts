import { describe, expect, it } from 'vitest';
import {
  applyEffects,
  buyUpgrade,
  canChoose,
  decodeGameState,
  deferTurn,
  emptyGameState,
  findEvent,
  incomeFor,
  resolveChoice,
  ROLE_LIST,
  startCampaign,
  upgradeCost,
  type GameState,
} from './three-kingdoms';

function raw(state: GameState) {
  return state as unknown as Record<string, unknown>;
}

function requireEvent(id: string) {
  const event = findEvent(id);
  if (!event) throw new Error(`missing event ${id}`);
  return event;
}

describe('三国本纪推演', () => {
  it('starts every role with distinct resources and a deterministic deadline event', () => {
    const roles = new Set<string>();
    for (const role of ROLE_LIST) {
      const state = startCampaign(role.id, 20261204);
      expect(state.resources).toEqual(role.resources);
      expect(state.pending).not.toBeNull();
      expect(state.pending?.dueTurn).toBe(2);
      expect(state.status).toBe('campaign');
      expect(decodeGameState(raw(state))).toEqual(state);
      roles.add(role.id);
    }
    expect(roles.size).toBe(3);

    const first = startCampaign('emperor', 99);
    const second = startCampaign('emperor', 99);
    expect(first.pending).toEqual(second.pending);
    expect(first.history).toEqual(second.history);

    expect(decodeGameState({})).toEqual(emptyGameState());
  });

  it('applies the chosen effects, settles the season, and advances the turn', () => {
    const base = startCampaign('commoner', 11);
    const state: GameState = {
      ...base,
      turn: 4,
      resources: { authority: 60, support: 60, army: 50, coffers: 50 },
      pending: { eventId: 'famine', dueTurn: 5 },
    };
    const afterChoice = applyEffects(state.resources, {
      coffers: -10,
      support: 9,
      authority: 2,
    });
    const expected = applyEffects(afterChoice, incomeFor({ ...state, resources: afterChoice }));

    const next = resolveChoice(state, 'open-granary');
    expect(next.turn).toBe(5);
    expect(next.resources).toEqual(expected);
    expect(next.history.some((entry) => entry.text.includes('开仓放粮'))).toBe(true);
    expect(next.history.some((entry) => entry.text.includes('季末结算'))).toBe(true);
    expect(next.pending?.dueTurn).toBe(6);
    expect(decodeGameState(raw(next)).resources).toEqual(next.resources);
  });

  it('expires an ignored deadline with its own consequences and draws a new event', () => {
    const base = startCampaign('vassal', 42);
    const state: GameState = {
      ...base,
      resources: { authority: 50, support: 40, army: 50, coffers: 40 },
      pending: { eventId: 'famine', dueTurn: 2 },
      seen: Array.from(new Set([...base.seen, 'famine'])),
    };

    const first = deferTurn(state);
    expect(first.turn).toBe(2);
    expect(first.pending).toEqual({ eventId: 'famine', dueTurn: 2 });
    expect(first.history.some((entry) => entry.text.includes('暂且搁置'))).toBe(true);

    const second = deferTurn(first);
    expect(second.turn).toBe(3);
    expect(second.history.some((entry) => entry.text.includes('逾期未决'))).toBe(true);
    expect(second.history.some((entry) => entry.text.includes('民怨沸腾'))).toBe(true);
    expect(second.pending?.eventId).not.toBe('famine');
    expect(second.pending?.dueTurn).toBe(4);
    expect(decodeGameState(raw(second)).resources).toEqual(second.resources);
  });

  it('turns a resolved final season into victory when authority and support hold', () => {
    const base = startCampaign('emperor', 5);
    const state: GameState = {
      ...base,
      turn: 10,
      resources: { authority: 60, support: 60, army: 50, coffers: 50 },
      pending: { eventId: 'court', dueTurn: 10 },
    };
    const choice = requireEvent('court').choices.find((item) => item.id === 'reform');
    expect(choice).toBeDefined();
    expect(canChoose(state, choice!)).toBe(true);

    const victory = resolveChoice(state, 'reform');
    expect(victory.status).toBe('victory');
    expect(victory.ending?.kind).toBe('victory');
    expect(victory.ending?.title).toBe('汉祚中兴');
    expect(victory.pending).toBeNull();
    expect(decodeGameState(raw(victory)).status).toBe('victory');
  });

  it('ends the campaign on a zeroed resource and keeps the defeat readable', () => {
    const base = startCampaign('commoner', 77);
    const state: GameState = {
      ...base,
      turn: 3,
      resources: { authority: 50, support: 1, army: 40, coffers: 40 },
      pending: { eventId: 'famine', dueTurn: 3 },
    };
    const choice = requireEvent('famine').choices.find((item) => item.id === 'expel');
    expect(choice).toBeDefined();
    expect(canChoose(state, choice!)).toBe(true);

    const defeat = resolveChoice(state, 'expel');
    expect(defeat.status).toBe('defeat');
    expect(defeat.ending?.title).toBe('国祚断绝');
    expect(defeat.ending?.reason).toContain('民心');
    expect(defeat.ending?.advice).toContain('均田');
    expect(defeat.pending).toBeNull();
    expect(defeat.turn).toBe(3);
    expect(decodeGameState(raw(defeat)).ending?.kind).toBe('defeat');
  });

  it('rejects save payloads that drift out of the bounded schema', () => {
    const state = startCampaign('commoner', 5);
    expect(() => decodeGameState({ ...raw(state), version: 2 })).toThrow();
    expect(() =>
      decodeGameState({ ...raw(state), resources: { ...state.resources, support: 101 } }),
    ).toThrow();
    expect(() =>
      decodeGameState({ ...raw(state), pending: { eventId: 'unknown-event', dueTurn: 2 } }),
    ).toThrow();
    expect(() => decodeGameState({ ...raw(state), flags: ['forged-flag'] })).toThrow();
    expect(() =>
      decodeGameState({
        ...raw(state),
        history: [{ turn: 1, kind: 'choice', text: 'ok\nforged' }],
      }),
    ).toThrow();
  });

  it('buys an upgrade without spending a turn and projects its income', () => {
    const state = startCampaign('vassal', 13);
    const cost = upgradeCost('farm', state.upgrades.farm);
    const beforeCoffers = state.resources.coffers;
    const beforeIncome = incomeFor(state).coffers;
    const next = buyUpgrade(state, 'farm');
    expect(next.turn).toBe(state.turn);
    expect(next.upgrades.farm).toBe(1);
    expect(next.resources.coffers).toBe(beforeCoffers - cost);
    expect(incomeFor(next).coffers).toBe(beforeIncome + 3);
    expect(next.history.at(-1)?.text).toContain('屯田制');
  });

  it('blocks a choice whose resource requirement is unmet', () => {
    const base = startCampaign('commoner', 21);
    const state: GameState = {
      ...base,
      resources: { ...base.resources, coffers: 2 },
      pending: { eventId: 'famine', dueTurn: 2 },
    };
    expect(canChoose(state, requireEvent('famine').choices[0]!)).toBe(false);
    expect(resolveChoice(state, 'open-granary')).toBe(state);
  });
});
