/**
 * Static hosting: private S3 bucket behind CloudFront (Origin Access Control), HTTP/2 + HTTP/3,
 * compression, SPA fallback, strict security headers, long-lived hashed assets and a
 * deploy-time generated /config.json that points the browser at the APIs.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { Construct } from 'constructs';

/** Shape of /config.json read by apps/web at startup. */
export interface WebRuntimeConfig {
  httpUrl: string;
  wsUrl: string;
  stage: string;
  region: string;
  rum?: {
    applicationId: string;
    identityPoolId: string;
    guestRoleArn: string;
    region: string;
    endpoint: string;
  };
}

export interface WebHostingProps {
  stage: string;
}

export class WebHosting extends Construct {
  readonly bucket: s3.Bucket;
  readonly distribution: cloudfront.Distribution;
  /** e.g. d111111abcdef8.cloudfront.net */
  readonly domainName: string;
  /** e.g. https://d111111abcdef8.cloudfront.net (no trailing slash: usable as a CORS origin). */
  readonly url: string;

  constructor(scope: Construct, id: string, props: WebHostingProps) {
    super(scope, id);
    const stack = Stack.of(this);
    const { region, urlSuffix } = stack;

    this.bucket = new s3.Bucket(this, 'Bucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // The bucket only holds build output: always safe to empty and delete with the stack.
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const awsApi = `execute-api.${region}.${urlSuffix}`;
    const csp = [
      "default-src 'self'",
      // 'wasm-unsafe-eval' only permits WebAssembly compilation (e.g. Draco/Basis decoders), not eval().
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "media-src 'self' data: blob:",
      [
        "connect-src 'self' data: blob:",
        `https://*.${awsApi}`,
        `wss://*.${awsApi}`,
        `https://dataplane.rum.${region}.${urlSuffix}`,
        `https://cognito-identity.${region}.${urlSuffix}`,
        `https://sts.${region}.${urlSuffix}`,
      ].join(' '),
      "worker-src 'self' blob:",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ');

    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: `SnowTogether ${props.stage}: security headers`,
      securityHeadersBehavior: {
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        contentSecurityPolicy: { contentSecurityPolicy: csp, override: true },
      },
    });

    // Default behaviour: honour the object's Cache-Control (the SPA shell is uploaded with no-cache).
    const shellCache = new cloudfront.CachePolicy(this, 'ShellCache', {
      comment: `SnowTogether ${props.stage}: honour origin Cache-Control`,
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.seconds(0),
      maxTtl: Duration.days(365),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });

    const origin = origins.S3BucketOrigin.withOriginAccessControl(this.bucket);
    const behavior = (cachePolicy: cloudfront.ICachePolicy): cloudfront.BehaviorOptions => ({
      origin,
      cachePolicy,
      compress: true,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      responseHeadersPolicy: securityHeaders,
    });

    this.distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: `SnowTogether ${props.stage}`,
      defaultRootObject: 'index.html',
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      enableIpv6: true,
      defaultBehavior: behavior(shellCache),
      additionalBehaviors: {
        // Content-hashed Vite output: cached for a year at the edge and in browsers.
        '/assets/*': behavior(cloudfront.CachePolicy.CACHING_OPTIMIZED),
        // Always fresh: the shell and the deploy-time runtime config.
        '/index.html': behavior(cloudfront.CachePolicy.CACHING_DISABLED),
        '/config.json': behavior(cloudfront.CachePolicy.CACHING_DISABLED),
      },
      // SPA routing: unknown paths (S3 answers 403 without ListBucket) serve the app shell.
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 200,
        responsePagePath: '/index.html',
        ttl: Duration.seconds(0),
      })),
    });

    this.domainName = this.distribution.distributionDomainName;
    this.url = `https://${this.domainName}`;
  }

  /**
   * Uploads the Vite build: /assets/* first (immutable, never pruned so open tabs keep working
   * across deploys), then the shell (no-cache) plus the generated /config.json, then invalidates.
   */
  deploySite(distDir: string, config: WebRuntimeConfig): void {
    const assetsDir = join(distDir, 'assets');
    const assets = existsSync(assetsDir)
      ? new s3deploy.BucketDeployment(this, 'DeployAssets', {
          sources: [s3deploy.Source.asset(assetsDir)],
          destinationBucket: this.bucket,
          destinationKeyPrefix: 'assets/',
          cacheControl: [
            s3deploy.CacheControl.setPublic(),
            s3deploy.CacheControl.maxAge(Duration.days(365)),
            s3deploy.CacheControl.immutable(),
          ],
          prune: false,
          memoryLimit: 512,
        })
      : undefined;

    const shell = new s3deploy.BucketDeployment(this, 'DeploySite', {
      sources: [
        // config.json in dist (if any) is a dev placeholder: the deployed one is generated below.
        s3deploy.Source.asset(distDir, { exclude: ['assets', 'assets/**', 'config.json'] }),
        s3deploy.Source.jsonData('config.json', config),
      ],
      destinationBucket: this.bucket,
      // Never prune (or overwrite) the hashed assets uploaded by DeployAssets.
      exclude: ['assets/*'],
      prune: true,
      cacheControl: [s3deploy.CacheControl.noCache()],
      distribution: this.distribution,
      distributionPaths: ['/*'],
      memoryLimit: 512,
    });
    if (assets) shell.node.addDependency(assets);
  }
}
