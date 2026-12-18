import { beforeEach, describe, expect, it } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import {
  ConditionalCheckFailedException,
  type CancellationReason,
  DynamoDBClient,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { GameError } from '@snowtogether/game';
import type { ConnectionRecord, GiftRecord, MatchRecord, SlotRecord } from '@snowtogether/game';
import type { MatchResult } from '@snowtogether/shared';
import { DynamoRepo, keys } from '../src/aws/dynamoRepo';

const ddb = mockClient(DynamoDBDocumentClient);
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));
const tables = { world: 'World', presence: 'Presence', matches: 'Matches' };
let repo: DynamoRepo;

type Reason = CancellationReason;
const cancelled = (reasons: Reason[]) =>
  new TransactionCanceledException({ message: 'Transaction cancelled', $metadata: {}, CancellationReasons: reasons });
const conditionFailed = () => new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });
const NONE: Reason = { Code: 'None' };
const CCF: Reason = { Code: 'ConditionalCheckFailed' };
const CCF_ITEM: Reason = { Code: 'ConditionalCheckFailed', Item: { pk: { S: 'x' } } };
const CONFLICT: Reason = { Code: 'TransactionConflict' };

const txItems = (call = 0) => ddb.commandCalls(TransactWriteCommand)[call]!.args[0].input.TransactItems!;

/** Resolve placeholders so assertions can read conditions as plain text. */
function expand(expr: string | undefined, names?: Record<string, string>, values?: Record<string, unknown>): string {
  let out = expr ?? '';
  const longestFirst = <T>(o: Record<string, T> | undefined) => Object.entries(o ?? {}).sort(([a], [b]) => b.length - a.length);
  for (const [k, v] of longestFirst(values)) out = out.split(k).join(JSON.stringify(v));
  for (const [k, v] of longestFirst(names)) out = out.split(k).join(v);
  return out;
}
const cond = (op: { ConditionExpression?: string; ExpressionAttributeNames?: Record<string, string>; ExpressionAttributeValues?: Record<string, unknown> }) =>
  expand(op.ConditionExpression, op.ExpressionAttributeNames, op.ExpressionAttributeValues);
const upd = (op: { UpdateExpression?: string; ExpressionAttributeNames?: Record<string, string>; ExpressionAttributeValues?: Record<string, unknown> }) =>
  expand(op.UpdateExpression, op.ExpressionAttributeNames, op.ExpressionAttributeValues);

beforeEach(() => {
  ddb.reset();
  repo = new DynamoRepo(doc, tables);
});

