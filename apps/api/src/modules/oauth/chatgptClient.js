import { errors } from 'oidc-provider';
import { logger } from '../../config/logger.js';
import { getRequestContext, setRequestContext } from '../../config/requestContext.js';
import { oauthMetadataFetch } from './oauthMetadataFetch.js';

const HOST = 'chatgpt.com';
const METADATA_LIMIT = 5 * 1024;
const JWT_BEARER_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const CALLBACK_ID = '[A-Za-z0-9_-]{1,128}';
const CALLBACK_METADATA = new RegExp(`^/oauth/(${CALLBACK_ID})/client\\.json$`);

function httpsPath(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  if (url.hostname !== HOST || (url.port && url.port !== '443')) return null;
  return url.pathname;
}

/** Official ChatGPT client metadata documents. No other host is fetched. */
export function isChatGptMetadataUrl(value) {
  const path = httpsPath(value);
  if (!path) return false;
  if (path === '/oauth/client.json') return true;
  return CALLBACK_METADATA.test(path);
}

// Called after oidc-provider has validated the CIMD and registered redirect.
export function isChatGptCallbackClient(client, redirectUri) {
  if (client.clientIdMetadataDocument !== true) return false;
  const id = CALLBACK_METADATA.exec(httpsPath(client.clientId))?.[1];
  return Boolean(id) && redirectUri === `https://${HOST}/connector/oauth/${id}`;
}

/** Redirects published for ChatGPT when issuer identification is enabled, plus callback-specific URIs. */
export function isChatGptRedirectUri(value) {
  const path = httpsPath(value);
  if (!path) return false;
  if (path === '/connector_platform_oauth_redirect') return true;
  return new RegExp(`^/connector/oauth/${CALLBACK_ID}$`).test(path);
}

export function isChatGptJwksUri(value) {
  return httpsPath(value) === '/oauth/jwks.json';
}

export async function allowChatGptMetadataFetch(_ctx, clientId) {
  return isChatGptMetadataUrl(clientId);
}

export async function fetchChatGptOAuthDocument(url, options) {
  const metadata = isChatGptMetadataUrl(url);
  if (!metadata && !isChatGptJwksUri(url)) {
    throw new Error('OAuth document destination is not allowed');
  }

  const document = metadata ? 'client_metadata' : 'client_jwks';
  const headers = new Headers(options.headers);
  headers.set('user-agent', 'ShelfMerch-OAuth');
  try {
    // Keep oidc-provider's timeout and SSRF dispatcher, and fetch with the same Undici.
    const response = await oauthMetadataFetch(url, { ...options, headers, redirect: 'manual' });
    if (!metadata) setRequestContext({ oauthJwksFetch: response.status === 200 ? 'http_200' : 'http_error' });
    if (response.status !== 200) {
      logger.warn({ document, upstreamStatus: response.status }, 'ChatGPT OAuth document fetch returned an unexpected status');
      return response;
    }
    if (!metadata) return response;
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new Error('OAuth metadata response is not JSON');
    }

    const chunks = [];
    let size = 0;
    if (!response.body) throw new Error('Empty OAuth metadata document');
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > METADATA_LIMIT) throw new Error('OAuth metadata document exceeds size limit');
      chunks.push(chunk);
    }
    const properties = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    // Avoid the provider's client_secret_basic default for plural-only CIMDs.
    const methods = properties?.token_endpoint_auth_methods_supported;
    if (Array.isArray(methods) && properties.token_endpoint_auth_method === undefined) {
      properties.token_endpoint_auth_method = methods.includes('private_key_jwt') ? 'private_key_jwt' : 'none';
    }
    // ChatGPT also advertises this grant for other products. ShelfMerch only
    // registers the authorization-code and refresh-token portion of its metadata.
    if (Array.isArray(properties?.grant_types) && properties.grant_types.includes(JWT_BEARER_GRANT)) {
      properties.grant_types = properties.grant_types.filter(grant => grant !== JWT_BEARER_GRANT);
    }
    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete('content-length');
    responseHeaders.delete('content-encoding');
    return Response.json(properties, { headers: responseHeaders });
  } catch (error) {
    if (!metadata) setRequestContext({ oauthJwksFetch: 'fetch_failed' });
    logger.warn({
      document,
      errorName: error.name,
      networkCode: error.cause?.code ?? error.code,
      stage: error instanceof SyntaxError ? 'parse' : 'fetch_or_read',
    }, 'ChatGPT OAuth document fetch or parsing failed');
    throw error;
  }
}

