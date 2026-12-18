/**
 * CloudWatch RUM: real-user performance, JS errors and API call telemetry from players' browsers.
 * Browsers get short-lived credentials from an unauthenticated Cognito identity pool (basic/classic
 * flow) whose guest role may do exactly one thing: rum:PutRumEvents on this app monitor.
 */
import { Stack } from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as rum from 'aws-cdk-lib/aws-rum';
import { Construct } from 'constructs';
import type { WebRuntimeConfig } from './web';

export interface RumMonitorProps {
  stage: string;
  /** Host names the game is served from (the CloudFront domain and/or e.g. an Amplify domain). */
  domains: string[];
}

export class RumMonitor extends Construct {
  readonly appMonitor: rum.CfnAppMonitor;
  readonly identityPool: cognito.CfnIdentityPool;
  readonly guestRole: iam.Role;
  /** The `rum` block of /config.json. */
  readonly clientConfig: NonNullable<WebRuntimeConfig['rum']>;

  constructor(scope: Construct, id: string, props: RumMonitorProps) {
    super(scope, id);
    const stack = Stack.of(this);
    const name = `snowtogether-${props.stage}`;

    this.identityPool = new cognito.CfnIdentityPool(this, 'IdentityPool', {
      identityPoolName: `snowtogether_${props.stage.replace(/-/g, '_')}_rum`,
      allowUnauthenticatedIdentities: true,
      // aws-rum-web with a guestRoleArn uses the basic (classic) flow: GetId -> GetOpenIdToken -> STS.
      allowClassicFlow: true,
    });

    this.guestRole = new iam.Role(this, 'GuestRole', {
      description: `SnowTogether ${props.stage}: unauthenticated browsers may only send RUM events`,
      assumedBy: new iam.FederatedPrincipal(
        'cognito-identity.amazonaws.com',
        {
          StringEquals: { 'cognito-identity.amazonaws.com:aud': this.identityPool.ref },
          'ForAnyValue:StringLike': { 'cognito-identity.amazonaws.com:amr': 'unauthenticated' },
        },
        'sts:AssumeRoleWithWebIdentity',
      ),
    });
    this.guestRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['rum:PutRumEvents'],
        resources: [stack.formatArn({ service: 'rum', resource: 'appmonitor', resourceName: name })],
      }),
    );

    new cognito.CfnIdentityPoolRoleAttachment(this, 'RoleAttachment', {
      identityPoolId: this.identityPool.ref,
      roles: { unauthenticated: this.guestRole.roleArn },
    });

    this.appMonitor = new rum.CfnAppMonitor(this, 'AppMonitor', {
      name,
      domainList: props.domains,
      // Events stay in RUM (30 days); copying them to CloudWatch Logs would add cost.
      cwLogEnabled: false,
      appMonitorConfiguration: {
        allowCookies: false,
        // X-Ray would add trace headers to API calls, which the CORS config does not allow.
        enableXRay: false,
        sessionSampleRate: 1,
        telemetries: ['performance', 'errors', 'http'],
        identityPoolId: this.identityPool.ref,
        guestRoleArn: this.guestRole.roleArn,
      },
    });

    this.clientConfig = {
      applicationId: this.appMonitor.attrId,
      identityPoolId: this.identityPool.ref,
      guestRoleArn: this.guestRole.roleArn,
      region: stack.region,
      endpoint: `https://dataplane.rum.${stack.region}.${stack.urlSuffix}`,
    };
  }
}