describe('claimGift', () => {
  const input = {
    matchId: 'm_abcdefgh12',
    giftId: 'g3',
    playerId: 'p_player0001',
    villageId: 'v_village001',
    connectionId: 'conn-1',
    expectedSeq: 41,
    now: 1_766_000_000_000,
    points: 10,
  };

  it('is a single TransactWriteItems with the 4 conditional items', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await expect(repo.claimGift(input)).resolves.toEqual({ ok: true });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
    const items = txItems();
    expect(items).toHaveLength(4);

    const match = items[0]!.ConditionCheck!;
    expect(match.TableName).toBe('Matches');
    expect(match.Key).toEqual({ pk: 'MATCH#m_abcdefgh12', sk: 'META' });
    expect(cond(match)).toBe(`state IN ("COUNTDOWN", "ACTIVE") AND startsAt <= ${input.now} AND endsAt > ${input.now}`);
    expect(match.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');

    const conn = items[1]!.ConditionCheck!;
    expect(conn.TableName).toBe('Presence');
    expect(conn.Key).toEqual({ connectionId: 'conn-1' });
    expect(cond(conn)).toBe('seq = 41');

    const gift = items[2]!.Update!;
    expect(gift.TableName).toBe('Matches');
    expect(gift.Key).toEqual({ pk: 'MATCH#m_abcdefgh12', sk: 'GIFT#g3' });
    expect(cond(gift)).toBe('attribute_exists(pk) AND (attribute_not_exists(claimedBy) OR attribute_type(claimedBy, "NULL"))');
    expect(upd(gift)).toBe(`SET claimedBy = "p_player0001", claimedVillageId = "v_village001", claimedAt = ${input.now}`);
    expect(gift.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');

    const score = items[3]!.Update!;
    expect(score.TableName).toBe('Matches');
    expect(score.Key).toEqual({ pk: 'MATCH#m_abcdefgh12', sk: 'SCORE#v_village001' });
    expect(upd(score)).toMatch(/^ADD points 10 SET villageId = "v_village001", ttl = if_not_exists\(ttl, \d+\)$/);
    expect(score.ConditionExpression).toBeUndefined();
  });

  it.each([
    ['gift already claimed', [NONE, NONE, CCF_ITEM, NONE], 'ALREADY_CLAIMED'],
    ['match not active', [CCF_ITEM, NONE, NONE, NONE], 'NOT_ACTIVE'],
    ['match missing', [CCF, NONE, NONE, NONE], 'NOT_FOUND'],
    ['gift missing', [NONE, NONE, CCF, NONE], 'NOT_FOUND'],
    ['stale position', [NONE, CCF, NONE, NONE], 'STALE_POSITION'],
    ['transaction conflict', [NONE, NONE, CONFLICT, NONE], 'CONTENTION'],
    ['not active wins over stale + claimed', [CCF_ITEM, CCF, CCF_ITEM, NONE], 'NOT_ACTIVE'],
    ['stale wins over claimed', [NONE, CCF, CCF_ITEM, NONE], 'STALE_POSITION'],
    ['condition failure wins over conflict', [NONE, NONE, CCF_ITEM, CONFLICT], 'ALREADY_CLAIMED'],
  ] as const)('maps cancellation reasons: %s → %s', async (_label, reasons, expected) => {
    ddb.on(TransactWriteCommand).rejects(cancelled([...reasons]));
    await expect(repo.claimGift(input)).resolves.toEqual({ ok: false, reason: expected });
    // never retried internally: the game retries once with a fresh position
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('rethrows non-cancellation errors', async () => {
    ddb.on(TransactWriteCommand).rejects(new Error('network down'));
    await expect(repo.claimGift(input)).rejects.toThrow('network down');
  });
});

describe('completeFinalize', () => {
  const result: MatchResult = {
    winnerIds: ['v_a1234567'],
    scores: { v_a1234567: 30, v_b1234567: 10 },
    awards: { v_a1234567: 100, v_b1234567: 25 },
    revealAt: 1_766_000_003_000,
    fireworksSeed: 42,
    finalizedAt: 1_766_000_000_000,
    topCollector: null,
    villageNames: { v_a1234567: 'Alpha', v_b1234567: 'Beta' },
  };
  const awards = [
    { villageId: 'v_a1234567', points: 100 },
    { villageId: 'v_b1234567', points: 25 },
  ];

  it('writes FINISHED + AWARD markers (attribute_not_exists) + season and round points atomically', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await expect(repo.completeFinalize('m_match0001', result, awards, 981111)).resolves.toBe('ok');
    const items = txItems();
    expect(items).toHaveLength(7);

    const meta = items[0]!.Update!;
    expect(meta.Key).toEqual({ pk: 'MATCH#m_match0001', sk: 'META' });
    expect(cond(meta)).toBe('state = "FINALIZING"');
    expect(meta.UpdateExpression).toMatch(/version = #version \+ :v\d/);
    expect(meta.ExpressionAttributeValues).toEqual(expect.objectContaining({ ':v1': result }));

    const markers = items.filter((i) => i.Put?.Item?.sk?.startsWith('AWARD#'));
    expect(markers.map((i) => i.Put!.Item!.sk)).toEqual(['AWARD#v_a1234567', 'AWARD#v_b1234567']);
    for (const m of markers) {
      expect(m.Put!.TableName).toBe('Matches');
      expect(m.Put!.ConditionExpression).toBe('attribute_not_exists(pk)');
    }

    const season = items.filter((i) => i.Update?.Key?.pk?.startsWith('VILLAGE#'));
    expect(season).toHaveLength(2);
    expect(season[0]!.Update!.TableName).toBe('World');
    expect(upd(season[0]!.Update!)).toBe('ADD score 100');
    expect(season[0]!.Update!.ConditionExpression).toBe('attribute_exists(pk)');

    const round = items.filter((i) => i.Update?.Key?.pk === 'FESTIVAL#981111');
    expect(round.map((i) => i.Update!.Key!.sk)).toEqual(['VPTS#v_a1234567', 'VPTS#v_b1234567']);
    expect(upd(round[1]!.Update!)).toBe('ADD points 25 SET villageId = "v_b1234567"');
  });

  it("returns 'already' when the match is no longer FINALIZING", async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([CCF, NONE, NONE, NONE, NONE, NONE, NONE]));
    await expect(repo.completeFinalize('m_match0001', result, awards, 981111)).resolves.toBe('already');
  });

  it("returns 'already' when an award marker exists", async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([NONE, NONE, NONE, NONE, CCF, NONE, NONE]));
    await expect(repo.completeFinalize('m_match0001', result, awards, 981111)).resolves.toBe('already');
  });

  it('skips the season score of a village whose META is gone (like MemoryRepo) and retries', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([NONE, NONE, CCF, NONE, NONE, NONE, NONE]))
      .resolves({});
    await expect(repo.completeFinalize('m_match0001', result, awards, 981111)).resolves.toBe('ok');
    expect(txItems(1)).toHaveLength(6);
    expect(txItems(1).some((i) => i.Update?.Key?.pk === 'VILLAGE#v_a1234567')).toBe(false);
  });

  it('practice matches (no awards) only flip the META', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await expect(repo.completeFinalize('m_match0001', { ...result, awards: {} }, [], 981111)).resolves.toBe('ok');
    expect(txItems()).toHaveLength(1);
  });
});

