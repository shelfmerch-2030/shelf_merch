import { RESOURCE_SCOPE } from '../oauth/oauthScopes.js';

// Widget resources contain static UI; business data and actions are authorized separately.
export const STATIC_WIDGET_READ_SCOPE = RESOURCE_SCOPE;

export function staticWidgetScopeChallenge(requireScopes, ...existingScopes) {
  const readChallenge = requireScopes(STATIC_WIDGET_READ_SCOPE);
  return (context) => {
    const granted = context?.authInfo?.scopes;
    // Keep resources accessible to clients that already hold their original
    // operation scopes, including narrow grants without catalog:read.
    if (Array.isArray(granted) && existingScopes.every(scope => granted.includes(scope))) return;
    return readChallenge(context);
  };
}
