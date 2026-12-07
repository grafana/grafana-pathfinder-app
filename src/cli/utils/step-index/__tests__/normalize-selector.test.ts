import { containsSelector } from '../normalize-selector';

describe('containsSelector', () => {
  const verified = new Set(['{grafana:components.RefreshPicker.runButton}', "{grafana:components.Menu.item('a')}"]);

  it('verifies an unpadded bare grafana: path via its {token} entry', () => {
    expect(containsSelector(verified, 'grafana:components.RefreshPicker.runButton')).toBe(true);
    expect(containsSelector(verified, 'grafana:components.Menu.item("a")')).toBe(true);
  });

  it('does not verify a padded bare grafana: path, which the runtime resolver cannot resolve', () => {
    expect(containsSelector(verified, '  grafana:components.RefreshPicker.runButton  ')).toBe(false);
    expect(containsSelector(verified, '\tgrafana:components.RefreshPicker.runButton\n')).toBe(false);
  });

  it('never verifies a padded bare grafana: path, even when the index holds the bare path', () => {
    const bare = 'grafana:components.RefreshPicker.runButton';
    const set = new Set([bare]);
    expect(containsSelector(set, bare)).toBe(true);
    expect(containsSelector(set, `  ${bare}  `)).toBe(false);
    expect(containsSelector(set, `${bare}\n`)).toBe(false);
  });

  it('still trims other selectors', () => {
    expect(containsSelector(new Set(['button']), '  button  ')).toBe(true);
  });
});