describe('startMatch', () => {
  const m: MatchRecord = {
    matchId: 'm_match0001',
    mode: 'ranked',
    state: 'COUNTDOWN',
    hostPlayerId: 'p_host00001',
    createdAt: 1_766_000_000_000,
    roundId: 981111,
    sideA: { villageId: 'v_a1234567', villageName: 'Alpha', players: [] },
    sideB: { villageId: 'v_b1234567', villageName: 'Beta', players: [] },
    roster: { v_a1234567: ['p_host00001'], v_b1234567: ['p_guest0001'] },
    startsAt: 1_766_000_005_000,
    endsAt: 1_766_000_065_000,
    seed: 7,
    result: null,
    config: { durationMs: 60_000, countdownMs: 5_000, giftCount: 2, giftPoints: 10, maxPlayersPerSide: 2 },
    version: 3,
    updatedAt: 1_766_000_000_000,
  };
  const gifts: GiftRecord[] = [
    { giftId: 'g1', x: 1, z: 2, claimedBy: null, claimedVillageId: null, claimedAt: null },
    { giftId: 'g2', x: 3, z: 4, claimedBy: null, claimedVillageId: null, claimedAt: null },
  ];
  const markers = [
    { roundId: 981111, villageId: 'v_a1234567', ttl: 1_766_003_600 },
    { roundId: 981111, villageId: 'v_b1234567', ttl: 1_766_003_600 },
  ];

  it('writes META (cond version + WAITING), gifts, zero scores and ranked markers in one transaction', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await expect(repo.startMatch(m, 2, gifts, markers)).resolves.toEqual({ ok: true });
    const items = txItems();
    expect(items).toHaveLength(1 + 2 + 2 + 2);
    const meta = items[0]!.Put!;
    expect(cond(meta)).toBe('version = 2 AND state = "WAITING"');
    expect(meta.Item!.openKey).toBeUndefined(); // left the open index
    expect(meta.Item!.result).toBeUndefined(); // null → absent
    expect(items[1]!.Put!.Item).toMatchObject({ pk: 'MATCH#m_match0001', sk: 'GIFT#g1', x: 1, z: 2 });
    expect(items[1]!.Put!.Item!.claimedBy).toBeUndefined();
    expect(items[3]!.Put!.Item).toMatchObject({ sk: 'SCORE#v_a1234567', points: 0 });
    for (const marker of items.slice(5)) {
      expect(marker.Put!.TableName).toBe('World');
      expect(marker.Put!.Item).toMatchObject({ pk: 'RANKED#981111', ttl: 1_766_003_600 });
      expect(marker.Put!.ConditionExpression).toBe('attribute_not_exists(pk)');
    }
  });

  it('marker collision → ALREADY_RANKED', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([NONE, NONE, NONE, NONE, NONE, NONE, CCF]));
    await expect(repo.startMatch(m, 2, gifts, markers)).resolves.toEqual({ ok: false, reason: 'ALREADY_RANKED' });
  });

  it('version conflict → VERSION (checked before markers, like MemoryRepo)', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([CCF, NONE, NONE, NONE, NONE, CCF, NONE]));
    await expect(repo.startMatch(m, 2, gifts, markers)).resolves.toEqual({ ok: false, reason: 'VERSION' });
  });

  it('retries pure TransactionConflict cancellations before giving up', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([CONFLICT, NONE, NONE, NONE, NONE, NONE, NONE]))
      .resolves({});
    await expect(repo.startMatch(m, 2, gifts, markers)).resolves.toEqual({ ok: true });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
  });
});