// 9.13.3 normally discards this field. Its optional RP choices feature also
// resolves to a single method. Keep the validated list on each CIMD instance.
export const chatGptAuthMetadata = {
  properties: ['token_endpoint_auth_methods_supported'],
  validator(_ctx, _key, methods, metadata) {
    if (methods === undefined) return;
    const preferred = metadata.token_endpoint_auth_method;
    if (!Array.isArray(methods) || !methods.length || new Set(methods).size !== methods.length
        || methods.some(method => !['none', 'private_key_jwt'].includes(method))
        || (preferred !== undefined && !methods.includes(preferred))) {
      throw new errors.InvalidClientMetadata('Invalid token endpoint authentication methods');
    }
    // Validate signing material even when the public method is listed first.
    metadata.token_endpoint_auth_method = methods.includes('private_key_jwt') ? 'private_key_jwt' : 'none';
  },
};

function selectTokenMethod(ctx, client) {
  const { body } = ctx.oidc;
  // Never reinterpret an attempted authentication (even an empty assertion)
  // as a public request. The provider performs all signed JWT checks.
  if (Object.hasOwn(ctx.headers, 'authorization') || Object.hasOwn(body, 'client_secret')
      || Object.hasOwn(body, 'client_assertion') || Object.hasOwn(body, 'client_assertion_type')) return;
  if (body.client_id !== client.clientId) return;
  if (body.grant_type === 'authorization_code') {
    if (typeof body.code_verifier !== 'string' || !body.code_verifier
        || !isChatGptCallbackClient(client, body.redirect_uri)) return;
  } else if (body.grant_type !== 'refresh_token') return;
  // oidc-provider constructs a fresh Client even for cached metadata.
  client.tokenEndpointAuthMethod = 'none';
}

export async function allowChatGptClient(ctx, client) {
  const redirects = client.redirectUris;
  if (!Array.isArray(redirects) || redirects.length === 0 || !redirects.every(isChatGptRedirectUri)) {
    return false;
  }
  const method = client.tokenEndpointAuthMethod;
  if (method !== 'none' && method !== 'private_key_jwt') return false;
  const grants = client.grantTypes;
  if (!Array.isArray(grants) || !grants.includes('authorization_code')) return false;
  if (grants.some((grant) => grant !== 'authorization_code' && grant !== 'refresh_token')) return false;
  const responses = client.responseTypes;
  if (!Array.isArray(responses) || responses.length === 0 || responses.some((type) => type !== 'code')) {
    return false;
  }
  if (method === 'private_key_jwt') {
    if (client.tokenEndpointAuthSigningAlg !== 'RS256') return false;
    if (!isChatGptJwksUri(client.jwksUri)) return false;
  }
  const dual = method === 'private_key_jwt' && client.token_endpoint_auth_methods_supported?.includes('none')
    && redirects.some(uri => isChatGptCallbackClient(client, uri));
  const route = ctx?.oidc?.route;
  if (dual && route === 'token') {
    if (!getRequestContext()) return false;
    selectTokenMethod(ctx, client);
  }
  if (['authorization', 'resume', 'token'].includes(route)) {
    setRequestContext({
      cimdAuth: {
        clientId: client.clientId,
        method: client.tokenEndpointAuthMethod,
        dual: Boolean(dual),
      },
    });
  }
  return true;
}
