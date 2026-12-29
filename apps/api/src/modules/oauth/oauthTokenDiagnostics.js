import { randomUUID } from 'node:crypto';
import { logger } from '../../config/logger.js';
import { getRequestContext } from '../../config/requestContext.js';

// oidc-provider 9.13.3 can copy arbitrary cause messages into error_detail.
// Match known strings exactly. Never forward provider text, causes or claims.
const descriptions = new Map([
  ['invalid_client', 'Client authentication failed'],
  ['invalid_client_metadata', 'Client metadata rejected'],
  ['invalid_redirect_uri', 'Redirect URI rejected'],
  ['invalid_request', 'Malformed token request'],
  ['invalid_grant', 'Grant rejected'],
  ['invalid_scope', 'Scope rejected'],
  ['invalid_target', 'Resource rejected'],
  ['unauthorized_client', 'Grant not permitted for client'],
  ['unsupported_grant_type', 'Unsupported grant type'],
]);

const reasons = new Map([
  ['the provided authentication mechanism does not match the registered client authentication method', 'Client authentication method mismatch'],
  ['client not found', 'Unknown client'],
  ['client_id mismatch', 'Client identifiers differ'],
  ['client_assertion_type must be provided', 'Missing assertion type'],
  ['client authentication must only be provided using one mechanism', 'Conflicting client authentication methods'],
  ['authorization code not found', 'Unknown authorization code'],
  ['authorization code is expired', 'Expired authorization code'],
  ['authorization code already consumed', 'Reused authorization code'],
  ['authorization code redirect_uri mismatch', 'Redirect URI mismatch'],
  ['code_verifier must be provided', 'Missing PKCE verifier'],
  ['code_verifier does not match code_challenge', 'PKCE mismatch'],
]);

const jwtFailures = new Map([
  ['invalid client_assertion format', 'malformed'],
  ['sub (JWT subject) must be provided in the client_assertion JWT', 'missing_subject'],
  ['alg mismatch', 'algorithm'],
  ['expiration must be specified in the client_assertion JWT', 'missing_expiration'],
  ['unique jti (JWT ID) must be provided in the client_assertion JWT', 'missing_jti'],
  ['iss (JWT issuer) must be provided in the client_assertion JWT', 'missing_issuer'],
  ['iss (JWT issuer) must be the client_id', 'issuer'],
  ['aud (JWT audience) must be provided in the client_assertion JWT', 'missing_audience'],
  ['audience (aud) must equal the endpoint url, issuer identifier or token endpoint url', 'audience'],
  ['list of audience (aud) must include the endpoint url, issuer identifier or token endpoint url', 'audience'],
  ['jwt expired', 'expired'],
  ['jwt not active yet', 'not_active'],
  ['jwt issued in the future', 'future_issued_at'],
  ['client assertion tokens must only be used once', 'replay'],
  ['ERR_JWS_SIGNATURE_VERIFICATION_FAILED', 'signature'],
  ['ERR_JWKS_NO_MATCHING_KEY', 'no_matching_key'],
  ['ERR_JWS_INVALID', 'malformed'],
  ['ERR_JWT_INVALID', 'malformed'],
]);

function metadataOutcome(client, error) {
  if (client) return client.clientIdMetadataDocument === true ? 'validated' : 'registered';
  if (error.error_description === 'client_id metadata document fetch failed') return 'fetch_failed';
  if (error.error_description === 'client_id metadata document fetch not allowed') return 'fetch_denied';
  if (error.error_description === 'client is not allowed'
      || ['invalid_client_metadata', 'invalid_redirect_uri'].includes(error.error)) return 'rejected';
  return 'unresolved';
}

export function logTokenRejection(ctx, error) {
  if (ctx.oidc.route !== 'token') return;
  // The parsed form preserves presence even when Params drops or infers fields.
  const { body = {}, client } = ctx.oidc;
  const has = key => Object.hasOwn(body, key);
  const id = ctx.req.requestId;
  const fetch = getRequestContext()?.oauthJwksFetch;
  const jwksFailed = error.cause?.error_description === 'client JSON Web Key Set failed to be refreshed';
  const jwtFailure = has('client_assertion')
    ? jwtFailures.get(error.cause?.code) ?? jwtFailures.get(error.error_detail) ?? jwtFailures.get(error.error_description)
    : undefined;
  let jwksValidation = 'not_observed';
  if (jwksFailed) jwksValidation = fetch === 'http_200' ? 'read_or_validation_failed' : 'unavailable';
  else if (jwtFailure === 'no_matching_key') jwksValidation = 'no_matching_key';
  else if (fetch === 'http_200') jwksValidation = 'loaded';

  logger.warn({
    requestId: typeof id === 'string' && /^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(id) ? id : randomUUID(),
    oauthError: descriptions.has(error.error) ? error.error : 'unknown',
    description: reasons.get(error.error_detail) ?? reasons.get(error.error_description)
      ?? descriptions.get(error.error) ?? 'Token request rejected',
    grantType: ['authorization_code', 'refresh_token'].includes(body.grant_type) ? body.grant_type : 'unknown',
    clientAuthMethod: ['private_key_jwt', 'none'].includes(client?.clientAuthMethod) ? client.clientAuthMethod : 'unknown',
    hasClientId: has('client_id'),
    hasClientAssertion: has('client_assertion'),
    hasClientAssertionType: has('client_assertion_type'),
    hasAuthorizationHeader: Object.hasOwn(ctx.headers, 'authorization'),
    hasCodeVerifier: has('code_verifier'),
    hasResource: has('resource'),
    hasRedirectUri: has('redirect_uri'),
    clientMetadata: metadataOutcome(client, error),
    jwtFailure: jwtFailure ?? (jwksFailed ? 'jwks' : 'not_observed'),
    jwksRetrieval: ['http_200', 'http_error', 'fetch_failed'].includes(fetch) ? fetch : 'not_observed',
    jwksValidation,
  }, 'OAuth token request rejected');
}