describe('writeSlot', () => {
  const next: SlotRecord = { slotId: 4, itemId: 'bauble-red', ownerId: 'p_player0001', ownerName: 'Ana', version: 1, updatedAt: 1000 };

  it('puts the slot (cond version / owner-or-empty) and bumps ornamentCount in one transaction', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await expect(
      repo.writeSlot('v_village001', next, { expectedVersion: 0, requireOwnerOrEmpty: 'p_player0001' }, 1),
    ).resolves.toEqual({ ok: true });
    const [slot, meta] = txItems();
    expect(slot!.Put!.Item).toMatchObject({ pk: 'VILLAGE#v_village001', sk: 'SLOT#04', itemId: 'bauble-red', version: 1 });
    expect(cond(slot!.Put!)).toBe(
      '(attribute_not_exists(pk) OR version = 0) AND ((attribute_not_exists(ownerId) OR attribute_type(ownerId, "NULL")) OR ownerId = "p_player0001")',
    );
    expect(meta!.Update!.Key).toEqual({ pk: 'VILLAGE#v_village001', sk: 'META' });
    expect(upd(meta!.Update!)).toBe('ADD ornamentCount 1');
    expect(meta!.Update!.ConditionExpression).toBe('attribute_exists(pk)');
  });

  it('owner reset: version-only condition, null fields are not stored', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const cleared: SlotRecord = { slotId: 4, itemId: null, ownerId: null, ownerName: null, version: 3, updatedAt: 2000 };
    await repo.writeSlot('v_village001', cleared, { expectedVersion: 2 }, -1);
    const [slot, meta] = txItems();
    expect(cond(slot!.Put!)).toBe('version = 2');
    expect(slot!.Put!.Item).toEqual({ pk: 'VILLAGE#v_village001', sk: 'SLOT#04', slotId: 4, version: 3, updatedAt: 2000 });
    expect(upd(meta!.Update!)).toBe('ADD ornamentCount -1');
  });

  it('condition failure returns the current slot', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([CCF, NONE]));
    ddb.on(GetCommand, { Key: keys.slot('v_village001', 4) }).resolves({
      Item: { ...keys.slot('v_village001', 4), slotId: 4, itemId: 'bauble-gold', ownerId: 'p_other00001', ownerName: 'Bo', version: 5, updatedAt: 9 },
    });
    await expect(repo.writeSlot('v_village001', next, { expectedVersion: 0 }, 1)).resolves.toEqual({
      ok: false,
      current: { slotId: 4, itemId: 'bauble-gold', ownerId: 'p_other00001', ownerName: 'Bo', version: 5, updatedAt: 9 },
    });
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBe(true);
  });

  it('condition failure on a never-written slot returns an empty version-0 slot', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([CCF, NONE]));
    ddb.on(GetCommand).resolves({});
    await expect(repo.writeSlot('v_village001', next, { expectedVersion: 2 }, 1)).resolves.toEqual({
      ok: false,
      current: { slotId: 4, itemId: null, ownerId: null, ownerName: null, version: 0, updatedAt: 0 },
    });
  });

  it('missing village → GameError NOT_FOUND', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([NONE, CCF]));
    const err = await repo.writeSlot('v_village001', next, { expectedVersion: 0 }, 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GameError);
    expect((err as GameError).code).toBe('NOT_FOUND');
  });
});

