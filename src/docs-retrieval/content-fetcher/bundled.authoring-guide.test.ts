import { fetchBundledInteractive } from './bundled';
import { getFeatureFlagValue } from '../../utils/openfeature';

jest.mock('../../utils/openfeature', () => ({ getFeatureFlagValue: jest.fn(() => false) }));

beforeEach(() => jest.mocked(getFeatureFlagValue).mockReturnValue(false));

it.each(['bundled:create-your-first-guide', 'bundled:create-your-first-guide/content.json'])(
  'rejects the disabled authoring lesson at the loader (%s)',
  async (url) => {
    expect(await fetchBundledInteractive(url)).toMatchObject({ content: null, errorType: 'not-found' });
    jest.mocked(getFeatureFlagValue).mockReturnValue(true);
    const result = await fetchBundledInteractive(url);
    expect(JSON.parse(result.content!.content).id).toBe('create-your-first-guide');
  }
);

it('continues to load an ordinary bundled guide when the flag is off', async () => {
  const result = await fetchBundledInteractive('bundled:welcome-to-grafana');
  expect(JSON.parse(result.content!.content).id).toBe('welcome-to-grafana');
});
