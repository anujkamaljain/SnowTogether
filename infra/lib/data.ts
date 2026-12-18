/**
 * State: three on-demand DynamoDB tables, the session signing secret and the tunable game config.
 * Key schema and index names come from services/api/src/aws/schema.ts so the repo and the tables
 * can never drift apart.
 */
import { RemovalPolicy } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { DEFAULT_GAME_CONFIG } from '@snowtogether/shared';
import { GSI, TTL_ATTRIBUTE } from '@snowtogether/api/aws/schema';

export interface DataProps {
  stage: string;
  /** Keep tables (and turn on deletion protection) when the stack is destroyed. */
  retainData: boolean;
}

const S = dynamodb.AttributeType.STRING;
const N = dynamodb.AttributeType.NUMBER;

export class Data extends Construct {
  /** Players, tickets, villages (+members, slots, incoming gifts), invites, gift caps, ranked markers. */
  readonly world: dynamodb.Table;
  /** One item per WebSocket connection. */
  readonly presence: dynamodb.Table;
  /** Matches (meta, gifts, scores, award markers) and festival rounds. */
  readonly matches: dynamodb.Table;
  readonly sessionSecret: secretsmanager.Secret;
  readonly gameConfig: ssm.StringParameter;

  constructor(scope: Construct, id: string, props: DataProps) {
    super(scope, id);
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const common = {
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: TTL_ATTRIBUTE,
      removalPolicy,
      deletionProtection: props.retainData,
    };

    this.world = new dynamodb.Table(this, 'World', {
      ...common,
      partitionKey: { name: 'pk', type: S },
      sortKey: { name: 'sk', type: S },
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
    });
    // Sparse: only village META items carry `lb` (= season id) + numeric `score`.
    this.world.addGlobalSecondaryIndex({
      indexName: GSI.byScore,
      partitionKey: { name: 'lb', type: S },
      sortKey: { name: 'score', type: N },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    this.presence = new dynamodb.Table(this, 'Presence', {
      ...common,
      partitionKey: { name: 'connectionId', type: S },
    });
    // Sparse: `roomId` is removed (not set to NULL) when a connection leaves its room.
    this.presence.addGlobalSecondaryIndex({
      indexName: GSI.byRoom,
      partitionKey: { name: 'roomId', type: S },
      sortKey: { name: 'connectionId', type: S },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
    });
    this.presence.addGlobalSecondaryIndex({
      indexName: GSI.byPlayer,
      partitionKey: { name: 'playerId', type: S },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
    });

    this.matches = new dynamodb.Table(this, 'Matches', {
      ...common,
      partitionKey: { name: 'pk', type: S },
      sortKey: { name: 'sk', type: S },
    });
    // Sparse: `openKey` = 'OPEN' only while a match is WAITING for players.
    this.matches.addGlobalSecondaryIndex({
      indexName: GSI.byOpen,
      partitionKey: { name: 'openKey', type: S },
      sortKey: { name: 'createdAt', type: N },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // HMAC key for session tokens and WebSocket tickets. Only the http/ws functions can read it;
    // it is never written to config.json or any output.
    this.sessionSecret = new secretsmanager.Secret(this, 'SessionSecret', {
      description: `SnowTogether ${props.stage}: session token signing key`,
      generateSecretString: { passwordLength: 64, excludePunctuation: true, includeSpace: false },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Live-tunable game rules (JSON merged over DEFAULT_GAME_CONFIG by the functions, 60 s cache).
    // A value tuned by hand survives redeploys until DEFAULT_GAME_CONFIG changes: CloudFormation only
    // updates the parameter when its template value changes, and then writes the new defaults.
    const json = JSON.stringify(DEFAULT_GAME_CONFIG);
    this.gameConfig = new ssm.StringParameter(this, 'GameConfig', {
      parameterName: `/snowtogether/${props.stage}/game-config`,
      description: 'SnowTogether game config (JSON, merged over the built-in defaults)',
      stringValue: json,
      tier: json.length > 4096 ? ssm.ParameterTier.ADVANCED : ssm.ParameterTier.STANDARD,
    });
    this.gameConfig.applyRemovalPolicy(RemovalPolicy.DESTROY);
  }

  get tables(): dynamodb.Table[] {
    return [this.world, this.presence, this.matches];
  }
}