describe('consumeTicket', () => {
  const now = 1_766_000_000_000;

  it('atomically deletes and returns the player while unexpired', async () => {
    ddb.on(DeleteCommand).resolves({ Attributes: { ...keys.ticket('h1'), playerId: 'p_player0001', expiresAt: now + 30_000 } });
    await expect(repo.consumeTicket('h1', now)).resolves.toBe('p_player0001');
    const input = ddb.commandCalls(DeleteCommand)[0]!.args[0].input;
    expect(input).toMatchObject({ TableName: 'World', Key: { pk: 'TICKET#h1', sk: 'META' }, ReturnValues: 'ALL_OLD' });
  });

  it('an expired ticket is consumed but rejected', async () => {
    ddb.on(DeleteCommand).resolves({ Attributes: { playerId: 'p_player0001', expiresAt: now } });
    await expect(repo.consumeTicket('h1', now)).resolves.toBeNull();
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });

  it('an unknown (or already used) ticket → null', async () => {
    ddb.on(DeleteCommand).resolves({});
    await expect(repo.consumeTicket('h1', now)).resolves.toBeNull();
  });

  it('putTicket stores a TTL in epoch seconds', async () => {
    ddb.on(PutCommand).resolves({});
    await repo.putTicket('h1', 'p_player0001', now + 60_000);
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toEqual({
      pk: 'TICKET#h1',
      sk: 'META',
      playerId: 'p_player0001',
      expiresAt: now + 60_000,
      ttl: Math.ceil((now + 60_000) / 1000),
    });
  });
});

describe('villages', () => {
  const member = { villageId: 'v_village001', playerId: 'p_player0001', name: 'Ana', avatar: 'cocoa', role: 'member', joinedAt: 1 } as const;

  it.each([
    ['village missing', [CCF, NONE, NONE], 'NOT_FOUND'],
    ['already member', [NONE, CCF, NONE], 'ALREADY_MEMBER'],
    ['already member wins over full', [CCF_ITEM, CCF, NONE], 'ALREADY_MEMBER'],
    ['full', [CCF_ITEM, NONE, NONE], 'VILLAGE_FULL'],
    ['player missing', [NONE, NONE, CCF], 'NOT_FOUND'],
    ['player already in a village', [NONE, NONE, CCF_ITEM], 'ALREADY_IN_VILLAGE'],
  ] as const)('addMember maps %s → %s', async (_label, reasons, code) => {
    ddb.on(TransactWriteCommand).rejects(cancelled([...reasons]));
    const err = await repo.addMember({ ...member }, 4).catch((e: unknown) => e);
    expect((err as GameError).code).toBe(code);
  });

  it('addMember conditions on capacity and on the player having no village', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await repo.addMember({ ...member }, 4);
    const [meta, put, player] = txItems();
    expect(cond(meta!.Update!)).toBe('attribute_exists(pk) AND memberCount < 4');
    expect(upd(meta!.Update!)).toBe('SET memberCount = memberCount + 1, version = version + 1');
    expect(put!.Put!.ConditionExpression).toBe('attribute_not_exists(pk)');
    expect(cond(player!.Update!)).toBe('attribute_exists(pk) AND (attribute_not_exists(villageId) OR attribute_type(villageId, "NULL"))');
  });

  it('createVillage maps an invite collision to INVITE_TAKEN', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([NONE, NONE, CCF, NONE]));
    const meta = {
      villageId: 'v_village001',
      name: 'Alpha',
      ownerId: 'p_player0001',
      isPublic: true,
      inviteCode: 'ABC234',
      score: 0,
      memberCount: 1,
      ornamentCount: 0,
      createdAt: 1,
      version: 1,
    };
    const err = await repo.createVillage(meta, { ...member, role: 'owner' }, 'hash').catch((e: unknown) => e);
    expect((err as GameError).code).toBe('INVITE_TAKEN');
  });

  it('createVillage indexes the META on the season leaderboard (lb + numeric score)', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const meta = {
      villageId: 'v_village001',
      name: 'Alpha',
      ownerId: 'p_player0001',
      isPublic: false,
      inviteCode: 'ABC234',
      score: 0,
      memberCount: 1,
      ornamentCount: 0,
      createdAt: 1,
      version: 1,
    };
    await repo.createVillage(meta, { ...member, role: 'owner' }, 'hash');
    expect(txItems()[0]!.Put!.Item).toMatchObject({ pk: 'VILLAGE#v_village001', sk: 'META', lb: 'S1', score: 0 });
  });
});

