/**
 * DynamoDB implementation of the game `Repo` port (see services/game/src/ports.ts).
 * It mirrors the reference MemoryRepo: same return values, same GameError codes,
 * same precedence when several conditions fail. Everything the port documents
 * as atomic is one conditional write or one TransactWriteItems call (cross-table
 * where needed); cancellation reasons are mapped by item index.
 *
 * Layout: see ./schema.ts. Null handling: a top-level `null` field is stored as
 * an absent attribute (sparse GSIs need absent keys) and read back as `null`;
 * conditions accept "absent or NULL". Nested nulls (e.g. result.topCollector)
 * are stored as NULL. `undefined` is never written.
 */
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient, QueryCommandInput, TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { SEASON_ID } from '@snowtogether/shared';
import type { MatchResult } from '@snowtogether/shared';
import { GameError, emptySlot } from '@snowtogether/game';
import type {
  BeginFinalizeResult,
  ClaimFailure,
  ClaimResult,
  ConnectionRecord,
  FestivalRoundRecord,
  GiftInRecord,
  GiftRecord,
  MatchRecord,
  MemberRecord,
  PlayerRecord,
  PositionUpdate,
  Repo,
  RoomAssignment,
  SlotRecord,
  SlotWriteResult,
  StartMatchResult,
  VillageMeta,
} from '@snowtogether/game';
import { GSI, MATCH_ITEM_TTL_S } from './schema';

export interface DynamoTables {
  world: string;
  presence: string;
  matches: string;
}

/** Raw DynamoDB item (document-client native types); narrowed by the mappers below. */
type Item = Record<string, any>;
type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];
/** One entry per transaction item, in request order. */
export interface TxReason {
  code: string;
  /** The item existed when its condition failed (ReturnValuesOnConditionCheckFailure = ALL_OLD). */
  hasItem: boolean;
}

// ── keys ────────────────────────────────────────────────────────────────────

const pad = (n: number, width: number) => String(n).padStart(width, '0');

export const keys = {
  player: (id: string) => ({ pk: `PLAYER#${id}`, sk: 'PROFILE' }),
  ticket: (hash: string) => ({ pk: `TICKET#${hash}`, sk: 'META' }),
  village: (id: string) => ({ pk: `VILLAGE#${id}`, sk: 'META' }),
  member: (villageId: string, playerId: string) => ({ pk: `VILLAGE#${villageId}`, sk: `MEMBER#${playerId}` }),
  slot: (villageId: string, slotId: number) => ({ pk: `VILLAGE#${villageId}`, sk: `SLOT#${pad(slotId, 2)}` }),
  giftIn: (villageId: string, createdAt: number, giftInId: string) => ({
    pk: `VILLAGE#${villageId}`,
    sk: `GIFTIN#${pad(createdAt, 13)}#${giftInId}`,
  }),
  invite: (hash: string) => ({ pk: `INVITE#${hash}`, sk: 'META' }),
  giftCap: (playerId: string, day: number) => ({ pk: `GIFTCAP#${playerId}#${day}`, sk: 'META' }),
  ranked: (roundId: number, villageId: string) => ({ pk: `RANKED#${roundId}`, sk: `VILLAGE#${villageId}` }),
  match: (id: string) => ({ pk: `MATCH#${id}`, sk: 'META' }),
  gift: (matchId: string, giftId: string) => ({ pk: `MATCH#${matchId}`, sk: `GIFT#${giftId}` }),
  score: (matchId: string, villageId: string) => ({ pk: `MATCH#${matchId}`, sk: `SCORE#${villageId}` }),
  award: (matchId: string, villageId: string) => ({ pk: `MATCH#${matchId}`, sk: `AWARD#${villageId}` }),
  roundPoints: (roundId: number, villageId: string) => ({ pk: `FESTIVAL#${roundId}`, sk: `VPTS#${villageId}` }),
  round: (roundId: number) => ({ pk: `FESTIVAL#${roundId}`, sk: 'META' }),
  connection: (connectionId: string) => ({ connectionId }),
};

// ── expression helpers ──────────────────────────────────────────────────────

/** Collects ExpressionAttributeNames/Values for one request (every attribute name is aliased). */
class Expr {
  private readonly names: Record<string, string> = {};
  private readonly values: Record<string, unknown> = {};
  private next = 0;
  /** `#attr` placeholder (attribute names here are plain identifiers). */
  n(attr: string): string {
    const k = `#${attr}`;
    this.names[k] = attr;
    return k;
  }
  /** `:vN` placeholder. */
  v(value: unknown): string {
    const k = `:v${this.next++}`;
    this.values[k] = stripUndefined(value);
    return k;
  }
  /** Condition: attribute absent or NULL. */
  isNull(attr: string): string {
    return `(attribute_not_exists(${this.n(attr)}) OR attribute_type(${this.n(attr)}, ${this.v('NULL')}))`;
  }
  /** SET for non-null values, REMOVE for null, skip undefined. */
  setRemove(fields: Record<string, unknown>): string {
    const set: string[] = [];
    const remove: string[] = [];
    for (const [k, val] of Object.entries(fields)) {
      if (val === undefined) continue;
      if (val === null) remove.push(this.n(k));
      else set.push(`${this.n(k)} = ${this.v(val)}`);
    }
    return [set.length ? `SET ${set.join(', ')}` : '', remove.length ? `REMOVE ${remove.join(', ')}` : '']
      .filter(Boolean)
      .join(' ');
  }
  /** Spread into a request (DynamoDB rejects empty maps). */
  attrs(): { ExpressionAttributeNames?: Record<string, string>; ExpressionAttributeValues?: Record<string, unknown> } {
    return {
      ...(Object.keys(this.names).length ? { ExpressionAttributeNames: { ...this.names } } : {}),
      ...(Object.keys(this.values).length ? { ExpressionAttributeValues: { ...this.values } } : {}),
    };
  }
}

