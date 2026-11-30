import type { UiExtension } from '../types';
import type {
  UiExtensionRuntimeError,
  UiExtensionScriptUrlResolver,
} from './types';

export type BuildUiExtensionScriptUrlResult =
  | { success: true; url: string }
  | { success: false; error: UiExtensionRuntimeError };

function encodePathSegment(value: string) {
  return encodeURIComponent(value);
}

export function getUiExtensionCdnBaseUrl(apiHost?: string) {
  const host = (apiHost || 'api.godaddy.com')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/$/, '');

  return `https://${host.replace(/^api\./i, 'cdn.ui-extensions.commerce.')}`;
}

export function getUiExtensionScriptUrl(
  extension: UiExtension,
  apiHost?: string,
  resolveScriptUrl?: UiExtensionScriptUrlResolver
): BuildUiExtensionScriptUrlResult {
  const { applicationId, id, releaseId, target } = extension;

  try {
    if (resolveScriptUrl && target && applicationId) {
      const resolved = resolveScriptUrl(extension);
      if (typeof resolved !== 'string' || !resolved.trim()) {
        throw new Error('UI extension script URL resolver must return a URL.');
      }
      const value = resolved.trim();
      const isRootRelative = value.startsWith('/') && !value.startsWith('//');
      const url = new URL(
        value,
        isRootRelative && typeof window !== 'undefined'
          ? window.location.href
          : undefined
      );
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        (isRootRelative && url.origin !== window.location.origin)
      ) {
        throw new Error(
          'UI extension script URL must be a same-origin path or an HTTP(S) URL without credentials.'
        );
      }
      return { success: true, url: url.href };
    }

    if (!target || !applicationId || !releaseId) {
      return {
        success: false,
        error: {
          code: 'missing_required_field',
          message: resolveScriptUrl
            ? 'UI extension requires target and applicationId to load.'
            : 'UI extension requires target, applicationId, and releaseId to load.',
          runtimeType: 'dom-bundle',
          extensionId: id,
          applicationId,
          releaseId,
          target,
        },
      };
    }

    const baseUrl = getUiExtensionCdnBaseUrl(apiHost);
    const url = [
      baseUrl,
      'apps',
      'targets',
      encodePathSegment(target),
      encodePathSegment(applicationId),
      encodePathSegment(releaseId),
      'index.js',
    ].join('/');

    return { success: true, url };
  } catch (cause) {
    return {
      success: false,
      error: {
        code: 'invalid_script_url',
        message: 'Failed to build UI extension script URL.',
        runtimeType: 'dom-bundle',
        extensionId: id,
        applicationId,
        releaseId,
        target,
        cause,
      },
    };
  }
}