describe('presence', () => {
  const rec: ConnectionRecord = {
    connectionId: 'c1',
    playerId: 'p_player0001',
    name: 'Ana',
    avatar: 'cocoa',
    villageId: null,
    roomId: null,
    role: 'member',
    x: 0,
    z: 0,
    dir: 0,
    anim: 'idle',
    seq: 0,
    budget: 0,
    lastMoveAt: 1,
    connectedAt: 1,
    ttl: 2_000_000_000,
  };

  it('null roomId/villageId are stored as absent (sparse byRoom index) and read back as null', async () => {
    ddb.on(PutCommand).resolves({});
    await repo.putConnection(rec);
    const item = ddb.commandCalls(PutCommand)[0]!.args[0].input.Item!;
    expect('roomId' in item).toBe(false);
    expect('villageId' in item).toBe(false);
    const { roomId: _r, villageId: _v, ...stored } = rec;
    ddb.on(GetCommand).resolves({ Item: stored });
    await expect(repo.getConnection('c1')).resolves.toEqual(rec);
  });

  it('leaving a room REMOVEs roomId', async () => {
    ddb.on(UpdateCommand).resolves({});
    await repo.setConnectionRoom('c1', {
      roomId: null,
      role: 'member',
      x: 0,
      z: 0,
      dir: 0,
      anim: 'idle',
      seq: 0,
      budget: 0,
      lastMoveAt: 5,
      ttl: 9,
    });
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(upd(input)).toMatch(/ REMOVE roomId$/);
    expect(input.ConditionExpression).toBe('attribute_exists(connectionId)');
  });

  it('updatePosition is conditional on room + increasing seq', async () => {
    ddb.on(UpdateCommand).rejectsOnce(conditionFailed()).resolves({});
    const pos = { x: 1, z: 2, dir: 0.5, anim: 'run' as const, seq: 7, budget: 3, lastMoveAt: 10, ttl: 99 };
    await expect(repo.updatePosition('c1', 'village:v_village001', pos)).resolves.toBe(false);
    await expect(repo.updatePosition('c1', 'village:v_village001', pos)).resolves.toBe(true);
    expect(cond(ddb.commandCalls(UpdateCommand)[0]!.args[0].input)).toBe('roomId = "village:v_village001" AND seq < 7');
  });

  it('listRoomConnections: byRoom keys → consistent BatchGet, drops expired and moved connections', async () => {
    const now = 1_000_000;
    ddb.on(QueryCommand).resolves({ Items: [{ connectionId: 'c1' }, { connectionId: 'c2' }, { connectionId: 'c3' }] });
    ddb.on(BatchGetCommand).resolves({
      Responses: {
        Presence: [
          { ...rec, connectionId: 'c1', roomId: 'arena:m_match0001', ttl: 1000 },
          { ...rec, connectionId: 'c2', roomId: 'arena:m_match0001', ttl: 999 }, // expired
          { ...rec, connectionId: 'c3', roomId: 'village:v_village001', ttl: 1000 }, // stale index entry
        ],
      },
    });
    const out = await repo.listRoomConnections('arena:m_match0001', now);
    expect(out.map((c) => c.connectionId)).toEqual(['c1']);
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.IndexName).toBe('byRoom');
    const bg = ddb.commandCalls(BatchGetCommand)[0]!.args[0].input;
    expect(bg.RequestItems!.Presence!.ConsistentRead).toBe(true);
  });
});

