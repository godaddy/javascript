import { describe, expect, it } from 'vitest';
import type { UiExtension } from '../types';
import {
  getUiExtensionCdnBaseUrl,
  getUiExtensionScriptUrl,
} from './script-url';

function createExtension(overrides: Partial<UiExtension> = {}): UiExtension {
  return {
    id: 'extension-1',
    applicationId: 'app id',
    releaseId: 'release/id',
    cdnUrl: 'https://malicious.example.com/',
    type: 'checkout',
    target: 'checkout.test-target',
    ...overrides,
  };
}

describe('getUiExtensionScriptUrl', () => {
  it('builds deterministic production script URL from apiHost and encodes path segments', () => {
    const result = getUiExtensionScriptUrl(
      createExtension(),
      'api.godaddy.com'
    );

    expect(result).toEqual({
      success: true,
      url: 'https://cdn.ui-extensions.commerce.godaddy.com/apps/targets/checkout.test-target/app%20id/release%2Fid/index.js',
    });
  });

  it('ignores the extension cdnUrl response field', () => {
    const result = getUiExtensionScriptUrl(
      createExtension({ cdnUrl: 'https://evil.example.com' }),
      'api.example.com'
    );

    expect(result).toEqual({
      success: true,
      url: 'https://cdn.ui-extensions.commerce.example.com/apps/targets/checkout.test-target/app%20id/release%2Fid/index.js',
    });
  });

  it.each(['applicationId', 'releaseId', 'target'])(
    'returns a structured CDN error when %s is missing',
    field => {
      const result = getUiExtensionScriptUrl(
        createExtension({ [field]: null })
      );

      expect(result).toMatchObject({
        success: false,
        error: {
          code: 'missing_required_field',
          message:
            'UI extension requires target, applicationId, and releaseId to load.',
          extensionId: 'extension-1',
        },
      });
    }
  );

  it('resolves a root-relative local bundle URL with extension metadata', () => {
    const extension = createExtension();
    const result = getUiExtensionScriptUrl(extension, undefined, current => {
      expect(current).toBe(extension);
      return '/api/ui-extensions/local.js?version=123';
    });

    expect(result).toEqual({
      success: true,
      url: `${window.location.origin}/api/ui-extensions/local.js?version=123`,
    });
  });

  it('accepts an explicit HTTP bundle URL from the host resolver', () => {
    expect(
      getUiExtensionScriptUrl(
        createExtension(),
        undefined,
        () => 'http://127.0.0.1:3000/extension.js'
      )
    ).toEqual({
      success: true,
      url: 'http://127.0.0.1:3000/extension.js',
    });
  });

  it.each([
    '',
    ' ',
    'extension.js',
    '//other.example/extension.js',
    '/\\other.example/extension.js',
    'javascript:alert(1)',
    'data:text/javascript,alert(1)',
    'https://user:secret@example.com/extension.js',
  ])('rejects invalid resolver URL %s', value => {
    const result = getUiExtensionScriptUrl(
      createExtension(),
      undefined,
      () => value
    );
    expect(result).toMatchObject({
      success: false,
      error: {
        code: 'invalid_script_url',
        extensionId: 'extension-1',
        target: 'checkout.test-target',
      },
    });
  });

  it('reports a resolver exception as a structured URL error', () => {
    const cause = new Error('Unavailable local bundle');
    const result = getUiExtensionScriptUrl(createExtension(), undefined, () => {
      throw cause;
    });
    expect(result).toMatchObject({
      success: false,
      error: { code: 'invalid_script_url', cause },
    });
  });
});

describe('getUiExtensionCdnBaseUrl', () => {
  it.each([
    [undefined, 'https://cdn.ui-extensions.commerce.godaddy.com'],
    ['api.godaddy.com', 'https://cdn.ui-extensions.commerce.godaddy.com'],
    ['api.example.com', 'https://cdn.ui-extensions.commerce.example.com'],
    [
      'https://api.example.com/',
      'https://cdn.ui-extensions.commerce.example.com',
    ],
  ])('replaces the api host prefix for %s', (apiHost, expectedCdnBaseUrl) => {
    expect(getUiExtensionCdnBaseUrl(apiHost)).toBe(expectedCdnBaseUrl);
  });
});
