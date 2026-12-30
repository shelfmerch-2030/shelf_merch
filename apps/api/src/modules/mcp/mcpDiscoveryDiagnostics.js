import pino from 'pino';
import { env } from '../../config/env.js';
import { OFFLINE_ACCESS_SCOPE, OPTIONAL_READ_SCOPES, OPTIONAL_WRITE_SCOPES, RESOURCE_SCOPES } from '../oauth/oauthScopes.js';

// A separate logger avoids the request-context mixin, which includes user and tenant IDs.
export const mcpDiscoveryLogger = pino({ level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL });

const methods = new Set([
  'initialize', 'notifications/initialized', 'tools/list', 'tools/call',
  'resources/list', 'resources/templates/list', 'resources/read', 'prompts/list', 'prompts/get',
]);
const scopes = new Set([...RESOURCE_SCOPES, ...OPTIONAL_READ_SCOPES, ...OPTIONAL_WRITE_SCOPES, OFFLINE_ACCESS_SCOPE]);
const knownErrors = new Set(['insufficient_scope', 'invalid_token']);
const knownCodes = new Set(['FORBIDDEN_HOST', 'FORBIDDEN_ORIGIN', 'FORBIDDEN', 'INSUFFICIENT_SCOPE']);

function scopeList(value) {
  return typeof value === 'string' ? [...new Set(value.split(/\s+/).filter(scope => scopes.has(scope)))] : [];
}

function challengeInfo(value) {
  if (typeof value !== 'string' || !/^Bearer(?:\s|$)/i.test(value)) {
    return { present: Boolean(value), error: 'none', hasResourceMetadata: false, requiredScopes: [] };
  }
  const error = /(?:^Bearer\s+|,)\s*error="([a-z_]+)"/i.exec(value)?.[1];
  const required = /(?:^Bearer\s+|,)\s*scope="([^"]*)"/i.exec(value)?.[1];
  return {
    present: true,
    error: knownErrors.has(error) ? error : 'none',
    hasResourceMetadata: /(?:^Bearer\s+|,)\s*resource_metadata="[^"]*"/i.test(value),
    requiredScopes: scopeList(required),
  };
}

export function mcpDiscoveryDiagnostics(req, res, next) {
  res.once('finish', () => {
    if (res.statusCode !== 403) return;
    const challenge = challengeInfo(res.getHeader('WWW-Authenticate'));
    const sdkScopeChallenge = Boolean(req.tenantId && challenge.error === 'insufficient_scope');
    const grantedScopes = Array.isArray(req.oauthAccess?.scopes)
      ? [...new Set(req.oauthAccess.scopes.filter(scope => scopes.has(scope)))] : [];
    const stage = req.mcpBoundaryRejection ? 'boundary'
      : !req.oauthAccess ? 'token_verification'
        : !req.tenantId ? 'role_or_tenant'
          : sdkScopeChallenge ? 'sdk_scope_challenge' : 'mcp_handler';
    const code = req.mcpBoundaryRejection || req.mcpRejectionCode
      || (sdkScopeChallenge ? 'INSUFFICIENT_SCOPE' : undefined);
    mcpDiscoveryLogger.warn({
      requestId: typeof req.requestId === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(req.requestId)
        ? req.requestId : 'unavailable',
      mcpMethod: methods.has(req.body?.method) ? req.body.method : 'unknown',
      rejectionStage: stage,
      rejectionReason: code === 'FORBIDDEN_HOST' ? 'host_rejected'
        : code === 'FORBIDDEN_ORIGIN' ? 'origin_rejected'
          : sdkScopeChallenge ? 'scope_challenge'
            : code === 'INSUFFICIENT_SCOPE' ? 'grant_scope_rejected'
              : stage === 'role_or_tenant' ? 'role_or_tenant_rejected' : 'forbidden',
      errorCode: knownCodes.has(code) ? code : 'UNKNOWN',
      requiredScopes: sdkScopeChallenge
        ? challenge.requiredScopes.filter(scope => !grantedScopes.includes(scope)) : challenge.requiredScopes,
      grantedScopes,
      sdkScopeChallenge,
      wwwAuthenticate: {
        present: challenge.present,
        error: challenge.error,
        hasResourceMetadata: challenge.hasResourceMetadata,
      },
    }, 'MCP request rejected');
  });
  next();
}