describe('beginFinalize', () => {
  it("'started' when the conditional transition succeeds", async () => {
    ddb.on(UpdateCommand).resolves({});
    await expect(repo.beginFinalize('m_match0001', 5000)).resolves.toBe('started');
    expect(cond(ddb.commandCalls(UpdateCommand)[0]!.args[0].input)).toBe('state IN ("COUNTDOWN", "ACTIVE") AND endsAt <= 5000');
  });

  it.each([
    [{ state: 'FINISHED', endsAt: 1 }, 'finished'],
    [{ state: 'FINALIZING', endsAt: 1 }, 'resumed'],
    [{ state: 'WAITING' }, 'not_started'],
    [{ state: 'ACTIVE', endsAt: 9000 }, 'too_early'],
  ] as const)('explains a failed condition from a consistent read: %o → %s', async (stored, expected) => {
    ddb.on(UpdateCommand).rejects(conditionFailed());
    ddb.on(GetCommand).resolves({ Item: { matchId: 'm_match0001', ...stored } });
    await expect(repo.beginFinalize('m_match0001', 5000)).resolves.toBe(expected);
  });

  it("'not_found' for an unknown match", async () => {
    ddb.on(UpdateCommand).rejects(conditionFailed());
    ddb.on(GetCommand).resolves({});
    await expect(repo.beginFinalize('m_match0001', 5000)).resolves.toBe('not_found');
  });
});

describe('matches', () => {
  it('keeps openKey only while WAITING and saveMatch is conditional on the version', async () => {
    ddb.on(PutCommand).resolves({});
    const m = {
      matchId: 'm_match0001',
      mode: 'practice',
      state: 'WAITING',
      hostPlayerId: 'p_host00001',
      createdAt: 1_766_000_000_000,
      roundId: 1,
      sideA: { villageId: 'v_a1234567', villageName: 'Alpha', players: [] },
      sideB: null,
      roster: null,
      startsAt: null,
      endsAt: null,
      seed: null,
      result: null,
      config: { durationMs: 60_000, countdownMs: 5_000, giftCount: 20, giftPoints: 10, maxPlayersPerSide: 2 },
      version: 2,
      updatedAt: 1,
    } satisfies MatchRecord;
    await repo.saveMatch(m, 1);
    await repo.saveMatch({ ...m, state: 'CANCELLED', version: 3 }, 2);
    const [waiting, cancelledPut] = ddb.commandCalls(PutCommand).map((c) => c.args[0].input);
    expect(waiting!.Item).toMatchObject({ openKey: 'OPEN', createdAt: m.createdAt, ttl: Math.floor(m.createdAt / 1000) + 7 * 86400 });
    expect(cond(waiting!)).toBe('version = 1');
    expect(cancelledPut!.Item!.openKey).toBeUndefined();
  });

  it('saveMatch returns false on a version conflict', async () => {
    ddb.on(PutCommand).rejects(conditionFailed());
    const ok = await repo.saveMatch({ matchId: 'm_match0001', state: 'WAITING', createdAt: 1 } as MatchRecord, 1);
    expect(ok).toBe(false);
  });
});