function stripUndefined<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripUndefined) as T;
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const out: Item = {};
    for (const [k, x] of Object.entries(v as Item)) if (x !== undefined) out[k] = stripUndefined(x);
    return out as T;
  }
  return v;
}

/** Item = key + record fields; top-level null/undefined fields are omitted. */
function toItem(key: Item, record: object, extra?: Item): Item {
  const out: Item = { ...key };
  for (const [k, v] of Object.entries(record)) if (v !== undefined && v !== null) out[k] = stripUndefined(v);
  return extra ? { ...out, ...extra } : out;
}

const isConditionalFailure = (err: unknown) => (err as { name?: string } | null)?.name === 'ConditionalCheckFailedException';

function cancellationReasons(err: unknown): TxReason[] | null {
  const e = err as { name?: string; CancellationReasons?: { Code?: string; Item?: Record<string, unknown> }[] } | null;
  if (e?.name !== 'TransactionCanceledException' || !Array.isArray(e.CancellationReasons) || e.CancellationReasons.length === 0) {
    return null;
  }
  return e.CancellationReasons.map((r) => ({
    code: r?.Code ?? 'None',
    hasItem: !!r?.Item && Object.keys(r.Item).length > 0,
  }));
}

const failed = (r: TxReason | undefined) => r?.code === 'ConditionalCheckFailed';
const RETRYABLE = new Set(['TransactionConflict', 'ThrottlingError', 'ProvisionedThroughputExceeded']);
const KNOWN = new Set(['None', 'ConditionalCheckFailed', ...RETRYABLE]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const backoff = (attempt: number) => 15 * 2 ** attempt + Math.floor(Math.random() * 15);
const busy = () => new GameError('CONFLICT', 'The server is busy — please try again');

// ── record mappers (explicit fields: no key/index/ttl attributes leak out) ──

const nn = <T>(v: T | undefined | null): T | null => (v === undefined || v === null ? null : v);

function toPlayer(it: Item): PlayerRecord {
  return {
    playerId: it.playerId,
    name: it.name,
    avatar: it.avatar,
    villageId: nn(it.villageId),
    refreshHash: it.refreshHash,
    refreshExpiresAt: it.refreshExpiresAt,
    createdAt: it.createdAt,
    updatedAt: it.updatedAt,
  };
}

function toVillage(it: Item): VillageMeta {
  return {
    villageId: it.villageId,
    name: it.name,
    ownerId: it.ownerId,
    isPublic: !!it.isPublic,
    inviteCode: it.inviteCode,
    score: it.score ?? 0,
    memberCount: Math.max(0, it.memberCount ?? 0),
    ornamentCount: Math.max(0, it.ornamentCount ?? 0),
    createdAt: it.createdAt,
    version: it.version,
  };
}

function toMember(it: Item): MemberRecord {
  return {
    villageId: it.villageId,
    playerId: it.playerId,
    name: it.name,
    avatar: it.avatar,
    role: it.role,
    joinedAt: it.joinedAt,
  };
}

function toSlot(it: Item): SlotRecord {
  return {
    slotId: it.slotId,
    itemId: nn(it.itemId),
    ownerId: nn(it.ownerId),
    ownerName: nn(it.ownerName),
    version: it.version,
    updatedAt: it.updatedAt,
  };
}

function toGiftIn(it: Item): GiftInRecord {
  return {
    giftInId: it.giftInId,
    villageId: it.villageId,
    itemId: it.itemId,
    fromPlayerId: it.fromPlayerId,
    fromName: it.fromName,
    fromVillageId: nn(it.fromVillageId),
    fromVillageName: nn(it.fromVillageName),
    createdAt: it.createdAt,
  };
}

function toConnection(it: Item): ConnectionRecord {
  return {
    connectionId: it.connectionId,
    playerId: it.playerId,
    name: it.name,
    avatar: it.avatar,
    villageId: nn(it.villageId),
    roomId: nn(it.roomId),
    role: it.role,
    x: it.x,
    z: it.z,
    dir: it.dir,
    anim: it.anim,
    seq: it.seq,
    budget: it.budget,
    lastMoveAt: it.lastMoveAt,
    connectedAt: it.connectedAt,
    ttl: it.ttl,
  };
}

function toMatch(it: Item): MatchRecord {
  return {
    matchId: it.matchId,
    mode: it.mode,
    state: it.state,
    hostPlayerId: it.hostPlayerId,
    createdAt: it.createdAt,
    roundId: it.roundId,
    sideA: it.sideA,
    sideB: nn(it.sideB),
    roster: nn(it.roster),
    startsAt: nn(it.startsAt),
    endsAt: nn(it.endsAt),
    seed: nn(it.seed),
    result: nn(it.result),
    config: it.config,
    version: it.version,
    updatedAt: it.updatedAt,
  };
}

function toGift(it: Item): GiftRecord {
  return {
    giftId: it.giftId,
    x: it.x,
    z: it.z,
    claimedBy: nn(it.claimedBy),
    claimedVillageId: nn(it.claimedVillageId),
    claimedAt: nn(it.claimedAt),
  };
}

function toRound(it: Item): FestivalRoundRecord {
  return {
    roundId: it.roundId,
    closedAt: it.closedAt,
    revealAt: it.revealAt,
    winnerIds: it.winnerIds ?? [],
    winnerNames: it.winnerNames ?? [],
    points: it.points ?? {},
    seed: it.seed,
  };
}

const suffix = (sk: string) => sk.slice(sk.indexOf('#') + 1);

/** UTC day key (20261218) → epoch seconds two days later, so the daily counter outlives its day. */
function dayCounterTtl(day: number): number {
  const ms = Date.UTC(Math.floor(day / 10_000), (Math.floor(day / 100) % 100) - 1, (day % 100) + 2);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000) + 3 * 86_400;
}

