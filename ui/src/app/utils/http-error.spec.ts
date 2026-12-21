import { describeHttpError, httpErrorDetail } from './http-error';

describe('describeHttpError (G3-790)', () => {
  it("prefers the API's own explanation", () => {
    expect(describeHttpError({ status: 403, error: { detail: 'Only the owner can.' } }, 'share it')).toBe(
      'Only the owner can.',
    );
  });

  it('joins validation messages', () => {
    const error = { status: 422, error: { detail: [{ msg: 'Name required' }, { msg: 'Too long' }] } };
    expect(httpErrorDetail(error)).toBe('Name required; Too long');
  });

  it.each([
    [0, 'Could not reach GeneWeaver to load it. Check your connection and try again.'],
    [401, 'Sign in to load it.'],
    [403, 'You do not have access to load it.'],
    [404, 'Could not load it: it was not found.'],
    [502, 'GeneWeaver could not load it (HTTP 502). Try again in a minute.'],
    [418, 'Could not load it (HTTP 418).'],
  ])('says what HTTP %s means when the API gave no reason', (status, text) => {
    expect(describeHttpError({ status }, 'load it')).toBe(text);
  });

  it('copes with no error at all', () => {
    expect(describeHttpError(undefined, 'load it')).toBe('Could not load it.');
  });
});
