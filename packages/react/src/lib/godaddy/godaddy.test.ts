import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDraftOrderShippingMethods } from './godaddy';

const graphqlRequestMock = vi.hoisted(() => vi.fn());

// The test setup mocks this module for component tests; these test it for real.
vi.unmock('@/lib/godaddy/godaddy');

vi.mock('@/lib/graphql-with-errors', () => ({
  graphqlRequestWithErrors: graphqlRequestMock,
}));

const destination = { countryCode: 'US', postalCode: '85001' };
const session = { id: 'session-1', token: 'token-1', storeId: 'store-1' };

describe('getDraftOrderShippingMethods', () => {
  beforeEach(() => {
    graphqlRequestMock.mockReset();
    graphqlRequestMock.mockResolvedValue({});
  });

  it.each([
    ['a wallet coupon', ['SAVE10'], { destination, discountCodes: ['SAVE10'] }],
    ['no wallet coupon', [], { destination, discountCodes: [] }],
    ['no codes at all', undefined, { destination }],
    ['null codes', null, { destination }],
  ])('sends %s to the rates query', async (_, discountCodes, variables) => {
    await getDraftOrderShippingMethods(
      session as never,
      destination,
      undefined,
      discountCodes
    );
    expect(graphqlRequestMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      variables,
      expect.any(Object)
    );
  });

  it('sends an empty list with a JWT too', async () => {
    await getDraftOrderShippingMethods(
      { accessToken: 'jwt' },
      destination,
      undefined,
      []
    );
    expect(graphqlRequestMock.mock.calls[0]?.[2]).toEqual({
      destination,
      discountCodes: [],
    });
  });
});