const matchTtl = (createdAt: number) => Math.floor(createdAt / 1000) + MATCH_ITEM_TTL_S;

// ── repo ────────────────────────────────────────────────────────────────────

export class DynamoRepo implements Repo {
  constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tables: DynamoTables,
  ) {}

  // ── low-level helpers ────────────────────────────────────────────────────

  private async get(table: string, key: Item): Promise<Item | null> {
    const res = await this.doc.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }));
    return (res.Item as Item | undefined) ?? null;
  }

  /** Query with pagination; stops once `max` items were collected. */
  private async queryAll(input: QueryCommandInput, max = Number.POSITIVE_INFINITY): Promise<Item[]> {
    const out: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(new QueryCommand(start ? { ...input, ExclusiveStartKey: start } : input));
      out.push(...((res.Items as Item[] | undefined) ?? []));
      start = res.LastEvaluatedKey;
    } while (start && out.length < max);
    return out;
  }

  /** All items of one partition whose sort key starts with `prefix` (strongly consistent). */
  private queryPrefix(table: string, pk: string, prefix: string, opts: { newestFirst?: boolean; limit?: number } = {}) {
    const ex = new Expr();
    return this.queryAll(
      {
        TableName: table,
        KeyConditionExpression: `${ex.n('pk')} = ${ex.v(pk)} AND begins_with(${ex.n('sk')}, ${ex.v(prefix)})`,
        ConsistentRead: true,
        ...(opts.newestFirst ? { ScanIndexForward: false } : {}),
        ...(opts.limit ? { Limit: opts.limit } : {}),
        ...ex.attrs(),
      },
      opts.limit,
    );
  }

  /** Query a KEYS_ONLY presence index → connectionIds. */
  private async connectionIdsBy(index: string, attr: string, value: string): Promise<string[]> {
    const ex = new Expr();
    const items = await this.queryAll({
      TableName: this.tables.presence,
      IndexName: index,
      KeyConditionExpression: `${ex.n(attr)} = ${ex.v(value)}`,
      ...ex.attrs(),
    });
    return items.map((it) => it.connectionId as string);
  }

  /**
   * One TransactWriteItems. Returns null on success, or the per-item reasons when
   * the transaction was cancelled. Cancellations caused only by contention
   * (TransactionConflict/throttling) are retried `retries` times with jitter.
   * Anything else (validation errors, unknown codes) is rethrown.
   */
  private async transact(items: TxItem[], retries = 3): Promise<TxReason[] | null> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.doc.send(new TransactWriteCommand({ TransactItems: items }));
        return null;
      } catch (err) {
        const reasons = cancellationReasons(err);
        if (!reasons || reasons.some((r) => !KNOWN.has(r.code))) throw err;
        const bad = reasons.filter((r) => r.code !== 'None');
        if (bad.length === 0) throw err;
        if (attempt < retries && bad.every((r) => RETRYABLE.has(r.code))) {
          await sleep(backoff(attempt));
          continue;
        }
        return reasons;
      }
    }
  }

  // ── players ──────────────────────────────────────────────────────────────

  async getPlayer(playerId: string): Promise<PlayerRecord | null> {
    const it = await this.get(this.tables.world, keys.player(playerId));
    return it ? toPlayer(it) : null;
  }

  async createPlayer(p: PlayerRecord): Promise<void> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tables.world,
          Item: toItem(keys.player(p.playerId), p),
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
    } catch (err) {
      if (isConditionalFailure(err)) throw new GameError('CONFLICT', 'Player exists');
      throw err;
    }
  }

  async updatePlayer(
    playerId: string,
    patch: Partial<Pick<PlayerRecord, 'name' | 'avatar' | 'refreshHash' | 'refreshExpiresAt' | 'updatedAt'>>,
  ): Promise<void> {
    const fields: Record<string, unknown> = {};
    for (const k of ['name', 'avatar', 'refreshHash', 'refreshExpiresAt', 'updatedAt'] as const) {
      if (patch[k] !== undefined) fields[k] = patch[k];
    }
    if (Object.keys(fields).length === 0) {
      if (!(await this.getPlayer(playerId))) throw new GameError('NOT_FOUND', 'Player not found');
      return;
    }
    const ex = new Expr();
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.world,
          Key: keys.player(playerId),
          UpdateExpression: ex.setRemove(fields),
          ConditionExpression: 'attribute_exists(pk)',
          ...ex.attrs(),
        }),
      );
    } catch (err) {
      if (isConditionalFailure(err)) throw new GameError('NOT_FOUND', 'Player not found');
      throw err;
    }
  }

  // ── single-use WebSocket tickets ─────────────────────────────────────────

  async putTicket(ticketHash: string, playerId: string, expiresAt: number): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.world,
        Item: { ...keys.ticket(ticketHash), playerId, expiresAt, ttl: Math.ceil(expiresAt / 1000) },
      }),
    );
  }

  /** DeleteItem + ReturnValues ALL_OLD is atomic: a ticket can be redeemed exactly once. */
  async consumeTicket(ticketHash: string, now: number): Promise<string | null> {
    const res = await this.doc.send(
      new DeleteCommand({ TableName: this.tables.world, Key: keys.ticket(ticketHash), ReturnValues: 'ALL_OLD' }),
    );
    const it = res.Attributes as Item | undefined;
    if (!it) return null;
    return typeof it.expiresAt === 'number' && it.expiresAt > now ? (it.playerId as string) : null;
  }

  // ── villages ─────────────────────────────────────────────────────────────

  async createVillage(meta: VillageMeta, owner: MemberRecord, inviteHash: string): Promise<void> {
    const w = this.tables.world;
    const exP = new Expr();
    const r = await this.transact([
      {
        Put: {
          TableName: w,
          Item: toItem(keys.village(meta.villageId), meta, { lb: SEASON_ID }),
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      },
      { Put: { TableName: w, Item: toItem(keys.member(meta.villageId, owner.playerId), owner) } },
      {
        Put: {
          TableName: w,
          Item: { ...keys.invite(inviteHash), villageId: meta.villageId },
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      },
      {
        Update: {
          TableName: w,
          Key: keys.player(owner.playerId),
          UpdateExpression: `SET ${exP.n('villageId')} = ${exP.v(meta.villageId)}`,
          ConditionExpression: `attribute_exists(pk) AND ${exP.isNull('villageId')}`,
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          ...exP.attrs(),
        },
      },
    ]);
    if (!r) return;
    if (failed(r[0])) throw new GameError('CONFLICT', 'Village exists');
    if (failed(r[2])) throw new GameError('INVITE_TAKEN', 'Invite collision');
    if (failed(r[3])) {
      throw r[3]!.hasItem
        ? new GameError('ALREADY_IN_VILLAGE', 'Already in a village')
        : new GameError('NOT_FOUND', 'Player not found');
    }
    throw busy();
  }

  async getVillage(villageId: string): Promise<VillageMeta | null> {
    const it = await this.get(this.tables.world, keys.village(villageId));
    return it ? toVillage(it) : null;
  }

  async listMembers(villageId: string): Promise<MemberRecord[]> {
    return (await this.queryPrefix(this.tables.world, `VILLAGE#${villageId}`, 'MEMBER#')).map(toMember);
  }

  async getMember(villageId: string, playerId: string): Promise<MemberRecord | null> {
    const it = await this.get(this.tables.world, keys.member(villageId, playerId));
    return it ? toMember(it) : null;
  }

  async getVillageIdByInvite(inviteHash: string): Promise<string | null> {
    const it = await this.get(this.tables.world, keys.invite(inviteHash));
    return it ? nn(it.villageId as string | undefined) : null;
  }

  async addMember(member: MemberRecord, maxMembers: number): Promise<void> {
    const w = this.tables.world;
    const exV = new Expr();
    const one = exV.v(1);
    const exP = new Expr();
    const r = await this.transact([
      {
        Update: {
          TableName: w,
          Key: keys.village(member.villageId),
          UpdateExpression: `SET ${exV.n('memberCount')} = ${exV.n('memberCount')} + ${one}, ${exV.n('version')} = ${exV.n('version')} + ${one}`,
          ConditionExpression: `attribute_exists(pk) AND ${exV.n('memberCount')} < ${exV.v(maxMembers)}`,
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          ...exV.attrs(),
        },
      },
      {
        Put: {
          TableName: w,
          Item: toItem(keys.member(member.villageId, member.playerId), member),
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      },
      {
        Update: {
          TableName: w,
          Key: keys.player(member.playerId),
          UpdateExpression: `SET ${exP.n('villageId')} = ${exP.v(member.villageId)}`,
          ConditionExpression: `attribute_exists(pk) AND ${exP.isNull('villageId')}`,
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          ...exP.attrs(),
        },
      },
    ]);
    if (!r) return;
    // MemoryRepo precedence: village missing → already member → full → player missing → player has a village.
    if (failed(r[0]) && !r[0]!.hasItem) throw new GameError('NOT_FOUND', 'Village not found');
    if (failed(r[1])) throw new GameError('ALREADY_MEMBER', 'Already a member');
    if (failed(r[0])) throw new GameError('VILLAGE_FULL', `Villages hold up to ${maxMembers} players`);
    if (failed(r[2])) {
      throw r[2]!.hasItem
        ? new GameError('ALREADY_IN_VILLAGE', 'Already in a village')
        : new GameError('NOT_FOUND', 'Player not found');
    }
    throw busy();
  }

  async removeMember(villageId: string, playerId: string): Promise<void> {
    const w = this.tables.world;
    const build = (clearPlayer: boolean): TxItem[] => {
      const exV = new Expr();
      const one = exV.v(1);
      const exP = new Expr();
      return [
        { Delete: { TableName: w, Key: keys.member(villageId, playerId), ConditionExpression: 'attribute_exists(pk)' } },
        {
          Update: {
            TableName: w,
            Key: keys.village(villageId),
            UpdateExpression: `SET ${exV.n('memberCount')} = ${exV.n('memberCount')} - ${one}, ${exV.n('version')} = ${exV.n('version')} + ${one}`,
            ConditionExpression: 'attribute_exists(pk)',
            ...exV.attrs(),
          },
        },
        ...(clearPlayer
          ? [
              {
                Update: {
                  TableName: w,
                  Key: keys.player(playerId),
                  UpdateExpression: `REMOVE ${exP.n('villageId')}`,
                  // never create a phantom player item
                  ConditionExpression: 'attribute_exists(pk)',
                  ...exP.attrs(),
                },
              },
            ]
          : []),
      ];
    };
    let r = await this.transact(build(true));
    // The player record is gone (MemoryRepo: `if (p) p.villageId = null`) — remove the membership anyway.
    if (r && !failed(r[0]) && !failed(r[1]) && failed(r[2])) r = await this.transact(build(false));
    if (!r) return;
    if (failed(r[0]) || failed(r[1])) throw new GameError('NOT_FOUND', 'Not a member');
    throw busy();
  }

  async updateMemberProfile(villageId: string, playerId: string, name: string, avatar: MemberRecord['avatar']): Promise<void> {
    const ex = new Expr();
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.world,
          Key: keys.member(villageId, playerId),
          UpdateExpression: ex.setRemove({ name, avatar }),
          ConditionExpression: 'attribute_exists(pk)',
          ...ex.attrs(),
        }),
      );
    } catch (err) {
      if (!isConditionalFailure(err)) throw err; // not a member any more: nothing to refresh
    }
  }

  /**
   * Sparse GSI byScore (lb = season, score desc). Reads past `limit` while scores
   * tie with the boundary so ties are broken exactly like MemoryRepo (older first).
   */
  async listVillagesByScore(limit: number): Promise<VillageMeta[]> {
    if (limit <= 0) return [];
    const ex = new Expr();
    const input: QueryCommandInput = {
      TableName: this.tables.world,
      IndexName: GSI.byScore,
      KeyConditionExpression: `${ex.n('lb')} = ${ex.v(SEASON_ID)}`,
      ScanIndexForward: false,
      Limit: Math.min(1000, limit + 20),
      ...ex.attrs(),
    };
    const items: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(new QueryCommand(start ? { ...input, ExclusiveStartKey: start } : input));
      items.push(...((res.Items as Item[] | undefined) ?? []));
      start = res.LastEvaluatedKey;
    } while (start && !(items.length >= limit && (items[items.length - 1]!.score ?? 0) < (items[limit - 1]!.score ?? 0)));
    return items
      .map(toVillage)
      .sort((a, b) => b.score - a.score || a.createdAt - b.createdAt)
      .slice(0, limit);
  }

  async getSlot(villageId: string, slotId: number): Promise<SlotRecord | null> {
    const it = await this.get(this.tables.world, keys.slot(villageId, slotId));
    return it ? toSlot(it) : null;
  }

  async listSlots(villageId: string): Promise<SlotRecord[]> {
    const items = await this.queryPrefix(this.tables.world, `VILLAGE#${villageId}`, 'SLOT#');
    return items.map(toSlot).sort((a, b) => a.slotId - b.slotId);
  }

  async writeSlot(
    villageId: string,
    next: SlotRecord,
    cond: { expectedVersion: number; requireOwnerOrEmpty?: string },
    ornamentDelta: number,
  ): Promise<SlotWriteResult> {
    const w = this.tables.world;
    const exS = new Expr();
    const conditions = [
      cond.expectedVersion === 0
        ? `(attribute_not_exists(pk) OR ${exS.n('version')} = ${exS.v(0)})`
        : `${exS.n('version')} = ${exS.v(cond.expectedVersion)}`,
    ];
    if (cond.requireOwnerOrEmpty) {
      conditions.push(`(${exS.isNull('ownerId')} OR ${exS.n('ownerId')} = ${exS.v(cond.requireOwnerOrEmpty)})`);
    }
    const exV = new Expr();
    const r = await this.transact([
      {
        Put: {
          TableName: w,
          Item: toItem(keys.slot(villageId, next.slotId), next),
          ConditionExpression: conditions.join(' AND '),
          ...exS.attrs(),
        },
      },
      {
        Update: {
          TableName: w,
          Key: keys.village(villageId),
          UpdateExpression: `ADD ${exV.n('ornamentCount')} ${exV.v(ornamentDelta)}`,
          ConditionExpression: 'attribute_exists(pk)',
          ...exV.attrs(),
        },
      },
    ]);
    if (!r) return { ok: true };
    if (failed(r[1])) throw new GameError('NOT_FOUND', 'Village not found');
    // Version/owner condition failed (or contention persisted): hand back the current slot.
    return { ok: false, current: (await this.getSlot(villageId, next.slotId)) ?? emptySlot(next.slotId) };
  }

  async listGiftsIn(villageId: string, limit: number): Promise<GiftInRecord[]> {
    if (limit <= 0) return [];
    const items = await this.queryPrefix(this.tables.world, `VILLAGE#${villageId}`, 'GIFTIN#', { newestFirst: true, limit });
    return items.slice(0, limit).map(toGiftIn);
  }

  async addGiftIn(gift: GiftInRecord, sender: { playerId: string; day: number }, cap: number, ttl: number): Promise<boolean> {
    if (cap <= 0) return false;
    const w = this.tables.world;
    const ex = new Expr();
    const count = ex.n('count');
    const r = await this.transact([
      {
        Update: {
          TableName: w,
          Key: keys.giftCap(sender.playerId, sender.day),
          UpdateExpression: `SET ${count} = if_not_exists(${count}, ${ex.v(0)}) + ${ex.v(1)}, ${ex.n('ttl')} = ${ex.v(dayCounterTtl(sender.day))}`,
          ConditionExpression: `attribute_not_exists(pk) OR ${count} < ${ex.v(cap)}`,
          ...ex.attrs(),
        },
      },
      { Put: { TableName: w, Item: toItem(keys.giftIn(gift.villageId, gift.createdAt, gift.giftInId), gift, { ttl }) } },
    ]);
    if (!r) return true;
    if (failed(r[0])) return false;
    throw busy();
  }

  // ── presence / connections ───────────────────────────────────────────────

  async putConnection(c: ConnectionRecord): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.tables.presence, Item: toItem(keys.connection(c.connectionId), c) }));
  }

  async getConnection(connectionId: string): Promise<ConnectionRecord | null> {
    const it = await this.get(this.tables.presence, keys.connection(connectionId));
    return it ? toConnection(it) : null;
  }

  async deleteConnection(connectionId: string): Promise<ConnectionRecord | null> {
    const res = await this.doc.send(
      new DeleteCommand({ TableName: this.tables.presence, Key: keys.connection(connectionId), ReturnValues: 'ALL_OLD' }),
    );
    return res.Attributes ? toConnection(res.Attributes as Item) : null;
  }

  listConnectionIdsByPlayer(playerId: string): Promise<string[]> {
    return this.connectionIdsBy(GSI.byPlayer, 'playerId', playerId);
  }

  async setConnectionRoom(connectionId: string, a: RoomAssignment): Promise<void> {
    const ex = new Expr();
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.presence,
          Key: keys.connection(connectionId),
          // roomId null → REMOVE (leaves the sparse byRoom index)
          UpdateExpression: ex.setRemove({
            roomId: a.roomId,
            role: a.role,
            x: a.x,
            z: a.z,
            dir: a.dir,
            anim: a.anim,
            seq: a.seq,
            budget: a.budget,
            lastMoveAt: a.lastMoveAt,
            ttl: a.ttl,
          }),
          ConditionExpression: 'attribute_exists(connectionId)',
          ...ex.attrs(),
        }),
      );
    } catch (err) {
      if (isConditionalFailure(err)) throw new GameError('UNAUTHORIZED', 'Connection not registered');
      throw err;
    }
  }

  /** Hot path (5 Hz per moving player). Index keys are untouched, so KEYS_ONLY GSIs see no extra writes. */
  async updatePosition(connectionId: string, roomId: string, next: PositionUpdate): Promise<boolean> {
    const ex = new Expr();
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.presence,
          Key: keys.connection(connectionId),
          UpdateExpression: ex.setRemove({
            x: next.x,
            z: next.z,
            dir: next.dir,
            anim: next.anim,
            seq: next.seq,
            budget: next.budget,
            lastMoveAt: next.lastMoveAt,
            ttl: next.ttl,
          }),
          ConditionExpression: `${ex.n('roomId')} = ${ex.v(roomId)} AND ${ex.n('seq')} < ${ex.v(next.seq)}`,
          ...ex.attrs(),
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalFailure(err)) return false;
      throw err;
    }
  }

  async touchConnection(connectionId: string, ttl: number): Promise<void> {
    const ex = new Expr();
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.presence,
          Key: keys.connection(connectionId),
          UpdateExpression: ex.setRemove({ ttl }),
          ConditionExpression: 'attribute_exists(connectionId)',
          ...ex.attrs(),
        }),
      );
    } catch (err) {
      if (!isConditionalFailure(err)) throw err;
    }
  }

  listRoomConnectionIds(roomId: string): Promise<string[]> {
    return this.connectionIdsBy(GSI.byRoom, 'roomId', roomId);
  }

  /** byRoom (eventually consistent, keys only) → BatchGetItem with ConsistentRead on the base table. */
  async listRoomConnections(roomId: string, nowMs: number): Promise<ConnectionRecord[]> {
    const ids = [...new Set(await this.listRoomConnectionIds(roomId))];
    const table = this.tables.presence;
    const items: Item[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      let pending: Item[] = ids.slice(i, i + 100).map(keys.connection);
      for (let attempt = 0; pending.length > 0 && attempt < 8; attempt++) {
        if (attempt > 0) await sleep(backoff(attempt));
        const res = await this.doc.send(
          new BatchGetCommand({ RequestItems: { [table]: { Keys: pending, ConsistentRead: true } } }),
        );
        items.push(...((res.Responses?.[table] as Item[] | undefined) ?? []));
        pending = (res.UnprocessedKeys?.[table]?.Keys as Item[] | undefined) ?? [];
      }
    }
    return items
      .map(toConnection)
      .filter((c) => c.roomId === roomId && c.ttl * 1000 >= nowMs)
      .sort((a, b) => a.connectedAt - b.connectedAt || a.connectionId.localeCompare(b.connectionId));
  }

  async listAllConnectionIds(limit: number): Promise<string[]> {
    if (limit <= 0) return [];
    const ex = new Expr();
    const out: string[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(
        new ScanCommand({
          TableName: this.tables.presence,
          ProjectionExpression: ex.n('connectionId'),
          Limit: Math.min(1000, limit - out.length),
          ...(start ? { ExclusiveStartKey: start } : {}),
          ...ex.attrs(),
        }),
      );
      for (const it of (res.Items as Item[] | undefined) ?? []) out.push(it.connectionId as string);
      start = res.LastEvaluatedKey;
    } while (start && out.length < limit);
    return out.slice(0, limit);
  }

  // ── matches ──────────────────────────────────────────────────────────────

  /** META item: the open-index key exists only while WAITING. */
  private matchItem(m: MatchRecord): Item {
    return toItem(keys.match(m.matchId), m, {
      ttl: matchTtl(m.createdAt),
      ...(m.state === 'WAITING' ? { openKey: 'OPEN' } : {}),
    });
  }

  async createMatch(m: MatchRecord): Promise<void> {
    try {
      await this.doc.send(
        new PutCommand({ TableName: this.tables.matches, Item: this.matchItem(m), ConditionExpression: 'attribute_not_exists(pk)' }),
      );
    } catch (err) {
      if (isConditionalFailure(err)) throw new GameError('CONFLICT', 'Match exists');
      throw err;
    }
  }

  async getMatch(matchId: string): Promise<MatchRecord | null> {
    const it = await this.get(this.tables.matches, keys.match(matchId));
    return it ? toMatch(it) : null;
  }

  async getGift(matchId: string, giftId: string): Promise<GiftRecord | null> {
    const it = await this.get(this.tables.matches, keys.gift(matchId, giftId));
    return it ? toGift(it) : null;
  }

  async listGifts(matchId: string): Promise<GiftRecord[]> {
    return (await this.queryPrefix(this.tables.matches, `MATCH#${matchId}`, 'GIFT#')).map(toGift);
  }

  async getScores(matchId: string): Promise<Record<string, number>> {
    const items = await this.queryPrefix(this.tables.matches, `MATCH#${matchId}`, 'SCORE#');
    return Object.fromEntries(items.map((it) => [suffix(it.sk as string), Number(it.points ?? 0)]));
  }

  async listOpenMatches(limit: number): Promise<MatchRecord[]> {
    if (limit <= 0) return [];
    const ex = new Expr();
    const items = await this.queryAll(
      {
        TableName: this.tables.matches,
        IndexName: GSI.byOpen,
        KeyConditionExpression: `${ex.n('openKey')} = ${ex.v('OPEN')}`,
        ScanIndexForward: false,
        Limit: limit,
        ...ex.attrs(),
      },
      limit,
    );
    return items
      .map(toMatch)
      .filter((m) => m.state === 'WAITING')
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  async saveMatch(m: MatchRecord, expectedVersion: number): Promise<boolean> {
    const ex = new Expr();
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tables.matches,
          Item: this.matchItem(m),
          ConditionExpression: `${ex.n('version')} = ${ex.v(expectedVersion)}`,
          ...ex.attrs(),
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalFailure(err)) return false;
      throw err;
    }
  }

  async startMatch(
    m: MatchRecord,
    expectedVersion: number,
    gifts: GiftRecord[],
    rankedMarkers: { roundId: number; villageId: string; ttl: number }[],
  ): Promise<StartMatchResult> {
    const mt = this.tables.matches;
    const ttl = matchTtl(m.createdAt);
    const ex = new Expr();
    const items: TxItem[] = [
      {
        Put: {
          TableName: mt,
          Item: this.matchItem(m), // state is no longer WAITING → leaves the open index
          ConditionExpression: `${ex.n('version')} = ${ex.v(expectedVersion)} AND ${ex.n('state')} = ${ex.v('WAITING')}`,
          ...ex.attrs(),
        },
      },
      ...gifts.map((g): TxItem => ({ Put: { TableName: mt, Item: toItem(keys.gift(m.matchId, g.giftId), g, { ttl }) } })),
      ...Object.keys(m.roster ?? {}).map(
        (villageId): TxItem => ({
          Put: { TableName: mt, Item: { ...keys.score(m.matchId, villageId), villageId, points: 0, ttl } },
        }),
      ),
    ];
    const firstMarker = items.length;
    for (const k of rankedMarkers) {
      items.push({
        Put: {
          TableName: this.tables.world,
          Item: { ...keys.ranked(k.roundId, k.villageId), roundId: k.roundId, villageId: k.villageId, matchId: m.matchId, ttl: k.ttl },
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      });
    }
    if (items.length > 100) throw new Error(`startMatch needs ${items.length} transaction items (DynamoDB limit is 100)`);
    const r = await this.transact(items);
    if (!r) return { ok: true };
    if (failed(r[0])) return { ok: false, reason: 'VERSION' };
    if (r.slice(firstMarker).some(failed)) return { ok: false, reason: 'ALREADY_RANKED' };
    return { ok: false, reason: 'VERSION' }; // persistent contention on the lobby: the caller asks the host to retry
  }

  /**
   * One TransactWriteItems with 4 items:
   *   0 ConditionCheck match META: state ∈ {COUNTDOWN, ACTIVE} ∧ startsAt ≤ now ∧ endsAt > now
   *   1 ConditionCheck connection: seq = expectedSeq
   *   2 Update GIFT: claim (cond: exists ∧ claimedBy absent/NULL)
   *   3 Update SCORE#village: ADD points
   * No internal retry: TransactionConflict → CONTENTION and the game retries once with fresh state.
   */
  async claimGift(input: {
    matchId: string;
    giftId: string;
    playerId: string;
    villageId: string;
    connectionId: string;
    expectedSeq: number;
    now: number;
    points: number;
  }): Promise<ClaimResult> {
    const mt = this.tables.matches;
    const exM = new Expr();
    const exC = new Expr();
    const exG = new Expr();
    const exS = new Expr();
    const now = exM.v(input.now);
    const items: TxItem[] = [
      {
        ConditionCheck: {
          TableName: mt,
          Key: keys.match(input.matchId),
          ConditionExpression: `${exM.n('state')} IN (${exM.v('COUNTDOWN')}, ${exM.v('ACTIVE')}) AND ${exM.n('startsAt')} <= ${now} AND ${exM.n('endsAt')} > ${now}`,
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          ...exM.attrs(),
        },
      },
      {
        ConditionCheck: {
          TableName: this.tables.presence,
          Key: keys.connection(input.connectionId),
          ConditionExpression: `${exC.n('seq')} = ${exC.v(input.expectedSeq)}`,
          ...exC.attrs(),
        },
      },
      {
        Update: {
          TableName: mt,
          Key: keys.gift(input.matchId, input.giftId),
          UpdateExpression: exG.setRemove({ claimedBy: input.playerId, claimedVillageId: input.villageId, claimedAt: input.now }),
          ConditionExpression: `attribute_exists(pk) AND ${exG.isNull('claimedBy')}`,
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          ...exG.attrs(),
        },
      },
      {
        Update: {
          TableName: mt,
          Key: keys.score(input.matchId, input.villageId),
          UpdateExpression: `ADD ${exS.n('points')} ${exS.v(input.points)} SET ${exS.n('villageId')} = ${exS.v(input.villageId)}, ${exS.n('ttl')} = if_not_exists(${exS.n('ttl')}, ${exS.v(matchTtl(input.now))})`,
          ...exS.attrs(),
        },
      },
    ];
    const r = await this.transact(items, 0);
    if (!r) return { ok: true };
    const fail = (reason: ClaimFailure): ClaimResult => ({ ok: false, reason });
    // MemoryRepo precedence: missing match/gift → not active → stale position → already claimed.
    if ((failed(r[0]) && !r[0]!.hasItem) || (failed(r[2]) && !r[2]!.hasItem)) return fail('NOT_FOUND');
    if (failed(r[0])) return fail('NOT_ACTIVE');
    if (failed(r[1])) return fail('STALE_POSITION');
    if (failed(r[2])) return fail('ALREADY_CLAIMED');
    return fail('CONTENTION');
  }

  async markMatchActive(matchId: string, now: number): Promise<void> {
    const ex = new Expr();
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.matches,
          Key: keys.match(matchId),
          UpdateExpression: `SET ${ex.n('state')} = ${ex.v('ACTIVE')}`,
          ConditionExpression: `${ex.n('state')} = ${ex.v('COUNTDOWN')} AND ${ex.n('startsAt')} <= ${ex.v(now)}`,
          ...ex.attrs(),
        }),
      );
    } catch (err) {
      if (!isConditionalFailure(err)) throw err; // best effort
    }
  }

  async shortenMatch(matchId: string, newEndsAt: number): Promise<boolean> {
    const ex = new Expr();
    const n = ex.v(newEndsAt);
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tables.matches,
          Key: keys.match(matchId),
          UpdateExpression: `SET ${ex.n('endsAt')} = ${n}`,
          ConditionExpression: `${ex.n('state')} IN (${ex.v('COUNTDOWN')}, ${ex.v('ACTIVE')}) AND ${ex.n('endsAt')} > ${n}`,
          ...ex.attrs(),
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalFailure(err)) return false;
      throw err;
    }
  }

  async beginFinalize(matchId: string, now: number): Promise<BeginFinalizeResult> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const ex = new Expr();
      try {
        await this.doc.send(
          new UpdateCommand({
            TableName: this.tables.matches,
            Key: keys.match(matchId),
            UpdateExpression: `SET ${ex.n('state')} = ${ex.v('FINALIZING')}`,
            ConditionExpression: `${ex.n('state')} IN (${ex.v('COUNTDOWN')}, ${ex.v('ACTIVE')}) AND ${ex.n('endsAt')} <= ${ex.v(now)}`,
            ...ex.attrs(),
          }),
        );
        return 'started';
      } catch (err) {
        if (!isConditionalFailure(err)) throw err;
      }
      // Explain the failed condition from a strongly consistent read.
      const m = await this.getMatch(matchId);
      if (!m) return 'not_found';
      if (m.state === 'FINISHED') return 'finished';
      if (m.state === 'FINALIZING') return 'resumed';
      if (m.state === 'WAITING' || m.state === 'CANCELLED') return 'not_started';
      if (m.endsAt === null || m.endsAt > now) return 'too_early';
      // COUNTDOWN/ACTIVE and already over: the item changed between the write and the read — try again.
    }
    return 'too_early';
  }

  async completeFinalize(
    matchId: string,
    result: MatchResult,
    awards: { villageId: string; points: number }[],
    roundId: number,
  ): Promise<'ok' | 'already'> {
    const mt = this.tables.matches;
    const ttl = matchTtl(result.finalizedAt);
    const skipScore = new Set<string>(); // villages without META (MemoryRepo: `if (v) v.score += points`)
    for (let attempt = 0; attempt < 3; attempt++) {
      const exM = new Expr();
      const items: TxItem[] = [
        {
          Update: {
            TableName: mt,
            Key: keys.match(matchId),
            UpdateExpression: `SET ${exM.n('state')} = ${exM.v('FINISHED')}, ${exM.n('result')} = ${exM.v(result)}, ${exM.n('version')} = ${exM.n('version')} + ${exM.v(1)}`,
            ConditionExpression: `${exM.n('state')} = ${exM.v('FINALIZING')}`,
            ...exM.attrs(),
          },
        },
      ];
      const markerIdx: number[] = [];
      const villageIdx: [number, string][] = [];
      for (const a of awards) {
        markerIdx.push(items.length);
        items.push({
          Put: {
            TableName: mt,
            Item: { ...keys.award(matchId, a.villageId), villageId: a.villageId, points: a.points, roundId, ttl },
            ConditionExpression: 'attribute_not_exists(pk)',
          },
        });
        if (!skipScore.has(a.villageId)) {
          const exV = new Expr();
          villageIdx.push([items.length, a.villageId]);
          items.push({
            Update: {
              TableName: this.tables.world,
              Key: keys.village(a.villageId),
              UpdateExpression: `ADD ${exV.n('score')} ${exV.v(a.points)}`,
              ConditionExpression: 'attribute_exists(pk)',
              ...exV.attrs(),
            },
          });
        }
        const exR = new Expr();
        items.push({
          Update: {
            TableName: mt,
            Key: keys.roundPoints(roundId, a.villageId),
            UpdateExpression: `ADD ${exR.n('points')} ${exR.v(a.points)} SET ${exR.n('villageId')} = ${exR.v(a.villageId)}`,
            ...exR.attrs(),
          },
        });
      }
      const r = await this.transact(items);
      if (!r) return 'ok';
      if (failed(r[0]) || markerIdx.some((i) => failed(r[i]))) return 'already';
      const missing = villageIdx.filter(([i]) => failed(r[i])).map(([, v]) => v);
      if (missing.length === 0) break; // contention persisted: let the orchestrator retry
      for (const v of missing) skipScore.add(v);
    }
    throw new GameError('CONFLICT', 'Finalization is contended — retry');
  }

  // ── festival rounds ──────────────────────────────────────────────────────

  async getRoundPoints(roundId: number): Promise<Record<string, number>> {
    const items = await this.queryPrefix(this.tables.matches, `FESTIVAL#${roundId}`, 'VPTS#');
    return Object.fromEntries(items.map((it) => [suffix(it.sk as string), Number(it.points ?? 0)]));
  }

  async putFestivalRound(r: FestivalRoundRecord): Promise<boolean> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tables.matches,
          Item: toItem(keys.round(r.roundId), r),
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalFailure(err)) return false;
      throw err;
    }
  }

  async getFestivalRound(roundId: number): Promise<FestivalRoundRecord | null> {
    const it = await this.get(this.tables.matches, keys.round(roundId));
    return it ? toRound(it) : null;
  }
}
